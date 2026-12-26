// Dashboard server: JSON API + media + the Vue SPA (web/dist) + live updates over /ws (server/live.js).
// Listens on 127.0.0.1 only: there is no auth, so it must not be reachable from other machines.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import express from 'express';
import { GLOBALS, ROOT, config, paths, SLUG_RE, readYaml } from '../lib/config.js';
import { KINDS } from '../lib/naming.js';
import { approve, listGenerated, localTake, remove, settingsFor } from '../lib/assets.js';
import { assertAudiocpp, loadAudiocppManifest } from '../lib/audiocpp.js';
import { getLyrics, saveLyrics } from '../lib/lyrics.js';
import { getScenes, saveScenes } from '../lib/scenes.js';
import { setArchived, deletePlan, deleteProject } from '../lib/project.js';
import { getShoot, setShot, transitions } from '../lib/shoot.js';
import { KEYSCALES, LANGUAGES, TIMESIGNATURES, getMusic, loadStyles, musicTemplates, saveMusic } from '../lib/music.js';
import { activity, clipsOverview, editFolder, personasOverview, projectSummary, projectsOverview, templatesOverview } from '../lib/overview.js';
import { createLive } from './live.js';

const app = express();
const server = http.createServer(app);
const live = createLive(server);
const DIST = path.join(ROOT, 'web', 'dist');

app.use(express.json({ limit: '2mb' }));
// Takes kept on this machine (audio.cpp) come first.
app.use('/media/comfy', (req, res, next) => {
  let file = null;
  try { file = localTake(decodeURIComponent(req.path)); } catch { /* bad encoding */ }
  if (!file) return next();
  res.sendFile(file, { dotfiles: 'allow', headers: { 'cache-control': 'no-cache' } }, (e) => { if (e && !res.headersSent) next(); });
});
// Renders are served from ComfyUI's /view (Range requests pass through), not the Mac's SMB mount: the mount can keep
// serving stale cached pages of a file read while ComfyUI was still writing it (broken videos). The share
// is the fallback when ComfyUI is unreachable.
app.use('/media/comfy', async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let rel;
  try { rel = decodeURIComponent(req.path).replace(/^\/+/, ''); } catch { return next(); }
  if (!rel || rel.split('/').includes('..')) return next();
  const url = `${config.comfyUrl}/view?filename=${encodeURIComponent(path.posix.basename(rel))}&subfolder=${encodeURIComponent(path.posix.dirname(rel))}&type=output`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000); // connection/headers only; the body may stream for longer
  try {
    const r = await fetch(url, { method: req.method, headers: req.headers.range ? { range: req.headers.range } : {}, signal: ac.signal });
    clearTimeout(timer);
    if (r.status !== 200 && r.status !== 206) return next();
    res.status(r.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
      const v = r.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader('cache-control', 'no-cache');
    if (req.method === 'HEAD' || !r.body) return res.end();
    const body = Readable.fromWeb(r.body);
    req.on('close', () => body.destroy());
    body.on('error', () => res.destroy());
    body.pipe(res);
  } catch {
    clearTimeout(timer);
    next();
  }
});
app.use('/media/comfy', express.static(paths.comfyOutput)); // fallback: the ComfyUI share
app.use('/media/projects', express.static(paths.projects)); // approved local copies
app.use('/media/globals', express.static(paths.globals));

const checkSlug = (slug, { globals = false } = {}) => {
  if (!(globals && slug === GLOBALS) && !SLUG_RE.test(slug || '')) throw Object.assign(new Error('bad slug'), { status: 400 });
  return slug;
};
const route = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
};
const relProject = (rel) => String(rel).split('/')[1]; // vs/<project>/<kind>/<file>

