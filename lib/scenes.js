// Scene script lives in project.yaml → scenes (the last top-level key). Approval stores a hash in the
// top-level `scenes_approved: {at, hash}` line so keyframe/video builds can refuse unapproved or edited scripts.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { projectDir, assertSlug } from './config.js';

const FIELDS = ['id', 'line', 'start', 'duration', 'personas', 'image', 'video'];

// Promo scenes (project type `promo`, recognised by their `picture` field) are shot or recorded, not generated:
// they play one after another in each cut instead of sitting at a song time. Picture and sound are separate
// choices, so a screen recording can carry a voice recorded on its own.
export const PICTURES = ['footage', 'screen', 'generated', 'title'];
export const AUDIOS = ['live', 'vo', 'none'];
const PROMO_FIELDS = ['id', 'title', 'intent', 'picture', 'audio', 'duration', 'say', 'onscreen', 'shot', 'transition', 'cuts', 'personas', 'image', 'video'];
const SHOT_KEYS = ['framing', 'location', 'props', 'notes'];
const str = (v) => String(v ?? '').trim();

function normPromoScene(s) {
  const out = { id: str(s.id) };
  for (const k of ['title', 'intent']) if (str(s[k])) out[k] = str(s[k]);
  out.picture = str(s.picture) || 'footage';
  out.audio = str(s.audio) || 'live';
  out.duration = Number(s.duration) || 0;
  for (const k of ['say', 'onscreen']) if (str(s[k])) out[k] = str(s[k]);
  const shot = Object.fromEntries(SHOT_KEYS.filter((k) => str(s.shot?.[k])).map((k) => [k, str(s.shot[k])]));
  if (Object.keys(shot).length) out.shot = shot;
  if (str(s.transition)) out.transition = str(s.transition);
  out.cuts = (s.cuts || []).map(str).filter(Boolean);
  if (out.picture === 'generated') { // the AI path keeps its usual keyframe/video fields
    out.personas = (s.personas || []).map(String).filter(Boolean);
    out.image = { prompt: str(s.image?.prompt), ...(s.image?.negative ? { negative: str(s.image.negative) } : {}) };
    out.video = { prompt: str(s.video?.prompt), ...(s.video?.negative ? { negative: str(s.video.negative) } : {}) };
  }
  for (const k of Object.keys(s)) if (!PROMO_FIELDS.includes(k) && !(k in out)) out[k] = s[k]; // keep unknown fields
  return out;
}
export const isPromoScene = (s) => s && typeof s === 'object' && 'picture' in s;

function normScene(s) {
  if (isPromoScene(s)) return normPromoScene(s);
  const out = {};
  out.id = String(s.id || '').trim();
  if (s.line) out.line = String(s.line).trim();
  out.start = Number(s.start) || 0;
  out.duration = Number(s.duration) || 0;
  out.personas = (s.personas || []).map(String).filter(Boolean);
  out.image = { prompt: String(s.image?.prompt || '').trim(), ...(s.image?.negative ? { negative: String(s.image.negative).trim() } : {}), ...(s.image?.variants ? { variants: Number(s.image.variants) } : {}) };
  out.video = { prompt: String(s.video?.prompt || '').trim(), ...(s.video?.negative ? { negative: String(s.video.negative).trim() } : {}), ...(s.video?.variants ? { variants: Number(s.video.variants) } : {}), ...(s.video?.mute_from != null ? { mute_from: Number(s.video.mute_from) } : {}), ...(s.video?.lipsync === false ? { lipsync: false } : {}) };
  for (const k of Object.keys(s)) if (!FIELDS.includes(k)) out[k] = s[k]; // keep unknown fields
  return out;
}
const normAll = (scenes) => (scenes || []).map(normScene);
export const scenesHash = (scenes) => createHash('sha256').update(JSON.stringify(normAll(scenes))).digest('hex').slice(0, 12);

function specFile(slug) {
  assertSlug(slug, 'project');
  return path.join(projectDir(slug), 'project.yaml');
}

export function scenesStatus(project) {
  const scenes = normAll(project?.scenes);
  const approved = project?.scenes_approved || null;
  const hash = scenesHash(scenes);
  return {
    scenes, hash, approved, isApproved: !!approved && approved.hash === hash && scenes.length > 0, personas: project?.personas || [],
    type: project?.type || 'music-video', cuts: cutsOf(project),
  };
}

