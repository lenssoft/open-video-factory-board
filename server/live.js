// Live updates for the dashboard over a WebSocket at /ws.
//
// Sources of change and what they emit (server → client, JSON with a `type`):
//   hello            on connect: share/ComfyUI status, the current queue, recent renders, running jobs
//   status           share mounted / ComfyUI reachable / audio.cpp server reachable flipped (audiocpp: null = not used)
//   queue            ComfyUI queue changed (polled from /queue; each prompt is matched to its take through the
//                    Save node's filename_prefix, so no state file is needed)
//   render           a prompt left the queue: success | error | cancelled, with its outputs and duration
//   assets           take list of a subscribed project: { project, upsert: [asset], remove: [rel], full? }.
//                    On subscribe the client gets the whole list (full: true, from a fresh scan); every later
//                    message is a diff against exactly that list. Messages on one socket stay in order, so a
//                    take written while the client loads can't fall between its list and the diffs.
//   project.changed  local files changed (project.yaml, approvals, edit/…): { slug, parts }
//   projects.changed summaries may be stale (overview cards should refetch): { slugs }
//   job              server-side child process (retake, timeline): { id, label, state, log? }
//
// Client → server: { type: 'subscribe' | 'unsubscribe', project }.
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { GLOBALS, config, paths } from '../lib/config.js';
import { parseName } from '../lib/naming.js';
import { listGenerated, noteOutputs } from '../lib/assets.js';
import { audiocppHealth } from '../lib/audiocpp.js';

const PREFIX_RE = new RegExp(`^${config.outputSubdir}/([^/]+)/([^/]+)/(.+)$`);
const POLL_ACTIVE_MS = 2000;
const POLL_IDLE_MS = 5000;
const RESCAN_MS = 20_000;
const POLL_AUDIOCPP_MS = 10_000;
const RECENT_RENDERS = 40;

// Match a queued API-format prompt to its take through the Save node's filename_prefix (vs/<project>/<kind>/<base>).
// Stem prefixes (<base>_vocals) are skipped; prompts from outside videostudio come back with project: null.
export function describePrompt(promptId, prompt) {
  for (const node of Object.values(prompt || {})) {
    for (const v of Object.values(node?.inputs || {})) {
      if (typeof v !== 'string') continue;
      const m = PREFIX_RE.exec(v);
      const meta = m && parseName(m[3]);
      if (meta && !meta.stem) return { promptId, prefix: v, name: m[3], ...meta };
    }
  }
  return { promptId, name: null, project: null, kind: null, item: null };
}