// ---- status / overview ----
app.get('/api/status', route(() => ({ ...live.status, comfyUrl: config.comfyUrl, queue: live.queue })));
app.get('/api/transitions', route(() => transitions()));
app.get('/api/projects', route(() => projectsOverview()));
app.get('/api/projects/:slug', route((req) => {
  const slug = checkSlug(req.params.slug);
  if (!fs.existsSync(path.join(paths.projects, slug, 'project.yaml'))) throw Object.assign(new Error(`No project ${slug}`), { status: 404 });
  return projectSummary(slug);
}));
app.get('/api/activity', route((req) => activity(Math.min(500, parseInt(req.query.limit, 10) || 50))));
app.get('/api/personas', route(() => personasOverview()));
app.get('/api/personas/:slug', route((req) => {
  const slug = checkSlug(req.params.slug);
  const file = path.join(paths.personas, slug, 'persona.yaml');
  if (!fs.existsSync(file)) throw Object.assign(new Error(`No persona ${slug}`), { status: 404 });
  return { ...personasOverview().find((p) => p.slug === slug), spec: readYaml(file) };
}));
app.get('/api/clips', route(() => clipsOverview()));
app.get('/api/templates', route(() => templatesOverview()));
app.get('/api/queue', route(() => ({ queue: live.queue, renders: live.renders })));

// ---- takes ----
app.get('/api/projects/:slug/assets', route((req) => {
  const slug = checkSlug(req.params.slug, { globals: true });
  const scenes = {};
  const spec = path.join(paths.projects, slug, 'project.yaml');
  if (fs.existsSync(spec)) for (const s of readYaml(spec)?.scenes || []) scenes[s.id] = s;
  return { assets: listGenerated(slug), scenes };
}));

app.post('/api/approve', route((req) => {
  const rel = String(req.body.rel || '');
  const dest = approve(rel);
  live.touch(relProject(rel));
  return { dest: path.relative(ROOT, dest) };
}));

app.get('/api/settings', route((req) => settingsFor(String(req.query.rel || ''))));

// Delete one ({ rel }) or many ({ rels: [] }) unapproved takes. Approved files are refused one by one.
app.post('/api/delete', route((req) => {
  const rels = Array.isArray(req.body.rels) ? req.body.rels.map(String) : [String(req.body.rel || '')];
  if (rels.length > 2000) throw new Error('Too many files in one request');
  const deleted = [];
  const errors = [];
  for (const rel of rels) {
    try { deleted.push(remove(rel)); }
    catch (e) { errors.push({ rel, error: e.message }); }
  }
  for (const p of new Set(rels.map(relProject))) live.touch(p);
  if (!Array.isArray(req.body.rels) && errors.length) throw new Error(errors[0].error);
  return { deleted, errors, ...(Array.isArray(req.body.rels) ? {} : { deleted: deleted[0] }) };
}));

// Project-wide cleanup. scope "leftovers" (default) only deletes unapproved takes of items that already have an
// approved take; "unapproved" also deletes takes of items still waiting for a decision. dryRun lists only.
app.post('/api/projects/:slug/cleanup', route((req) => {
  const slug = checkSlug(req.params.slug, { globals: true });
  const kinds = (Array.isArray(req.body.kinds) && req.body.kinds.length ? req.body.kinds : KINDS).filter((k) => KINDS.includes(k));
  const scope = req.body.scope === 'unapproved' ? 'unapproved' : 'leftovers';
  const assets = listGenerated(slug).filter((a) => kinds.includes(a.kind));
  const resolved = new Set(assets.filter((a) => a.approved).map((a) => `${a.kind}/${a.item}`));
  const targets = assets.filter((a) => !a.approved && (scope === 'unapproved' || resolved.has(`${a.kind}/${a.item}`)));
  const bytes = targets.reduce((n, a) => n + (a.size || 0), 0);
  if (req.body.dryRun) return { scope, kinds, count: targets.length, bytes, files: targets.map((a) => a.rel) };
  const deleted = [];
  const errors = [];
  for (const a of targets) {
    try { remove(a.rel); deleted.push(a.rel); }
    catch (e) { errors.push({ rel: a.rel, error: e.message }); }
  }
  live.touch(slug);
  return { scope, kinds, count: deleted.length, bytes, deleted, errors };
}));

