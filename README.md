# Open Video Factory Board

Open Video Factory Board is a local dashboard and a set of scripts for producing AI videos, mostly music videos, with
[ComfyUI](https://github.com/comfyanonymous/ComfyUI) doing the generation (music and cloned voice can also run on an
[audio.cpp](https://github.com/0xShug0/audio.cpp) server). You write a brief and lyrics, generate a song,
split it into scenes, generate a keyframe image and a video clip per scene, review and approve every result in a web
dashboard, and export a timeline to DaVinci Resolve with a kinetic lyrics overlay. Every generated file has a versioned name
that traces back to the exact ComfyUI workflow that made it.

## What it does

```
brief / lyrics → music (ACE-Step 1.5) → scene script → keyframes (z-image / FLUX.2 klein / Qwen-Image)
              → video clips (LTX-2.5 audio-to-video or image-to-video) → review + approve in the dashboard
              → FCPXML timeline for DaVinci Resolve + kinetic lyrics overlay
```

- Each step is a button in the dashboard (tabs: Lyrics, Music, Script, Keyframes, Video, Cut). The scripts behind the buttons
  can also be run from the command line.
- A coding agent such as Claude Code can write the creative specs (`brief.md`, lyrics, scene prompts) into `project.yaml`;
  the toolkit turns them into workflows and queues them.
- Promo projects (`type: promo`) cover filmed footage and screen recordings instead of generated clips: a script, a Shoot
  tab with a teleprompter, and Resolve transition recipes. This part is work in progress.
- The toolkit never generates anything on its own: it builds a workflow from a template, queues it in ComfyUI and waits.
  You approve what goes into the cut.

## How it works

Two machines (or one):

```
 your computer                                          GPU server
┌──────────────────────────────────────────┐          ┌──────────────────────────┐
│ dashboard (Express + Vue) on :4321       │  HTTP    │ ComfyUI on :8188         │
│ build/queue/timeline scripts             │─────────▶│ models + custom nodes    │
│ Playwright Chromium window (ComfyUI UI)  │          │ output/vs/<project>/...  │
│ projects/ and globals/ (your material)   │◀─ share ─│ input/                   │
└──────────────────────────────────────────┘  (SMB)   └──────────────────────────┘
```

- The dashboard and scripts run on your computer. ComfyUI runs on a GPU machine, or on the same computer.
- The ComfyUI folder (the one that holds `input/` and `output/`) is mounted locally, at `COMFY_SHARE`. Scripts read renders
  from `output/vs/…` and copy approved inputs into `input/`.
- `build` renders a workflow JSON from `workflow-templates/` (UI-format ComfyUI workflows plus `templates.yaml`, which maps
  parameters such as prompt, seed and duration to node widgets). `queue` opens a Playwright-controlled Chromium window on
  ComfyUI's web UI, loads the workflow with `app.loadGraphData`, starts it with `app.queuePrompt` and polls `/history/<id>`.
  That window has to be able to open on a desktop session.
- Music workflows named "(audio.cpp)" don't use ComfyUI: `build` writes a request file and `queue` sends it to the audio.cpp
  server at `AUDIOCPP_URL`. The audio comes back in the response and is stored on your computer, in
  `projects/<name>/takes/`; nothing is written on the server or the share.
- Files are named `<project>_<kind>_<item>_r<NN>_v<N>_s<seed>`, so a file on disk tells you its project, step, scene, run,
  variant and seed. Approving a take copies it into `projects/<name>/output/`; later steps only use approved files.

## Requirements

### This machine (dashboard and scripts)

| Requirement | Notes |
|-------------|-------|
| macOS | The only tested platform. Linux is untested and the music-video path needs code changes, see below. |
| Node.js >= 22 and npm | `node --version` |
| Playwright Chromium | `npx playwright install chromium` (the toolkit uses Playwright's bundled build, not Google Chrome) |
| Access to the ComfyUI folder | Mounted at `COMFY_SHARE`, or the real path if ComfyUI runs on this machine |
| Python 3.10+ (optional) | Only for the lyrics overlay, vocal post-processing and promo placeholder images. Packages are in `scripts/lyrics-requirements.txt` (faster-whisper, av, pillow, pyyaml; `vocal_dry.py` also uses numpy, which faster-whisper brings in) |
| ffmpeg and ffprobe (optional) | Only for promo-project timelines (`lib/promo-timeline.js`) |
| DaVinci Resolve (optional) | The free edition is enough for the final cut. `scripts/resolve_import.py` can import the timeline into a running Resolve (External scripting set to Local) |
| audio.cpp server (optional) | For music without ComfyUI and for cloned voice clips, see below |
| ElevenLabs API key (optional) | Only for voice-over clips and ElevenLabs music beds. Paid. |

macOS-specific parts, found with a search of the code:

| Where | What it uses |
|-------|--------------|
| `lib/audio.js`, `lib/pitch.js` | `afinfo` and `afconvert`: song length, trimming a song to a scene's audio, reading the cover reference, WAV/FLAC conversion for audio.cpp. These are on the main music-video path (`build music` with a reference, `build video`). |
| `scripts/vocal_dry.py`, `scripts/lyrics_overlay.py` | `afinfo` / `afconvert`; the overlay also uses the macOS font Avenir Next |
| `scripts/timeline.js` | `mdls` (Spotlight) for clip size and length, with a built-in MP4 header fallback |
| `lib/project.js` | `/usr/bin/trash` to delete a project (it goes to the Trash first) |
| `lib/browser.js` | Chromium profile folder `~/Library/Application Support/videostudio/chrome-profile` |
| `scripts/resolve_import.py` | `/Applications/DaVinci Resolve.app` paths |
| `scripts/promo_placeholder.py` | macOS system fonts |
| `lib/config.js` | default `COMFY_SHARE=/Volumes/ComfyUI` (override in `.env`) |

A Linux port would mainly replace `afinfo`/`afconvert` with ffmpeg and swap the fonts and the trash command. If you do
that, please contribute it.

### GPU server (ComfyUI)

- A recent ComfyUI (the templates were saved with ComfyUI frontends 1.42 to 1.59 and `comfy-core` nodes up to 0.32; the
  author's server ran ComfyUI 0.46.0 when the FLUX.2 templates were added). Use the latest release.
- An NVIDIA GPU. The author runs everything on a single 16 GB card, with ComfyUI's memory offloading. LTX-2.5 (22B
  parameters, bf16 weights of roughly 44 GB for the audio-to-video template) and the ACE-Step XL models are heavy, so
  expect a lot of system RAM and disk, and slow renders on smaller cards. The image-to-video template uses int8 weights.
  I can't give a tested minimum.
- Disk space for the models below (tens of GB).
- The two custom node packs and the model files below.
- The ComfyUI folder shared over the network (Samba/NFS), or ComfyUI on the same machine.

#### Custom node packs

Derived by walking every node, including those inside subgraphs, in `workflow-templates/*.json`. Everything else is a
ComfyUI core node (`comfy-core`). Nodes without any pack id in the file (for example `SaveAudioAdvanced`, `AudioMerge`,
`AudioAdjustVolume`, and the Qwen-Image 2.1 nodes such as `TextEncodeQwenImage21`) are core nodes of a recent ComfyUI; if
they show red, update ComfyUI.

| Pack | Used by | Why |
|------|---------|-----|
| [ComfyUI-MelBandRoFormer](https://github.com/kijai/ComfyUI-MelBandRoFormer) (`MelBandRoFormerModelLoader`, `MelBandRoFormerSampler`) | all five `ace-step-*` templates | splits the song into a vocal stem (used for lip sync) |
| [ComfyUI-LTXVideo](https://github.com/Lightricks/ComfyUI-LTXVideo) (`GemmaAPITextEncode`) | `ltx25-a2v` | the template contains LTX's cloud text-encoder node. It is switched off and its key stays empty, but the node type must exist or the workflow shows a red node |

#### Templates, custom nodes and model files

All paths are relative to ComfyUI's `models/` folder. "Embedded URL" means the template carries a download link (see
the next table); opening a template in ComfyUI offers to download the missing files.

| Template | Purpose | Custom nodes | Model files |
|----------|---------|--------------|-------------|
| `ace-step-aio` | Music, preferred: ACE-Step 1.5 turbo all-in-one checkpoint, FLAC out, vocal stem | MelBandRoFormer | `checkpoints/ace_step_1.5_turbo_aio.safetensors`, `diffusion_models/MelBandRoformer_fp16.safetensors` |
| `ace-step-music` | Music with `music.model: xl`: XL turbo, split loaders, MP3 out, vocal stem | MelBandRoFormer | XL turbo `diffusion_models/acestep_v1.5_xl_turbo_bf16.safetensors`, `vae/ace_1.5_vae.safetensors`, `text_encoders/qwen_0.6b_ace15.safetensors`, `text_encoders/qwen_4b_ace15.safetensors`, MelBandRoformer |
| `ace-step-cover` | Audio-to-audio cover of a reference recording (used whenever `music.reference` is set) | MelBandRoFormer | same as `ace-step-music` |
| `ace-step-backing` | Cover that keeps your own sung voice and mixes the generated band under it | MelBandRoFormer | same as `ace-step-music` |
| `ace-step-revoice` | Cover that keeps the new voice and mixes it over a chosen band | MelBandRoFormer | same as `ace-step-music` |
| `z-image-turbo` | Keyframes and persona portraits without reference images | none | `diffusion_models/z_image_turbo_bf16.safetensors`, `vae/ae.safetensors`, `text_encoders/qwen_3_4b.safetensors` |
| `flux2-klein-single` / `flux2-klein-dual` | Keyframes with one or two persona reference images (`keyframes: { model: klein }`; Apache 2.0) | none | `diffusion_models/flux-2-klein-4b-fp8.safetensors`, `vae/flux2-vae.safetensors`, `text_encoders/qwen_3_4b.safetensors` |
| `qwen-image-single` / `qwen-image-dual` | Keyframes with one or two persona reference images (default; research-only licence, see Licensing) | none | `diffusion_models/qwen_image_2.1_int8_convrot.safetensors`, `vae/qwen_image_2.1_vae_bf16.safetensors`, `text_encoders/qwen3.5_9b_qwen_image_2.1_pe_i2i.int8_convrot.safetensors`, `text_encoders/qwen3vl_8b_int8_convrot.safetensors` |
| `ltx25-a2v` | Music-video clips: LTX-2.5 audio-to-video, lip-synced to the vocal stem | ComfyUI-LTXVideo | `diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors`, `text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors`, `text_encoders/gemma4_e2b_it_bf16.safetensors`, `vae/ltx-2.5-audio-vae-bf16.safetensors`, `vae/ltx-2.5-video-vae-bf16.safetensors`, `latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors` |
| `ltx25-i2v` | Image-to-video clips without audio (`type: video`, scenes with `lipsync: false`) | none | `diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors`, `text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors`, `text_encoders/gemma4_e2b_it_int8_convrot.safetensors`, the same two LTX VAEs and the upscaler |

The `ltx25-a2v` template also names `ltx-2.3-22b-dev.safetensors` in its two `GemmaAPITextEncode` nodes. That is the
checkpoint of the cloud-encoder branch, which is switched off, so it should not be needed; ComfyUI may still highlight it.
I did not test a server without that file.

Optional: `diffusion_models/acestep_v1.5_xl_sft_bf16.safetensors` (from the Comfy-Org ACE-Step Hugging Face repo, in
`split_files/diffusion_models/`). Set `music.unet` to it, with `steps: 50` and `cfg: ~6`, for an XL SFT model that follows
lyrics better than turbo.

#### Download links the templates embed

| File (folder) | URL | Template(s) |
|---------------|-----|-------------|
| `ace_step_1.5_turbo_aio.safetensors` (checkpoints) | https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/checkpoints/ace_step_1.5_turbo_aio.safetensors | ace-step-aio |
| `acestep_v1.5_xl_turbo_bf16.safetensors` (diffusion_models) | https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/diffusion_models/acestep_v1.5_xl_turbo_bf16.safetensors | ace-step-music, -cover, -backing, -revoice |
| `ace_1.5_vae.safetensors` (vae) | https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/vae/ace_1.5_vae.safetensors | same |
| `qwen_0.6b_ace15.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_0.6b_ace15.safetensors | same |
| `qwen_4b_ace15.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_4b_ace15.safetensors | same |
| `MelBandRoformer_fp16.safetensors` (diffusion_models) | none embedded: see the ComfyUI-MelBandRoFormer README for the model link | all ace-step-* |
| `z_image_turbo_bf16.safetensors` (diffusion_models) | https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors | z-image-turbo |
| `ae.safetensors` (vae) | https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors | z-image-turbo |
| `qwen_3_4b.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors | z-image-turbo, flux2-klein-* |
| `flux-2-klein-4b-fp8.safetensors` (diffusion_models) | https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors | flux2-klein-* |
| `flux2-vae.safetensors` (vae) | https://huggingface.co/Comfy-Org/flux2-dev/resolve/main/split_files/vae/flux2-vae.safetensors | flux2-klein-* |
| `qwen_image_2.1_int8_convrot.safetensors` (diffusion_models) | https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_int8_convrot.safetensors | qwen-image-* |
| `qwen_image_2.1_vae_bf16.safetensors` (vae) | https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors | qwen-image-* |
| `qwen3.5_9b_qwen_image_2.1_pe_i2i.int8_convrot.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3.5_9b_qwen_image_2.1_pe_i2i.int8_convrot.safetensors | qwen-image-* |
| `qwen3vl_8b_int8_convrot.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3vl_8b_int8_convrot.safetensors | qwen-image-* |
| `ltx-2.5-22b-distilled-transformer-bf16.safetensors` (diffusion_models) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors | ltx25-a2v |
| `ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors` (diffusion_models) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors | ltx25-i2v |
| `gemma4-12b-with-proj-ltx-2.5-bf16.safetensors` (text_encoders) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors | ltx25-a2v |
| `gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors` (text_encoders) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors | ltx25-i2v |
| `gemma4_e2b_it_bf16.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/gemma-4/resolve/main/text_encoders/gemma4_e2b_it_bf16.safetensors | ltx25-a2v |
| `gemma4_e2b_it_int8_convrot.safetensors` (text_encoders) | https://huggingface.co/Comfy-Org/gemma-4/resolve/main/text_encoders/gemma4_e2b_it_int8_convrot.safetensors | ltx25-i2v |
| `ltx-2.5-audio-vae-bf16.safetensors`, `ltx-2.5-video-vae-bf16.safetensors` (vae) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ (same file names) | ltx25-a2v, ltx25-i2v |
| `ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors` (latent_upscale_models) | https://huggingface.co/Lightricks/LTX-2.5/resolve/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors | ltx25-a2v, ltx25-i2v |

The LTX-2.5 repository is gated: open it on Hugging Face and accept the terms ("Agree and Access") before downloading.
You only need the templates you will use: for a first run, `ace-step-aio`, `z-image-turbo` and `ltx25-a2v` (music-video
clips with lip sync) cover the sample project's path. Following the project's own rule, scan weights and custom nodes you
did not download from a vendor you trust (see `docs/security-scans.md` for a checklist; keep your own records in the gitignored
`docs/security-scans.local.md`).

### audio.cpp server (optional)

[audio.cpp](https://github.com/0xShug0/audio.cpp) runs the same ACE-Step 1.5 turbo model without ComfyUI, plus Mel-Band
RoFormer for the vocal stem and MOSS-TTS for cloned voice. It can run next to ComfyUI on the GPU server, but not at the same
time on a 16 GB card: each model needs most of the memory.

1. Build `audiocpp_server` for your GPU (its README) and download these files from
   [audio-cpp/audio.cpp-gguf](https://huggingface.co/audio-cpp/audio.cpp-gguf) into its `models/` folder:

   | File | Used for | Peak memory (measured on a 16 GB card) |
   |------|----------|-------------|
   | `ace-step-1.5-turbo-bf16.gguf` | music, covers | 12.6 GB |
   | `mel-band-roformer-f16.gguf` | vocal stem | 1.8 GB |
   | `moss-tts-local-v1.5-q8_0.gguf` | cloned voice | 14.7 GB |

2. Copy `docs/audiocpp-server.example.json` next to them and adjust the paths. Keep the model ids: `audiocpp.yaml` refers
   to them. MOSS needs `weight_type: native`, otherwise it runs out of memory on 16 GB.
3. Start it with `audiocpp_server --config <file> --no-ui`, set `AUDIOCPP_URL` in `.env` and restart the dashboard. The
   sidebar shows **audio.cpp online**.

**The server has no login.** Anyone who can reach the port can use it. When it runs on another machine:

- Set `host` to that machine's LAN address, not `0.0.0.0`, so it doesn't listen on VPN or container interfaces.
- Let only your own computers in, by fixed IP address. With ufw, on a server that denies incoming connections by default
  (`sudo ufw status verbose` must say `Status: active` and `Default: deny (incoming)`):

  ```bash
  sudo ufw allow from <your-computer-ip> to any port 8090 proto tcp
  ```

- Don't forward the port on your router, and don't turn on `--ui-management` (it can install and delete models).

Not available on audio.cpp: the XL, backing and revoice workflows, and post-processing a take with `vocal_dry.py`.

## Setup

Run these on the machine that will host the dashboard. They are safe to repeat.

1. Clone the repository and enter it.

   ```bash
   git clone <this repository's URL> open-video-factory-board
   cd open-video-factory-board
   ```

2. Install the Node dependencies and Playwright's Chromium.

   ```bash
   node --version          # must be v22 or newer
   npm install
   npx playwright install chromium
   ```

3. Create your settings file (only copies if `.env` doesn't exist yet), then edit it.

   ```bash
   [ -f .env ] || cp .env.example .env
   ```

   | Variable | Meaning | Default |
   |----------|---------|---------|
   | `COMFY_URL` | ComfyUI's web UI and API, e.g. `http://gpu-server.local:8188` | `http://127.0.0.1:8188` |
   | `COMFY_SHARE` | local path of the ComfyUI folder that holds `input/` and `output/` | `/Volumes/ComfyUI` |
   | `COMFY_OUTPUT_SUBDIR` | subfolder of `output/` for this tool's renders | `vs` |
   | `AUDIOCPP_URL` | optional, audio.cpp server, e.g. `http://gpu-server.local:8090` | empty (not used) |
   | `PREVIEW_PORT` | dashboard port (127.0.0.1 only, no authentication) | `4321` |
   | `CHROME_DEBUG_PORT` | DevTools port of the automation window | `9222` |
   | `ELEVENLABS_API_KEY` | optional, ElevenLabs voice and music | empty |

   `.env` is gitignored. A real environment variable overrides the file.

4. Make the ComfyUI folder available at `COMFY_SHARE`.

   - ComfyUI on another machine, macOS: share the ComfyUI folder from that machine (Samba), then in Finder choose
     Go > Connect to Server and enter `smb://<server>/ComfyUI`, or from a terminal
     `open "smb://<user>@<server>/ComfyUI"`. It mounts at `/Volumes/ComfyUI`.
   - ComfyUI on another machine, Linux (untested with this toolkit):

     ```bash
     sudo mkdir -p /mnt/comfyui
     sudo mount -t cifs //<server>/ComfyUI /mnt/comfyui -o username=<user>,uid=$(id -u),gid=$(id -g)
     ```

     then set `COMFY_SHARE=/mnt/comfyui` in `.env`.
   - ComfyUI on the same machine: set `COMFY_SHARE` to its folder as an absolute path, e.g.
     `COMFY_SHARE=/home/me/ComfyUI` (`.env` does not expand `$HOME` or `~`).

   Check it:

   ```bash
   ls "$(grep '^COMFY_SHARE=' .env | cut -d= -f2)/output" >/dev/null && echo "share ok"
   ```

5. Install the custom nodes and models on the GPU server (see Requirements), restart ComfyUI, and check
   `curl -s "$COMFY_URL/system_stats"` returns JSON (use the real URL).

6. Optional Python environment, for the lyrics overlay and vocal post-processing:

   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r scripts/lyrics-requirements.txt
   ```

7. Build the dashboard and check the templates.

   ```bash
   npm run ui:build
   npm run templates:check
   ```

   `templates:check` prints the value at every mapped template slot and exits non-zero with "N slot(s) missing" if a
   template and `templates.yaml` disagree. It does not need ComfyUI.

8. Start the dashboard and open <http://localhost:4321>.

   ```bash
   npm run preview
   ```

   Open the sample project **slop-factory** in the sidebar. It is an 18 s rap jingle that ships with its approved music,
   keyframes and video clips, so the tabs show a finished project before you generate anything. `npm run ui:dev` runs a hot
   reloading frontend on :5173 for development.

### Verify your setup

- [ ] `npm run templates:check` finishes without "slot(s) missing".
- [ ] `npm run preview` prints `dashboard on http://localhost:4321` and the page loads.
- [ ] The sidebar shows **ComfyUI online** (not "offline").
- [ ] The sidebar shows the share as **mounted**.
- [ ] The slop-factory project opens, and its Video tab plays the approved clips.
- [ ] `npm run chrome` opens a Chromium window on ComfyUI's UI (this is the window `queue` uses).
- [ ] In that window, open a template from `workflow-templates/` (drag the JSON onto ComfyUI): no red nodes, and the
      model selectors show the files you installed.

### Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| `ComfyUI SMB share not mounted at …` | The folder isn't at `COMFY_SHARE`, or `output/` isn't in it. Mount it, or point `COMFY_SHARE` at the folder that contains `input/` and `output/`. |
| Sidebar says **ComfyUI offline** | `COMFY_URL` is wrong, ComfyUI isn't running, or the firewall blocks port 8188. Test it with `curl "$COMFY_URL/system_stats"` from this machine. ComfyUI must listen on the LAN (`--listen`) when it runs on another machine. |
| Sidebar says **audio.cpp offline** | The server isn't running, `AUDIOCPP_URL` is wrong, or the firewall doesn't let this machine in. Test it with `curl "$AUDIOCPP_URL/health"`. The line is missing altogether when `AUDIOCPP_URL` isn't set. |
| audio.cpp reports a failed allocation or runs out of memory | Something else holds the GPU's memory. Stop ComfyUI (or an LLM server) first; ACE-Step and MOSS-TTS each need most of a 16 GB card. |
| Red nodes in the Chromium window | A custom node pack is missing (MelBandRoFormer for the music templates, ComfyUI-LTXVideo for `ltx25-a2v`), or ComfyUI is too old for a core node. Install or update, then restart ComfyUI and reload. |
| A model selector shows an empty or unknown file | The model file isn't in the folder named in the table above, or has a different name. Rename or re-download. |
| `EADDRINUSE` on startup | The dashboard port is taken. Set `PREVIEW_PORT` in `.env`, or stop the other process (`lsof -i :4321`). |
| `Chromium did not open its debugging port` | `CHROME_DEBUG_PORT` is in use or a stale Chromium is running. Quit the automation window, or change the port in `.env`. |
| Playwright says the browser is missing | Run `npx playwright install chromium`. |
| `afinfo`/`afconvert` not found | You are not on macOS. See the macOS-specific parts above. |
| A video in the dashboard looks broken right after rendering | The SMB client served a stale copy of a file that was still being written. The dashboard streams from ComfyUI's `/view` for that reason; reload after the render finishes. |

## Using the dashboard

Create a project with `npm run new-project -- <slug>` (add `--type promo` for a promo project), or copy the sample.
Then work through the tabs in order; the pipeline bar at the top of a project shows where it stands.

1. **Lyrics**: edit and approve the lyrics. The Music section on the same tab sets a style preset, tags, BPM, key, length
   and number of takes, then **Generate music** builds and queues the takes. **Music workflow** decides where they are made:
   ComfyUI, or the audio.cpp server for the entries marked "(audio.cpp)". With a `music.voice` block in `project.yaml`,
   **Generate cloned voice** makes the voice clips (`scripts/voice.js` describes the block).
2. **Music**: listen to the takes, approve one. The approved take's vocal stem is used for lip sync.
3. **Script**: scenes cut on the lyric lines: start, duration, personas, an image prompt and a video prompt per scene. Approve
   the script. A scene can reuse another scene's clip (for repeated choruses) or turn lip sync off.
4. **Keyframes**: generate an image per scene (and one portrait per persona on the Personas page), approve one each, retake the
   weak ones.
5. **Video**: generate a clip per scene from its approved keyframe, approve or retake.
6. **Cut**: build the FCPXML timeline, render the kinetic lyrics overlay, optionally import into Resolve. The timeline is
   1920x1080 at 24 fps with the master song under the clips.

Promo projects replace Keyframes and Video with a script of footage, screen and generated scenes, a **Shoot** tab (a
checklist per setup, with a teleprompter; `/shoot/<slug>` is the full-screen version), and Resolve transition recipes at
`/transitions`.

### Command-line equivalents

The dashboard runs these as jobs. Arguments are the same.

| Step | Command |
|------|---------|
| Dashboard | `npm run preview` (build the frontend first with `npm run ui:build`) |
| New project / persona | `npm run new-project -- <slug> [--type video\|promo]`, `npm run new-persona -- <slug>` |
| Build workflows | `npm run build -- <project> music\|keyframe\|video [--scene sc03] [--variants N]` |
| A/B one music seed | `npm run build -- <project> music --seed N [--model xl] [--template <name>] [--steps 12,20] [--sampler euler,sa_solver] [--scheduler simple,linear_quadratic] [--shift 3]` |
| Persona portrait | `npm run build -- _globals persona <slug>` then `npm run queue -- _globals persona <slug>` |
| Queue in ComfyUI | `npm run queue -- <project> <kind> [--scene sc03] [--all] [--no-wait] [--keep-open] [--load-only]` |
| Queue a specific file | `npm run queue -- --file <workflow.json>` |
| Approve a take | `npm run approve -- vs/<project>/<kind>/<file>` (path relative to ComfyUI `output/`) |
| ElevenLabs voice / music bed | `npm run tts -- <project> [--take name] [--variants N]`, `node scripts/eleven_music.js <project> --item <name>` |
| Timeline | `npm run timeline -- <project> [--draft]` |
| Import into Resolve | `python3 scripts/resolve_import.py <project> "<Resolve project name>"` |
| Lyrics overlay | `.venv/bin/python scripts/lyrics_overlay.py transcribe\|align\|onsets\|render <project>` |
| Dry a vocal | `.venv/bin/python scripts/vocal_dry.py <project> <take-base> [--presets gentle,medium,strong]` |
| Automation window | `npm run chrome` |
| Template slot check | `npm run templates:check` |
| Inspect a workflow | `npm run inspect -- <workflow.json>` |
| Type-check the frontend | `npm run ui:check` |

## For coding agents

Read `CLAUDE.md` first: it has the architecture, every script and API, and the rules. Per-machine notes (hosts, IPs,
private project names) belong in `CLAUDE.local.md`, which is gitignored. The conventions that matter most:

- Never hand-edit generated file names or a workflow's `filename_prefix`. Go through `build`, and build a new run instead
  of overwriting an old one (run numbers come from `workflows/<kind>/`, so they are never reused).
- Downstream steps only use approved files. Approvals copy into `projects/<name>/output/`; one approved file per item.
- `workflow-templates/*.json` are ComfyUI UI-format workflows with subgraphs. Don't convert them to API format. After
  re-saving one from ComfyUI, run `npm run templates:check`, because node ids and widget indices can shift.
- Keep the LTX `api_key` widget in `ltx25-a2v.json` empty (a key sends prompts to LTX's cloud encoder; empty uses the local
  one). Don't commit keys, home paths or private media.
- Frontend changes must pass `npm run ui:check`; run `npm run ui:build` to see them in the dashboard. API and live-message
  types in `web/src/types.ts` must match the server.
- There is no test suite. Check a pipeline change by building into a throwaway project and running `templates:check`; run
  `queue --file` only when a real generation is acceptable.
- Scan new dependencies (npm/PyPI packages, ComfyUI custom nodes, model weights) before first use (checklist in
  `docs/security-scans.md`) and record the scan in the gitignored `docs/security-scans.local.md`.
- When you tell the person what to do next, name the dashboard tab and button, not a command.

## Licensing notes for models

Check each model's licence yourself before using output commercially. The toolkit's own licence is separate (below).

- **Qwen-Image 2.1** (the default for keyframes with persona reference images): research-only licence. For commercial work
  set `keyframes: { model: klein }` in `project.yaml` so the one- and two-persona cases use FLUX.2 klein instead.
- **FLUX.2 klein 4B** (`flux-2-klein-4b-fp8`): Apache 2.0, no territorial limits. The 9B klein models are non-commercial and
  are not used here.
- **ACE-Step 1.5** and **LTX-2.5**: read their current licence terms on Hugging Face and in their repositories. LTX-2.5's
  repository is gated and has its own terms. Z-Image-Turbo and the Mel-Band RoFormer weights: check too.
- **MOSS-TTS Local v1.5** (audio.cpp, cloned voice): Apache 2.0. Only clone a voice with its owner's permission, and check
  whether your platform wants AI-generated voices labelled.
- **ElevenLabs** (optional): a paid service with its own terms; the toolkit only calls it when you set `music.source:
  elevenlabs` or run the voice and music-bed scripts.
- **Generated media embeds the ComfyUI workflow** (prompts, seeds, model names, and anything typed into a widget) in its
  metadata. Raw clips and images from `output/` therefore carry that information. Publish the edited export from your
  editor rather than raw clips, and check your export with a metadata tool (for example `ffprobe` or `exiftool`) first.

## Contributing

The repository is free to fork, and pull requests are welcome. Useful contributions include:

- **New workflow templates**: a ComfyUI UI-format workflow in `workflow-templates/` (pretty-printed JSON), its slot
  mapping in `templates.yaml`, and a line in this README's template table with the custom nodes and models it needs.
  Run `npm run templates:check` and say in the PR which custom node and model versions you scanned
  (`docs/security-scans.md`).
- **Code improvements**: bug fixes, a Linux port of the macOS-only parts, dashboard features, new music styles in
  `workflow-templates/music-styles.yaml`, Resolve transition recipes in `resolve/transitions.yaml`.
- **Docs**: setup notes for other GPUs, platforms or ComfyUI versions.

Before opening a PR, run `npm run ui:check` if you changed the frontend, and check that you aren't committing personal
data: your own projects, `.env`, API keys, home-directory paths, or default filenames of your own photos in templates.
Only the sample project `projects/slop-factory/` is tracked.

## License

[MIT](LICENSE). Copyright (c) 2026 LensSoft.