// Promo cuts (project.yaml → cuts: { <id>: { label, target } }): each scene lists the cuts it appears in.
export function cutsOf(project) {
  return Object.entries(project?.cuts || {}).map(([id, c]) => ({ id, label: String(c?.label || id), target: Number(c?.target) || null }));
}

export function getScenes(slug) {
  return scenesStatus(YAML.parse(fs.readFileSync(specFile(slug), 'utf8')));
}

function validate(scenes, personas, cuts = []) {
  const ids = new Set();
  for (const s of scenes) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.id)) throw new Error(`Scene id "${s.id}": lowercase letters, digits, dashes only`);
    if (ids.has(s.id)) throw new Error(`Duplicate scene id ${s.id}`);
    ids.add(s.id);
    if (!(s.duration > 0)) throw new Error(`Scene ${s.id}: duration must be > 0`);
    if (isPromoScene(s)) {
      if (!PICTURES.includes(s.picture)) throw new Error(`Scene ${s.id}: picture must be one of ${PICTURES.join(', ')}`);
      if (!AUDIOS.includes(s.audio)) throw new Error(`Scene ${s.id}: audio must be one of ${AUDIOS.join(', ')}`);
      for (const c of s.cuts) if (!cuts.some((x) => x.id === c)) throw new Error(`Scene ${s.id}: cut "${c}" is not defined in project.yaml → cuts`);
      if (s.picture !== 'generated') continue;
    }
    if (s.reuse) continue; // checked below, once every id is known
    if (s.personas.length > 2) throw new Error(`Scene ${s.id}: max 2 personas (qwen-image-dual)`);
    for (const p of s.personas) if (!personas.includes(p)) throw new Error(`Scene ${s.id}: persona "${p}" not in project personas (${personas.join(', ')})`);
    if (!s.image.prompt) throw new Error(`Scene ${s.id}: image prompt is empty`);
    if (!s.video.prompt) throw new Error(`Scene ${s.id}: video prompt is empty`);
  }
  // `reuse: <id>`: this scene shows another scene's approved keyframe and clip at its own place in the song.
  for (const s of scenes.filter((x) => x.reuse)) {
    const src = scenes.find((x) => x.id === s.reuse);
    if (!src) throw new Error(`Scene ${s.id}: reuse "${s.reuse}" is not a scene id`);
    if (src.reuse) throw new Error(`Scene ${s.id}: ${s.reuse} is itself reused; point at ${src.reuse} instead`);
  }
}

// Rewrites only the `scenes:` section (and the `scenes_approved:` line); everything above stays byte-identical.
export function saveScenes(slug, scenes, { approve = false } = {}) {
  const file = specFile(slug);
  const src = fs.readFileSync(file, 'utf8');
  const project = YAML.parse(src);
  const list = normAll(scenes);
  validate(list, project.personas || [], cutsOf(project));

  const lines = src.split('\n').filter((l) => !/^scenes_approved:/.test(l));
  let start = lines.findIndex((l) => /^scenes:/.test(l));
  if (start < 0) { lines.push(''); start = lines.length; }
  let end = start + 1;
  while (end < lines.length && !/^[A-Za-z_]/.test(lines[end])) end++;

  const body = YAML.stringify({ scenes: list }, { lineWidth: 110, minContentWidth: 40 }).trimEnd().split('\n');
  const stamp = approve ? { at: new Date().toISOString(), hash: scenesHash(list) } : null;
  const keep = !approve && project.scenes_approved?.hash === scenesHash(list) ? project.scenes_approved : null; // unchanged → stays approved
  const st = stamp || keep;
  const head = st ? [`scenes_approved: { at: "${st.at instanceof Date ? st.at.toISOString() : st.at}", hash: "${st.hash}" }`] : [];
  const out = [...lines.slice(0, start), ...head, ...body, ...lines.slice(end)].join('\n').replace(/\n*$/, '\n');

  const check = YAML.parse(out);
  if (scenesHash(check.scenes) !== scenesHash(list)) throw new Error('Internal error: scenes did not round-trip; project.yaml left unchanged');
  fs.writeFileSync(file, out);
  if (stamp) {
    fs.appendFileSync(path.join(projectDir(slug), 'approvals.log'),
      JSON.stringify({ at: stamp.at, kind: 'scenes', project: slug, hash: stamp.hash, count: list.length }) + '\n');
  }
  return getScenes(slug);
}
