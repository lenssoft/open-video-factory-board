// Shared app data: project summaries (sidebar + overview), per-project take lists kept current by `assets`
// messages, and toasts.
import { reactive, watch, onUnmounted, computed, unref, type MaybeRef } from 'vue';
import { api, errorText } from './api';
import { onLive, subscribe } from './live';
import type { Asset, Clips, Persona, ProjectSummary, Scene, Template } from './types';

// ---- toasts ----
export type Tone = 'ok' | 'info' | 'warn' | 'error';
export interface Toast { id: number; text: string; tone: Tone; detail: string | null }
export const toasts = reactive<Toast[]>([]);
let toastSeq = 0;
export function toast(text: string, { tone = 'ok', timeout = 6000, detail = null }: { tone?: Tone; timeout?: number; detail?: string | null } = {}) {
  const id = ++toastSeq;
  toasts.push({ id, text, tone, detail });
  if (timeout) setTimeout(() => dismissToast(id), timeout);
  return id;
}
export function dismissToast(id: number) {
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
}

// ---- project summaries ----
export const data = reactive({
  projects: [] as ProjectSummary[],
  loaded: false,
  error: null as string | null,
  personas: null as Persona[] | null,
  templates: null as Template[] | null,
  clips: null as Clips | null,
});

let loadingProjects: Promise<void> | null = null;
export function loadProjects(): Promise<void> {
  loadingProjects ||= api<ProjectSummary[]>('/api/projects')
    .then((list) => { data.projects = list; data.error = null; })
    .catch((e) => { data.error = errorText(e); })
    .finally(() => { data.loaded = true; loadingProjects = null; });
  return loadingProjects;
}
export const projectBySlug = (slug: string) => data.projects.find((p) => p.slug === slug) || null;

export async function loadCounts() {
  const [personas, templates, clips] = await Promise.allSettled([
    api<Persona[]>('/api/personas'), api<Template[]>('/api/templates'), api<Clips>('/api/clips'),
  ]);
  if (personas.status === 'fulfilled') data.personas = personas.value;
  if (templates.status === 'fulfilled') data.templates = templates.value;
  if (clips.status === 'fulfilled') data.clips = clips.value;
}

let refetchTimer: ReturnType<typeof setTimeout> | undefined;
const refetchSoon = () => { clearTimeout(refetchTimer); refetchTimer = setTimeout(loadProjects, 700); };
onLive('projects.changed', refetchSoon);
onLive('project.changed', (m) => {
  if (m.slug === '_globals') { loadCounts(); return; }
  if (m.parts.some((p) => ['spec', 'approved', 'edit'].includes(p))) refetchSoon();
});
onLive('reconnect', () => { loadProjects(); loadCounts(); });

// ---- takes per project ----
// `liveSeq` counts live `assets` messages: a REST list fetched before the latest one is stale and must not
// overwrite it (the WebSocket's full list + diffs are authoritative; REST is the first paint and the fallback).
interface AssetEntry { byRel: Record<string, Asset>; scenes: Record<string, Scene>; loaded: boolean; loading: boolean; error: string | null; liveSeq: number }
const assetCache = reactive<Record<string, AssetEntry>>({});

// Returns the reactive proxy (`a[k] ||= v` would hand back the raw object, so writes would not re-render).
function entry(project: string): AssetEntry {
  if (!assetCache[project]) assetCache[project] = { byRel: {}, scenes: {}, loaded: false, loading: false, error: null, liveSeq: 0 };
  return assetCache[project];
}

export async function loadAssets(project: string) {
  const e = entry(project);
  e.loading = true;
  const seq = e.liveSeq;
  try {
    const res = await api<{ assets: Asset[]; scenes: Record<string, Scene> }>(`/api/projects/${project}/assets`);
    if (e.liveSeq === seq) e.byRel = Object.fromEntries(res.assets.map((a) => [a.rel, a]));
    e.scenes = res.scenes;
    e.error = null;
  } catch (err) {
    e.error = errorText(err);
  } finally {
    e.loaded = true;
    e.loading = false;
  }
}

onLive('assets', (m) => {
  const e = assetCache[m.project];
  if (!e) return;
  if (m.full) {
    e.byRel = Object.fromEntries(m.upsert.map((a) => [a.rel, a]));
    e.liveSeq++;
    e.loaded = true;
    return;
  }
  if (!e.loaded && !e.liveSeq) return; // a diff without a base list; the full list follows the subscribe
  e.liveSeq++;
  for (const rel of m.remove) delete e.byRel[rel];
  for (const a of m.upsert) e.byRel[a.rel] = a;
});
onLive('reconnect', () => { for (const p of Object.keys(assetCache)) loadAssets(p); });

// Optimistic local edits (the server's `assets` message confirms them a moment later).
export function markApproved(project: string, rel: string) {
  const e = assetCache[project];
  const a = e?.byRel[rel];
  if (!e || !a) return;
  for (const b of Object.values(e.byRel)) if (b.kind === a.kind && b.item === a.item) b.approved = b.rel === rel;
}
export function dropAssets(project: string, rels: string[]) {
  const e = assetCache[project];
  if (e) for (const r of rels) delete e.byRel[r];
}

const EMPTY: AssetEntry = { byRel: {}, scenes: {}, loaded: false, loading: false, error: null, liveSeq: 0 };

// Composable: the live take list of a (reactive) project slug.
export function useAssets(projectRef: MaybeRef<string | null | undefined>) {
  let unsub: (() => void) | null = null;
  const stop = watch(() => unref(projectRef), (project) => {
    unsub?.();
    unsub = null;
    if (!project) return;
    unsub = subscribe(project);
    loadAssets(project);
  }, { immediate: true });
  onUnmounted(() => { stop(); unsub?.(); });
  const state = computed<AssetEntry>(() => assetCache[unref(projectRef) || ''] || EMPTY);
  const list = computed<Asset[]>(() => Object.values(state.value.byRel));
  return { state, list, reload: () => { const p = unref(projectRef); if (p) return loadAssets(p); } };
}
