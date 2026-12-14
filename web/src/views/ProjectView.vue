<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { data, loadProjects, projectBySlug, toast } from '../stores';
import { api, errorText, post } from '../api';
import type { DeletePlan } from '../types';
import { fmtBytes } from '../utils';
import Modal from '../components/Modal.vue';
import { pipelineSteps } from '../pipeline';
import { personaTint } from '../utils';
import Icon from '../components/Icon.vue';

const route = useRoute();
const router = useRouter();
const slug = computed(() => String(route.params.slug));
const summary = computed(() => projectBySlug(slug.value));
const steps = computed(() => pipelineSteps(summary.value));
const stageKey = (s: string) => `vs.stage.${s}`;

// Delete the whole project: the folder goes to the macOS Trash, the takes on the ComfyUI share are deleted for good.
const del = reactive({ open: false, plan: null as DeletePlan | null, typed: '', share: true, busy: false, error: '' });
async function openDelete() {
  Object.assign(del, { open: true, plan: null, typed: '', share: true, busy: false, error: '' });
  try { del.plan = await api<DeletePlan>(`/api/projects/${slug.value}/delete`); }
  catch (e) { del.error = errorText(e); }
}
const delBlocked = computed(() => !del.plan || !del.plan.canTrash || del.plan.active.jobs > 0 || del.plan.active.queued > 0);
async function runDelete() {
  del.busy = true;
  del.error = '';
  try {
    const gone = slug.value;
    await post(`/api/projects/${gone}/delete`, { confirm: del.typed, share: del.share });
    localStorage.removeItem(stageKey(gone));
    del.open = false;
    await router.replace('/');
    await loadProjects();
    toast(`${gone} deleted · its folder is in the Trash`);
  } catch (e) { del.error = errorText(e); }
  finally { del.busy = false; }
}

// Done projects are hidden from the sidebar; Reopen brings them back.
const archiving = ref(false);
async function setArchived(archived: boolean) {
  archiving.value = true;
  try {
    await post(`/api/projects/${slug.value}/archive`, { archived });
    await loadProjects();
    toast(archived ? `${slug.value} marked done · hidden from the sidebar (overview → Done)` : `${slug.value} reopened`);
  } catch (e) { toast(errorText(e), { tone: 'error' }); }
  finally { archiving.value = false; }
}

onMounted(() => { if (!data.loaded) loadProjects(); });

// /p/:slug → the stage you were last on, else the next unfinished step.
watch([() => route.name, summary], () => {
  if (route.name !== 'project' || !summary.value) return;
  const keys = steps.value.map((s) => s.key);
  const saved = localStorage.getItem(stageKey(slug.value));
  const target = saved && keys.includes(saved as never) ? saved : steps.value.find((s) => !s.done)?.key || keys.at(-1);
  if (target) router.replace({ name: target, params: { slug: slug.value } });
}, { immediate: true });
watch(() => route.name, (name) => {
  if (name && name !== 'project') localStorage.setItem(stageKey(slug.value), String(name));
}, { immediate: true });
</script>

