<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { ActivityEntry, ProjectSummary } from '../types';
import { api, errorText, post } from '../api';
import { onLive } from '../live';
import { data, loadProjects, toast } from '../stores';
import { pipelineSteps, projectStatus } from '../pipeline';
import { fmtBytes } from '../utils';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';
import QueueList from '../components/QueueList.vue';
import ActivityList from '../components/ActivityList.vue';

const router = useRouter();
const route = useRoute();
type Tab = 'all' | 'progress' | 'cut' | 'clips' | 'done';
const tab = ref<Tab>(route.query.tab === 'done' ? 'done' : 'all');
watch(() => route.query.tab, (t) => { if (t === 'done') tab.value = 'done'; });
const activity = ref<ActivityEntry[]>([]);

const cards = computed(() => data.projects.map((p) => ({ p, steps: pipelineSteps(p), st: projectStatus(p) })));
const isClip = (p: ProjectSummary) => !!p.publishTo;
const tabs = computed(() => {
  const c = cards.value.filter((x) => !x.p.archived);
  const progress = c.filter((x) => !isClip(x.p) && x.steps.some((s) => !s.done && s.key !== 'cut'));
  const cut = c.filter((x) => !isClip(x.p) && x.steps.length && x.steps.every((s) => s.done || s.key === 'cut'));
  return { all: c, progress, cut, clips: c.filter((x) => isClip(x.p)), done: cards.value.filter((x) => x.p.archived) } satisfies Record<Tab, unknown[]>;
});
const tabLabels: { key: Tab; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'progress', label: 'In progress' }, { key: 'cut', label: 'Ready to cut / done' }, { key: 'clips', label: 'Reusable clips' }, { key: 'done', label: 'Done' },
];
const nextAction = (x: (typeof cards.value)[number]) => x.steps.find((s) => !s.done) || null;

// ---- cleanup ----
const KINDS = ['music', 'keyframe', 'video'] as const;
const cleanupRows = computed(() => data.projects
  .filter((p) => p.takes && KINDS.some((k) => p.takes?.[k]?.leftovers))
  .map((p) => ({
    slug: p.slug,
    counts: Object.fromEntries(KINDS.map((k) => [k, p.takes?.[k]?.leftovers || 0])) as Record<(typeof KINDS)[number], number>,
    bytes: KINDS.reduce((n, k) => n + (p.takes?.[k]?.leftoverBytes || 0), 0),
  })));
const picked = reactive(new Set<string>());
const kindsOn = reactive(new Set<string>(KINDS));
const pickedRows = computed(() => cleanupRows.value.filter((r) => picked.has(r.slug)));
const pickedCount = computed(() => pickedRows.value.reduce((n, r) => n + KINDS.filter((k) => kindsOn.has(k)).reduce((m, k) => m + r.counts[k], 0), 0));
const allPicked = computed(() => cleanupRows.value.length > 0 && cleanupRows.value.every((r) => picked.has(r.slug)));
function toggleAll() { if (allPicked.value) picked.clear(); else for (const r of cleanupRows.value) picked.add(r.slug); }

interface CleanupPlan { slug: string; count: number; bytes: number; files: string[] }
const plan = ref<CleanupPlan[] | null>(null);
const planBusy = ref(false);
const planError = ref<string | null>(null);
async function review() {
  planError.value = null;
  planBusy.value = true;
  try {
    plan.value = await Promise.all(pickedRows.value.map(async (r) => ({
      slug: r.slug,
      ...(await post<{ count: number; bytes: number; files: string[] }>(`/api/projects/${r.slug}/cleanup`, { kinds: [...kindsOn], scope: 'leftovers', dryRun: true })),
    })));
  } catch (e) { planError.value = errorText(e); plan.value = []; }
  finally { planBusy.value = false; }
}
async function runCleanup() {
  if (!plan.value) return;
  planBusy.value = true;
  planError.value = null;
  let deleted = 0;
  const problems: string[] = [];
  try {
    for (const p of plan.value) {
      const r = await post<{ count: number; errors: { rel: string; error: string }[] }>(`/api/projects/${p.slug}/cleanup`, { kinds: [...kindsOn], scope: 'leftovers' });
      deleted += r.count;
      problems.push(...r.errors.map((e) => `${e.rel}: ${e.error}`));
    }
    toast(`Deleted ${deleted} leftover takes · logged to approvals.log`, problems.length ? { tone: 'warn', detail: problems.join('\n') } : {});
    plan.value = null;
    picked.clear();
    loadProjects();
  } catch (e) { planError.value = errorText(e); }
  finally { planBusy.value = false; }
}
const planTotal = computed(() => ({ count: plan.value?.reduce((n, p) => n + p.count, 0) || 0, bytes: plan.value?.reduce((n, p) => n + p.bytes, 0) || 0 }));

