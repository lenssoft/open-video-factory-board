<script setup lang="ts">
import { computed } from 'vue';
import type { Scene, SceneState } from '../types';
import { fmtClock } from '../utils';

const props = defineProps<{ scenes: Scene[]; states: Record<string, SceneState>; focus: string | null; label: string }>();
const emit = defineEmits<{ pick: [id: string] }>();

const total = computed(() => Math.max(1, ...props.scenes.map((s) => s.start + s.duration)));
const ticks = computed(() => {
  const step = total.value > 150 ? 30 : 15;
  const out: number[] = [];
  for (let t = 0; t <= total.value; t += step) out.push(t);
  return out;
});
const segs = computed(() => props.scenes.map((s, i) => ({
  id: s.id,
  num: s.id.replace(/^sc/, '') || String(i + 1),
  left: `${(s.start / total.value) * 100}%`,
  width: `calc(${(s.duration / total.value) * 100}% - 2px)`,
  state: props.states[s.id] || 'missing',
})));
const stateText: Record<SceneState, string> = {
  approved: 'approved', leftover: 'approved, leftover takes', pending: 'takes to review', rendering: 'rendering', missing: 'nothing approved',
};
</script>

<template>
  <section class="strip card" aria-label="Song timeline">
    <div class="row wrap head">
      <strong class="small">Song timeline</strong>
      <span class="mono tiny dim">{{ label }}</span>
      <span class="grow"></span>
      <span class="legend"><i class="k approved"></i>Approved</span>
      <span class="legend"><i class="k leftover"></i>Leftovers</span>
      <span class="legend"><i class="k pending"></i>To review</span>
      <span class="legend"><i class="k rendering"></i>Rendering</span>
      <span class="legend"><i class="k missing"></i>Missing</span>
    </div>
    <div class="track">
      <button v-for="s in segs" :key="s.id" type="button" class="seg" :class="[s.state, { focus: focus === s.id }]"
        :style="{ left: s.left, width: s.width }" :aria-label="`${s.id}: ${stateText[s.state]}`" :title="`${s.id}: ${stateText[s.state]}`"
        @click="emit('pick', s.id)">{{ s.num }}</button>
    </div>
    <div class="ticks mono">
      <span v-for="t in ticks" :key="t" :style="{ left: `${(t / total) * 100}%` }">{{ fmtClock(t) }}</span>
    </div>
  </section>
</template>

<style scoped>
.strip { padding: 14px 16px 12px; display: flex; flex-direction: column; gap: 10px; }
.head { gap: 12px; }
.legend { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--muted); }
.k { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.track { position: relative; height: 34px; background: var(--bg); border-radius: 6px; overflow: hidden; }
.seg { position: absolute; top: 3px; bottom: 3px; border: 0; border-radius: 4px; padding: 0; cursor: pointer; font-family: var(--mono); font-size: 10px; color: #d7f5e6; overflow: hidden; }
.approved, .seg.approved { background: var(--ok-fill); }
.leftover, .seg.leftover { background: var(--ok-fill); box-shadow: inset 0 3px 0 var(--warn); }
.pending, .seg.pending { background: #4a3a1c; color: var(--warn-text); }
.rendering, .seg.rendering { background: #1e1a12; box-shadow: inset 0 0 0 1px var(--warn); color: var(--warn-text); }
.missing, .seg.missing { background: #1d1f23; box-shadow: inset 0 0 0 1px var(--line-2); color: var(--dim); }
.seg.focus { outline: 2px solid var(--accent); outline-offset: 0; z-index: 1; }
.ticks { position: relative; height: 14px; font-size: 10px; color: var(--dim); }
.ticks span { position: absolute; transform: translateX(-50%); }
.ticks span:first-child { transform: none; }
</style>
