// Music settings shared by `build music` and the dashboard: style presets, the music workflow choice
// (any `kind: music` entry of templates.yaml or audiocpp.yaml) and a surgical editor for project.yaml → music.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { assertSlug, paths, projectDir } from './config.js';
import { loadManifest } from './templates.js';
import { loadAudiocppManifest } from './audiocpp.js';

// Old `music.model` shorthand → template.
export const MUSIC_MODELS = { aio: 'ace-step-aio', xl: 'ace-step-music' };
export const COVER_TEMPLATE = 'ace-step-cover';

// What the ACE-Step 1.5 text encoder accepts (object_info of TextEncodeAceStepAudio1.5).
const NOTES = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
export const KEYSCALES = [...NOTES.map((n) => `${n} major`), ...NOTES.map((n) => `${n} minor`)];
export const TIMESIGNATURES = [2, 3, 4, 6];
export const LANGUAGES = ['ar', 'az', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'ht',
  'hu', 'id', 'is', 'it', 'ja', 'ko', 'la', 'lt', 'ms', 'ne', 'nl', 'no', 'pa', 'pl', 'pt', 'ro', 'ru', 'sa', 'sk', 'sr', 'sv', 'sw',
  'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'yue', 'zh', 'unknown'];

const normTags = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---- style presets ----
function readStyles(file, source) {
  if (!fs.existsSync(file)) return {};
  const doc = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  return Object.fromEntries(Object.entries(doc).map(([key, s]) => [key, {
    key,
    label: s.label || key,
    description: s.description || '',
    tags: normTags(s.tags),
    bpm: s.bpm ?? null,
    keyscale: s.keyscale ?? null,
    timesignature: s.timesignature ?? null,
    source,
  }]));
}
export function loadStyles() {
  return Object.values({
    ...readStyles(path.join(paths.templates, 'music-styles.yaml'), 'toolkit'),
    ...readStyles(path.join(paths.globals, 'music-styles.yaml'), 'personal'),
  });
}

// ---- music workflows ----
// `backend` says where a workflow runs: ComfyUI (templates.yaml) or an audio.cpp server (audiocpp.yaml).
export function musicTemplates() {
  const list = (manifest, backend) => Object.entries(manifest)
    .filter(([, t]) => t.kind === 'music')
    .map(([name, t]) => ({
      name,
      backend,
      label: t.label || name,
      description: t.description || '',
      needsReference: !!t.params?.reference,
      // audio.cpp takes are named by lib/audiocpp.js, so its entries have no prefix slots to map
      params: [...Object.keys(t.params || {}), ...(backend === 'audiocpp' ? ['prefix', ...(t.vocals ? ['vocals_prefix'] : [])] : [])],
    }));
  return [...list(loadManifest(), 'comfyui'), ...list(loadAudiocppManifest(), 'audiocpp')];
}

// Which template `build music` uses: CLI --template; music.reference without a music.template (→ cover, as
// before templates were selectable); CLI --model; music.template; music.model; else the all-in-one checkpoint.
export function resolveMusicTemplate(m = {}, opts = {}) {
  let name;
  let from;
  if (opts.template) { name = String(opts.template); from = '--template'; }
  else if (m.reference && !m.template) { name = COVER_TEMPLATE; from = 'music.reference'; }
  else if (opts.model) { name = MUSIC_MODELS[opts.model]; from = '--model'; if (!name) throw new Error(`--model must be one of ${Object.keys(MUSIC_MODELS).join(', ')}`); }
  else if (m.template) { name = String(m.template); from = 'music.template'; }
  else if (m.model) { name = MUSIC_MODELS[m.model]; from = 'music.model'; if (!name) throw new Error(`music.model must be one of ${Object.keys(MUSIC_MODELS).join(', ')} (got "${m.model}")`); }
  else { name = MUSIC_MODELS.aio; from = 'default'; }
  const tpl = musicTemplates().find((t) => t.name === name);
  if (!tpl) throw new Error(`${from}: "${name}" is not a music template (kind: music in templates.yaml or audiocpp.yaml). Known: ${musicTemplates().map((t) => t.name).join(', ')}`);
  return { ...tpl, from };
}

// ---- project.yaml → music ----
function specFile(slug) {
  assertSlug(slug, 'project');
  return path.join(projectDir(slug), 'project.yaml');
}

const EDITABLE = ['template', 'tags', 'bpm', 'keyscale', 'timesignature', 'language', 'duration', 'variants'];

export function getMusic(slug) {
  const m = YAML.parse(fs.readFileSync(specFile(slug), 'utf8'))?.music;
  if (!m) return null;
  let effective = null;
  let error = null;
  try { effective = resolveMusicTemplate(m); } catch (e) { error = e.message; }
  return {
    settings: {
      template: m.template ?? null,
      tags: normTags(m.tags),
      bpm: m.bpm ?? null,
      keyscale: m.keyscale ?? null,
      timesignature: m.timesignature ?? null,
      language: m.language ?? null,
      duration: m.duration ?? null,
      variants: m.variants ?? null,
    },
    model: m.model ?? null,
    reference: m.reference ?? null,
    source: m.source ?? null,
    // ElevenLabs clips (scripts/tts.js): the music itself (source: elevenlabs) or an extra item such as a CTA.
    elevenlabs: m.elevenlabs ? {
      item: m.elevenlabs.item || 'song',
      takes: (m.elevenlabs.takes || []).map((t) => t.name).filter(Boolean),
      variants: m.elevenlabs.variants ?? null,
    } : null,
    // Cloned voice clips (scripts/voice.js, audio.cpp).
    voice: m.voice ? {
      item: m.voice.item || 'voice',
      takes: (m.voice.takes || []).map((t) => t.name).filter(Boolean),
      variants: m.voice.variants ?? null,
    } : null,
    effectiveTemplate: effective?.name ?? null,
    backend: effective?.backend ?? null,
    templateFrom: effective?.from ?? null,
    error,
  };
}

function validate(patch, music) {
  const out = {};
  const bad = (k, why) => { throw Object.assign(new Error(`${k}: ${why}`), { status: 400 }); };
  for (const [k, v] of Object.entries(patch)) {
    if (!EDITABLE.includes(k)) bad(k, 'not editable here');
    if (k === 'template') {
      if (v === null || v === '') { out.template = null; continue; }
      const t = musicTemplates().find((x) => x.name === v);
      if (!t) bad(k, `unknown music template "${v}"`);
      if (t.needsReference && !music.reference) bad(k, `${v} is a cover workflow and needs music.reference (a recording in input/)`);
      out.template = v;
    } else if (k === 'tags') {
      const t = normTags(v);
      if (!t) bad(k, 'empty');
      if (t.length > 2000) bad(k, 'longer than 2000 characters');
      out.tags = t;
    } else if (k === 'bpm') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 30 || n > 300) bad(k, 'whole number 30–300');
      out.bpm = n;
    } else if (k === 'keyscale') {
      if (!KEYSCALES.includes(v)) bad(k, `one of ${KEYSCALES.join(', ')}`);
      out.keyscale = v;
    } else if (k === 'timesignature') {
      const n = Number(v);
      if (!TIMESIGNATURES.includes(n)) bad(k, `one of ${TIMESIGNATURES.join(', ')}`);
      out.timesignature = n;
    } else if (k === 'language') {
      if (!LANGUAGES.includes(v)) bad(k, 'not a language the ACE text encoder knows');
      out.language = v;
    } else if (k === 'duration') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 5 || n > 600) bad(k, '5–600 seconds');
      out.duration = n;
    } else if (k === 'variants') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 10) bad(k, 'whole number 1–10');
      out.variants = n;
    }
  }
  return out;
}