// ---- lyrics / scene script ----
app.get('/api/projects/:slug/lyrics', route((req) => getLyrics(checkSlug(req.params.slug))));
app.put('/api/projects/:slug/lyrics', route((req) => saveLyrics(checkSlug(req.params.slug), String(req.body.lyrics ?? ''))));
app.post('/api/projects/:slug/lyrics/approve', route((req) => saveLyrics(checkSlug(req.params.slug), String(req.body.lyrics ?? ''), { approve: true })));

// Music settings (style tags, bpm, key …, workflow template) and the choices for them.
app.get('/api/music/options', route(() => ({
  styles: loadStyles(), templates: musicTemplates(), keyscales: KEYSCALES, languages: LANGUAGES, timesignatures: TIMESIGNATURES,
})));
app.get('/api/projects/:slug/music', route((req) => getMusic(checkSlug(req.params.slug))));
app.put('/api/projects/:slug/music', route((req) => saveMusic(checkSlug(req.params.slug), req.body || {})));

app.get('/api/projects/:slug/scenes', route((req) => getScenes(checkSlug(req.params.slug))));
app.put('/api/projects/:slug/scenes', route((req) => saveScenes(checkSlug(req.params.slug), req.body.scenes)));
app.post('/api/projects/:slug/scenes/approve', route((req) => saveScenes(checkSlug(req.params.slug), req.body.scenes, { approve: true })));