// ---- new project ----
const creating = ref(false);
const form = reactive({ slug: '', type: 'music-video', busy: false, error: '' });
async function createProject() {
  form.busy = true;
  form.error = '';
  try {
    await post('/api/projects', { slug: form.slug, type: form.type });
    await loadProjects();
    toast(`Project ${form.slug} created · fill in brief.md and project.yaml`);
    creating.value = false;
    router.push(`/p/${form.slug}`);
  } catch (e) { form.error = errorText(e); }
  finally { form.busy = false; }
}

async function loadActivity() { activity.value = await api<ActivityEntry[]>('/api/activity?limit=12').catch(() => []); }
onMounted(() => { loadProjects(); loadActivity(); });
const off = onLive('project.changed', (m) => { if (m.parts.includes('approved') || m.parts.includes('spec')) loadActivity(); });
onUnmounted(off);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="titles">
        <h1>Projects</h1>
        <span class="muted">Where each project stands in the pipeline, and what to do next.</span>
      </div>
      <RouterLink to="/personas" class="btn"><Icon name="user" /> Personas</RouterLink>
      <button type="button" class="btn primary" @click="creating = true"><Icon name="plus" :stroke="2.6" /> New project</button>
    </div>

    <div class="layout">
      <div class="maincol">
        <div class="seg" role="group" aria-label="Filter projects">
          <button v-for="t in tabLabels" :key="t.key" type="button" :aria-pressed="tab === t.key" @click="tab = t.key">
            {{ t.label }} <span class="count">{{ tabs[t.key].length }}</span>
          </button>
        </div>
        <p v-if="data.error" class="error-box">{{ data.error }}</p>

        <div class="cards">
          <RouterLink v-for="x in tabs[tab]" :key="x.p.slug" :to="`/p/${x.p.slug}`" class="pcard" :class="{ warn: x.st.tone === 'warn' }">
            <div class="row top">
              <div class="stack tight grow">
                <span class="ptitle ellipsis">{{ x.p.title }}</span>
                <span class="mono tiny dim">{{ x.p.slug }}</span>
              </div>
              <span class="chip">{{ x.p.publishTo ? x.p.publishTo.replace('globals/', '').replace(/s$/, '') + ' clip' : x.p.type }}</span>
            </div>
            <div class="pipe" :aria-label="`Pipeline: ${x.steps.map((s) => `${s.label} ${s.done ? 'done' : 'to do'}`).join(', ')}`">
              <div v-for="s in x.steps" :key="s.key" class="pstep" :class="s.state">
                <i></i><span>{{ s.label }}</span>
              </div>
            </div>
            <div class="row foot">
              <span class="dot" :class="x.st.tone"></span>
              <span class="grow small status">{{ x.st.text }}</span>
              <span v-if="nextAction(x)" class="small next">{{ nextAction(x)!.label }} →</span>
            </div>
          </RouterLink>
        </div>

        <section class="card pad stack cleanup" aria-label="Cleanup across projects">
          <div class="row wrap">
            <h2>Cleanup across projects</h2>
            <span class="muted small">Leftovers are unapproved takes of items that already have an approved take. Takes still waiting for a decision are never included here.</span>
          </div>
          <template v-if="cleanupRows.length">
            <div class="row wrap small">
              <span class="dim">Kinds:</span>
              <label v-for="k in KINDS" :key="k" class="row pick">
                <input type="checkbox" :checked="kindsOn.has(k)" @change="kindsOn.has(k) ? kindsOn.delete(k) : kindsOn.add(k)"> {{ k }}
              </label>
            </div>
            <div class="scroll-x">
              <table class="table">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label="Select all projects" :checked="allPicked" @change="toggleAll"></th>
                    <th>Project</th><th class="num">Music</th><th class="num">Keyframes</th><th class="num">Video</th><th class="num">Size</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in cleanupRows" :key="r.slug">
                    <td><input type="checkbox" :aria-label="`Select ${r.slug}`" :checked="picked.has(r.slug)" @change="picked.has(r.slug) ? picked.delete(r.slug) : picked.add(r.slug)"></td>
                    <td class="mono">{{ r.slug }}</td>
                    <td class="num">{{ r.counts.music || '–' }}</td>
                    <td class="num">{{ r.counts.keyframe || '–' }}</td>
                    <td class="num">{{ r.counts.video || '–' }}</td>
                    <td class="num dim">{{ fmtBytes(r.bytes) }}</td>
                    <td class="num"><RouterLink :to="`/p/${r.slug}`">Review</RouterLink></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="row wrap">
              <span class="tiny dim">Workflow JSONs are kept, and every deletion is logged in approvals.log.</span>
              <span class="grow"></span>
              <button type="button" class="btn danger" :disabled="!pickedCount || planBusy" @click="review">
                <Icon name="broom" :size="14" /> Delete {{ pickedCount || '' }} leftovers…
              </button>
            </div>
          </template>
          <p v-else class="small dim">{{ data.loaded ? 'No leftovers: every project is clean.' : 'Loading…' }}</p>
        </section>
      </div>

      <aside class="sidecol">
        <section class="card pad stack">
          <div class="row"><h2>ComfyUI queue</h2><span class="grow"></span><RouterLink to="/queue" class="small">History</RouterLink></div>
          <QueueList :limit="5" />
        </section>
        <section class="card pad stack">
          <h2>Recent activity</h2>
          <ActivityList :entries="activity" />
          <RouterLink to="/queue" class="small">All activity</RouterLink>
        </section>
      </aside>
    </div>

    <Modal v-if="plan" :title="`Delete ${planTotal.count} leftover takes?`" :busy="planBusy" @close="plan = null">
      <p class="muted">{{ fmtBytes(planTotal.bytes) }} is removed from the ComfyUI share and this machine. Approved takes, and takes of items without an approved take, are kept.</p>
      <table class="table">
        <thead><tr><th>Project</th><th class="num">Takes</th><th class="num">Size</th></tr></thead>
        <tbody><tr v-for="p in plan" :key="p.slug"><td class="mono">{{ p.slug }}</td><td class="num">{{ p.count }}</td><td class="num">{{ fmtBytes(p.bytes) }}</td></tr></tbody>
      </table>
      <p v-if="planError" class="error-box small">{{ planError }}</p>
      <template #foot>
        <button type="button" class="btn" :disabled="planBusy" @click="plan = null">Cancel</button>
        <button type="button" class="btn danger solid" :disabled="planBusy || !planTotal.count" @click="runCleanup">{{ planBusy ? 'Deleting…' : `Delete ${planTotal.count} takes` }}</button>
      </template>
    </Modal>

    <Modal v-if="creating" title="New project" width="460px" :busy="form.busy" @close="creating = false">
      <label class="field">Slug (lowercase letters, digits and dashes)
        <input v-model.trim="form.slug" class="input mono" placeholder="my-song" autofocus @keydown.enter="createProject">
      </label>
      <label class="field">Type
        <select v-model="form.type" class="select">
          <option value="music-video">music-video (song → lip-synced scenes)</option>
          <option value="video">video (image-to-video, own audio)</option>
          <option value="promo">promo (filmed footage + screen recordings, 9:16, several cuts)</option>
        </select>
      </label>
      <p v-if="form.error" class="error-box small">{{ form.error }}</p>
      <template #foot>
        <button type="button" class="btn" @click="creating = false">Cancel</button>
        <button type="button" class="btn primary" :disabled="form.busy || !form.slug" @click="createProject">Create</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.layout { display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-start; }
.maincol { flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.sidecol { flex: 1 1 300px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.pcard { display: flex; flex-direction: column; gap: 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; color: var(--text); text-decoration: none; }
.pcard:hover { border-color: var(--line-2); color: var(--text); background: #16171b; }
.pcard.warn { border-color: #3a3220; }
.top { align-items: flex-start; }
.tight { gap: 3px; min-width: 0; }
.ptitle { font-size: 15px; font-weight: 600; }
.pipe { display: flex; gap: 3px; }
.pstep { flex: 1; display: flex; flex-direction: column; gap: 5px; font-size: 10px; color: var(--dim); min-width: 0; }
.pstep i { height: 5px; border-radius: 3px; background: #2a2d33; }
.pstep.done i { background: var(--ok-fill); }
.pstep.next i { background: var(--warn); }
.pstep.next { color: var(--warn-text); }
.foot { border-top: 1px solid #1f2125; padding-top: 10px; }
.status { color: var(--text-2); }
.next { color: var(--accent-text); font-weight: 600; }
.cleanup { margin-top: 8px; }
.pick { cursor: pointer; color: var(--text-2); gap: 6px; }
</style>
