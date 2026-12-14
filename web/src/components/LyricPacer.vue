<script setup lang="ts">
// Recording pacer: a metronome that shows the line to sing on its beat, for recording a steady sung reference
// (ACE-Step cover mode). Reusable: pass any lyrics text; settings are remembered per `storageKey` in this browser.
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { PACER_DEFAULTS, clockText, parseLyrics, planBeats, type PacerPlan, type PacerSettings } from '../pacer';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{ lyrics: string; storageKey?: string; title?: string }>(), {
  storageKey: 'default', title: 'Recording pacer',
});

const KEY = computed(() => `videostudio:pacer:${props.storageKey}`);
const OPEN_KEY = 'videostudio:pacer:open';
const settings = reactive<PacerSettings>({ ...PACER_DEFAULTS });
const open = ref(false);

function readStore(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeStore(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage blocked: just not remembered */ }
}
function loadSettings() {
  Object.assign(settings, PACER_DEFAULTS, (readStore(KEY.value) as Partial<PacerSettings>) || {});
}
loadSettings();
open.value = readStore(OPEN_KEY) === true;
watch(KEY, loadSettings);
watch(settings, (s) => writeStore(KEY.value, { ...s }), { deep: true });
watch(open, (v) => { writeStore(OPEN_KEY, v); if (!v) stop(); });

const lines = computed(() => parseLyrics(props.lyrics));
const fromLine = ref(0);
watch(lines, (l) => { if (fromLine.value >= l.length) fromLine.value = 0; });

const spb = computed(() => 60 / settings.bpm);
const sheet = computed(() => planBeats(lines.value, settings, 0, false));
const total = computed(() => planBeats(lines.value, settings, fromLine.value).end * spb.value + settings.tail);
const lineSeconds = computed(() => settings.bars * settings.beats * spb.value);
const meter = computed(() => (settings.beats === 6 ? '6/8' : `${settings.beats}/4`));

// ---- run state (declared before the immediate watcher below reads `run`) ----
interface Run { plan: PacerPlan; lines: typeof lines.value; from: number; spb: number; t0: number; end: number; tailEnd: number; next: number; last: number | 'tail'; timer: number; raf: number }
let ctx: AudioContext | null = null;
let run: Run | null = null;
const running = ref(false);
let voices: OscillatorNode[] = [];
let wakeLock: { release: () => Promise<void> } | null = null;

// ---- stage state ----
const stage = reactive({ section: '', prev: '', now: '', next: '', ready: false, waiting: false, status: '' });
const lights = reactive({ groups: settings.bars, lit: -1, count: false });
const elapsed = ref(0);
const currentLine = ref(-1);

function setStage(p: Partial<typeof stage>) {
  Object.assign(stage, { section: '', prev: '', now: '', next: '', ready: false, waiting: false, status: '' }, p);
}
function restingStage() {
  lights.groups = settings.bars; lights.lit = -1; lights.count = false;
  currentLine.value = -1; elapsed.value = 0;
  const ln = lines.value[fromLine.value];
  if (!ln) { setStage({ now: 'Write some lyrics above first.', waiting: true }); return; }
  const lead = settings.countIn ? `${settings.countIn} bar${settings.countIn > 1 ? 's' : ''} of count-in, then sing` : 'Sing';
  setStage({
    section: ln.section, prev: lines.value[fromLine.value - 1]?.text || '', now: ln.text, next: lines.value[fromLine.value + 1]?.text || '',
    status: `Start recording, then press Start. ${lead} each line on its high click; breathe on the last click.`,
  });
}
watch([lines, fromLine, () => settings.bars, () => settings.beats, () => settings.countIn], () => { if (!run) restingStage(); }, { immediate: true });

// ---- audio ----

function click(t: number, e: PacerPlan['events'][number]) {
  if (!ctx) return;
  const lineStart = e.kind === 'line' && e.k === 0;
  const down = e.beatInBar === 0;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.value = lineStart ? 1760 : down ? 1320 : 880;
  const peak = Math.max(0.0002, settings.volume * (lineStart ? 1 : down ? 0.75 : 0.45));
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + 0.09);
  voices.push(o);
  o.onended = () => { voices = voices.filter((v) => v !== o); };
}
function schedule() {
  if (!run || !ctx) return;
  const ahead = ctx.currentTime + 0.12;
  while (run.next < run.plan.events.length) {
    const e = run.plan.events[run.next];
    const t = run.t0 + e.beat * run.spb;
    if (t > ahead) break;
    click(t, e);
    run.next++;
  }
}

