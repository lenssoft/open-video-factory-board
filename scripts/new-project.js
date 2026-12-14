// npm run new-project -- <slug> [--type music-video|video|promo]
import fs from 'node:fs';
import path from 'node:path';
import { assertSlug, projectDir, parseArgs, run } from '../lib/config.js';

const projectYaml = (slug, type) => `# Machine-readable spec for "${slug}". Filled in during steps 1–4; read by npm run build.
title: ""
type: ${type}          # music-video → LTX-2.5 audio-to-video on the approved song | video → LTX-2.5 image-to-video
personas: []              # slugs from globals/personas used in this video

format:
  image: { width: 1280, height: 736 }       # keyframes (z-image / qwen)
  video: { width: 960, height: 544, fps: 24 } # LTX a2v stage-1 size (final output is x2)

# Step 2 – ACE-Step 1.5 (model: aio = turbo all-in-one checkpoint, preferred | xl = XL turbo)
music:
  model: aio
  variants: 5
  tags: ""                # genre, instruments, vocals, mood, BPM, key
  lyrics: |
    [Verse 1]
  bpm: 120
  keyscale: A minor
  language: en
  timesignature: 4
  duration: 120           # seconds

# Steps 3–4 – scenes cut against the approved song timeline
scenes: []
#  - id: sc01              # slug, no underscores
#    start: 0              # seconds into the approved song (a2v audio start)
#    duration: 8           # seconds
#    personas: [anna]      # 0 → z-image-turbo, 1 → qwen-image-single, 2 → qwen-image-dual
#    image:
#      prompt: ""
#    video:
#      prompt: ""
#      negative: ""
`;

// promo: shot and screen-recorded footage, assembled with AI help (no song timeline). Scenes play one after
// another; each cut (TikTok, ad, page…) lists its own scenes, so one shoot gives several lengths.
const promoYaml = (slug) => `# Machine-readable spec for "${slug}" (promo: filmed footage + screen recordings, AI-assisted assembly).
title: ""
type: promo
personas: []              # only for scenes with picture: generated

format:
  video: { width: 1080, height: 1920, fps: 30 }   # 9:16 vertical; shoot SDR (HDR video off) at 30 fps

# Each cut is its own timeline (edit/<slug>-<cut>.fcpxml); scenes list the cuts they appear in.
cuts:
  short: { label: "TikTok / Reels", target: 20 }   # target length in seconds
  ad:    { label: "Facebook ad", target: 60 }
  page:  { label: "Page / long", target: 90 }

# Steps: brief → script (shot list) → shoot → footage → voice → music bed → cut
scenes: []
#  - id: sc01               # slug, no underscores; scenes play in this order
#    title: "Hook"          # short name for the shot list
#    intent: ""             # why this shot exists (from the brief): what the viewer should feel or learn
#    picture: footage       # footage (filmed) | screen (screen recording) | generated (AI) | title (text card)
#    audio: live            # live (on-camera sound) | vo (voice recorded separately) | none
#    duration: 3            # planned seconds (the cut uses the approved take's in/out points)
#    say: ""                # words spoken on camera or in the voice-over (teleprompter text)
#    onscreen: ""           # text overlay
#    shot: { framing: "medium close-up", location: "", props: "", notes: "" }
#    transition: cut        # how this scene hands over to the next one (Resolve recipe id)
#    cuts: [short, ad, page]
`;

const promoBrief = (slug) => `# ${slug}

## Title

## Product / offer
What it is, who it's for, the one thing the viewer must remember, the call to action.

## Audience & platforms
Per cut: where it runs, length, sound on/off, hook in the first 2 s.

## Tone & look
Colours, fonts, on-screen text style, music bed style.

## Story
Hook → problem → product → proof → call to action.

## Shot plan
| id | picture | audio | what happens | transition out |
|----|---------|-------|--------------|----------------|

## Shoot notes
Locations, props, wardrobe, phone/app state to prepare, light.

## Decisions log
`;

const brief = (slug) => `# ${slug}

## Title

## Topic / concept

## Audience & tone

## Lyrics draft
(final lyrics live in project.yaml → music.lyrics)

## Scene outline
| id | start | dur | personas | what happens |
|----|-------|-----|----------|--------------|

## Decisions log
`;

run(() => {
  const { pos, opts } = parseArgs();
  const [slug] = pos;
  assertSlug(slug, 'project');
  const dir = projectDir(slug);
  if (fs.existsSync(dir)) throw new Error(`Project already exists: ${dir}`);
  for (const d of ['input', 'output', 'workflows']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const type = opts.type || 'music-video';
  if (!['music-video', 'video', 'promo'].includes(type)) throw new Error(`Unknown type ${type} (music-video | video | promo)`);
  fs.writeFileSync(path.join(dir, 'brief.md'), type === 'promo' ? promoBrief(slug) : brief(slug));
  fs.writeFileSync(path.join(dir, 'project.yaml'), type === 'promo' ? promoYaml(slug) : projectYaml(slug, type));
  console.log(`created ${path.relative(process.cwd(), dir)}`);
});
