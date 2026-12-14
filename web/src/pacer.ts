// Timing for LyricPacer: lyrics text → sung lines → a beat-by-beat plan (count-in, optional section breaks,
// then barsPerLine × beatsPerBar beats per line). Pure functions; the component does the audio and drawing.

export interface PacerSettings {
  bpm: number;
  beats: number;   // beats per bar
  bars: number;    // bars per sung line
  countIn: number; // bars
  gap: number;     // extra bars before each new section
  tail: number;    // seconds of silence after the last line
  volume: number;  // 0..1
}

export const PACER_DEFAULTS: PacerSettings = { bpm: 70, beats: 3, bars: 2, countIn: 1, gap: 0, tail: 4, volume: 0.7 };

export interface PacerLine { text: string; section: string; startsSection: boolean }

export type PacerEvent =
  | { beat: number; kind: 'count'; i: number; left: number; beatInBar: number }
  | { beat: number; kind: 'gap'; line: number; i: number; beatInBar: number }
  | { beat: number; kind: 'line'; line: number; k: number; beatInBar: number };

export interface PacerPlan { events: PacerEvent[]; starts: number[]; end: number }

// One sung line per row; `[Verse 1]` rows are section labels (anything after " - " is dropped, so
// `[Outro - male vocal]` reads "Outro"); empty rows are skipped.
export function parseLyrics(text: string): PacerLine[] {
  const out: PacerLine[] = [];
  let section = '';
  let fresh = false;
  for (const raw of String(text).split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const m = /^\[(.+)\]$/.exec(l);
    if (m) { section = m[1].split(/\s+-\s+/)[0].trim(); fresh = true; continue; }
    out.push({ text: l, section, startsSection: fresh });
    fresh = false;
  }
  return out;
}

export function planBeats(lines: PacerLine[], s: PacerSettings, from = 0, withCountIn = true): PacerPlan {
  const perLine = s.bars * s.beats;
  const events: PacerEvent[] = [];
  const starts: number[] = [];
  let b = 0;
  if (withCountIn) {
    const n = s.countIn * s.beats;
    for (let i = 0; i < n; i++) events.push({ beat: b++, kind: 'count', i, left: n - i, beatInBar: i % s.beats });
  }
  lines.forEach((ln, idx) => {
    if (idx < from) return;
    if (ln.startsSection && idx > from && s.gap > 0) {
      for (let i = 0; i < s.gap * s.beats; i++) events.push({ beat: b++, kind: 'gap', line: idx, i, beatInBar: i % s.beats });
    }
    starts[idx] = b;
    for (let k = 0; k < perLine; k++) events.push({ beat: b++, kind: 'line', line: idx, k, beatInBar: k % s.beats });
  });
  return { events, starts, end: b };
}

export const clockText = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