async function wake() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    wakeLock = (await nav.wakeLock?.request('screen')) ?? null;
  } catch { wakeLock = null; }
}
function sleep() { wakeLock?.release().catch(() => undefined); wakeLock = null; }

function start() {
  if (!lines.value.length) return;
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = ctx || new AC();
  } catch { ctx = null; }
  if (!ctx) { stage.status = 'This browser has no Web Audio, so the click can’t play.'; return; }
  void ctx.resume();
  const plan = planBeats(lines.value, settings, fromLine.value);
  const t0 = ctx.currentTime + 0.15;
  const end = t0 + plan.end * spb.value;
  run = { plan, lines: lines.value, from: fromLine.value, spb: spb.value, t0, end, tailEnd: end + settings.tail, next: 0, last: -2, timer: 0, raf: 0 };
  run.timer = window.setInterval(schedule, 25);
  schedule();
  running.value = true;
  void wake();
  run.raf = requestAnimationFrame(draw);
}

function stop(done = false) {
  if (!run) return;
  clearInterval(run.timer);
  cancelAnimationFrame(run.raf);
  run = null;
  running.value = false;
  for (const v of voices) { try { v.stop(); } catch { /* already stopped */ } }
  voices = [];
  sleep();
  restingStage();
  if (done) setStage({ section: 'Done', now: 'That’s the whole song. Stop the recording.', waiting: true, status: 'Press Start to go again.' });
}

function draw() {
  if (!run || !ctx) return;
  const r = run;
  const now = ctx.currentTime;
  elapsed.value = now - r.t0;
  if (now >= r.tailEnd) { stop(true); return; }
  const idx = Math.floor((now - r.t0) / r.spb);
  const L = r.lines;
  if (now >= r.end) {
    if (r.last !== 'tail') { r.last = 'tail'; lights.lit = -1; currentLine.value = -1; }
    setStage({ section: 'Silence', now: 'Stay quiet…', waiting: true, status: `Keep recording for ${Math.ceil(r.tailEnd - now)} more s` });
  } else if (idx >= 0 && idx !== r.last) {
    r.last = idx;
    const e = r.plan.events[idx];
    const perLine = settings.bars * settings.beats;
    if (e.kind === 'count') {
      Object.assign(lights, { groups: settings.countIn, lit: e.i, count: true });
      setStage({ section: 'Count-in', now: L[r.from].text, next: L[r.from + 1]?.text || '', waiting: true, status: `${e.left}…` });
    } else if (e.kind === 'gap') {
      const ln = L[e.line];
      Object.assign(lights, { groups: settings.gap, lit: e.i, count: true });
      setStage({ section: `Break, next: ${ln.section}`, prev: L[e.line - 1]?.text || '', now: ln.text, waiting: true, status: `Section break ${settings.gap * settings.beats - e.i}…` });
    } else {
      const ln = L[e.line];
      const last = e.k === perLine - 1;
      Object.assign(lights, { groups: settings.bars, lit: e.k, count: false });
      setStage({
        section: ln.section, prev: L[e.line - 1]?.text || '', now: ln.text, next: L[e.line + 1]?.text || '',
        ready: last && !!L[e.line + 1],
        status: last ? (L[e.line + 1] ? 'Breathe, next line' : 'Last line, hold it') : `Bar ${Math.floor(e.k / settings.beats) + 1} of ${settings.bars}`,
      });
      if (e.k === 0) currentLine.value = e.line;
    }
  }
  r.raf = requestAnimationFrame(draw);
}

// ---- controls ----
const sheetEl = ref<HTMLElement | null>(null);
watch(currentLine, (i) => {
  if (i < 0) return;
  sheetEl.value?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
});
function pickLine(i: number) { if (!running.value) fromLine.value = i; }

