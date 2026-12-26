// audio.cpp backend: music, vocal stems and cloned voice clips from an audio.cpp server instead of ComfyUI.
//
// `build music` (and scripts/voice.js) write one request record per take, <baseName>.audiocpp.json, next to the
// ComfyUI workflows; `queue` sends the records here. The audio comes back in the response and is saved on this machine
// (projects/<p>/takes/<kind>/) under the usual names: nothing is written on the server or the ComfyUI share, and
// review, approval and the later stages treat the takes like ComfyUI renders.
//
// The server has no authentication: keep it on localhost or behind a firewall (README, "audio.cpp server").
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { ROOT, config, paths, localTakesDir, projectDir, readYaml } from './config.js';
import { AUDIOCPP_EXT, baseName } from './naming.js';
import { joinWavs, toFlac, toWav } from './audio.js';

export const MAX_SEED = 2 ** 32 - 1;
const REQUEST_MS = 30 * 60_000; // the first request also loads the model
const MAX_VOICE_BYTES = 5 * 1024 * 1024; // the server's limit for an inline voice reference

export function loadAudiocppManifest() {
  return readYaml(path.join(paths.templates, 'audiocpp.yaml')) || {};
}

// ---- HTTP ----
// node:http rather than fetch, which gives up when the headers take longer than five minutes.
function call(pathname, { body, timeout = REQUEST_MS } = {}) {
  if (!config.audiocppUrl) throw new Error('No audio.cpp server configured: set AUDIOCPP_URL in .env and restart the dashboard');
  const url = new URL(config.audiocppUrl + pathname);
  const data = body && JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method: data ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      signal: AbortSignal.timeout(timeout),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* reported below */ }
        if (res.statusCode !== 200 || !json) reject(new Error(`audio.cpp ${pathname} → ${res.statusCode}: ${(json?.error?.message || text).slice(0, 500)}`));
        else resolve(json);
      });
    });
    req.on('error', (e) => reject(new Error(e.name === 'TimeoutError' || e.name === 'AbortError'
      ? `audio.cpp ${pathname}: no answer after ${Math.round(timeout / 1000)} s`
      : `audio.cpp server not reachable at ${config.audiocppUrl} (${e.code || e.message})`)));
    req.end(data);
  });
}

export const audiocppHealth = () => call('/health', { timeout: 3000 });

// Fails before anything is built or sent when the server is down or doesn't serve a model.
export async function assertAudiocpp(models = []) {
  const served = new Set((await call('/v1/models', { timeout: 10_000 })).data.map((m) => m.id));
  const missing = [...new Set(models)].filter((id) => id && !served.has(id));
  if (missing.length) throw new Error(`The audio.cpp server has no model ${missing.join(', ')} (it serves: ${[...served].join(', ') || 'none'}). Add it to the server's config.`);
}

// ---- records ----
// The request for one set of values. A recording is stored as { file } relative to the repo; send() inlines it.
export function buildRequest(tpl, values) {
  const request = structuredClone(tpl.request || {});
  for (const [param, value] of Object.entries(values)) {
    const map = tpl.params[param];
    if (value === undefined || value === null || !map) continue;
    const { field, invert } = typeof map === 'string' ? { field: map } : map;
    const keys = field.split('.');
    const last = keys.pop();
    const target = keys.reduce((o, k) => (o[k] ??= {}), request);
    target[last] = invert ? +(1 - value).toFixed(4) : value;
  }
  return request;
}

// `template` and what follows stay last: the template statistics only read the end of each file.
export function writeRecord(dir, { meta, template, tpl, requests, settings }) {
  const file = path.join(dir, `${baseName(meta)}${AUDIOCPP_EXT}`);
  fs.writeFileSync(file, JSON.stringify({
    source: 'audiocpp', model: tpl.model, vocals: tpl.vocals || null, requests, settings, template, builtAt: new Date().toISOString(), ...meta,
  }, null, 2));
  return file;
}

