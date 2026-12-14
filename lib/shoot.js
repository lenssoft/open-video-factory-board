// Shoot planning for promo projects: the transition recipes (resolve/transitions.yaml) and the shot list built from
// the scene script, grouped by setup, with a done checklist kept in projects/<p>/shoot.json (shared by every device
// that opens the dashboard, e.g. the phone on set).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { ROOT, projectDir, assertSlug, readYaml } from './config.js';
import { scenesStatus } from './scenes.js';

const RECIPES = path.join(ROOT, 'resolve', 'transitions.yaml');

export function transitions() {
  if (!fs.existsSync(RECIPES)) return [];
  return (YAML.parse(fs.readFileSync(RECIPES, 'utf8'))?.transitions || []).map((t) => ({
    id: String(t.id), label: String(t.label || t.id), look: String(t.look || '').trim(), duration: Number(t.duration) || 0,
    out: (t.out || []).map(String), in: (t.in || []).map(String), build: (t.build || []).map(String),
  }));
}

// One item per thing to capture: a camera take, a screen recording, a voice-over. A pip scene (screen picture with
// live sound) needs both a screen recording and a camera take. Title cards and generated scenes are made later.
export function shootItems(spec) {
  const { scenes } = scenesStatus(spec);
  const promo = scenes.filter((s) => s.picture);
  const items = [];
  promo.forEach((s, i) => {
    const base = { scene: s.id, order: i, title: s.title || '', cuts: s.cuts || [], duration: s.duration };
    const camera = s.picture === 'footage' || (s.picture === 'screen' && s.audio === 'live');
    if (camera) items.push({ ...base, key: `${s.id}:camera`, what: 'camera', setup: s.shot?.location || 'Camera' });
    if (s.picture === 'screen') items.push({ ...base, key: `${s.id}:screen`, what: 'screen', setup: 'Screen recordings' });
    if (s.audio === 'vo') items.push({ ...base, key: `${s.id}:voice`, what: 'voice', setup: 'Voice-over' });
  });
  return items;
}

// The captured file of an item: input/footage|screen|voice/<scene>-….<ext> (the first by name). The rough cuts
// (lib/promo-timeline.js) match media the same way.
export const MEDIA_DIRS = { camera: 'footage', screen: 'screen', voice: 'voice' };
export function findMedia(dir, id) {
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && (n.startsWith(`${id}-`) || n.startsWith(`${id}.`)) && /\.(mov|mp4|m4v|m4a|wav|aac|mp3)$/i.test(n)).sort()[0];
  return f ? path.join(dir, f) : null;
}
function itemMedia(slug, items) {
  const out = {};
  for (const x of items) {
    const sub = MEDIA_DIRS[x.what];
    const file = findMedia(path.join(projectDir(slug), 'input', sub), x.scene);
    if (!file) continue;
    const st = fs.statSync(file);
    out[x.key] = {
      name: path.basename(file), size: st.size,
      url: `/media/projects/${[slug, 'input', sub, path.basename(file)].map(encodeURIComponent).join('/')}?v=${Math.round(st.mtimeMs)}`,
    };
  }
  return out;
}

const stateFile = (slug) => path.join(projectDir(slug), 'shoot.json');
function readState(slug) {
  try { return JSON.parse(fs.readFileSync(stateFile(slug), 'utf8')); } catch { return { done: {} }; }
}

export function shootProgress(slug, spec) {
  const items = shootItems(spec);
  const { done } = readState(slug);
  return { total: items.length, done: items.filter((x) => done[x.key]).length };
}

export function getShoot(slug) {
  assertSlug(slug, 'project');
  const dir = projectDir(slug);
  const spec = readYaml(path.join(dir, 'project.yaml')) || {};
  const st = scenesStatus(spec);
  const brief = path.join(dir, 'brief.md');
  return {
    slug,
    title: spec.title || slug,
    scenes: st.scenes,
    cuts: st.cuts,
    isApproved: st.isApproved,
    items: shootItems(spec),
    media: itemMedia(slug, shootItems(spec)),
    done: readState(slug).done || {},
    transitions: transitions(),
    brief: fs.existsSync(brief) ? fs.readFileSync(brief, 'utf8') : '',
  };
}

export function setShot(slug, key, done) {
  assertSlug(slug, 'project');
  const spec = readYaml(path.join(projectDir(slug), 'project.yaml')) || {};
  if (!shootItems(spec).some((x) => x.key === key)) throw new Error(`No shot ${key} in ${slug}`);
  const state = readState(slug);
  state.done ||= {};
  if (done) state.done[key] = new Date().toISOString(); else delete state.done[key];
  fs.writeFileSync(stateFile(slug), JSON.stringify(state, null, 2) + '\n');
  return state.done;
}
