<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { ActivityEntry } from '../types';
import { api } from '../api';
import { live, onLive } from '../live';
import { ago, dateTime, runOfName } from '../utils';
import QueueList from '../components/QueueList.vue';
import ActivityList from '../components/ActivityList.vue';

const activity = ref<ActivityEntry[]>([]);
const project = ref('');
const projects = computed(() => [...new Set(activity.value.map((e) => e.project))].sort());
const shown = computed(() => (project.value ? activity.value.filter((e) => e.project === project.value) : activity.value));
const jobs = computed(() => Object.values(live.jobs));

async function load() { activity.value = await api<ActivityEntry[]>('/api/activity?limit=300').catch(() => []); }
onMounted(load);
const off = onLive('project.changed', (m) => { if (m.parts.includes('approved') || m.parts.includes('spec') || m.parts.includes('personas')) load(); });
onUnmounted(off);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="titles">
        <h1>Queue &amp; activity</h1>
        <span class="muted">Live from ComfyUI. Progress is estimated from the duration of recent renders of the same kind.</span>
      </div>
    </div>
    <div class="cols">
      <section class="card pad stack">
        <h2>Queue</h2>
        <QueueList />
        <template v-if="jobs.length">
          <h3>Server jobs</h3>
          <div v-for="j in jobs" :key="j.id" class="row small"><span class="dot warn"></span>{{ j.label }} <span class="dim">· started {{ ago(j.startedAt, live.now) }}</span></div>
        </template>
      </section>
      <section class="card pad stack">
        <h2>Recent renders</h2>
        <p class="tiny dim">Since the dashboard server started.</p>
        <div v-for="r in live.renders" :key="r.promptId + r.at" class="render">
          <span class="tag" :class="r.state === 'success' ? 'ok' : r.state === 'error' ? 'danger' : 'plain'">{{ r.state }}</span>
          <div class="stack tight grow">
            <RouterLink v-if="r.project" :to="r.project === '_globals' ? `/personas/${r.item}` : `/p/${r.project}/${r.kind}`" class="small">
              {{ r.project === '_globals' ? 'persona' : r.project }} · {{ r.kind }} {{ r.item }} {{ runOfName(r.name) }}
            </RouterLink>
            <span v-else class="small muted">Workflow from outside videostudio</span>
            <span class="tiny dim">{{ dateTime(r.at) }}<template v-if="r.seconds"> · {{ r.seconds }} s</template></span>
            <span v-if="r.error" class="tiny dangerc mono pre">{{ r.error }}</span>
          </div>
        </div>
        <p v-if="!live.renders.length" class="small dim">None yet.</p>
      </section>
      <section class="card pad stack">
        <div class="row">
          <h2 class="grow">Approvals log</h2>
          <label class="sr-only" for="actp">Project</label>
          <select id="actp" v-model="project" class="select sm">
            <option value="">All projects</option>
            <option v-for="p in projects" :key="p" :value="p">{{ p === '_globals' ? 'personas' : p }}</option>
          </select>
        </div>
        <ActivityList :entries="shown" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.cols { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
.cols > .card { flex: 1 1 340px; min-width: 0; }
.render { display: flex; gap: 10px; align-items: flex-start; border-top: 1px solid #1f2125; padding-top: 10px; }
.tight { gap: 2px; min-width: 0; }
.dangerc { color: var(--danger-text); }
.select.sm { width: auto; padding: 4px 8px; }
</style>
