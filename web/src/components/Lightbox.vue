<script setup lang="ts">
// Full-resolution viewer for the takes board, for images and video clips.
// ←/→ through every take on the board · F real fullscreen (the controls hide when the mouse rests) ·
// images: fit or 100 % (click / Z), drag to pan · videos: Space play/pause, , / . one frame, L loop ·
// A approve · D delete · Esc close.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Asset, Scene } from '../types';
import { fixed, fmtBytes, mediaUrl, runLabel } from '../utils';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{
  items: Asset[];
  rel: string;
  scenes?: Record<string, Scene>;
  leftovers?: Set<string>;
  paused?: boolean; // another dialog (delete) is open on top: ignore keys
}>(), { scenes: () => ({}), leftovers: () => new Set<string>(), paused: false });
const emit = defineEmits<{ 'update:rel': [rel: string]; close: []; approve: [a: Asset]; delete: [a: Asset] }>();

const FPS = 24;
const index = computed(() => props.items.findIndex((a) => a.rel === props.rel));
const asset = computed(() => props.items[index.value] || null);
const isVideo = computed(() => asset.value?.media === 'video');
const scene = computed(() => (asset.value ? props.scenes[asset.value.item] || null : null));
const src = computed(() => (asset.value ? mediaUrl(asset.value.rel) : ''));
const noun = computed(() => (props.items.every((a) => a.media === 'video') ? 'clip' : 'image'));

// The current take disappeared (deleted, filtered out): stay at the same position, or close when nothing is left.
let lastIndex = 0;
watch(index, (i) => { if (i >= 0) lastIndex = i; }, { immediate: true });
watch(() => props.items, (list) => {
  if (index.value >= 0) return;
  if (!list.length) emit('close');
  else emit('update:rel', list[Math.min(lastIndex, list.length - 1)].rel);
});

const go = (d: number) => {
  const n = props.items.length;
  if (n > 1) emit('update:rel', props.items[(index.value + d + n) % n].rel);
};

// Neighbouring images load in the background so stepping through takes is instant (videos stream on demand).
watch(index, (i) => {
  for (const d of [1, -1]) {
    const a = props.items[(i + d + props.items.length) % props.items.length];
    if (a?.media === 'image') new Image().src = mediaUrl(a.rel);
  }
}, { immediate: true });

const natural = ref<{ w: number; h: number; dur?: number } | null>(null);
watch(src, () => { natural.value = null; actual.value = false; });

// ---- images: zoom & pan ----
const stage = ref<HTMLElement | null>(null);
const img = ref<HTMLImageElement | null>(null);
const actual = ref(false);
function onImgLoad() { if (img.value) natural.value = { w: img.value.naturalWidth, h: img.value.naturalHeight }; }

async function toggleZoom(e?: MouseEvent) {
  const el = img.value;
  const box = stage.value;
  if (!el || !box || isVideo.value) return;
  // Keep the clicked point (or the centre) under the cursor when switching to 100 %.
  const r = el.getBoundingClientRect();
  const fx = e ? (e.clientX - r.left) / r.width : 0.5;
  const fy = e ? (e.clientY - r.top) / r.height : 0.5;
  const sr = box.getBoundingClientRect();
  const px = e ? e.clientX - sr.left : sr.width / 2;
  const py = e ? e.clientY - sr.top : sr.height / 2;
  actual.value = !actual.value;
  await nextTick();
  if (actual.value) {
    box.scrollLeft = fx * el.offsetWidth - px + el.offsetLeft;
    box.scrollTop = fy * el.offsetHeight - py + el.offsetTop;
  }
}

let drag: { x: number; y: number; sl: number; st: number; moved: boolean } | null = null;
function onDown(e: PointerEvent) {
  if (!actual.value || !stage.value) return;
  drag = { x: e.clientX, y: e.clientY, sl: stage.value.scrollLeft, st: stage.value.scrollTop, moved: false };
  stage.value.setPointerCapture(e.pointerId);
}
function onMove(e: PointerEvent) {
  if (!drag || !stage.value) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
  stage.value.scrollLeft = drag.sl - dx;
  stage.value.scrollTop = drag.st - dy;
}
function onUp() { setTimeout(() => { drag = null; }); }
function onImgClick(e: MouseEvent) { if (!drag?.moved) toggleZoom(e); }

