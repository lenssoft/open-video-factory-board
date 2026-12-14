<script setup lang="ts">
import { computed } from 'vue';
import { live, progressOf } from '../live';
import { fmtClock, runOfName } from '../utils';

const props = withDefaults(defineProps<{ limit?: number }>(), { limit: 50 });
const items = computed(() => [...live.queue.running, ...live.queue.pending].slice(0, props.limit));
const more = computed(() => live.queue.running.length + live.queue.pending.length - items.value.length);
</script>

<template>
  <div class="qlist">
    <div v-for="q in items" :key="q.promptId" class="qi" :class="q.state">
      <div class="row">
        <span class="tag" :class="q.state === 'running' ? 'warn' : 'plain'">
          {{ q.state === 'running' ? `RUNNING${progressOf(q)?.pct != null ? ` · ~${progressOf(q)!.pct}%` : ''}` : `WAITING · #${q.number}` }}
        </span>
        <span class="grow"></span>
        <span v-if="q.state === 'running'" class="tiny dim mono">{{ fmtClock(progressOf(q)?.elapsed) }}</span>
      </div>
      <template v-if="q.project">
        <RouterLink :to="q.project === '_globals' ? `/personas/${q.item}` : `/p/${q.project}/${q.kind}`" class="small name">
          {{ q.project === '_globals' ? 'persona' : q.project }} · {{ q.kind }} <strong>{{ q.item }}</strong> {{ runOfName(q.name) }}
        </RouterLink>
        <span class="mono tiny dim ellipsis">{{ q.name }}</span>
      </template>
      <span v-else class="small muted">Workflow from outside videostudio</span>
      <div v-if="q.state === 'running'" class="bar"><span :style="{ width: (progressOf(q)?.pct ?? 6) + '%' }"></span></div>
    </div>
    <p v-if="!items.length" class="small dim">{{ live.status.comfy === false ? 'ComfyUI is unreachable.' : 'Nothing queued.' }}</p>
    <p v-if="more > 0" class="tiny dim">+ {{ more }} more waiting</p>
  </div>
</template>

<style scoped>
.qlist { display: flex; flex-direction: column; gap: 8px; }
.qi { display: flex; flex-direction: column; gap: 6px; background: #0f1012; border: 1px solid #1f2125; border-radius: 8px; padding: 10px 12px; min-width: 0; }
.name { color: var(--text); text-decoration: none; }
</style>
