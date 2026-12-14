import type { Asset, Kind } from './types';

export const mediaUrl = (rel: string) => `/media/comfy/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
export const fileName = (rel: string) => String(rel).split('/').pop() || '';
export const runLabel = (a: Pick<Asset, 'run' | 'variant'>) => `r${String(a.run).padStart(2, '0')} v${a.variant}`;
export const fixed = (n: number | string, d = 2) => (Math.round(Number(n) * 10 ** d) / 10 ** d).toFixed(d);

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  let v = n;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

export function fmtClock(sec: number | null | undefined): string {
  if (sec == null || Number.isNaN(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function ago(t: number | string | null | undefined, now = Date.now()): string {
  if (!t) return '';
  const ms = typeof t === 'number' ? t : Date.parse(t);
  const s = Math.round((now - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export const dateTime = (t: number | string | null | undefined) =>
  (t ? new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

// Hungarian/Romanian-friendly syllable count: each vowel is one syllable nucleus.
export const syllables = (line: string) => (line.toLowerCase().match(/[aáâăeéiíîoóöőuúüű]/g) || []).length;

const PERSONA_TINTS: [string, string][] = [
  ['#3a3f6b', '#d4d9ff'], ['#5a3f5e', '#f3d6f5'], ['#6b3a35', '#ffd9d4'], ['#283f3a', '#b9f0e2'],
  ['#2b3646', '#c6dcff'], ['#3f3624', '#f2dfb0'], ['#403a1f', '#f3e59a'], ['#3e2a24', '#f4c7b6'],
];
export function personaTint(slug: string): [string, string] {
  let h = 0;
  for (const c of String(slug)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PERSONA_TINTS[h % PERSONA_TINTS.length];
}

export const KIND_LABEL: Record<Kind, string> = { music: 'Music', keyframe: 'Keyframes', video: 'Video', persona: 'Personas' };

// Run + variant from a base name such as my-song_video_sc04_r03_v1_s123.
export function runOfName(name: string | null | undefined): string {
  const m = /_r(\d+)_v(\d+)/.exec(name || '');
  return m ? `r${m[1]} v${Number(m[2])}` : '';
}
