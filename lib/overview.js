// Read-only summaries for the dashboard: project pipeline state, personas, intro/outro clips, the approvals
// activity feed and the workflow-template library. Nothing here writes to disk.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { GLOBALS, ROOT, paths, projectDir, personaDir, readYaml, SLUG_RE } from './config.js';
import { KINDS, isAudiocppRecord, isComfyWorkflow, parseName } from './naming.js';
import { listGenerated, mediaType, approvedFiles } from './assets.js';
import { lyricsStatus } from './lyrics.js';
import { scenesStatus } from './scenes.js';
import { findNode } from './templates.js';
import { loadAudiocppManifest } from './audiocpp.js';
import { shootProgress } from './shoot.js';

const shareMounted = () => fs.existsSync(paths.comfyOutput);
const exists = (p) => fs.existsSync(p);

export function projectSlugs() {
  if (!exists(paths.projects)) return [];
  return fs.readdirSync(paths.projects)
    .filter((d) => SLUG_RE.test(d) && exists(path.join(paths.projects, d, 'project.yaml')))
    .sort();
}

// Distinct items with an approved local copy in projects/<p>/output/<kind>/.
function approvedItems(slug, kind) {
  const dir = path.join(projectDir(slug), 'output', kind);
  if (!exists(dir)) return [];
  const items = new Set();
  for (const f of fs.readdirSync(dir)) {
    const m = parseName(f);
    if (m && !m.stem && m.kind === kind && mediaType(f)) items.add(m.item);
  }
  return [...items];
}

// Per-kind take counts from the share. A "leftover" is an unapproved take of an item that already has an
// approved take; "pending" ones belong to items still waiting for a decision.
export function takeStats(assets) {
  const out = {};
  const approvedByKind = {};
  for (const a of assets) if (a.approved) (approvedByKind[a.kind] ||= new Set()).add(a.item);
  for (const a of assets) {
    const k = (out[a.kind] ||= { total: 0, approved: 0, leftovers: 0, leftoverBytes: 0, pending: 0, pendingBytes: 0 });
    k.total++;
    if (a.approved) k.approved++;
    else if (approvedByKind[a.kind]?.has(a.item)) { k.leftovers++; k.leftoverBytes += a.size || 0; }
    else { k.pending++; k.pendingBytes += a.size || 0; }
  }
  return out;
}

export function projectSummary(slug) {
  const spec = readYaml(path.join(projectDir(slug), 'project.yaml')) || {};
  const lyrics = lyricsStatus(spec.music);
  const script = scenesStatus(spec);
  let takes = null;
  try {
    const list = listGenerated(slug);
    if (list.length || shareMounted()) takes = takeStats(list);
  } catch { takes = null; }
  const editDir = path.join(projectDir(slug), 'edit');
  // Promo projects write one FCPXML per cut (<slug>-<cut>.fcpxml): the newest counts.
  const fcpxml = spec.type === 'promo' && exists(editDir)
    ? fs.readdirSync(editDir).filter((f) => f.startsWith(`${slug}-`) && f.endsWith('.fcpxml')).map((f) => path.join(editDir, f))
      .sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0] || path.join(editDir, `${slug}.fcpxml`)
    : path.join(editDir, `${slug}.fcpxml`);
  return {
    slug,
    title: spec.title || slug,
    type: spec.type || 'music-video',
    archived: !!spec.archived,
    personas: spec.personas || [],
    publishTo: spec.publish_to || null,
    lyrics: lyrics && { isApproved: lyrics.isApproved, approvedAt: lyrics.approved?.at || null, changed: !!lyrics.approved && !lyrics.isApproved },
    script: { count: script.scenes.length, generated: script.scenes.filter((x) => !x.reuse).length, isApproved: script.isApproved, approvedAt: script.approved?.at || null, changed: !!script.approved && !script.isApproved },
    approved: Object.fromEntries(['music', 'keyframe', 'video'].map((k) => [k, approvedItems(slug, k)])),
    takes,
    edit: { fcpxml: exists(fcpxml) ? fs.statSync(fcpxml).mtimeMs : null },
    ...(spec.type === 'promo' ? {
      cuts: script.cuts.map((c) => ({ ...c, scenes: script.scenes.filter((s) => s.cuts?.includes(c.id)).length })),
      shoot: shootProgress(slug, spec),
    } : {}),
  };
}

export function projectsOverview() {
  return projectSlugs().map((slug) => {
    try { return projectSummary(slug); }
    catch (e) { return { slug, title: slug, error: e.message }; }
  });
}

