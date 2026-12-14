<script setup lang="ts">
// Teleprompter for the shoot: one line at a time, large, with a 3-2-1 count-in and a timer against the scene's
// planned duration (keeps the pace). Long text scrolls over that duration. Mirror mode is for beam-splitter
// prompters. Pace mode highlights roughly the word due now: each word is timed by its vowel groups (so it works for
// Romanian too) plus pauses after punctuation and line breaks, stretched over the planned duration; the text
// scrolls to keep that word in view. Keyboard: space start/stop, ←/→ previous/next, Esc close. Keeps the phone screen awake while open.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { PrompterLine } from '../types';
const props = defineProps<{ lines: PrompterLine[]; start: number }>();
const emit = defineEmits<{ close: [] }>();

const idx = ref(props.start);
const line = computed(() => props.lines[idx.value]);
const size = ref(Number(localStorage.getItem('vs.prompter.size')) || 44);
const mirror = ref(localStorage.getItem('vs.prompter.mirror') === '1');
watch(size, (v) => localStorage.setItem('vs.prompter.size', String(v)));
watch(mirror, (v) => localStorage.setItem('vs.prompter.mirror', v ? '1' : '0'));
const pace = ref(localStorage.getItem('vs.prompter.pace') !== '0');
watch(pace, (v) => localStorage.setItem('vs.prompter.pace', v ? '1' : '0'));

type Phase = 'ready' | 'count' | 'run' | 'done';
const phase = ref<Phase>('ready');
const count = ref(3);
const elapsed = ref(0);
const box = ref<HTMLElement | null>(null);
let timer: number | null = null;
let t0 = 0;

