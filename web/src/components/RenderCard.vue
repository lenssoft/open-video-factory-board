<script setup lang="ts">
import { computed } from 'vue';
import type { QueueItem } from '../types';
import { progressOf } from '../live';
import { fmtClock, runOfName } from '../utils';

const props = defineProps<{ q: QueueItem; position?: number }>();
const p = computed(() => progressOf(props.q));
</script>

<template>
  <article class="render" :class="q.state">
    <div class="box">
      <template v-if="q.state === 'running'">
        <span class="title">Rendering on ComfyUI<span v-if="p?.pct != null"> · ~{{ p.pct }}%</span></span>
        <div class="bar wide"><span :style="{ width: (p?.pct ?? 6) + '%' }"></span></div>
        <span class="tiny dim">
          {{ fmtClock(p?.elapsed) }} elapsed<span v-if="p?.left != null"> · about {{ fmtClock(p.left) }} left</span>
        </span>
      </template>
      <template v-else>
        <span class="title dimmed">Waiting in queue<span v-if="position"> · #{{ position }}</span></span>
      </template>
    </div>
    <footer class="mono small">{{ runOfName(q.name) }} <span class="dim">s{{ q.seed }}</span></footer>
  </article>
</template>

<style scoped>
.render { border: 1px dashed #6b5428; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; background: #121214; }
.render.pending { border-color: var(--line-2); }
.box { aspect-ratio: 16 / 9; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 12px; text-align: center; }
.title { color: var(--warn-text); font-weight: 600; font-size: 12px; }
.title.dimmed { color: var(--muted); }
.wide { width: 60%; }
footer { padding: 12px 10px; min-height: 46px; display: flex; align-items: center; gap: 8px; }
</style>
