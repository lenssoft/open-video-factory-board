// Step 5: turn the approved script (project.yaml / persona.yaml) into ComfyUI workflow JSONs. A music workflow from
// audiocpp.yaml gives request records for the audio.cpp server instead (<baseName>.audiocpp.json); `queue` sends both.
//
//   npm run build -- <project> music [--item bed]     [--variants 5] [--seed N] [--model aio|xl] [--template <music template>]
//                    [--steps 8,12] [--sampler euler,sa_solver] [--scheduler simple,linear_quadratic] [--shift 3]
//     (a comma list sweeps across variants; also settable as music.steps/sampler/scheduler/shift/seed in project.yaml)
//   npm run build -- <project> keyframe [--scene sc03] [--variants 3]
//   npm run build -- <project> video    [--scene sc03] [--variants 2]   (scene video.lipsync: false → ltx25-i2v)
//   npm run build -- _globals persona <persona-slug> [--variants 4]
//
// Output: <scope>/workflows/<kind>/<baseName>.json  (one file per variant, new run number each call)
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { GLOBALS, loadProject, loadPersona, projectDir, personaDir, localTakesDir, parseArgs, paths, run } from '../lib/config.js';
import { STEMS, baseName, comfyPrefix, nextRun, parseName } from '../lib/naming.js';
import { loadManifest, renderTemplate } from '../lib/templates.js';
import { requireApproved, approvedStem, stageInput } from '../lib/assets.js';
import { audioSeconds, trimToWav } from '../lib/audio.js';
import { pitchShiftWav } from '../lib/pitch.js';
import { lyricsStatus } from '../lib/lyrics.js';
import { scenesStatus } from '../lib/scenes.js';
import { resolveMusicTemplate } from '../lib/music.js';
import { MAX_SEED, buildRequest, fileRef, loadAudiocppManifest, writeRecord } from '../lib/audiocpp.js';

const DEFAULT_VARIANTS = { music: 5, persona: 4, keyframe: 3, video: 1 }; // video: 1 first, re-roll only weak scenes
const DEFAULT_NEGATIVE = 'different face, changed clothes, distorted face, extra fingers, text, watermark';

const newSeed = () => randomInt(1, 2 ** 47);
const newAudiocppSeed = () => randomInt(1, MAX_SEED);

// `sweep` values are arrays cycled across variants (e.g. denoise: [0.5, 0.6, 0.7]).
function emit({ scopeDir, project, kind, item, template, backend = 'comfyui', variants, values, sweep = {}, seed: fixedSeed }) {
  const dir = path.join(scopeDir, 'workflows', kind);
  fs.mkdirSync(dir, { recursive: true });
  const runNo = nextRun(dir, project, kind, item);
  const files = [];
  for (let v = 1; v <= variants; v++) {
    const seed = fixedSeed ?? (backend === 'audiocpp' ? newAudiocppSeed() : newSeed());
    const meta = { project, kind, item, run: runNo, variant: v, seed };
    const swept = Object.fromEntries(Object.entries(sweep).map(([k, arr]) => [k, arr[(v - 1) % arr.length]]));
    if (Object.keys(swept).length) console.log(`  v${v}: ${JSON.stringify(swept)}`);
    if (backend === 'audiocpp') {
      const tpl = loadAudiocppManifest()[template];
      const settings = { ...values, ...swept };
      const requests = [buildRequest(tpl, { ...settings, seed })];
      if (settings.reference) settings.reference = path.basename(settings.reference.file);
      files.push(writeRecord(dir, { meta, template, tpl, requests, settings }));
      continue;
    }
    // ACE templates save stems next to the take: <base>_vocals (and, in backing mode, <base>_instruments).
    const tplParams = loadManifest()[template]?.params || {};
    const stemPrefix = kind === 'music' ? Object.fromEntries(STEMS.filter((st) => tplParams[`${st}_prefix`]).map((st) => [`${st}_prefix`, `${comfyPrefix(meta)}_${st}`])) : {};
    const wf = renderTemplate(template, { ...values, ...swept, seed, prefix: comfyPrefix(meta), ...stemPrefix });
    wf.extra = { ...(wf.extra || {}), videostudio: { ...meta, template, ...swept, builtAt: new Date().toISOString() } };
    const file = path.join(dir, `${baseName(meta)}.json`);
    fs.writeFileSync(file, JSON.stringify(wf, null, 2));
    files.push(file);
  }
  console.log(`${kind} "${item}" run r${String(runNo).padStart(2, '0')} [${template}] → ${files.length} workflow(s) in ${path.relative(process.cwd(), dir)}`);
}

