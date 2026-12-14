<script setup lang="ts">
import type { ActivityEntry } from '../types';
import { ago, dateTime } from '../utils';

defineProps<{ entries: ActivityEntry[] }>();

function text(e: ActivityEntry): string {
  const run = e.run != null ? ` r${String(e.run).padStart(2, '0')} v${e.variant}` : '';
  if (e.kind === 'lyrics') return 'Lyrics approved';
  if (e.kind === 'project') return e.action === 'archive' ? 'Marked done (hidden from the sidebar)' : 'Reopened';
  if (e.kind === 'scenes') return `Scene script approved${e.count ? ` · ${e.count} scenes` : ''}`;
  if (e.action === 'delete') return `Deleted ${e.kind} ${e.item ?? ''}${run}`;
  return `Approved ${e.kind} ${e.item ?? ''}${run}`;
}
const tone = (e: ActivityEntry) => (e.action === 'delete' ? 'danger' : e.kind === 'project' ? 'idle' : e.kind === 'lyrics' || e.kind === 'scenes' ? 'accent' : 'ok');
</script>

<template>
  <ul class="act">
    <li v-for="(e, i) in entries" :key="i">
      <span class="dot" :class="tone(e)"></span>
      <div class="stack tight">
        <span>{{ text(e) }}</span>
        <span class="tiny dim">
          <RouterLink v-if="e.project !== '_globals'" :to="`/p/${e.project}`">{{ e.project }}</RouterLink>
          <RouterLink v-else-if="e.item" :to="`/personas/${e.item}`">persona {{ e.item }}</RouterLink>
          · <span :title="dateTime(e.at)">{{ ago(e.at) }}</span>
        </span>
      </div>
    </li>
    <li v-if="!entries.length" class="small dim">No activity yet.</li>
  </ul>
</template>

<style scoped>
.act { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.act li { display: flex; gap: 10px; align-items: flex-start; }
.act .dot { margin-top: 6px; }
.dot.accent { background: var(--accent); }
.tight { gap: 2px; }
.act a { color: var(--muted); }
</style>
