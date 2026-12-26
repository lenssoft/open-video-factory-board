<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { data } from '../stores';
import { live, progressOf } from '../live';
import { projectStatus } from '../pipeline';
import { api } from '../api';
import Icon from './Icon.vue';

const route = useRoute();
const filter = ref('');
const search = ref<HTMLInputElement | null>(null);
const comfyUrl = ref('');

// Done (archived) projects stay out of the list, but a search still finds them.
const doneCount = computed(() => data.projects.filter((p) => p.archived).length);
const projects = computed(() => {
  const q = filter.value.trim().toLowerCase();
  return data.projects
    .filter((p) => (q ? p.slug.includes(q) || String(p.title).toLowerCase().includes(q) : !p.archived))
    .map((p) => ({ ...p, st: projectStatus(p), clip: p.publishTo ? p.publishTo.replace(/^globals\//, '').replace(/s$/, '') : null }))
    .sort((a, b) => (a.clip ? 1 : 0) - (b.clip ? 1 : 0) || a.slug.localeCompare(b.slug));
});

const running = computed(() => live.queue.running[0] || null);
const runningProgress = computed(() => (running.value ? progressOf(running.value) : null));
const activeSlug = computed(() => (String(route.path).startsWith('/p/') ? route.params.slug : null));
const isActive = (prefix: string) => String(route.path).startsWith(prefix);

const onKey = (e: KeyboardEvent) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.value?.focus(); }
};
onMounted(async () => {
  document.addEventListener('keydown', onKey);
  try { comfyUrl.value = (await api<{ comfyUrl: string }>('/api/status')).comfyUrl; } catch { /* offline */ }
});
onUnmounted(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <nav class="side" aria-label="Studio">
    <RouterLink to="/" class="brand">
      <span class="logo"><Icon name="play" :size="14" /></span>
      <span>videostudio</span>
    </RouterLink>

    <section class="status" aria-label="Server status">
      <div class="row">
        <span class="dot" :class="live.status.comfy ? 'ok' : live.status.comfy === false ? 'danger' : 'idle'"></span>
        <strong class="small">{{ live.status.comfy ? 'ComfyUI online' : live.status.comfy === false ? 'ComfyUI offline' : 'ComfyUI …' }}</strong>
        <span class="grow"></span>
        <span v-if="!live.connected" class="tag warn" title="Live updates paused, reconnecting">offline</span>
      </div>
      <div v-if="live.status.audiocpp !== null" class="row">
        <span class="dot" :class="live.status.audiocpp ? 'ok' : 'idle'"></span>
        <span class="small">{{ live.status.audiocpp ? 'audio.cpp online' : 'audio.cpp offline' }}</span>
      </div>
      <RouterLink to="/queue" class="qline">
        <span>Queue</span>
        <span v-if="live.queue.running.length || live.queue.pending.length" class="warnc">
          {{ live.queue.running.length }} running · {{ live.queue.pending.length }} waiting
        </span>
        <span v-else class="dim">idle</span>
      </RouterLink>
      <div v-if="running" class="bar" :title="running.name || 'other workflow'">
        <span :style="{ width: (runningProgress?.pct ?? 8) + '%' }"></span>
      </div>
      <div class="row tiny">
        <span class="dim">Share</span><span class="grow"></span>
        <span :class="live.status.share ? 'okc' : 'dangerc'">{{ live.status.share ? 'mounted' : live.status.share === false ? 'not mounted' : '…' }}</span>
      </div>
    </section>

    <label class="search">
      <Icon name="search" :size="14" />
      <span class="sr-only">Filter projects</span>
      <input ref="search" v-model="filter" type="search" placeholder="Jump to project…" @keydown.esc="filter = ''">
      <kbd>⌘K</kbd>
    </label>

    <section class="group">
      <div class="ghead">
        <span class="label">Projects</span>
        <RouterLink to="/" class="all">All</RouterLink>
      </div>
      <RouterLink v-for="p in projects" :key="p.slug" :to="`/p/${p.slug}`" class="item" :class="{ on: activeSlug === p.slug }">
        <span class="dot" :class="p.st.tone"></span>
        <span class="txt">
          <span class="ellipsis">{{ p.title }}</span>
          <span class="tiny dim ellipsis">{{ p.st.text }}<template v-if="p.st.leftovers"> · {{ p.st.leftovers }} leftovers</template></span>
        </span>
        <span v-if="p.archived" class="tag plain">DONE</span>
        <span v-else-if="p.clip" class="tag plain">{{ p.clip.toUpperCase() }}</span>
      </RouterLink>
      <RouterLink v-if="doneCount && !filter.trim()" :to="{ path: '/', query: { tab: 'done' } }" class="tiny dim pad done-link">{{ doneCount }} done, hidden</RouterLink>
      <p v-if="data.loaded && !projects.length" class="tiny dim pad">No match.</p>
    </section>

    <section class="group">
      <span class="label ghead">Globals</span>
      <RouterLink to="/personas" class="item" :class="{ on: isActive('/personas') }">
        <Icon name="user" :size="16" /><span class="grow">Personas</span><span class="dim small">{{ data.personas?.length ?? '' }}</span>
      </RouterLink>
      <RouterLink to="/clips" class="item" :class="{ on: isActive('/clips') }">
        <Icon name="film" :size="16" /><span class="grow">Intros &amp; outros</span>
        <span class="dim small">{{ data.clips ? data.clips.intros.length + data.clips.outros.length : '' }}</span>
      </RouterLink>
    </section>

    <section class="group">
      <span class="label ghead">Library</span>
      <RouterLink to="/templates" class="item" :class="{ on: isActive('/templates') }">
        <Icon name="layers" :size="16" /><span class="grow">Workflow templates</span><span class="dim small">{{ data.templates?.length ?? '' }}</span>
      </RouterLink>
      <RouterLink to="/transitions" class="item" :class="{ on: isActive('/transitions') }">
        <Icon name="film" :size="16" /><span class="grow">Transition recipes</span>
      </RouterLink>
      <RouterLink to="/queue" class="item" :class="{ on: isActive('/queue') }">
        <Icon name="clock" :size="16" /><span class="grow">Queue &amp; activity</span>
        <span class="dim small">{{ live.queue.running.length + live.queue.pending.length || '' }}</span>
      </RouterLink>
    </section>

    <footer class="foot">
      <a v-if="comfyUrl" :href="comfyUrl" target="_blank" rel="noopener" class="row small ext"><Icon name="external" :size="14" /> Open ComfyUI</a>
    </footer>
  </nav>
</template>

<style scoped>
.side { width: 100%; min-height: 100%; background: var(--panel); display: flex; flex-direction: column; gap: 18px; padding: 16px 12px; }
.brand { display: flex; align-items: center; gap: 10px; padding: 4px 6px; color: var(--text); text-decoration: none; font-size: 15px; font-weight: 700; }
.logo { width: 28px; height: 28px; border-radius: 7px; background: var(--accent); color: var(--accent-ink); display: flex; align-items: center; justify-content: center; }
.status { background: var(--surface-2); border: 1px solid #25282d; border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.qline { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); text-decoration: none; }
.warnc { color: var(--warn); font-weight: 600; }
.okc { color: var(--ok-text); }
.dangerc { color: var(--danger-text); }
.search { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 10px; background: var(--bg); border: 1px solid #25282d; border-radius: 8px; color: var(--dim); }
.search input { flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: var(--text); }
.search input::-webkit-search-cancel-button { display: none; }
kbd { font-family: inherit; font-size: 11px; border: 1px solid var(--line-2); border-radius: 4px; padding: 1px 5px; }
.group { display: flex; flex-direction: column; gap: 2px; }
.ghead { display: flex; align-items: center; padding: 0 8px 6px; }
.all { margin-left: auto; font-size: 12px; color: var(--muted); text-decoration: none; }
.item { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 4px 8px; border-radius: 8px; color: var(--text-2); text-decoration: none; }
.item:hover { background: #1a1c20; color: var(--text); }
.item.on { background: var(--hover); color: #f4f5f7; box-shadow: inset 0 0 0 1px #30343b; }
.item > svg { color: var(--muted); flex: none; }
.txt { display: flex; flex-direction: column; min-width: 0; flex: 1; font-weight: 500; }
.pad { padding: 4px 8px; }
.done-link { text-decoration: none; }
.done-link:hover { color: var(--text-2); }
.foot { margin-top: auto; border-top: 1px solid var(--line); padding: 12px 8px 0; }
.ext { color: var(--muted); text-decoration: none; min-height: 32px; }
</style>