// ---- child-process jobs: every forward step of the pipeline can be started from the dashboard ----
let jobSeq = 0;
const runCmd = (file, args, timeout = 300_000) => new Promise((resolve, reject) => {
  execFile(file, args, { cwd: ROOT, env: process.env, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => {
    if (err) reject(new Error(String(errOut || out || err.message).replace(/^error: /m, '').trim() || err.message));
    else resolve(out);
  });
});
const runNode = (args, timeout) => runCmd(process.execPath, args, timeout);
async function asJob(label, project, fn) {
  const id = `job${++jobSeq}`;
  live.job(id, { label, project, state: 'running' });
  try {
    const result = await fn();
    live.job(id, { state: 'done', log: result.log });
    return { job: id, ...result };
  } catch (e) {
    live.job(id, { state: 'error', log: e.message });
    throw e;
  }
}

// One job per lock at a time. 'comfy': build + queue drive the single ComfyUI automation window.
const locks = new Set();
async function withLock(key, busyMessage, fn) {
  if (locks.has(key)) throw Object.assign(new Error(busyMessage), { status: 409 });
  locks.add(key);
  try { return await fn(); } finally { locks.delete(key); }
}
const COMFY_BUSY = 'Another build is still being queued – try again in a moment';
const intIn = (v, lo, hi) => (v == null || v === '' ? null : Math.max(lo, Math.min(hi, parseInt(v, 10) || lo)));
const builtCount = (out) => [...String(out).matchAll(/→ (\d+) workflow/g)].reduce((n, m) => n + Number(m[1]), 0);

// Music: build N ACE-Step variants of the approved lyrics (`build <p> music`), then queue them on ComfyUI or make them
// on the audio.cpp server, whichever the project's music workflow runs on.
// A project with music.source: elevenlabs gets its ElevenLabs takes instead (scripts/tts.js).
const AUDIOCPP_BUSY = 'The audio.cpp server is still making takes – try again when they are done';
const AUDIOCPP_MS = 60 * 60_000;
app.post('/api/projects/:slug/music/generate', route((req) => {
  const slug = checkSlug(req.params.slug);
  const music = getMusic(slug);
  const audiocpp = music?.source !== 'elevenlabs' && music?.backend === 'audiocpp';
  return withLock(audiocpp ? 'audiocpp' : 'comfy', audiocpp ? AUDIOCPP_BUSY : COMFY_BUSY, () => generateMusic(req, slug, music, audiocpp));
}));
async function generateMusic(req, slug, music, audiocpp) {
  const n = intIn(req.body?.variants, 1, 10);
  if (music?.source === 'elevenlabs') {
    return asJob(`ElevenLabs ${slug}`, slug, async () => ({ log: (await runNode(['scripts/tts.js', slug, ...(n ? ['--variants', String(n)] : [])], 600_000)).trim() }));
  }
  const ly = getLyrics(slug);
  if (!ly) throw new Error('project.yaml has no music.lyrics');
  if (!ly.isApproved) throw new Error(ly.approved ? 'Lyrics changed since approval – approve them first' : 'Lyrics are not approved yet – approve them first');
  if (audiocpp) {
    const tpl = loadAudiocppManifest()[music.effectiveTemplate];
    await assertAudiocpp([tpl.model, tpl.vocals]); // before the build, so a stopped server leaves no unsent requests behind
  }
  return asJob(`Music ${slug}${n ? ` ×${n}` : ''}`, slug, async () => {
    const built = await runNode(['scripts/build.js', slug, 'music', ...(n ? ['--variants', String(n)] : [])]);
    const queued = await runNode(['scripts/queue.js', slug, 'music', '--no-wait', '--backend', audiocpp ? 'audiocpp' : 'comfyui'], audiocpp ? AUDIOCPP_MS : undefined);
    if (audiocpp) live.touch(slug); else live.pokeQueue();
    return { [audiocpp ? 'made' : 'count']: builtCount(built) || n, log: `${built}${queued}`.trim() };
  });
}

// Cloned voice clips (music.voice, scripts/voice.js) on the audio.cpp server.
app.post('/api/projects/:slug/voice', route((req) => {
  const slug = checkSlug(req.params.slug);
  return withLock('audiocpp', AUDIOCPP_BUSY, () => asJob(`Voice ${slug}`, slug, async () => {
    const out = await runNode(['scripts/voice.js', slug], AUDIOCPP_MS);
    live.touch(slug);
    return { log: out.trim() };
  }));
}));

// Extra ElevenLabs clips next to an ACE song (music.elevenlabs, e.g. a voice-over CTA): `npm run tts`.
app.post('/api/projects/:slug/tts', route((req) => {
  const slug = checkSlug(req.params.slug);
  const take = req.body?.take ? String(req.body.take) : null;
  if (take && !/^[\w-]+$/.test(take)) throw new Error('bad take name');
  return withLock(`tts:${slug}`, 'ElevenLabs clips are already being made for this project', () =>
    asJob(`ElevenLabs ${slug}${take ? ` ${take}` : ''}`, slug, async () => {
      const out = await runNode(['scripts/tts.js', slug, ...(take ? ['--take', take] : [])], 600_000);
      live.touch(slug);
      return { log: out.trim() };
    }));
}));

// Keyframes / videos for several scenes: `build <p> <kind> --scene <id>` per scene (a scene that can't be built
// yet, e.g. a video without an approved keyframe, is reported and skipped), then queue the scenes that built.
app.post('/api/projects/:slug/generate', route((req) => withLock('comfy', COMFY_BUSY, async () => {
  const slug = checkSlug(req.params.slug);
  const kind = req.body?.kind;
  if (!['keyframe', 'video'].includes(kind)) throw new Error('kind must be keyframe or video');
  const st = getScenes(slug);
  if (!st.scenes.length) throw new Error('The project has no scenes yet');
  if (!st.isApproved) throw new Error('Scene script is not approved – approve it in the script tab first');
  const ids = Array.isArray(req.body?.scenes) ? [...new Set(req.body.scenes.map(String))] : st.scenes.map((s) => s.id);
  const unknown = ids.filter((id) => !st.scenes.some((s) => s.id === id));
  if (unknown.length) throw new Error(`Unknown scene(s): ${unknown.join(', ')}`);
  if (!ids.length) throw new Error('No scenes selected');
  const n = intIn(req.body?.variants, 1, 8);
  return asJob(`Generate ${kind} · ${ids.length} scene${ids.length === 1 ? '' : 's'}${n ? ` ×${n}` : ''}`, slug, async () => {
    const built = [];
    const failed = [];
    let log = '';
    let count = 0;
    for (const id of ids) {
      try {
        const out = await runNode(['scripts/build.js', slug, kind, '--scene', id, ...(n ? ['--variants', String(n)] : [])]);
        log += out;
        count += builtCount(out);
        built.push(id);
      } catch (e) { failed.push({ scene: id, error: e.message }); log += `${id}: ${e.message}\n`; }
    }
    if (!built.length) throw new Error(failed.map((f) => `${f.scene}: ${f.error}`).join('\n'));
    for (const id of built) log += await runNode(['scripts/queue.js', slug, kind, '--scene', id, '--no-wait']);
    live.pokeQueue();
    return { built, failed, count, log: log.trim() };
  });
})));

// Persona portraits: `build _globals persona <slug>` + queue.
app.post('/api/personas/:slug/generate', route((req) => withLock('comfy', COMFY_BUSY, async () => {
  const slug = checkSlug(req.params.slug);
  const n = intIn(req.body?.variants, 1, 8);
  return asJob(`Portraits ${slug}${n ? ` ×${n}` : ''}`, GLOBALS, async () => {
    const built = await runNode(['scripts/build.js', GLOBALS, 'persona', slug, ...(n ? ['--variants', String(n)] : [])]);
    const queued = await runNode(['scripts/queue.js', GLOBALS, 'persona', slug, '--no-wait']);
    live.pokeQueue();
    return { count: builtCount(built) || n, log: `${built}${queued}`.trim() };
  });
})));

// Retake: optionally edit the scene's prompt (re-approving the script), then build + queue N new variants.
app.post('/api/projects/:slug/retake', route((req) => withLock('comfy', COMFY_BUSY, async () => {
  const slug = checkSlug(req.params.slug);
  const { kind, scene, count, image, video, personas } = req.body || {};
  if (!['keyframe', 'video'].includes(kind)) throw new Error('kind must be keyframe or video');
  const n = Math.max(1, Math.min(8, parseInt(count, 10) || 1));
  const st = getScenes(slug);
  const sc = st.scenes.find((s) => s.id === scene);
  if (!sc) throw new Error(`Unknown scene ${scene}`);
  if (!st.isApproved) throw new Error('Scene script is not approved – approve it in the script tab first');

  const next = structuredClone(sc);
  if (kind === 'keyframe') {
    if (typeof image?.prompt === 'string') next.image.prompt = image.prompt.trim();
    if (Array.isArray(personas)) next.personas = personas.map(String);
  } else {
    if (typeof video?.prompt === 'string') next.video.prompt = video.prompt.trim();
    if (typeof video?.negative === 'string') { if (video.negative.trim()) next.video.negative = video.negative.trim(); else delete next.video.negative; }
  }
  const edited = JSON.stringify(next) !== JSON.stringify(sc);
  return asJob(`Retake ${kind} ${scene} ×${n}`, slug, async () => {
    if (edited) saveScenes(slug, st.scenes.map((s) => (s.id === scene ? next : s)), { approve: true });
    const built = await runNode(['scripts/build.js', slug, kind, '--scene', scene, '--variants', String(n)]);
    const queued = await runNode(['scripts/queue.js', slug, kind, '--scene', scene, '--no-wait']);
    live.pokeQueue();
    return { edited, count: n, log: `${built}${queued}`.trim() };
  });
})));

// Lyrics overlay (scripts/lyrics_overlay.py in the .venv): transcribe → align → render, one step per call.
const VENV_PY = path.join(ROOT, '.venv', 'bin', 'python');
app.post('/api/projects/:slug/overlay', route((req) => {
  const slug = checkSlug(req.params.slug);
  const step = req.body?.step;
  if (!['transcribe', 'align', 'render'].includes(step)) throw new Error('step must be transcribe, align or render');
  if (!fs.existsSync(VENV_PY)) throw new Error('The lyrics overlay needs its Python venv (one-time setup): python3 -m venv .venv && .venv/bin/pip install -r scripts/lyrics-requirements.txt');
  return withLock(`overlay:${slug}`, 'A lyrics overlay step is already running for this project', () =>
    asJob(`Lyrics ${step} ${slug}`, slug, async () => ({ log: (await runCmd(VENV_PY, ['scripts/lyrics_overlay.py', step, slug], 30 * 60_000)).trim() })));
}));

// Import the built FCPXML into a running DaVinci Resolve (External scripting: Local).
app.post('/api/projects/:slug/resolve', route((req) => {
  const slug = checkSlug(req.params.slug);
  const name = String(req.body?.name || slug).trim();
  if (!name || name.length > 100 || /[\u0000-\u001f]/.test(name)) throw new Error('Give a Resolve project name (up to 100 characters)');
  if (!fs.existsSync(path.join(paths.projects, slug, 'edit', `${slug}.fcpxml`))) throw new Error('Build the timeline first');
  return withLock('resolve', 'A Resolve import is already running', () =>
    asJob(`Resolve import ${slug}`, slug, async () => ({ log: (await runCmd('python3', ['scripts/resolve_import.py', slug, name], 180_000)).trim() })));
}));

app.post('/api/projects/:slug/archive', route((req) => {
  const slug = checkSlug(req.params.slug);
  const out = setArchived(slug, req.body?.archived !== false);
  live.projectsChanged([slug]);
  return out;
}));
// Delete a whole project: GET shows what goes; POST needs the slug typed back as `confirm`.
app.get('/api/projects/:slug/delete', route((req) => {
  const slug = checkSlug(req.params.slug);
  return { ...deletePlan(slug), active: live.activeFor(slug) };
}));
app.post('/api/projects/:slug/delete', route((req) => {
  const slug = checkSlug(req.params.slug);
  if (req.body?.confirm !== slug) throw Object.assign(new Error(`Type the project slug (${slug}) to confirm`), { status: 400 });
  const active = live.activeFor(slug);
  if (active.jobs || active.queued) {
    throw Object.assign(new Error(`${slug} still has ${active.jobs} running job(s) and ${active.queued} queued render(s): wait for them or cancel them first`), { status: 409 });
  }
  const out = deleteProject(slug, { share: req.body?.share !== false });
  live.projectsChanged([slug]);
  return out;
}));
app.get('/api/projects/:slug/shoot', route((req) => getShoot(checkSlug(req.params.slug))));
app.put('/api/projects/:slug/shoot', route((req) => ({ done: setShot(checkSlug(req.params.slug), String(req.body?.key || ''), !!req.body?.done) })));
app.get('/api/projects/:slug/edit', route((req) => editFolder(checkSlug(req.params.slug))));
app.post('/api/projects/:slug/timeline', route(async (req) => {
  const slug = checkSlug(req.params.slug);
  const draft = !!req.body?.draft;
  return asJob(`Timeline ${slug}${draft ? ' (draft)' : ''}`, slug, async () => {
    const out = await runNode(['scripts/timeline.js', slug, ...(draft ? ['--draft'] : [])], 600_000);
    return { log: out.trim() };
  });
}));

// Scaffolding (same scripts as npm run new-project / new-persona).
app.post('/api/projects', route(async (req) => {
  const slug = checkSlug(String(req.body.slug || ''));
  const type = ['video', 'promo'].includes(req.body.type) ? req.body.type : 'music-video';
  const log = await runNode(['scripts/new-project.js', slug, '--type', type]);
  live.projectsChanged([slug]);
  return { slug, log: log.trim() };
}));
app.post('/api/personas', route(async (req) => {
  const slug = checkSlug(String(req.body.slug || ''));
  const log = await runNode(['scripts/new-persona.js', slug]);
  return { slug, log: log.trim() };
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route – restart the server (npm run preview) if it was just added' }));

// ---- SPA ----
app.use(express.static(DIST, { index: false }));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/media/')) return next();
  const index = path.join(DIST, 'index.html');
  if (!fs.existsSync(index)) return res.status(503).type('text').send('The dashboard is not built yet: run `npm run ui:build` (or `npm run ui:dev` for development), then reload.');
  res.sendFile(index);
});

server.listen(config.previewPort, '127.0.0.1', () => {
  console.log(`dashboard on http://localhost:${config.previewPort}`);
  if (!fs.existsSync(path.join(DIST, 'index.html'))) console.warn('web/dist is missing: run `npm run ui:build` (or `npm run ui:dev` for hot reload on :5173)');
});
