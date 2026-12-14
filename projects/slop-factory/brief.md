# slop-factory

## Title
**Slop Factory**

## Topic / concept
An 18 s self-ironic rap jingle about the thing this toolkit is: a factory that turns prompts into AI video.
A three-person rap crew in a cramped bedroom studio types a prompt into a laptop and slams a big red
button. Glowing video frames pour out of the laptop full of the usual AI glitches (seven fingers, melting
faces), and the crew counts fingers, winces, and keeps hitting the button anyway. The hook is a chanted
"Slop factory, we don't stop / Ten more takes and it's still slop".

The joke points at us, not at anyone else: it's a toolkit laughing at its own output.

### Second purpose: dashboard smoke test
It's the first end-to-end run of the production dashboard, so the four scenes are planned to hit every
pipeline path once:

| path | where |
|------|-------|
| lyrics tab: edit + approve | step 1 (now) |
| music: 5 ACE-Step variants, approve one, vocal stem | step 2 |
| script tab: edit + approve scenes | step 3 |
| keyframe, 0 personas (z-image-turbo) | all four |
| video a2v (lip sync on the vocal stem) | sc01, sc03, sc04 |
| video i2v (`lipsync: false`) | sc02 |
| `mute_from` | sc04 |
| retake, bulk select, delete leftovers | review |
| lyrics overlay + `npm run timeline` → Resolve | cut |

## Audience & tone
People who make (or are tired of) AI video. Punchy, ironic, playful. Style: the dashboard's **Rap** preset
(boom-bap drums, 808 bass, dark piano loop, confident male rap vocal, chanted hook) at 90 BPM in C minor.

## Going public: rules for this project
- Personas are invented and generated; no real people, no photos of anyone.
- Keyframes: FLUX.2 klein (Apache 2.0), not Qwen-Image 2.1 (research licence).
- Music: ACE-Step 1.5. Video: LTX-2.5. Check both licences' current terms before release.
- No brands, logos or recognizable characters in the prompts (the "same cat" is a generic tabby).
- Publish the Resolve export, not raw ComfyUI clips (those carry the workflow metadata).
- Label it as AI-generated.

## Lyrics draft
(final lyrics live in project.yaml → music.lyrics)

    [Verse]
    Type a prompt and press the button,
    Out comes something out of nothing!
    Counting fingers, checking faces,
    Fingers crossed it's not just feces

    [Outro]
    Slop factory, we don't stop,
    Ten more takes and it's still slop!

## Crew (no global personas)
Three invented rappers, described word for word the same in every prompt (keyframes are z-image-turbo
from text only, so the repeated description is what keeps them recognisable from shot to shot):
- **MC** (lead, raps): late twenties, dark brown skin, short twists bleached blond at the tips, thin gold
  chain, oversized mustard-yellow hoodie, black headphones around the neck.
- **Hype man**: stocky, thirties, light-brown skin, full black beard, black beanie, red track jacket.
- **Producer**: mid-twenties woman, long black box braids in a high ponytail, round amber-tinted glasses,
  white oversized T-shirt.

Set: a cramped bedroom studio at night, foam panels, purple/teal LED strip, a logo-less grey laptop and a
big red arcade button wired to it ("press the button"). AI slop is shown as glowing video frames pouring
out of the laptop.

## Scene outline
Cut on the lines of the approved take **r05 v4** (18.0 s; Whisper on the vocal stem →
`edit/lyrics-whisper.json`; vocals 0.0–15.9 s, beat rides out to 18.0). Full prompts in project.yaml.

| id | start | dur | line(s) | lip sync | what happens |
|----|-------|-----|---------|----------|--------------|
| sc01 | 0.0 | 2.9 | Type a prompt and press the button | yes (MC) | MC types, slams the red button on the beat |
| sc02 | 2.9 | 3.0 | Out comes something out of nothing | **no** (i2v) | low angle from the laptop: glowing video frames burst out and swirl around the crew |
| sc03 | 5.9 | 5.3 | Counting fingers, checking faces / Fingers crossed it's not just feces | yes (MC) | MC counts his fingers against a seven-fingered, melting-face portrait on screen, crosses fingers, grimaces |
| sc04 | 11.2 | 6.8 | Slop factory, we don't stop / Ten more takes and it's still slop | yes (all chant) | crew bounces, the hype man hammers the button, slop piles up; freeze + shrug. `mute_from: 4.8` closes mouths after the chant |

Dashboard paths this covers: z-image-turbo keyframes (0 personas) · a2v lip sync on the vocal stem
(sc01, sc03, sc04) · i2v `lipsync: false` (sc02) · `mute_from` (sc04) · script approval · lyrics overlay ·
timeline. Not covered any more: the persona sub-step and klein keyframes (no personas).

## Decisions log
- 2026-12-03: project created. 15 s, no intro/outro (`edit.intro/outro: none`). Klein keyframes and
  invented personas because the project may go public.
- 2026-12-03: rap version. Approved take r05 v4 (18 s, Rap preset). Cut = the whole 18 s (`edit.end: 18`).
  No global personas: a three-person rap crew described in each prompt. 4 scenes on the lyric lines.