// ---- videos ----
const vid = ref<HTMLVideoElement | null>(null);
const loop = ref(localStorage.getItem('vs.lightbox.loop') !== '0');
watch(loop, (v) => localStorage.setItem('vs.lightbox.loop', v ? '1' : '0'));
function onMeta() { if (vid.value) natural.value = { w: vid.value.videoWidth, h: vid.value.videoHeight, dur: vid.value.duration }; }
function playPause() { const v = vid.value; if (v) { if (v.paused) v.play(); else v.pause(); } }
function step(frames: number) {
  const v = vid.value;
  if (!v) return;
  v.pause();
  v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + frames / FPS));
}

// ---- fullscreen (Fullscreen API on the whole viewer; controls hide while the mouse rests) ----
const panel = ref<HTMLElement | null>(null);
const fullscreen = ref(false);
const idle = ref(false);
let idleTimer: ReturnType<typeof setTimeout> | null = null;
function wake() {
  idle.value = false;
  if (idleTimer) clearTimeout(idleTimer);
  if (fullscreen.value) idleTimer = setTimeout(() => { idle.value = true; }, 2500);
}
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await panel.value?.requestFullscreen();
  } catch { /* refused (e.g. not from a user gesture): stay windowed */ }
}
function onFullscreenChange() {
  fullscreen.value = document.fullscreenElement === panel.value;
  wake();
}

// ---- keyboard ----
function onKey(e: KeyboardEvent) {
  if (props.paused || e.metaKey || e.ctrlKey || e.altKey) return;
  const a = asset.value;
  const k = e.key.toLowerCase();
  wake();
  if (e.key === 'Escape') { if (actual.value) actual.value = false; else if (!document.fullscreenElement) emit('close'); }
  else if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowLeft') go(-1);
  else if (k === 'f') toggleFullscreen();
  else if (e.key === ' ') { if (isVideo.value) playPause(); else toggleZoom(); }
  else if (k === 'z' && !isVideo.value) toggleZoom();
  else if (e.key === ',' && isVideo.value) step(-1);
  else if (e.key === '.' && isVideo.value) step(1);
  else if (k === 'l' && isVideo.value) loop.value = !loop.value;
  else if (k === 'a' && a && !a.approved) emit('approve', a);
  else if ((k === 'd' || e.key === 'Delete' || e.key === 'Backspace') && a && !a.approved) emit('delete', a);
  else return;
  e.preventDefault();
}
let lastFocus: HTMLElement | null = null;
onMounted(() => {
  lastFocus = document.activeElement as HTMLElement | null;
  document.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.body.style.overflow = 'hidden';
  panel.value?.focus();
});
onUnmounted(() => {
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  if (idleTimer) clearTimeout(idleTimer);
  if (document.fullscreenElement === panel.value) document.exitFullscreen().catch(() => {});
  document.body.style.overflow = '';
  lastFocus?.focus?.();
});

const keysHint = computed(() => (isVideo.value
  ? '← → browse · Space play/pause · , . one frame · L loop · F fullscreen · A approve · D delete · Esc close'
  : '← → browse · click or Z: 100 % · drag to pan · F fullscreen · A approve · D delete · Esc close'));
</script>

