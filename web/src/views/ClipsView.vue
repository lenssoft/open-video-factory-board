<script setup lang="ts">
import { onMounted } from 'vue';
import { data, loadCounts } from '../stores';
import { dateTime, fmtBytes } from '../utils';

onMounted(loadCounts);
const sections = [
  { key: 'intros', label: 'Intros' },
  { key: 'outros', label: 'Outros' },
] as const;
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="titles">
        <span class="crumbs">Globals</span>
        <h1>Intros &amp; outros</h1>
        <span class="muted">The newest clip is the default. A project picks another with <span class="mono">edit.intro</span> / <span class="mono">edit.outro</span> in project.yaml, or sets <span class="mono">none</span>. Clip projects publish here when their video is approved.</span>
      </div>
    </div>
    <template v-if="data.clips">
      <section v-for="s in sections" :key="s.key" class="stack">
        <div class="row wrap">
          <h2>{{ s.label }}</h2>
          <span v-if="data.clips.optedOut[s.key].length" class="tiny dim">Off in: {{ data.clips.optedOut[s.key].join(', ') }}</span>
        </div>
        <div class="grid">
          <article v-for="c in data.clips[s.key]" :key="c.name" class="clip" :class="{ def: c.isDefault }">
            <video :src="c.url" controls preload="metadata" playsinline></video>
            <div class="stack info">
              <div class="row">
                <span v-if="c.isDefault" class="tag ok">default</span>
                <span class="tiny dim">{{ fmtBytes(c.size) }} · {{ dateTime(c.mtime) }}</span>
              </div>
              <span class="mono tiny dim ellipsis" :title="c.name">{{ c.name }}</span>
              <span v-if="c.pinnedBy.length" class="tiny muted">Pinned by {{ c.pinnedBy.join(', ') }}</span>
            </div>
          </article>
          <p v-if="!data.clips[s.key].length" class="empty">No {{ s.key }} yet.</p>
        </div>
      </section>
    </template>
    <p v-else class="dim">Loading…</p>
  </div>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.clip { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.clip.def { border-color: var(--ok-line); }
.clip video { width: 100%; aspect-ratio: 16 / 9; background: #08090a; }
.info { padding: 10px 12px 12px; gap: 5px; }
</style>