// One `  key: value` entry of the music block as lines (long strings fold like the hand-written tags).
function render(key, value) {
  const doc = new YAML.Document({ [key]: value });
  if (typeof value === 'string' && value.length > 80) doc.contents.items[0].value.type = 'BLOCK_FOLDED';
  return doc.toString({ lineWidth: 110, minContentWidth: 40 }).trimEnd().split('\n').map((l) => `  ${l}`);
}

// Saves the given music settings with line edits inside the `music:` block only, so the rest of project.yaml
// (comments, lyrics, approvals, scenes) stays byte-identical. A one-line value keeps its trailing comment.
// Setting `template` replaces a `model:` line (the old shorthand); template null removes it (back to model/default).
export function saveMusic(slug, patch) {
  const file = specFile(slug);
  const src = fs.readFileSync(file, 'utf8');
  const before = YAML.parse(src);
  if (!before?.music) throw new Error('project.yaml has no music section');
  const values = validate(patch || {}, before.music);
  const lines = src.split('\n');

  const block = () => {
    const start = lines.findIndex((l) => /^music:\s*(#.*)?$/.test(l));
    if (start < 0) throw new Error('project.yaml: no top-level `music:` line');
    let end = start + 1;
    while (end < lines.length && !/^\S/.test(lines[end])) end++;
    return [start, end];
  };
  const range = (key) => {
    const [start, end] = block();
    const i = lines.slice(start + 1, end).findIndex((l) => new RegExp(`^  ${key}:`).test(l));
    if (i < 0) return null;
    const from = start + 1 + i;
    let to = from + 1;
    while (to < end && (lines[to].trim() === '' || /^ {4}/.test(lines[to]))) to++;
    while (to > from + 1 && lines[to - 1].trim() === '') to--;
    return [from, to];
  };

  for (const [key, value] of Object.entries(values)) {
    const r = range(key);
    if (value === null) { if (r) lines.splice(r[0], r[1] - r[0]); continue; }
    let next = render(key, value);
    if (r) {
      const old = lines.slice(r[0], r[1]);
      const m = old.length === 1 && next.length === 1 ? old[0].match(new RegExp(`^(  ${key}:\\s*[^'"#]*?)(\\s+)(#.*)$`)) : null;
      if (m) next = [next[0].padEnd(m[1].length + m[2].length - 1) + ' ' + m[3]]; // keep the comment's column
      lines.splice(r[0], r[1] - r[0], ...next);
    } else if (key === 'template' && range('model')) {
      const m = range('model');
      lines.splice(m[0], m[1] - m[0], ...next);
    } else {
      const [start] = block();
      lines.splice(start + 1, 0, ...next);
    }
  }

  const out = lines.join('\n');
  // Round-trip check: only the edited music keys (and a replaced `model`) may differ.
  const after = YAML.parse(out);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k !== 'music' && !same(before[k], after[k])) throw new Error(`Internal error: ${k} changed; project.yaml left unchanged`);
  }
  for (const k of new Set([...Object.keys(before.music), ...Object.keys(after.music || {})])) {
    if (k in values) {
      const want = values[k] ?? undefined;
      const got = k === 'tags' ? normTags(after.music[k]) : after.music[k];
      if (!same(got, want)) throw new Error(`Internal error: music.${k} did not round-trip; project.yaml left unchanged`);
    } else if (!(k === 'model' && values.template) && !same(before.music[k], after.music[k])) {
      throw new Error(`Internal error: music.${k} changed; project.yaml left unchanged`);
    }
  }
  if (out !== src) fs.writeFileSync(file, out);
  return getMusic(slug);
}
