// WebSocket client for server/live.js. Keeps the shared live state (connection, ComfyUI queue, recent renders,
// jobs) reactive, re-subscribes after reconnects and lets components listen to individual message types.
import { reactive } from 'vue';
import type { Job, Kind, LiveMessage, LiveOf, LiveType, Queue, QueueItem, RenderEvent, Status } from './types';

export const live = reactive({
  connected: false,
  everConnected: false,
  status: { share: null, comfy: null, audiocpp: null } as Status,
  queue: { running: [], pending: [] } as Queue,
  renders: [] as RenderEvent[],
  jobs: {} as Record<string, Job>,
  now: Date.now(),
});

type Handler = (msg: LiveMessage) => void;
const listeners = new Map<LiveType, Set<Handler>>();
const subs = new Map<string, number>(); // project -> refcount
let ws: WebSocket | null = null;
let retry = 0;

export function onLive<T extends LiveType>(type: T, fn: (msg: LiveOf<T>) => void): () => void {
  if (!listeners.has(type)) listeners.set(type, new Set());
  const h = fn as Handler;
  listeners.get(type)!.add(h);
  return () => { listeners.get(type)?.delete(h); };
}
function emit(msg: LiveMessage) {
  for (const fn of listeners.get(msg.type) || []) {
    try { fn(msg); } catch (e) { console.error(e); }
  }
}
const sendMsg = (msg: object) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };

function apply(msg: LiveMessage) {
  switch (msg.type) {
    case 'hello':
      live.status = msg.status;
      live.queue = msg.queue;
      live.renders = msg.renders || [];
      live.jobs = Object.fromEntries((msg.jobs || []).map((j) => [j.id, j]));
      break;
    case 'status': live.status = msg.status; break;
    case 'queue': live.queue = msg.queue; break;
    case 'render': live.renders = [msg, ...live.renders].slice(0, 40); break;
    case 'job': {
      const { [msg.job.id]: _gone, ...rest } = live.jobs;
      live.jobs = msg.job.state === 'running' ? { ...rest, [msg.job.id]: msg.job } : rest;
      break;
    }
    default:
  }
}

export function connectLive() {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    const reconnect = live.everConnected;
    live.connected = true;
    live.everConnected = true;
    retry = 0;
    for (const project of subs.keys()) sendMsg({ type: 'subscribe', project });
    if (reconnect) emit({ type: 'reconnect' });
  };
  sock.onclose = () => {
    live.connected = false;
    setTimeout(connectLive, Math.min(10_000, 500 * 2 ** retry++));
  };
  sock.onmessage = (e: MessageEvent<string>) => {
    let msg: LiveMessage;
    try { msg = JSON.parse(e.data) as LiveMessage; } catch { return; }
    apply(msg);
    emit(msg);
  };
}

// Ask the server for incremental `assets` messages about a project; returns the matching unsubscribe.
export function subscribe(project: string): () => void {
  const n = subs.get(project) || 0;
  subs.set(project, n + 1);
  if (n === 0) sendMsg({ type: 'subscribe', project });
  return () => {
    const left = (subs.get(project) || 1) - 1;
    if (left > 0) { subs.set(project, left); return; }
    subs.delete(project);
    sendMsg({ type: 'unsubscribe', project });
  };
}

setInterval(() => { live.now = Date.now(); }, 1000);

// Queue items of a project (optionally one kind / item), running first.
export function queueFor(project: string, kind?: Kind, item?: string): QueueItem[] {
  return [...live.queue.running, ...live.queue.pending]
    .filter((q) => q.project === project && (!kind || q.kind === kind) && (!item || q.item === item));
}

export interface Progress { elapsed: number; pct: number | null; left: number | null }

// Progress estimate for a running prompt from the average duration of recent renders of its kind.
export function progressOf(q: QueueItem): Progress | null {
  if (q.state !== 'running' || !q.startedAt) return null;
  const elapsed = (live.now - q.startedAt) / 1000;
  if (!q.estimate) return { elapsed, pct: null, left: null };
  return { elapsed, pct: Math.min(97, Math.round((elapsed / q.estimate) * 100)), left: Math.max(0, Math.round(q.estimate - elapsed)) };
}