<template>
  <Teleport to="body">
    <div ref="panel" class="lightbox" :class="{ fs: fullscreen, idle: fullscreen && idle }" role="dialog" aria-modal="true"
      :aria-label="asset ? `Preview of ${asset.name}` : 'Preview'" tabindex="-1" @mousemove="wake">
      <header class="lb-bar chrome">
        <div class="lb-who">
          <strong>{{ asset?.item }}</strong>
          <span v-if="asset" class="mono">{{ runLabel(asset) }}</span>
          <span v-if="asset" class="mono dim">s{{ asset.seed }}</span>
          <span v-if="asset?.approved" class="tag ok"><Icon name="check" :size="12" :stroke="3" /> Approved</span>
          <span v-else-if="asset && leftovers.has(asset.rel)" class="tag plain">leftover</span>
          <span v-else-if="asset" class="tag warn">to review</span>
          <span v-if="scene?.line" class="lb-lyric ellipsis">“{{ scene.line }}”</span>
        </div>
        <span class="grow"></span>
        <span class="tiny dim nowrap">{{ index + 1 }} / {{ items.length }}</span>
        <span v-if="natural" class="tiny dim nowrap mono">
          {{ natural.w }}×{{ natural.h }}<template v-if="natural.dur"> · {{ fixed(natural.dur) }} s<template v-if="scene"> (scene {{ fixed(scene.duration) }} s)</template></template> · {{ fmtBytes(asset?.size) }}
        </span>
        <button v-if="isVideo" type="button" class="btn sm" :aria-pressed="loop" title="Loop the clip (L)" @click="loop = !loop">{{ loop ? 'Loop on' : 'Loop off' }}</button>
        <button v-else type="button" class="btn sm" :aria-pressed="actual" title="Fit to screen / 100 % (Z)" @click="toggleZoom()">{{ actual ? 'Fit' : '100 %' }}</button>
        <button type="button" class="btn sm" :aria-pressed="fullscreen" :title="fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'" @click="toggleFullscreen">
          <Icon :name="fullscreen ? 'shrink' : 'expand'" :size="14" />
        </button>
        <a class="btn sm" :href="src" target="_blank" rel="noopener" title="Open the original in a new tab"><Icon name="external" :size="14" /></a>
        <template v-if="asset && !asset.approved">
          <button type="button" class="btn sm danger" title="Delete from the ComfyUI share (D)" @click="emit('delete', asset)"><Icon name="trash" :size="14" /></button>
          <button type="button" class="btn sm ok solid" title="Approve (A)" @click="emit('approve', asset)"><Icon name="check" :size="14" :stroke="2.6" /> Approve</button>
        </template>
        <button type="button" class="btn sm ghost icon" aria-label="Close (Esc)" @click="emit('close')"><Icon name="x" :size="16" /></button>
      </header>

      <div ref="stage" class="lb-stage" :class="{ actual }" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp"
        @click.self="!actual && !fullscreen && emit('close')">
        <video v-if="asset && isVideo" ref="vid" :key="src" :src="src" controls autoplay playsinline :loop="loop" @loadedmetadata="onMeta"></video>
        <img v-else-if="asset" ref="img" :key="src" :src="src" :alt="asset.name" draggable="false" @load="onImgLoad" @click="onImgClick">
      </div>

      <button v-if="items.length > 1" type="button" class="lb-nav prev chrome" :aria-label="`Previous ${noun} (←)`" @click="go(-1)"><Icon name="chevron" :size="22" /></button>
      <button v-if="items.length > 1" type="button" class="lb-nav next chrome" :aria-label="`Next ${noun} (→)`" @click="go(1)"><Icon name="chevron" :size="22" /></button>
      <p class="lb-keys tiny dim chrome">{{ keysHint }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
/* Below Modal (50) so the delete confirmation opens on top; below Toasts (60). */
.lightbox { position: fixed; inset: 0; z-index: 45; background: #050607; display: flex; flex-direction: column; outline: none; }
.lb-bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid #1f2125; flex-wrap: wrap; }
.lb-who { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 0 1 auto; font-size: 13px; }
.lb-lyric { color: var(--text-2); font-style: italic; max-width: 40vw; }
.lb-stage { flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; padding: 16px 64px; }
.lb-stage img, .lb-stage video { max-width: 100%; max-height: 100%; object-fit: contain; user-select: none; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6); background: #000; }
.lb-stage img { cursor: zoom-in; }
.lb-stage video { width: 100%; height: 100%; }
.lb-stage.actual { overflow: auto; display: block; padding: 0; cursor: grab; }
.lb-stage.actual:active { cursor: grabbing; }
.lb-stage.actual img { max-width: none; max-height: none; cursor: zoom-out; margin: auto; display: block; }
.lb-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 44px; height: 64px; border: 0; border-radius: 10px; background: rgba(20, 21, 24, 0.7); color: #e8e9ec; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.lb-nav:hover { background: rgba(40, 42, 48, 0.9); }
.prev { left: 10px; }
.prev :deep(svg) { transform: rotate(180deg); }
.next { right: 10px; }
.lb-keys { text-align: center; padding: 6px 0 10px; margin: 0; }

/* Fullscreen: the media fills the screen; header and hints float over it and fade out while the mouse rests. */
.fs { background: #000; }
.fs .lb-bar { position: absolute; top: 0; left: 0; right: 0; z-index: 2; background: linear-gradient(rgba(0, 0, 0, 0.75), rgba(0, 0, 0, 0)); border-bottom: 0; padding-bottom: 28px; }
.fs .lb-keys { display: none; } /* would cover the video controls; the header's buttons carry titles */
.fs .lb-stage { padding: 0; }
.fs .lb-stage img, .fs .lb-stage video { box-shadow: none; }
.fs .lb-stage video { height: calc(100% - 4px); }
.chrome { transition: opacity 0.25s; }
.idle .chrome { opacity: 0; pointer-events: none; }
.idle { cursor: none; }
</style>