// Files in projects/<p>/edit/ (timeline, lyrics overlay, draft copies) plus the timeline.md text.
export function editFolder(slug) {
  const dir = path.join(projectDir(slug), 'edit');
  if (!exists(dir)) return { files: [], timeline: null };
  const files = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.'))
    .map((e) => {
      const p = path.join(dir, e.name);
      const st = fs.statSync(p);
      return { name: e.name, dir: e.isDirectory(), size: e.isDirectory() ? null : st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  const md = path.join(dir, 'timeline.md');
  return { files, timeline: exists(md) ? fs.readFileSync(md, 'utf8') : null };
}

export function personasOverview() {
  if (!exists(paths.personas)) return [];
  const usedBy = {};
  for (const slug of projectSlugs()) {
    try { for (const p of readYaml(path.join(projectDir(slug), 'project.yaml'))?.personas || []) (usedBy[p] ||= []).push(slug); }
    catch { /* unreadable spec: skip */ }
  }
  let generated = null;
  if (shareMounted()) { try { generated = listGenerated(GLOBALS); } catch { generated = null; } }
  return fs.readdirSync(paths.personas)
    .filter((d) => SLUG_RE.test(d) && exists(path.join(personaDir(d), 'persona.yaml')))
    .sort()
    .map((slug) => {
      const spec = readYaml(path.join(personaDir(slug), 'persona.yaml')) || {};
      const files = approvedFiles({ project: GLOBALS, kind: 'persona', item: slug })
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      const portrait = files[0] ? path.basename(files[0]) : null;
      const meta = portrait ? parseName(portrait) : null;
      const takes = generated ? generated.filter((a) => a.item === slug) : null;
      return {
        slug,
        name: spec.name || slug,
        description: spec.description || '',
        canGenerate: !!String(spec.image?.prompt || '').trim(),
        portrait,
        portraitUrl: portrait ? `/media/globals/personas/${slug}/${encodeURIComponent(portrait)}` : null,
        source: !meta ? null : meta.run === 0 ? 'imported' : 'generated',
        label: meta ? `r${String(meta.run).padStart(2, '0')} v${meta.variant}` : null,
        usedBy: usedBy[slug] || [],
        takes: takes && { total: takes.length, unapproved: takes.filter((a) => !a.approved).length },
      };
    });
}

export function clipsOverview() {
  const pins = { intros: {}, outros: {} };
  for (const slug of projectSlugs()) {
    try {
      const ed = readYaml(path.join(projectDir(slug), 'project.yaml'))?.edit || {};
      if (ed.intro) (pins.intros[ed.intro] ||= []).push(slug);
      if (ed.outro) (pins.outros[ed.outro] ||= []).push(slug);
    } catch { /* skip */ }
  }
  const list = (sub) => {
    const dir = path.join(paths.globals, sub);
    if (!exists(dir)) return [];
    const files = fs.readdirSync(dir)
      .filter((f) => mediaType(f) === 'video')
      .map((f) => ({ name: f, url: `/media/globals/${sub}/${encodeURIComponent(f)}`, mtime: fs.statSync(path.join(dir, f)).mtimeMs, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.mtime - a.mtime);
    return files.map((f, i) => ({ ...f, isDefault: i === 0, pinnedBy: pins[sub][f.name] || [] }));
  };
  return { intros: list('intros'), outros: list('outros'), optedOut: { intros: pins.intros.none || [], outros: pins.outros.none || [] } };
}

// Newest-first merge of every approvals.log (projects + personas).
export function activity(limit = 50) {
  const logs = [
    ...projectSlugs().map((s) => ({ scope: s, file: path.join(projectDir(s), 'approvals.log') })),
    ...(exists(paths.personas) ? fs.readdirSync(paths.personas).map((p) => ({ scope: GLOBALS, file: path.join(personaDir(p), 'approvals.log') })) : []),
  ];
  const out = [];
  for (const { scope, file } of logs) {
    if (!exists(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        out.push({ at: e.at, project: e.project || scope, kind: e.kind, item: e.item || null, file: e.file || null, action: e.action || 'approve', count: e.count, run: e.run, variant: e.variant });
      } catch { /* malformed line */ }
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

// ---- Workflow templates ----

const short = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
};

// Template name recorded at the end of a built workflow (extra.videostudio), read from the file's tail only.
function templateOfWorkflow(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2048);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const m = /"template"\s*:\s*"([a-z0-9-]+)"/.exec(buf.toString('utf8'));
    return m ? m[1] : null;
  } finally { fs.closeSync(fd); }
}

function templateUsage() {
  const usage = {}; // template -> project -> { count, last }
  const scopes = [
    ...projectSlugs().map((s) => ({ scope: s, dir: path.join(projectDir(s), 'workflows') })),
    ...(exists(paths.personas) ? fs.readdirSync(paths.personas).map((p) => ({ scope: GLOBALS, dir: path.join(personaDir(p), 'workflows') })) : []),
  ];
  for (const { scope, dir } of scopes) {
    if (!exists(dir)) continue;
    for (const kind of fs.readdirSync(dir)) {
      if (!KINDS.includes(kind)) continue;
      const kdir = path.join(dir, kind);
      for (const f of fs.readdirSync(kdir)) {
        if (!isComfyWorkflow(f) && !isAudiocppRecord(f)) continue;
        const p = path.join(kdir, f);
        const t = templateOfWorkflow(p);
        if (!t) continue;
        const u = ((usage[t] ||= {})[scope] ||= { count: 0, last: 0 });
        u.count++;
        u.last = Math.max(u.last, fs.statSync(p).mtimeMs);
      }
    }
  }
  return usage;
}

export function templatesOverview() {
  const file = path.join(paths.templates, 'templates.yaml');
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
  const usage = templateUsage();
  const out = [];
  for (const pair of doc.contents.items) {
    const name = String(pair.key.value);
    const tpl = pair.value.toJSON();
    const paramsNode = pair.value.get('params', true);
    const comments = {};
    for (const p of paramsNode?.items || []) comments[String(p.key.value)] = (p.value?.comment || '').trim() || null;
    const wfPath = path.join(paths.templates, tpl.file);
    let wf = null;
    let error = null;
    try { wf = JSON.parse(fs.readFileSync(wfPath, 'utf8')); } catch (e) { error = e.message; }
    const subgraphNames = Object.fromEntries((wf?.definitions?.subgraphs || []).map((sg) => [sg.id, sg.name]));
    const params = Object.entries(tpl.params || {}).map(([param, slots]) => {
      const resolved = slots.map(([id, idx]) => {
        const node = wf && findNode(wf, id);
        const v = node?.widgets_values?.[idx];
        const title = node ? node.title || (subgraphNames[node.type] ? `${subgraphNames[node.type]} (subgraph)` : node.type) : null;
        return { node: id, widget: idx, title, ok: v !== undefined, value: v === undefined ? null : short(v) };
      });
      return { name: param, comment: comments[param], slots: resolved, ok: resolved.every((s) => s.ok) };
    });
    const st = exists(wfPath) ? fs.statSync(wfPath) : null;
    out.push({
      name,
      backend: 'comfyui',
      file: tpl.file,
      kind: tpl.kind,
      // Comment block right above the template's key (the file header shares the first one, after a blank line).
      intro: (pair.key.commentBefore || '').split(/\n\s*\n/).pop().split('\n').map((l) => l.trim()).filter(Boolean).join(' ') || null,
      size: st?.size ?? null,
      mtime: st?.mtimeMs ?? null,
      nodes: wf ? wf.nodes.length + (wf.definitions?.subgraphs || []).reduce((n, sg) => n + sg.nodes.length, 0) : null,
      subgraphs: wf ? (wf.definitions?.subgraphs || []).length : null,
      error,
      ok: !error && params.every((p) => p.ok),
      params,
      usedBy: Object.entries(usage[name] || {}).map(([project, u]) => ({ project, ...u })).sort((a, b) => b.last - a.last),
    });
  }
  // audio.cpp entries: no graph, each param maps to a field of the request.
  const acFile = path.join(paths.templates, 'audiocpp.yaml');
  const acStat = fs.statSync(acFile);
  for (const [name, tpl] of Object.entries(loadAudiocppManifest())) {
    out.push({
      name,
      backend: 'audiocpp',
      file: 'audiocpp.yaml',
      kind: tpl.kind,
      intro: tpl.description || null,
      size: acStat.size,
      mtime: acStat.mtimeMs,
      nodes: null,
      subgraphs: null,
      error: null,
      ok: true,
      model: [tpl.model, tpl.vocals].filter(Boolean).join(' + '),
      params: Object.entries(tpl.params || {}).map(([param, map]) => ({
        name: param, comment: map.invert ? 'sent as 1 − value' : null, slots: [], ok: true, field: map.field || map,
      })),
      usedBy: Object.entries(usage[name] || {}).map(([project, u]) => ({ project, ...u })).sort((a, b) => b.last - a.last),
    });
  }
  return out;
}

export const relToRoot = (p) => path.relative(ROOT, p);