const asArray = (v) => (Array.isArray(v) ? v : v === undefined ? undefined : [v]);

let forceScenes = false;
function scenesFor(project, sceneOpt) {
  const scenes = project.scenes || [];
  if (!scenes.length) throw new Error('project.yaml has no scenes yet (step 3/4).');
  const st = scenesStatus(project);
  if (!st.isApproved && !forceScenes) {
    throw new Error(st.approved ? 'Scene script changed since approval — re-approve in the preview UI (script tab) or pass --force'
      : 'Scene script not approved yet — approve it in the preview UI (script tab) or pass --force');
  }
  // `reuse: <id>` scenes show another scene's approved keyframe/clip at their own song time (timeline.js); never built.
  if (sceneOpt === undefined) {
    const reused = scenes.filter((x) => x.reuse);
    if (reused.length) console.log(`skipping ${reused.length} reused scene(s): ${reused.map((x) => `${x.id}→${x.reuse}`).join(' ')}`);
    return scenes.filter((x) => !x.reuse);
  }
  const s = scenes.find((x) => x.id === sceneOpt);
  if (!s) throw new Error(`Scene "${sceneOpt}" not in project.yaml`);
  if (s.reuse) throw new Error(`Scene ${s.id} reuses ${s.reuse}'s keyframe and clip; generate ${s.reuse} instead`);
  return [s];
}

function personaRef(slug) {
  return requireApproved({ project: GLOBALS, kind: 'persona', item: slug });
}

