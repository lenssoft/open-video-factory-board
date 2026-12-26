<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import Sidebar from './components/Sidebar.vue';
import Toasts from './components/Toasts.vue';
import { live, onLive } from './live';
import { loadCounts, loadProjects, toast } from './stores';
import { runOfName } from './utils';

const offs = [
  onLive('render', (r) => {
    const what = r.name ? `${r.project} · ${r.kind} ${r.item} ${runOfName(r.name)}` : 'Workflow';
    if (r.state === 'success') toast(`${what} finished${r.seconds ? ` in ${r.seconds} s` : ''}`);
    else if (r.state === 'error') toast(`${what} failed`, { tone: 'error', timeout: 15000, detail: r.error });
    else toast(`${what} was cancelled`, { tone: 'warn' });
  }),
  onLive('job', ({ job }) => {
    if (job.state === 'error') toast(`${job.label} failed`, { tone: 'error', timeout: 15000, detail: job.log });
  }),
];
onMounted(() => { loadProjects(); loadCounts(); });
const route = useRoute();
const bare = computed(() => !!route.meta.bare);
onUnmounted(() => offs.forEach((f) => f()));
</script>

<template>
  <div class="shell">
    <aside v-if="!bare" class="side-wrap"><Sidebar /></aside>
    <div class="main">
      <div v-if="live.status.share === false" class="banner">
        The ComfyUI share isn't mounted, so only takes kept on this machine (audio.cpp) are listed. Mount the ComfyUI folder and point COMFY_SHARE in .env at it; this page updates by itself.
      </div>
      <div v-else-if="live.everConnected && !live.connected" class="banner">Live updates paused, reconnecting to the dashboard server…</div>
      <RouterView />
    </div>
    <Toasts />
  </div>
</template>

<style scoped>
.shell { display: flex; flex-wrap: wrap; min-height: 100vh; }
.side-wrap { flex: 1 1 248px; max-width: 100%; background: var(--panel); border-right: 1px solid var(--line); }
.main { flex: 999 1 600px; min-width: 0; display: flex; flex-direction: column; }
.banner { background: #2a2416; border-bottom: 1px solid #5a4a2a; color: var(--warn-text); padding: 9px 28px; font-size: 12px; }
@media (min-width: 900px) {
  .side-wrap { flex: 0 0 248px; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
}
</style>
