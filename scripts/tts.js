// Voice/music clips via the ElevenLabs API instead of ComfyUI (e.g. an intro call or a voice-over CTA).
//
//   npm run tts -- <project> [--variants N] [--take name]
//
// Reads project.yaml → music.elevenlabs:
//   model: eleven_v3
//   language: en
//   variants: 2                # seeds per take
//   item: song                 # optional; e.g. `cta` for an extra clip next to an ACE song (keeps the song's approval)
//   takes:
//     - name: duo
//       lines:                 # 1 line → text-to-speech, 2+ lines → text-to-dialogue
//         - { voice: Jessica, text: "[excited] Welcome to ..." }
//         - { voice: Callum,  text: "[shouting] Let's go!" }
//
// Writes <ComfyUI output>/vs/<project>/music/<baseName>_00001.mp3 (same naming as ComfyUI runs, so the
// preview/approve/build flow works unchanged) and a request record <baseName>.elevenlabs.json in
// workflows/music/. ELEVENLABS_API_KEY comes from .env (never logged).
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { loadProject, projectDir, paths, assertShare, parseArgs, run } from '../lib/config.js';
import { baseName, nextRun } from '../lib/naming.js';
import { loadEnv } from '../lib/env.js';

const API = 'https://api.elevenlabs.io';

async function api(pathname, { method = 'GET', body, query = {} } = {}) {
  const url = new URL(pathname, API);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`ElevenLabs ${method} ${url.pathname} → ${res.status}: ${text.slice(0, 500)}`);
  }
  return res;
}

async function voiceMap() {
  const d = await (await api('/v2/voices', { query: { page_size: 100 } })).json();
  return d.voices;
}

// `ref` is a library voice name (first word) or any voice_id — shared-library voices work by id
// without adding them to the library (find them via /v1/shared-voices?language=en).
function resolveVoice(voices, ref) {
  const v = voices.find((x) => x.voice_id === ref)
    || voices.find((x) => x.name.toLowerCase().split(/[\s-]/)[0] === String(ref).toLowerCase());
  if (v) return v.voice_id;
  if (/^[A-Za-z0-9]{20}$/.test(ref)) return ref;
  throw new Error(`Unknown ElevenLabs voice "${ref}". Library: ${voices.map((x) => x.name.split(' ')[0]).join(', ')} (or use a voice_id)`);
}

run(async () => {
  loadEnv();
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('ELEVENLABS_API_KEY missing from .env');
  const { pos, opts } = parseArgs();
  const [slug] = pos;
  const project = loadProject(slug);
  const el = project.music?.elevenlabs;
  if (!el?.takes?.length) throw new Error('project.yaml has no music.elevenlabs.takes');
  assertShare();

  const kind = 'music'; const item = el.item || 'song';
  const wfDir = path.join(projectDir(slug), 'workflows', kind);
  const outDir = path.join(paths.comfyOutRoot, slug, kind);
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const voices = await voiceMap();
  const runNo = nextRun(wfDir, slug, kind, item);
  const perTake = Number(opts.variants || el.variants || 2);
  const model = el.model || 'eleven_v3';
  const format = el.output_format || 'mp3_44100_128';
  let variant = 0;

  for (const take of el.takes.filter((t) => !opts.take || t.name === opts.take)) {
    const lines = take.lines.map((l) => ({ text: l.text, voice_id: resolveVoice(voices, l.voice), voice: l.voice }));
    for (let i = 0; i < perTake; i++) {
      variant++;
      const seed = randomInt(1, 2 ** 32 - 1);
      const meta = { project: slug, kind, item, run: runNo, variant, seed };
      const name = baseName(meta);
      let body; let endpoint;
      if (lines.length === 1) {
        endpoint = `/v1/text-to-speech/${lines[0].voice_id}`;
        body = { text: lines[0].text, model_id: model, seed, ...(el.language ? { language_code: el.language } : {}), ...(take.voice_settings ? { voice_settings: take.voice_settings } : {}) };
      } else {
        endpoint = '/v1/text-to-dialogue';
        body = { inputs: lines.map(({ text, voice_id }) => ({ text, voice_id })), model_id: model, seed, ...(el.language ? { language_code: el.language } : {}) };
      }
      const res = await api(endpoint, { method: 'POST', body, query: { output_format: format } });
      const out = path.join(outDir, `${name}_00001.mp3`);
      fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      fs.writeFileSync(path.join(wfDir, `${name}.elevenlabs.json`), JSON.stringify({
        source: 'elevenlabs', endpoint, take: take.name, lines: lines.map(({ voice, voice_id, text }) => ({ voice, voice_id, text })),
        model, language: el.language, seed, output_format: format, builtAt: new Date().toISOString(), ...meta,
      }, null, 2));
      console.log(`${take.name.padEnd(14)} v${variant} → ${path.relative(paths.comfyOutput, out)}`);
    }
  }
  console.log(`run r${String(runNo).padStart(2, '0')} done. Review in the preview UI.`);
});