run(() => {
  const { pos, opts } = parseArgs();
  const [slug, kind, arg] = pos;
  if (!slug || !kind) throw new Error('usage: npm run build -- <project> <music|keyframe|video> [--scene id] | _globals persona <slug>');
  const variants = (k) => Number(opts.variants || DEFAULT_VARIANTS[k]);
  forceScenes = !!opts.force;

  if (kind === 'persona') {
    const pslug = arg || (slug !== GLOBALS ? slug : undefined);
    const p = loadPersona(pslug);
    if (!String(p.image?.prompt || '').trim()) throw new Error(`persona.yaml of ${pslug} has no image.prompt (imported personas aren't generated)`);
    emit({
      scopeDir: personaDir(pslug), project: GLOBALS, kind, item: pslug, template: 'z-image-turbo',
      variants: Number(opts.variants || p.variants || DEFAULT_VARIANTS.persona),
      values: { prompt: p.image.prompt, width: p.image.width, height: p.image.height },
    });
    return;
  }

  const project = loadProject(slug);
  const scopeDir = projectDir(slug);
  const fmt = project.format || {};

  if (kind === 'music') {
    // --item <name> builds another music item than the song, e.g. a promo's music bed or opening hit: its settings
    // are music.items.<name>, laid over music (so the shared ones are written once).
    const item = opts.item ? String(opts.item) : 'song';
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item)) throw new Error(`Bad --item: ${item} (lowercase, digits, hyphens)`);
    if (item !== 'song' && !project.music?.items?.[item]) throw new Error(`project.yaml has no music.items.${item}`);
    const m = project.music && { ...project.music, ...(item !== 'song' ? project.music.items[item] : {}) };
    if (!m) throw new Error('project.yaml has no music section');
    if (m.source === 'elevenlabs') throw new Error('music.source is elevenlabs → use: npm run tts -- ' + slug);
    const ly = lyricsStatus(m);
    if (ly && !ly.isApproved && !opts.force) {
      throw new Error(ly.approved ? 'Lyrics changed since approval — re-approve in the preview UI (lyrics tab) or pass --force'
        : 'Lyrics not approved yet — approve them in the preview UI (lyrics tab) or pass --force');
    }
    const values = {
      tags: m.tags, lyrics: m.lyrics, bpm: m.bpm, duration: m.duration, keyscale: m.keyscale,
      language: m.language, timesignature: m.timesignature != null ? String(m.timesignature) : undefined,
    };
    // Workflow: --template | --model | music.template | music.reference (→ ace-step-cover) | music.model | ace-step-aio.
    // Any `kind: music` entry of templates.yaml or audiocpp.yaml works; one with a `reference` slot is a cover workflow.
    const tpl = resolveMusicTemplate(m, opts);
    const template = tpl.name;
    const onAudiocpp = tpl.backend === 'audiocpp';
    if (!onAudiocpp) values.seed_control = 'fixed';
    let sweep = {};
    if (tpl.needsReference && !m.reference) throw new Error(`${template} is a cover workflow: set music.reference (a recording in input/)`);
    if (m.reference && !tpl.needsReference) console.warn(`note: music.reference is ignored by ${template} (${tpl.from}); it has no reference slot`);
    if (tpl.needsReference) {
      // Cover mode: re-sing a reference melody (projects/<p>/input/<file>) with the new lyrics/style.
      let ref = path.join(scopeDir, 'input', m.reference);
      if (!fs.existsSync(ref)) throw new Error(`music.reference not found: ${ref}`);
      if (m.reference_duration) ref = trimToWav(ref, m.reference_start || 0, m.reference_duration, m.reference_fade ?? 1.5);
      // music.reference_pitch (semitones) shifts the reference first, e.g. a deep demo vocal up into the target range;
      // music.reference_stretch (×, e.g. 1.1) slows it down, giving every line more room (the cover's length is the reference's).
      if (m.reference_pitch || (m.reference_stretch && m.reference_stretch !== 1)) {
        ref = pitchShiftWav(ref, m.reference_pitch || 0, path.join(scopeDir, 'input', 'derived'), m.reference_stretch || 1);
      }
      if (onAudiocpp) {
        // the reference goes along with the request, and the cover is always as long as the reference
        values.reference = fileRef(ref);
        delete values.duration;
      } else {
        values.reference = stageInput(slug, ref);
        values.duration = m.duration ?? audioSeconds(ref);
        if (!values.duration) throw new Error('Could not read reference duration; set music.duration');
        values.audio_codes = m.audio_codes ?? false;
      }
      // Revoice mode: music.band is the band to sing over, either a file in input/ or a take's base name, whose
      // <base>_instruments_*.flac stem (e.g. from a backing take) is staged from the share.
      if (tpl.params.includes('band')) {
        if (!m.band) throw new Error(`${template} sings over a band: set music.band (a backing take's name, e.g. ${slug}_music_song_r14_v1_s123, or a file in input/)`);
        let band = path.join(scopeDir, 'input', String(m.band));
        if (!fs.existsSync(band)) {
          const meta = parseName(String(m.band));
          if (!meta) throw new Error(`music.band: no file input/${m.band} and not a take name`);
          // the share and the local takes first; then the project's approved copies (also _superseded), in case those were cleaned up
          const dirs = [path.join(paths.comfyOutRoot, meta.project, meta.kind), localTakesDir(meta.project, meta.kind), path.join(scopeDir, 'output', meta.kind), path.join(scopeDir, 'output', meta.kind, '_superseded')];
          for (const dir of dirs) {
            const stem = fs.existsSync(dir) && fs.readdirSync(dir).filter((f) => { const p = parseName(f); return p?.stem === 'instruments' && baseName(p) === baseName(meta); }).sort().pop();
            if (stem) { band = path.join(dir, stem); break; }
          }
          if (!fs.existsSync(band)) throw new Error(`music.band: ${m.band} has no instruments stem in ${dirs.join(', ')}`);
        }
        values.band = stageInput(slug, band);
      }
      sweep = { denoise: asArray(m.denoise) || [0.5, 0.6, 0.7] };
    }
    // Sampler settings: CLI (comma list) over project.yaml (scalar or list). A list sweeps across variants;
    // unset keeps the template's turbo defaults (8 steps, euler, simple, shift 3).
    // music.unet picks the XL diffusion model (e.g. acestep_v1.5_xl_sft_bf16.safetensors: better lyric following,
    // needs ~50 steps and cfg > 1); music.cfg sets the KSampler CFG (turbo: 1).
    // Backing mode (ace-step-backing): music.voice_gain / music.backing_gain are the mix levels in dB.
    const NUMERIC = new Set(['steps', 'shift', 'cfg', 'voice_gain', 'backing_gain']);
    for (const key of ['steps', 'sampler', 'scheduler', 'shift', 'cfg', 'unet', 'voice_gain', 'backing_gain']) {
      const raw = opts[key] !== undefined ? String(opts[key]).split(',') : asArray(m[key]);
      if (!raw) continue;
      const list = raw.map((x) => (NUMERIC.has(key) ? Number(x) : String(x).trim()));
      if (list.some((x) => x === '' || Number.isNaN(x))) throw new Error(`Bad --${key} value: ${raw.join(',')}`);
      if (list.length > 1) sweep[key] = list; else values[key] = list[0];
    }
    // A custom music workflow may not map every setting: drop (and report) what it has no slot for.
    const has = new Set(tpl.params);
    for (const k of ['seed', 'prefix', 'lyrics', 'tags']) if (!has.has(k)) throw new Error(`Template ${template} has no "${k}" slot (${onAudiocpp ? 'audiocpp.yaml' : 'templates.yaml'})`);
    const skipped = [...Object.keys(values), ...Object.keys(sweep)].filter((k) => values[k] !== undefined || sweep[k]).filter((k) => !has.has(k));
    for (const k of skipped) { delete values[k]; delete sweep[k]; }
    if (skipped.length) console.warn(`note: ${template} has no slot for ${skipped.join(', ')}; using the workflow's own values`);
    if (!has.has('vocals_prefix')) console.warn(`note: ${template} makes no vocal stem; lip sync will use the full mix (or music.vocals)`);
    const seedOpt = opts.seed ?? m.seed;
    const seed = seedOpt !== undefined ? Number(seedOpt) : undefined;
    if (seed !== undefined && !(Number.isSafeInteger(seed) && seed > 0)) throw new Error(`Bad --seed: ${seedOpt}`);
    if (onAudiocpp && seed > MAX_SEED) throw new Error(`Seed ${seed} is too large for audio.cpp (at most ${MAX_SEED}); ComfyUI seeds can't be reused there`);
    const longestSweep = Math.max(0, ...Object.values(sweep).map((a) => a.length));
    emit({
      scopeDir, project: slug, kind, item, template, backend: tpl.backend, sweep, values, seed,
      variants: Number(opts.variants || (longestSweep > 1 && !tpl.needsReference ? longestSweep : 0) || m.variants || DEFAULT_VARIANTS.music),
    });
    return;
  }

  if (kind === 'keyframe') {
    for (const s of scenesFor(project, opts.scene)) {
      const personas = s.personas || [];
      if (personas.length > 2) throw new Error(`Scene ${s.id}: max 2 personas per keyframe (qwen-image-dual)`);
      const refs = personas.map((p) => stageInput(GLOBALS, personaRef(p)));
      // keyframes.model: qwen (default; Qwen-Image 2.1 is research-licensed) | klein (FLUX.2 klein 4B, Apache 2.0)
      const kfModel = project.keyframes?.model || 'qwen';
      const KF = { qwen: ['z-image-turbo', 'qwen-image-single', 'qwen-image-dual'], klein: ['z-image-turbo', 'flux2-klein-single', 'flux2-klein-dual'] };
      if (!KF[kfModel]) throw new Error(`keyframes.model must be one of ${Object.keys(KF).join(', ')} (got "${kfModel}")`);
      const template = KF[kfModel][personas.length];
      const values = { prompt: s.image.prompt, width: fmt.image?.width, height: fmt.image?.height };
      if (refs[0]) values.image1 = refs[0];
      if (refs[1]) values.image2 = refs[1];
      if (kfModel === 'qwen' && personas.length) values.use_size = true; // otherwise qwen follows the reference image's aspect
      if (kfModel === 'qwen' && personas.length && s.image.negative) values.negative = s.image.negative;
      emit({ scopeDir, project: slug, kind, item: s.id, template, variants: Number(opts.variants || s.image.variants || DEFAULT_VARIANTS.keyframe), values });
    }
    return;
  }

  if (kind === 'video') {
    const isMusic = (project.type || 'music-video') === 'music-video';
    // Lip sync: LTX conditions on whatever audio it gets, so a dry lead-vocal stem (music.vocals, relative to
    // projects/<p>/input/, same length/timeline as the approved song) syncs the mouth far better than the full mix.
    // The clip's own soundtrack is then vocals-only, which is fine: the timeline lays the master song under the scenes.
    const approvedSong = isMusic ? requireApproved({ project: slug, kind: 'music', item: 'song' }) : null;
    // Priority: music.vocals (hand-made stem) > the approved take's own Mel-Band RoFormer stem > the full mix.
    let vocals = isMusic && project.music?.vocals ? path.join(scopeDir, 'input', project.music.vocals) : null;
    if (vocals && !fs.existsSync(vocals)) throw new Error(`music.vocals not found: ${vocals}`);
    if (isMusic && !vocals) vocals = approvedStem({ project: slug, kind: 'music', item: 'song' }, 'vocals');
    if (isMusic) console.log(`lip-sync audio: ${vocals ? path.relative(process.cwd(), vocals) : 'full mix (no vocal stem)'}`);
    const song = vocals || approvedSong;
    const songLen = song ? audioSeconds(song) : 0;
    for (const s of scenesFor(project, opts.scene)) {
      // video.lipsync: false → image-to-video without audio conditioning (scenery, non-singing characters,
      // busy-hands shots), rendered at the same size as a2v: stage 1 = format.video, final = x2.
      if (isMusic && s.video?.lipsync === false) {
        const image = stageInput(slug, requireApproved({ project: slug, kind: 'keyframe', item: s.id }));
        const w = fmt.video?.width; const h = fmt.video?.height;
        emit({
          scopeDir, project: slug, kind, item: s.id, template: 'ltx25-i2v',
          variants: Number(opts.variants || s.video.variants || DEFAULT_VARIANTS.video),
          // the i2v Duration is a PrimitiveInt (seconds) → round up; the timeline trims the tail at the next cut
          values: { prompt: s.video.prompt, image, duration: Math.ceil(s.duration), fps: fmt.video?.fps, ...(w && h ? { width: w * 2, height: h * 2 } : {}) },
        });
        continue;
      }
      // Audio shorter than the shot (e.g. a 1.6 s voice clip under a 3 s intro) → silence-padded WAV of exactly the shot.
      let audio = null; let audioStart = s.start;
      if (song) {
        // video.mute_from (seconds into the shot): silence the lip-sync audio after it (e.g. a held note keeps the mouth open).
        const muteFrom = s.video?.mute_from;
        if (muteFrom != null || (songLen && s.start + s.duration > songLen)) { audio = stageInput(slug, trimToWav(song, s.start, s.duration, 0, path.join(scopeDir, 'input', 'derived'), { muteFrom })); audioStart = 0; }
        else audio = stageInput(slug, song);
      }
      const image = stageInput(slug, requireApproved({ project: slug, kind: 'keyframe', item: s.id }));
      const values = isMusic
        ? {
            prompt: s.video.prompt, negative: s.video.negative || DEFAULT_NEGATIVE, image, audio,
            audio_start: audioStart, duration: s.duration, fps: fmt.video?.fps,
            width: fmt.video?.width, height: fmt.video?.height,
            sampler: project.video?.sampler || 'euler', // euler_ancestral's extra noise blurs mouth shapes/timing
          }
        : { prompt: s.video.prompt, image, duration: Math.ceil(s.duration), fps: fmt.video?.fps, // i2v Duration is an INT
            ...(fmt.video?.width && fmt.video?.height ? { width: fmt.video.width * 2, height: fmt.video.height * 2 } : {}) }; // final size = stage-1 x2
      emit({
        scopeDir, project: slug, kind, item: s.id, template: isMusic ? 'ltx25-a2v' : 'ltx25-i2v',
        variants: Number(opts.variants || s.video.variants || DEFAULT_VARIANTS.video), values,
      });
    }
    return;
  }

  throw new Error(`Unknown kind "${kind}" (music | persona | keyframe | video)`);
});