// Estimated timing: weight = vowel groups per word, + 1 after , ; : – and + 2 after . ! ? … or a line break.
type Tok = { s: string; w: number; start: number };
const syllables = (w: string) => Math.max(1, (w.toLowerCase().match(/[aeiouyăâîàáäéèëêíìïóòöôőúùüűœæ]+/g) || []).length);
const toks = computed<Tok[]>(() => {
  const parts = (line.value?.text || '').split(/(\s+)/).filter((x) => x !== '');
  const out: Tok[] = [];
  let cum = 0;
  let w = 0;
  for (const s of parts) {
    if (/^\s+$/.test(s)) { if (s.includes('\n')) cum += 2; out.push({ s, w: -1, start: 0 }); continue; }
    out.push({ s, w: w++, start: cum });
    cum += syllables(s) + (/[.!?…]["'”»)]*$/.test(s) ? 2 : /[,;:–—-]["'”»)]*$/.test(s) ? 1 : 0);
  }
  const k = (line.value?.duration || 1) / (cum || 1);
  for (const t of out) t.start *= k;
  return out;
});
const wordStarts = computed(() => toks.value.filter((t) => t.w >= 0).map((t) => t.start));
const active = computed(() => {
  if (!pace.value || phase.value === 'ready' || phase.value === 'count') return -1;
  let a = -1;
  for (let i = 0; i < wordStarts.value.length && wordStarts.value[i] <= elapsed.value; i++) a = i;
  return a;
});
const wordEls = new Map<number, HTMLElement>();
const setWordEl = (i: number) => (el: unknown) => { if (el) wordEls.set(i, el as HTMLElement); else wordEls.delete(i); };
watch(active, (i) => {
  const el = wordEls.get(i);
  const b = box.value;
  if (!el || !b) return;
  const top = Math.max(0, el.offsetTop - b.clientHeight * 0.35);
  if (Math.abs(top - b.scrollTop) > 8) b.scrollTo({ top, behavior: 'smooth' });
});


function stop() { if (timer) { clearInterval(timer); timer = null; } }
function reset() { stop(); phase.value = 'ready'; elapsed.value = 0; count.value = 3; box.value?.scrollTo({ top: 0 }); }
function go() {
  reset();
  phase.value = 'count';
  timer = window.setInterval(() => {
    count.value--;
    if (count.value > 0) return;
    stop();
    phase.value = 'run';
    t0 = performance.now();
    timer = window.setInterval(tick, 50);
  }, 800);
}
function tick() {
  elapsed.value = (performance.now() - t0) / 1000;
  const d = line.value?.duration || 1;
  const el = box.value;
  if (!pace.value && el && el.scrollHeight > el.clientHeight) el.scrollTop = Math.min(1, elapsed.value / d) * (el.scrollHeight - el.clientHeight);
  if (elapsed.value > d + 3) { stop(); phase.value = 'done'; }
}
function toggle() { if (phase.value === 'run' || phase.value === 'count') { stop(); phase.value = 'done'; } else go(); }
function move(d: number) {
  const j = idx.value + d;
  if (j >= 0 && j < props.lines.length) { idx.value = j; reset(); }
}
const over = computed(() => !!line.value && elapsed.value > line.value.duration);
const pct = computed(() => (line.value ? Math.min(100, (elapsed.value / line.value.duration) * 100) : 0));

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
  else if (e.key === ' ') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight') move(1);
  else if (e.key === 'ArrowLeft') move(-1);
}
let lock: { release: () => Promise<void> } | null = null;
onMounted(async () => {
  document.addEventListener('keydown', onKey);
  try { lock = await (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen') || null; } catch { /* not allowed (needs https or localhost) */ }
  await nextTick();
});
onUnmounted(() => { stop(); document.removeEventListener('keydown', onKey); lock?.release().catch(() => {}); });
</script>

<template>
  <div class="prompter" role="dialog" aria-modal="true" :aria-label="`Teleprompter: ${line?.label}`">
    <header class="row top">
      <span class="mono small dim">{{ idx + 1 }}/{{ lines.length }}</span>
      <strong class="grow ellipsis">{{ line?.label }}</strong>
      <span class="small dim">{{ line?.duration }} s planned</span>
      <button type="button" class="pbtn" aria-label="Close" @click="emit('close')">✕</button>
    </header>
    <div ref="box" class="text" :class="{ mirror }" @click="toggle">
      <p :style="{ fontSize: size + 'px' }"><template v-for="(t, i) in toks" :key="i"><span
        v-if="t.w >= 0" :ref="setWordEl(t.w)" class="w" :class="{ said: active >= 0 && t.w < active, now: t.w === active }">{{ t.s }}</span><template v-else>{{ t.s }}</template></template></p>
      <div v-if="phase === 'count'" class="count">{{ count }}</div>
    </div>
    <div class="bar" :class="{ over }"><span :style="{ width: pct + '%' }"></span></div>
    <footer class="row ctl">
      <button type="button" class="pbtn" :disabled="idx === 0" @click="move(-1)">‹ Prev</button>
      <button type="button" class="pbtn main" @click="toggle">{{ phase === 'run' || phase === 'count' ? 'Stop' : phase === 'done' ? 'Again' : 'Start' }}</button>
      <span class="time mono" :class="{ over }">{{ elapsed.toFixed(1) }} / {{ line?.duration }} s</span>
      <button type="button" class="pbtn" :disabled="idx === lines.length - 1" @click="move(1)">Next ›</button>
      <span class="grow"></span>
      <button type="button" class="pbtn" aria-label="Smaller text" @click="size = Math.max(24, size - 4)">A−</button>
      <button type="button" class="pbtn" aria-label="Larger text" @click="size = Math.min(120, size + 4)">A+</button>
      <button type="button" class="pbtn" :aria-pressed="pace" title="Highlight the word due now (estimated from the planned duration)" @click="pace = !pace">Pace</button>
      <button type="button" class="pbtn" :aria-pressed="mirror" @click="mirror = !mirror">Mirror</button>
    </footer>
  </div>
</template>

<style scoped>
.prompter { position: fixed; inset: 0; z-index: 50; background: #000; color: #fff; display: flex; flex-direction: column; }
.top { padding: 12px 16px; gap: 12px; border-bottom: 1px solid #222; }
.text { flex: 1; overflow-y: auto; padding: 8vh 6vw; position: relative; cursor: pointer; scrollbar-width: none; }
.text.mirror { transform: scaleX(-1); }
.text p { margin: 0; line-height: 1.3; font-weight: 600; white-space: pre-wrap; }
.w { transition: color .15s, opacity .15s; border-radius: 4px; }
.w.said { opacity: .4; }
.w.now { color: #111; background: #c9a9bd; box-shadow: 0 0 0 3px #c9a9bd; }
.count { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 30vh; font-weight: 800; color: #c9a9bd; background: rgba(0, 0, 0, .55); }
.bar { height: 6px; background: #1a1a1a; }
.bar span { display: block; height: 100%; background: #c9a9bd; transition: width .05s linear; }
.bar.over span { background: #e0a243; }
.ctl { padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); gap: 8px; flex-wrap: wrap; border-top: 1px solid #222; }
.pbtn { background: #1b1b1d; color: #fff; border: 1px solid #333; border-radius: 10px; min-height: 44px; padding: 0 14px; font-size: 15px; }
.pbtn:disabled { opacity: .35; }
.pbtn[aria-pressed='true'] { border-color: #c9a9bd; color: #c9a9bd; }
.pbtn.main { background: #c9a9bd; color: #111; border-color: #c9a9bd; font-weight: 700; min-width: 96px; }
.time { font-size: 15px; color: #bbb; }
.time.over { color: #e0a243; }
</style>