export function createLive(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const subs = new Map(); // ws -> Set<project>
  const snapshots = new Map(); // project -> Map<rel, json>
  const scanning = new Map(); // project -> Promise
  const rescanAgain = new Set();
  const durations = {}; // kind -> recent render seconds (for the progress estimate)
  const startedAt = new Map(); // promptId -> ms first seen running
  const known = new Map(); // promptId -> description, for prompts seen in the queue
  const jobs = new Map(); // id -> job
  let status = { share: fs.existsSync(paths.comfyOutput), comfy: null, audiocpp: null };
  let queue = { running: [], pending: [] };
  const renders = [];

  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const broadcast = (msg, project) => {
    const data = JSON.stringify(msg);
    for (const [ws, set] of subs) if (ws.readyState === 1 && (!project || set.has(project))) ws.send(data);
  };
  const subscribed = () => { const all = new Set(); for (const s of subs.values()) for (const p of s) all.add(p); return all; };

  // ---- assets: per-project snapshot + diff ----
  function scan(project) {
    if (scanning.has(project)) { rescanAgain.add(project); return scanning.get(project); }
    const p = (async () => {
      try {
        const list = await new Promise((resolve, reject) => setImmediate(() => { try { resolve(listGenerated(project)); } catch (e) { reject(e); } }));
        const next = new Map(list.map((a) => [a.rel, JSON.stringify(a)]));
        const prev = snapshots.get(project);
        snapshots.set(project, next);
        if (!prev) return; // first scan is the baseline (clients load the full list over REST)
        const upsert = [];
        const remove = [];
        for (const [rel, json] of next) if (prev.get(rel) !== json) upsert.push(JSON.parse(json));
        for (const rel of prev.keys()) if (!next.has(rel)) remove.push(rel);
        if (upsert.length || remove.length) {
          broadcast({ type: 'assets', project, upsert, remove });
          broadcast({ type: 'projects.changed', slugs: [project] });
        }
      } catch (e) {
        console.warn(`live: scan ${project} failed: ${e.message}`);
      } finally {
        scanning.delete(project);
        if (rescanAgain.delete(project)) scan(project);
      }
    })();
    scanning.set(project, p);
    return p;
  }
  // Scan now and once more shortly after: files written over SMB can show up a little late.
  const touch = (project) => { if (!project) return; scan(project); setTimeout(() => scan(project), 2500); };

  setInterval(() => { for (const p of subscribed()) scan(p); }, RESCAN_MS).unref();

  // ---- ComfyUI queue ----
  const describe = describePrompt;

  const avg = (kind) => {
    const d = durations[kind];
    return d?.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : null;
  };
  const recordDuration = (kind, seconds) => {
    if (!kind || !(seconds > 0)) return;
    const d = (durations[kind] ||= []);
    d.push(seconds);
    if (d.length > 8) d.shift();
  };

  function historyTiming(h) {
    const msgs = h?.status?.messages || [];
    const t = (type) => msgs.find(([k]) => k === type)?.[1]?.timestamp;
    const start = t('execution_start');
    const end = t('execution_success') || t('execution_error') || t('execution_interrupted');
    return start && end ? (end - start) / 1000 : null;
  }

  function outputsOf(h) {
    const out = [];
    for (const node of Object.values(h?.outputs || {})) {
      for (const arr of Object.values(node)) {
        if (Array.isArray(arr)) for (const o of arr) if (o?.filename && o.type === 'output') out.push(path.posix.join(o.subfolder || '', o.filename));
      }
    }
    return out;
  }

  async function comfy(pathname) {
    const r = await fetch(`${config.comfyUrl}${pathname}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.json();
  }

  async function seedDurations() {
    try {
      const hist = await comfy('/history?max_items=64');
      for (const h of Object.values(hist)) {
        const d = describe(null, h.prompt?.[2]);
        if (d.kind && h.status?.status_str === 'success') recordDuration(d.kind, historyTiming(h));
      }
    } catch { /* ComfyUI offline: estimates appear after the first render */ }
  }

  async function finished(promptId) {
    const desc = known.get(promptId) || { promptId };
    known.delete(promptId);
    const started = startedAt.get(promptId);
    startedAt.delete(promptId);
    let h = null;
    try { h = (await comfy(`/history/${promptId}`))[promptId]; } catch { /* offline */ }
    const statusStr = h?.status?.status_str;
    const err = (h?.status?.messages || []).find(([t]) => t === 'execution_error')?.[1];
    const interrupted = (h?.status?.messages || []).some(([t]) => t === 'execution_interrupted');
    const seconds = historyTiming(h) ?? (started ? (Date.now() - started) / 1000 : null);
    const state = !h ? 'cancelled' : interrupted ? 'cancelled' : statusStr === 'error' ? 'error' : 'success';
    if (state === 'success') recordDuration(desc.kind, seconds);
    const ev = {
      type: 'render',
      at: new Date().toISOString(),
      state,
      seconds: seconds && Math.round(seconds),
      outputs: outputsOf(h),
      error: err ? `${err.node_type}: ${err.exception_message}`.trim() : null,
      ...desc,
    };
    renders.unshift(ev);
    renders.length = Math.min(renders.length, RECENT_RENDERS);
    noteOutputs(ev.outputs); // the share's listing lags ~30 s behind; these exact paths are visible now
    broadcast(ev);
    if (desc.project) touch(desc.project);
  }

  let pollTimer = null;
  async function pollQueue() {
    clearTimeout(pollTimer);
    const share = fs.existsSync(paths.comfyOutput);
    let comfyOk = false;
    let next = queue;
    try {
      const q = await comfy('/queue');
      comfyOk = true;
      const now = Date.now();
      const items = (arr, state) => (arr || []).map(([number, id, prompt]) => {
        if (!known.has(id)) known.set(id, describe(id, prompt));
        if (state === 'running' && !startedAt.has(id)) startedAt.set(id, now);
        const d = known.get(id);
        return { ...d, number, state, startedAt: state === 'running' ? startedAt.get(id) : null, estimate: d.kind ? avg(d.kind) : null };
      });
      next = {
        running: items(q.queue_running, 'running'),
        pending: items(q.queue_pending, 'pending').sort((a, b) => a.number - b.number),
      };
      const live = new Set([...next.running, ...next.pending].map((i) => i.promptId));
      for (const id of [...known.keys()]) if (!live.has(id)) finished(id);
    } catch { comfyOk = false; }

    if (share !== status.share || comfyOk !== status.comfy) {
      status = { ...status, share, comfy: comfyOk };
      broadcast({ type: 'status', status });
    }
    const sig = (q) => JSON.stringify([q.running.map((i) => i.promptId), q.pending.map((i) => i.promptId)]);
    if (sig(next) !== sig(queue)) { queue = next; broadcast({ type: 'queue', queue }); }
    else queue = next;
    const active = queue.running.length || queue.pending.length;
    pollTimer = setTimeout(pollQueue, active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
  }

  async function pollAudiocpp() {
    const audiocpp = await audiocppHealth().then((h) => h.status === 'ok', () => false);
    if (audiocpp !== status.audiocpp) {
      status = { ...status, audiocpp };
      broadcast({ type: 'status', status });
    }
    setTimeout(pollAudiocpp, POLL_AUDIOCPP_MS).unref();
  }
  if (config.audiocppUrl) pollAudiocpp();

  // ---- local files: projects/ and globals/ (APFS, so recursive fs.watch is reliable) ----
  const pendingChanges = new Map(); // slug -> Set<part>
  let flushTimer = null;
  function classify(root, rel) {
    const parts = rel.split(path.sep);
    if (root === 'globals') {
      if (parts[0] === 'personas') return { slug: GLOBALS, part: 'personas', item: parts[1] };
      if (parts[0] === 'intros' || parts[0] === 'outros') return { slug: GLOBALS, part: 'clips' };
      return null;
    }
    const [slug, top] = parts;
    if (!slug || slug.startsWith('.')) return null;
    if (top === 'project.yaml') return { slug, part: 'spec' };
    if (top === 'approvals.log' || top === 'output') return { slug, part: 'approved' };
    if (top === 'edit') return { slug, part: 'edit' };
    if (top === 'workflows') return { slug, part: 'workflows' };
    if (top === 'takes') return { slug, part: 'takes' };
    if (top === 'brief.md') return { slug, part: 'brief' };
    if (top === 'shoot.json') return { slug, part: 'shoot' };
    return null;
  }
  function flush() {
    flushTimer = null;
    const changed = [];
    for (const [slug, set] of pendingChanges) {
      const parts = [...set];
      broadcast({ type: 'project.changed', slug, parts });
      if (['approved', 'personas', 'takes'].some((p) => parts.includes(p))) touch(slug);
      if (slug !== GLOBALS) changed.push(slug);
    }
    pendingChanges.clear();
    if (changed.length) broadcast({ type: 'projects.changed', slugs: changed });
  }
  for (const [root, dir] of [['projects', paths.projects], ['globals', paths.globals]]) {
    if (!fs.existsSync(dir)) continue;
    try {
      fs.watch(dir, { recursive: true }, (_ev, file) => {
        if (!file) return;
        const c = classify(root, String(file));
        if (!c) return;
        (pendingChanges.get(c.slug) || pendingChanges.set(c.slug, new Set()).get(c.slug)).add(c.part);
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, 400);
      });
    } catch (e) { console.warn(`live: cannot watch ${dir}: ${e.message}`); }
  }

  // ---- connections ----
  wss.on('connection', (ws) => {
    subs.set(ws, new Set());
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    send(ws, { type: 'hello', status, queue, renders, jobs: [...jobs.values()] });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      const project = typeof msg.project === 'string' ? msg.project : null;
      if (!project) return;
      if (msg.type === 'subscribe') {
        subs.get(ws)?.add(project);
        // Fresh scan, then the full list to this client; diffs broadcast after it are relative to that list.
        scan(project).then(() => {
          const snap = snapshots.get(project);
          if (snap && subs.get(ws)?.has(project)) send(ws, { type: 'assets', project, full: true, upsert: [...snap.values()].map((j) => JSON.parse(j)), remove: [] });
        });
      } else if (msg.type === 'unsubscribe') {
        subs.get(ws)?.delete(project);
        if (!subscribed().has(project)) snapshots.delete(project);
      }
    });
    ws.on('close', () => {
      subs.delete(ws);
      const still = subscribed();
      for (const p of [...snapshots.keys()]) if (!still.has(p)) snapshots.delete(p);
    });
  });
  setInterval(() => {
    for (const ws of subs.keys()) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000).unref();

  seedDurations().finally(pollQueue);

  return {
    touch,
    projectsChanged: (slugs) => broadcast({ type: 'projects.changed', slugs }),
    pokeQueue: () => setTimeout(pollQueue, 300),
    get status() { return status; },
    get queue() { return queue; },
    get renders() { return renders; },
    // Running dashboard jobs and queued/running ComfyUI prompts that belong to a project.
    activeFor(project) {
      const inQueue = [...queue.running, ...queue.pending].filter((q) => q.project === project).length;
      const running = [...jobs.values()].filter((j) => j.project === project).length;
      return { jobs: running, queued: inQueue };
    },
    job(id, patch) {
      const j = { ...(jobs.get(id) || { id, startedAt: Date.now() }), ...patch };
      if (j.state === 'running') jobs.set(id, j); else jobs.delete(id);
      broadcast({ type: 'job', job: j });
      return j;
    },
  };
}
