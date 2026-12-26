// Cloned voice clips on the audio.cpp server (MOSS-TTS), e.g. a voice-over or a CTA in your own voice.
//
//   npm run voice -- <project> [--variants N] [--take name]
//
// Reads project.yaml → music.voice:
//   voice: my-voice.wav        # 5-50 s recording of the voice, in projects/<p>/input/ or globals/voices/
//   language: ro
//   variants: 2                # seeds per take
//   item: voice                # optional; the default keeps these clips apart from the song
//   temperature: 1.7           # optional
//   gap: 0.3                   # optional; seconds of silence between the lines of a take
//   takes:
//     - name: cta
//       text: "..."
//     - name: dialogue         # several lines are spoken one by one and joined; each can have its own voice
//       lines:
//         - { text: "..." }
//         - { voice: other-voice.wav, text: "..." }
//
// The clips land in projects/<p>/takes/music/ and are reviewed in the Music tab like every other take.
// Only clone a voice with its owner's permission.
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { loadProject, projectDir, parseArgs, run } from '../lib/config.js';
import { nextRun } from '../lib/naming.js';
import { MAX_SEED, assertAudiocpp, buildRequest, fileRef, loadAudiocppManifest, runRecords, voiceFile, writeRecord } from '../lib/audiocpp.js';

const TEMPLATE = 'moss-tts-audiocpp';
const MAX_CHARS = 350; // max_tokens covers about 30 s of speech
// The model takes language names; project.yaml uses codes like everywhere else.
const languageName = (code) => new Intl.DisplayNames(['en'], { type: 'language' }).of(code);

run(async () => {
  const { pos, opts } = parseArgs();
  const [slug] = pos;
  const cfg = loadProject(slug).music?.voice;
  if (!cfg?.takes?.length) throw new Error('project.yaml has no music.voice.takes');
  const item = cfg.item || 'voice';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item)) throw new Error(`Bad music.voice.item: ${item} (lowercase, digits, hyphens)`);
  const variants = Number(opts.variants || cfg.variants || 2);
  if (!Number.isInteger(variants) || variants < 1 || variants > 20) throw new Error(`Bad number of variants: ${opts.variants || cfg.variants}`);
  const language = languageName(cfg.language || 'en');
  const tpl = loadAudiocppManifest()[TEMPLATE];

  const takes = cfg.takes.filter((t) => !opts.take || t.name === opts.take).map((t) => {
    const lines = (t.lines || [{ text: t.text }]).map((l) => ({ text: String(l.text ?? '').trim(), voice: l.voice || t.voice || cfg.voice }));
    for (const l of lines) {
      if (!l.text) throw new Error(`Take ${t.name}: a line has no text`);
      if (l.text.length > MAX_CHARS) throw new Error(`Take ${t.name}: a line has ${l.text.length} characters (at most ${MAX_CHARS}); split it into several \`lines\``);
      l.file = voiceFile(slug, l.voice);
    }
    return { name: t.name, lines };
  });
  if (!takes.length) throw new Error(`No take "${opts.take}" in music.voice.takes`);
  await assertAudiocpp([tpl.model]);

  const dir = path.join(projectDir(slug), 'workflows', 'music');
  fs.mkdirSync(dir, { recursive: true });
  const runNo = nextRun(dir, slug, 'music', item);
  const files = [];
  for (const take of takes) {
    for (let i = 0; i < variants; i++) {
      const seed = randomInt(1, MAX_SEED);
      const meta = { project: slug, kind: 'music', item, run: runNo, variant: files.length + 1, seed };
      files.push(writeRecord(dir, {
        meta,
        template: TEMPLATE,
        tpl,
        requests: take.lines.map((l) => buildRequest(tpl, { text: l.text, language, voice: fileRef(l.file), temperature: cfg.temperature, seed })),
        settings: { take: take.name, lines: take.lines.map(({ voice, text }) => ({ voice, text })), language, temperature: cfg.temperature, gap: cfg.gap },
      }));
      console.log(`${take.name} → v${meta.variant}`);
    }
  }
  // Recorded as sent either way: a failed clip is made again with a new run, not by the next `queue`.
  fs.appendFileSync(path.join(dir, 'queued.jsonl'), files.map((f) => JSON.stringify({ file: path.basename(f), prompt_id: null, backend: 'audiocpp', at: new Date().toISOString() })).join('\n') + '\n');
  await runRecords(files);
  console.log(`run r${String(runNo).padStart(2, '0')} done. Review in the Music tab.`);
});