let taps: number[] = [];
function tap() {
  const t = performance.now();
  if (taps.length && t - taps[taps.length - 1] > 2000) taps = [];
  taps = [...taps, t].slice(-6);
  if (taps.length >= 3) {
    const gaps = taps.slice(1).map((x, i) => x - taps[i]);
    settings.bpm = Math.min(220, Math.max(30, Math.round(60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length))));
  }
}
function clampBpm() { settings.bpm = Math.min(220, Math.max(30, Math.round(Number(settings.bpm) || PACER_DEFAULTS.bpm))); }
function clampTail() { settings.tail = Math.min(15, Math.max(0, Math.round(Number(settings.tail) || 0))); }

function onKey(ev: KeyboardEvent) {
  if (!open.value) return;
  if ((ev.target as HTMLElement | null)?.closest('input, textarea, select, button, [contenteditable]')) return;
  if (ev.code === 'Space') { ev.preventDefault(); if (running.value) stop(); else start(); }
  if (ev.key === 'Escape' && running.value) stop();
}
function onVisible() { if (running.value && document.visibilityState === 'visible' && !wakeLock) void wake(); }
onMounted(() => { document.addEventListener('keydown', onKey); document.addEventListener('visibilitychange', onVisible); });
onUnmounted(() => {
  stop();
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('visibilitychange', onVisible);
  void ctx?.close();
});
</script>