<template>
  <div class="project">
    <p v-if="data.loaded && !summary" class="page error-box">No project “{{ slug }}”. <RouterLink to="/">Back to projects</RouterLink></p>
    <template v-else-if="summary">
      <header class="phead">
        <div class="row wrap top">
          <div class="titles">
            <div class="crumbs"><RouterLink to="/">Projects</RouterLink><span aria-hidden="true">/</span><span class="mono">{{ slug }}</span></div>
            <h1>{{ summary.title }}</h1>
            <div class="row wrap meta">
              <span class="chip">{{ summary.type }}</span>
              <span v-if="summary.archived" class="chip">done</span>
              <span v-if="summary.script.count">{{ summary.script.count }} scenes</span>
              <span v-if="summary.publishTo" class="chip">publishes to {{ summary.publishTo }}</span>
              <span v-for="p in summary.personas" :key="p" class="row persona">
                <span class="av" :style="{ background: personaTint(p)[0], color: personaTint(p)[1] }">{{ p.charAt(0).toUpperCase() }}</span>
                <RouterLink :to="`/personas/${p}`">{{ p }}</RouterLink>
              </span>
              <span v-if="summary.error" class="tag danger">{{ summary.error }}</span>
            </div>
          </div>
          <button type="button" class="btn" :disabled="archiving" :title="summary.archived ? 'Show it in the sidebar again' : 'Hide it from the sidebar; it stays under Projects → Done'"
            @click="setArchived(!summary.archived)">
            <Icon :name="summary.archived ? 'undo' : 'check'" :size="14" /> {{ summary.archived ? 'Reopen' : 'Mark done' }}
          </button>
          <button type="button" class="btn ghost danger-text" title="Delete the whole project…" @click="openDelete"><Icon name="trash" :size="14" /> Delete…</button>
          <RouterLink v-if="summary.type !== 'music' && summary.type !== 'promo'" class="btn primary" :to="{ name: 'cut', params: { slug } }"><Icon name="timeline" /> Timeline</RouterLink>
        </div>
        <nav class="steps" aria-label="Pipeline">
          <RouterLink v-for="s in steps" :key="s.key" :to="{ name: s.key, params: { slug } }" class="step" :class="[s.state, { warn: s.warn }]"
            :aria-current="route.name === s.key ? 'step' : undefined">
            <span class="row lbl">
              <Icon v-if="s.done" name="check" :size="13" :stroke="3" class="okc" />
              <span v-else-if="s.warn" class="dot warn"></span>
              {{ s.label }}
            </span>
            <span class="tiny dim nowrap">{{ s.sub }}</span>
          </RouterLink>
        </nav>
      </header>
      <Modal v-if="del.open" :title="`Delete ${summary.title}?`" width="520px" :busy="del.busy" @close="del.open = false">
        <p v-if="!del.plan && !del.error" class="muted">Checking what belongs to this project…</p>
        <template v-if="del.plan">
          <ul class="gone">
            <li><strong>Project folder</strong> <span class="mono small">{{ del.plan.local.path }}/</span>: {{ del.plan.local.files }} files, {{ fmtBytes(del.plan.local.bytes) }}
              (spec, brief, approved files, workflows, edit) → <strong>moved to the Trash</strong>, so you can put it back from Finder.</li>
            <li v-if="del.plan.share.mounted">
              <label class="row pick">
                <input v-model="del.share" type="checkbox">
                <span><strong>Takes on the ComfyUI share</strong> <span class="mono small">{{ del.plan.share.outputs.path }}/</span>: {{ del.plan.share.outputs.files }} files, {{ fmtBytes(del.plan.share.outputs.bytes) }},
                  plus {{ del.plan.share.inputs.files }} staged inputs ({{ fmtBytes(del.plan.share.inputs.bytes) }}) → <strong class="dangerc">deleted for good</strong> (the share has no Trash).</span>
              </label>
            </li>
            <li v-else class="warnc">The ComfyUI share isn't mounted: its takes stay on the share (delete them later by hand, or mount the share first).</li>
            <li v-if="del.plan.published.length">Kept: {{ del.plan.published.length }} published clip(s) in <span class="mono small">{{ del.plan.published[0].split('/').slice(0, -1).join('/') }}</span>, which other projects can still use.</li>
          </ul>
          <p v-if="del.plan.active.jobs || del.plan.active.queued" class="error-box small">
            This project still has {{ del.plan.active.jobs }} running job(s) and {{ del.plan.active.queued }} queued render(s). Wait for them, or cancel them in the queue, first.
          </p>
          <p v-if="!del.plan.canTrash" class="error-box small">/usr/bin/trash is missing on this Mac, so the folder can't go to the Trash.</p>
          <label class="field"><span>Type <span class="mono">{{ slug }}</span> to confirm</span>
            <input v-model.trim="del.typed" class="input mono" autocomplete="off" spellcheck="false" :disabled="delBlocked" @keydown.enter="del.typed === slug && !delBlocked && runDelete()">
          </label>
        </template>
        <p v-if="del.error" class="error-box small">{{ del.error }}</p>
        <template #foot>
          <button type="button" class="btn" :disabled="del.busy" @click="del.open = false">Cancel</button>
          <button type="button" class="btn danger solid" :disabled="del.busy || delBlocked || del.typed !== slug" @click="runDelete">
            {{ del.busy ? 'Deleting…' : 'Delete project' }}
          </button>
        </template>
      </Modal>
      <RouterView v-slot="{ Component }">
        <component :is="Component" :key="`${slug}-${String(route.name)}`" />
      </RouterView>
    </template>
  </div>
</template>

<style scoped>
.project { display: flex; flex-direction: column; min-height: 100%; flex: 1; }
.phead { background: #111215; border-bottom: 1px solid var(--line); padding: 18px 28px 0; display: flex; flex-direction: column; gap: 14px; }
.top { align-items: flex-start; gap: 16px; }
.titles { display: flex; flex-direction: column; gap: 6px; flex: 1 1 420px; min-width: 0; }
.meta { font-size: 12px; color: var(--muted); gap: 10px; }
.persona { gap: 5px; }
.persona a { color: var(--muted); text-decoration: none; }
.av { width: 20px; height: 20px; border-radius: 50%; font-size: 10px; font-weight: 600; display: flex; align-items: center; justify-content: center; }
.steps { display: flex; gap: 2px; overflow-x: auto; }
.step { flex: 1 0 130px; display: flex; flex-direction: column; gap: 3px; padding: 8px 12px 10px; border-bottom: 2px solid #2a2d33; border-radius: 8px 8px 0 0; color: var(--text); text-decoration: none; }
.step:hover { background: #16171b; color: var(--text); }
.step.done { border-bottom-color: var(--ok-fill); }
.step.todo { color: var(--muted); }
.step[aria-current='step'] { background: #1a1c21; border-bottom-color: var(--accent); }
.lbl { gap: 6px; font-weight: 600; }
.okc { color: var(--ok); }
.danger-text { color: var(--danger-text); }
.dangerc { color: var(--danger-text); }
.warnc { color: var(--warn-text); }
.gone { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 10px; color: var(--text-2); }
.pick { align-items: flex-start; gap: 8px; cursor: pointer; }
.pick input { margin-top: 3px; }
</style>