// A recording by file name: the project's input/ first, then globals/voices/.
export function voiceFile(slug, name) {
  if (typeof name !== 'string' || !name || path.basename(name) !== name) throw new Error(`Bad voice file name: ${name}`);
  const dirs = [path.join(projectDir(slug), 'input'), path.join(paths.globals, 'voices')];
  const dir = dirs.find((d) => fs.existsSync(path.join(d, name)));
  if (!dir) throw new Error(`Voice recording ${name} not found in ${dirs.map((d) => path.relative(ROOT, d)).join(' or ')}`);
  return path.join(dir, name);
}

export const fileRef = (file) => ({ file: path.relative(ROOT, file) });

// ---- running ----
const wavOf = (b64) => Buffer.from(b64, 'base64');

async function send(model, request, tmp) {
  const body = structuredClone(request);
  if (body.audio?.file) {
    body.audio_base64 = toWav(path.join(ROOT, body.audio.file), path.join(tmp, 'source.wav')).toString('base64');
    delete body.audio;
  }
  if (body.voice_ref?.file) {
    const wav = toWav(path.join(ROOT, body.voice_ref.file), path.join(tmp, 'voice.wav'), { channels: 1 });
    if (wav.length > MAX_VOICE_BYTES) throw new Error(`${path.basename(body.voice_ref.file)} is too long for a voice reference: use at most 50 seconds`);
    body.voice_ref = { type: 'base64', data: wav.toString('base64') };
  }
  return call('/v1/tasks/run', { body: { model, request: body } });
}

// Written under a temporary name first, so the dashboard never lists half a file.
function publish(wav, out, tmp) {
  const flac = toFlac(wav, path.join(tmp, 'out'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(flac, `${out}.part`);
  fs.renameSync(`${out}.part`, out);
}

async function splitVocals(model, wav, tmp) {
  const mix = path.join(tmp, 'mix.wav');
  fs.writeFileSync(mix, wav);
  const input = toWav(mix, path.join(tmp, 'mix44.wav'), { rate: 44100 });
  const res = await call('/v1/tasks/run', { body: { model, request: { audio_base64: input.toString('base64') } } });
  const stem = (res.named_audio_outputs || []).find((o) => /vocal/i.test(o.id || o.name || ''));
  if (!stem) throw new Error(`${model} returned no vocal stem`);
  return wavOf(stem.audio);
}

// Runs the records one after another. All takes come first and the stems after them, so the server swaps models once.
// One failed take doesn't stop the rest. onDone(file) is called for each finished record.
export async function runRecords(files, { onDone = () => {}, log = console.log } = {}) {
  if (!files.length) return;
  const recs = files.map((file) => ({ file, name: path.basename(file), rec: JSON.parse(fs.readFileSync(file, 'utf8')) }));
  await assertAudiocpp(recs.flatMap(({ rec }) => [rec.model, rec.vocals]));
  const failed = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'videostudio-audiocpp-'));
  const takePath = (rec, stem = '') => path.join(localTakesDir(rec.project, rec.kind), `${baseName(rec)}${stem}_00001_.flac`);
  try {
    const made = [];
    for (const { file, name, rec } of recs) {
      try {
        const t0 = Date.now();
        const parts = [];
        for (const request of rec.requests) parts.push(wavOf((await send(rec.model, request, tmp)).audio));
        const wav = joinWavs(parts, rec.settings?.gap ?? 0.3);
        publish(wav, takePath(rec), tmp);
        log(`made ${path.basename(takePath(rec))} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
        onDone(file);
        if (rec.vocals) {
          const keep = path.join(tmp, `${baseName(rec)}.wav`);
          fs.writeFileSync(keep, wav);
          made.push({ name, rec, keep });
        }
      } catch (e) { failed.push(`${name}: ${e.message}`); }
    }
    for (const { name, rec, keep } of made) {
      try {
        publish(await splitVocals(rec.vocals, fs.readFileSync(keep), tmp), takePath(rec, '_vocals'), tmp);
        log(`made ${path.basename(takePath(rec, '_vocals'))}`);
      } catch (e) { failed.push(`${name} (vocal stem): ${e.message}`); }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (failed.length) throw new Error(`${failed.length} audio.cpp request(s) failed:\n${failed.join('\n')}`);
}