<template>
  <section class="card pacer">
    <div class="row wrap head">
      <h3>{{ title }}</h3>
      <span class="tiny dim mono">{{ settings.bpm }} BPM · {{ meter }} · {{ lineSeconds.toFixed(1) }} s per line · {{ clockText(total) }}</span>
      <span class="grow"></span>
      <button type="button" class="btn sm" :aria-expanded="open" @click="open = !open">
        <Icon name="chevron" :size="13" :class="{ turned: open }" /> {{ open ? 'Hide' : 'Show' }}
      </button>
    </div>
    <p v-if="!open" class="small dim">A metronome that shows each line when it's time to sing it, for recording a steady sung reference for cover mode.</p>

    <div v-else class="body">
      <div class="booth">
        <div class="lights" :class="{ count: lights.count }" aria-hidden="true">
          <span v-for="g in lights.groups" :key="`${lights.count}-${g}`" class="measure">
            <i v-for="b in settings.beats" :key="b" :class="{ down: b === 1, on: (g - 1) * settings.beats + (b - 1) === lights.lit }"></i>
          </span>
        </div>
        <p class="section-name">{{ stage.section }}</p>
        <p class="prev">{{ stage.prev }}</p>
        <p class="now" :class="{ waiting: stage.waiting }">{{ stage.now }}</p>
        <p class="next" :class="{ ready: stage.ready }">{{ stage.next }}</p>
        <p class="status mono">{{ stage.status }}</p>
        <div class="row wrap transport">
          <button type="button" class="btn lg go" :class="running ? 'danger solid' : 'primary'" :disabled="!lines.length" @click="running ? stop() : start()">
            <Icon :name="running ? 'x' : 'play'" :size="14" /> {{ running ? 'Stop' : 'Start' }}
          </button>
          <span class="mono clock">{{ clockText(running ? elapsed : 0) }} / {{ clockText(total) }}</span>
          <button v-if="fromLine > 0 && !running" type="button" class="btn sm ghost" @click="fromLine = 0">Start from the top again</button>
          <span class="grow"></span>
          <span class="tiny dim">Space starts and stops</span>
        </div>
      </div>

      <div class="side">
        <fieldset class="settings" :disabled="running">
          <label class="field wide">Tempo (BPM)
            <span class="row">
              <input v-model.number="settings.bpm" class="input mono" type="number" min="30" max="220" @change="clampBpm">
              <button type="button" class="btn" title="Tap along 3+ times to set the tempo" @click="tap">Tap</button>
            </span>
          </label>
          <label class="field">Beats per bar
            <select v-model.number="settings.beats" class="select">
              <option :value="2">2 (2/4)</option><option :value="3">3 (3/4)</option><option :value="4">4 (4/4)</option><option :value="6">6 (6/8)</option>
            </select>
          </label>
          <label class="field">Bars per line
            <select v-model.number="settings.bars" class="select"><option v-for="n in [1, 2, 3, 4]" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <label class="field">Count-in bars
            <select v-model.number="settings.countIn" class="select"><option v-for="n in [0, 1, 2, 4]" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <label class="field">Bars between sections
            <select v-model.number="settings.gap" class="select"><option v-for="n in [0, 1, 2, 4]" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <label class="field">Silence at end (s)
            <input v-model.number="settings.tail" class="input mono" type="number" min="0" max="15" @change="clampTail">
          </label>
          <label class="field">Click volume
            <input v-model.number="settings.volume" type="range" min="0" max="1" step="0.05">
          </label>
        </fieldset>

        <div class="stack tight">
          <span class="label">Timing sheet · click a line to start there</span>
          <ol ref="sheetEl" class="sheet">
            <template v-for="(ln, i) in lines" :key="i">
              <li v-if="ln.startsSection && ln.section" class="sec">{{ ln.section }}</li>
              <li>
                <button type="button" class="line" :data-i="i" :class="{ from: i === fromLine, current: i === currentLine }" :disabled="running" @click="pickLine(i)">
                  <span class="mono t">{{ clockText((sheet.starts[i] ?? 0) * spb) }}</span>
                  <span class="txt">{{ ln.text }}</span>
                  <span v-if="i === fromLine" class="tag accent">start</span>
                </button>
              </li>
            </template>
          </ol>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pacer { padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
.head h3 { margin: 0; font-size: 15px; }
.turned { transform: rotate(90deg); }
.body { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 16px; align-items: start; }
@media (max-width: 860px) { .body { grid-template-columns: minmax(0, 1fr); } }

.booth { background: var(--bg); border: 1px solid var(--line); border-radius: 12px; padding: 20px 22px; display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 300px; justify-content: center; }
.lights { display: flex; flex-wrap: wrap; gap: 18px; min-height: 22px; align-items: center; margin-bottom: 4px; }
.measure { display: flex; gap: 8px; align-items: center; }
.measure i { width: 12px; height: 12px; border-radius: 50%; background: var(--line-2); transition: background 0.05s, transform 0.05s; }
.measure i.down { width: 18px; height: 18px; }
.measure i.on { background: var(--accent); box-shadow: 0 0 14px var(--accent-line); transform: scale(1.12); }
.lights.count .measure i.on { background: var(--text); box-shadow: none; }
.section-name { font-size: 11px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--accent-text); min-height: 1.3em; }
.prev, .next { min-height: 1.5em; overflow-wrap: anywhere; }
.prev { color: var(--dim); font-size: 15px; }
.now { font-size: clamp(24px, 3.4vw, 36px); font-weight: 700; line-height: 1.2; color: var(--lyric); min-height: 2.4em; text-wrap: balance; overflow-wrap: anywhere; }
.now.waiting { color: var(--muted); }
.next { color: var(--muted); font-size: 17px; transition: color 0.08s; }
.next.ready { color: var(--accent-text); }
.status { color: var(--dim); font-size: 12px; min-height: 1.4em; }
.transport { margin-top: 8px; gap: 12px; }
.go { min-width: 110px; justify-content: center; }
.clock { color: var(--muted); font-variant-numeric: tabular-nums; }

.side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.settings { border: 0; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; min-width: 0; }
.settings:disabled { opacity: 0.55; }
.field.wide { grid-column: 1 / -1; }
.field .row .input { flex: 1; min-width: 0; }
input[type='range'] { accent-color: var(--accent); width: 100%; }
.tight { gap: 6px; }
.sheet { list-style: none; margin: 0; padding: 0; max-height: 300px; overflow: auto; border-top: 1px solid var(--line); }
.sheet .sec { padding: 10px 4px 2px; font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--accent-text); }
.line { width: 100%; display: grid; grid-template-columns: 3em minmax(0, 1fr) auto; gap: 8px; align-items: baseline; text-align: left; background: none; border: 0; border-radius: 6px; padding: 4px; cursor: pointer; color: var(--text-2); }
.line:hover:not(:disabled) { background: var(--raised); }
.line:disabled { cursor: default; }
.line .t { font-size: 11px; color: var(--dim); font-variant-numeric: tabular-nums; }
.line.current { background: var(--accent-bg); color: var(--text); }
.line.current .t { color: var(--accent-text); }
@media (prefers-reduced-motion: reduce) { .measure i, .next { transition: none; } .measure i.on { transform: none; } }
</style>
