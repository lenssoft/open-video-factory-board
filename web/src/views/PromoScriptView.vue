<script setup lang="ts">
// Promo shot script: scenes play in order; each has a picture source (filmed, screen recording, AI, title card)
// and a separate sound source, the words to say, the on-screen text, how to shoot it and the cuts it's in.
import { computed, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import type { Cut, Picture, PromoScene, SceneAudio, ScriptStatus, Transition } from '../types';
import { api, errorText, post, put } from '../api';
import { onLive } from '../live';
import { toast } from '../stores';
import { dateTime, fixed } from '../utils';
import Icon from '../components/Icon.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const status = ref<ScriptStatus | null>(null);
const scenes = ref<PromoScene[]>([]);
const cuts = computed<Cut[]>(() => status.value?.cuts || []);
const error = ref<string | null>(null);
const busy = ref(false);
const changedOnDisk = ref(false);

const PICTURES: { key: Picture; label: string; icon: string }[] = [
  { key: 'footage', label: 'Filmed', icon: 'camera' },
  { key: 'screen', label: 'Screen recording', icon: 'phone' },
  { key: 'generated', label: 'AI generated', icon: 'image' },
  { key: 'title', label: 'Title card', icon: 'text' },
];
const AUDIOS: { key: SceneAudio; label: string }[] = [
  { key: 'live', label: 'live (on-camera sound)' },
  { key: 'vo', label: 'voice-over (recorded separately)' },
  { key: 'none', label: 'none (music bed only)' },
];
// Recipe ids from resolve/transitions.yaml (Library → Transition recipes); any other text is kept as a note.
const recipes = ref<Transition[]>([]);
api<Transition[]>('/api/transitions').then((t) => { recipes.value = t; }).catch(() => {});
const recipeOf = (id?: string) => recipes.value.find((t) => t.id === id);
const FRAMINGS = ['wide', 'medium', 'medium close-up', 'close-up', 'extreme close-up', 'over the shoulder', 'POV / hands', 'screen'];
const sayLabel: Record<SceneAudio, string> = {
  live: 'Say on camera (teleprompter text)',
  vo: 'Voice-over text (recorded separately)',
  none: 'Words (not recorded: notes only)',
};

const snapshot = ref('');
const dirty = computed(() => JSON.stringify(scenes.value) !== snapshot.value);
const editable = (s: PromoScene): PromoScene => ({
  ...s, title: s.title || '', intent: s.intent || '', say: s.say || '', onscreen: s.onscreen || '', transition: s.transition || '',
  shot: { framing: '', location: '', props: '', notes: '', ...s.shot }, cuts: [...(s.cuts || [])],
  ...(s.picture === 'generated' ? { personas: [...(s.personas || [])], image: { prompt: '', ...s.image }, video: { prompt: '', ...s.video } } : {}),
});

function adopt(s: ScriptStatus) {
  status.value = s;
  scenes.value = (s.scenes as unknown as PromoScene[]).map(editable);
  snapshot.value = JSON.stringify(scenes.value);
  changedOnDisk.value = false;
}
async function load() {
  error.value = null;
  try { adopt(await api<ScriptStatus>(`/api/projects/${slug.value}/scenes`)); }
  catch (e) { error.value = errorText(e); }
}
watch(slug, load, { immediate: true });
const off = onLive('project.changed', (m) => {
  if (m.slug !== slug.value || !m.parts.includes('spec') || busy.value) return;
  if (dirty.value) changedOnDisk.value = true; else load();
});
onUnmounted(off);
onBeforeRouteLeave(() => !dirty.value || window.confirm('Leave without saving your script edits?'));

const total = computed(() => scenes.value.reduce((n, s) => n + (Number(s.duration) || 0), 0));
const cutTotals = computed(() => cuts.value.map((c) => {
  const list = scenes.value.filter((s) => s.cuts.includes(c.id));
  const secs = list.reduce((n, s) => n + (Number(s.duration) || 0), 0);
  return { ...c, count: list.length, secs, over: !!c.target && secs > c.target };
}));
// Where each scene starts in the longest cut it belongs to (rough guide while scripting).
function startIn(cut: string, i: number) {
  return scenes.value.slice(0, i).filter((s) => s.cuts.includes(cut)).reduce((n, s) => n + (Number(s.duration) || 0), 0);
}

async function send(approve: boolean) {
  busy.value = true;
  error.value = null;
  try {
    const url = `/api/projects/${slug.value}/scenes${approve ? '/approve' : ''}`;
    const body = { scenes: scenes.value.map((s) => ({ ...s, duration: Number(s.duration) })) }; // the server drops empty fields
    adopt(approve ? await post<ScriptStatus>(url, body) : await put<ScriptStatus>(url, body));
    toast(approve ? 'Shot script approved' : 'Shot script saved');
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}

function nextId() {
  const nums = scenes.value.map((s) => Number(/^sc(\d+)$/.exec(s.id)?.[1] || 0));
  return `sc${String(Math.max(0, ...nums) + 1).padStart(2, '0')}`;
}
function addScene(at = scenes.value.length) {
  scenes.value.splice(at, 0, editable({ id: nextId(), picture: 'footage', audio: 'live', duration: 3, transition: 'cut', cuts: cuts.value.map((c) => c.id) }));
}
function move(i: number, d: -1 | 1) {
  const j = i + d;
  if (j < 0 || j >= scenes.value.length) return;
  const [s] = scenes.value.splice(i, 1);
  scenes.value.splice(j, 0, s);
}
function setPicture(s: PromoScene, p: Picture) {
  s.picture = p;
  if (p === 'generated') Object.assign(s, editable({ ...s }));
}
function toggleCut(s: PromoScene, id: string) {
  const i = s.cuts.indexOf(id);
  if (i >= 0) s.cuts.splice(i, 1); else s.cuts = cuts.value.map((c) => c.id).filter((c) => c === id || s.cuts.includes(c));
}
const pictureOf = (p: Picture) => PICTURES.find((x) => x.key === p) || PICTURES[0];
</script>

<template>
  <div class="page">
    <template v-if="status">
      <div class="row wrap bar-top">
        <h2>Shot script</h2>
        <span v-if="status.isApproved" class="tag ok"><Icon name="check" :size="12" :stroke="3" /> approved {{ dateTime(status.approved?.at) }}</span>
        <span v-else-if="status.approved" class="tag warn">changed since approval, re-approve</span>
        <span v-else class="tag warn">not approved</span>
        <span class="tiny dim">{{ scenes.length }} shots · {{ fixed(total, 1) }} s in all</span>
        <span v-if="dirty" class="tiny warnc">unsaved changes</span>
        <span class="grow"></span>
        <button type="button" class="btn" @click="addScene()"><Icon name="plus" :size="14" /> Shot</button>
        <button type="button" class="btn" :disabled="busy || !dirty" @click="send(false)"><Icon name="save" :size="14" /> Save</button>
        <button type="button" class="btn ok solid" :disabled="busy" @click="send(true)"><Icon name="check" :size="14" :stroke="2.6" /> Approve</button>
      </div>
      <div v-if="cutTotals.length" class="row wrap cuts" aria-label="Cut lengths">
        <span v-for="c in cutTotals" :key="c.id" class="cutchip" :class="{ over: c.over }" :title="`${c.count} shots in ${c.label}`">
          <strong>{{ c.label }}</strong> {{ fixed(c.secs, 1) }}<template v-if="c.target"> / {{ c.target }}</template> s
        </span>
      </div>
      <p v-else class="notice small">No cuts defined: add <span class="mono">cuts:</span> to project.yaml (e.g. short / ad / page with a target length).</p>
      <p v-if="changedOnDisk" class="notice small">project.yaml changed on disk while you were editing. <button type="button" class="btn sm" @click="load">Discard my edits and reload</button></p>
      <p v-if="error" class="error-box pre small">{{ error }}</p>

      <datalist id="vs-transitions"><option v-for="t in recipes" :key="t.id" :value="t.id">{{ t.label }}</option></datalist>
      <datalist id="vs-framings"><option v-for="f in FRAMINGS" :key="f" :value="f" /></datalist>

      <article v-for="(sc, i) in scenes" :key="i" class="scene card">
        <div class="left">
          <div class="frame" :class="sc.picture">
            <Icon :name="pictureOf(sc.picture).icon" :size="22" />
            <span class="mono small">{{ sc.id }}</span>
            <span class="tiny">{{ pictureOf(sc.picture).label }}</span>
            <span class="tiny dim">{{ fixed(Number(sc.duration) || 0, 1) }} s</span>
          </div>
          <div class="grid2">
            <label class="field">id<input v-model="sc.id" class="input mono"></label>
            <label class="field">dur s<input v-model.number="sc.duration" class="input" type="number" step="0.1" min="0.1"></label>
          </div>
          <label class="field">Picture
            <select class="select" :value="sc.picture" @change="setPicture(sc, ($event.target as HTMLSelectElement).value as Picture)">
              <option v-for="p in PICTURES" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
          </label>
          <label class="field">Sound
            <select v-model="sc.audio" class="select"><option v-for="a in AUDIOS" :key="a.key" :value="a.key">{{ a.label }}</option></select>
          </label>
          <div v-if="cuts.length" class="field">In cuts
            <div class="row wrap">
              <label v-for="c in cuts" :key="c.id" class="row pick" :title="`at ${fixed(startIn(c.id, i), 1)} s in ${c.label}`">
                <input type="checkbox" :checked="sc.cuts.includes(c.id)" @change="toggleCut(sc, c.id)"> {{ c.id }}
              </label>
            </div>
          </div>
          <div class="row wrap tools">
            <button type="button" class="btn sm ghost" :disabled="i === 0" aria-label="Move up" @click="move(i, -1)">↑</button>
            <button type="button" class="btn sm ghost" :disabled="i === scenes.length - 1" aria-label="Move down" @click="move(i, 1)">↓</button>
            <button type="button" class="btn sm ghost" title="Insert a shot after this one" @click="addScene(i + 1)"><Icon name="plus" :size="13" /></button>
            <span class="grow"></span>
            <button type="button" class="btn sm ghost del" @click="scenes.splice(i, 1)"><Icon name="trash" :size="13" /> Delete</button>
          </div>
        </div>
        <div class="right">
          <div class="grid-title">
            <label class="field">Title<input v-model="sc.title" class="input" placeholder="Hook, Problem, Map demo…"></label>
            <label class="field">
              <span class="row">Transition to next<RouterLink v-if="recipeOf(sc.transition)" :to="`/transitions#${sc.transition}`" class="tiny recipe-link">recipe</RouterLink></span>
              <input v-model="sc.transition" class="input mono" list="vs-transitions" placeholder="cut">
              <span v-if="sc.transition && recipes.length && !recipeOf(sc.transition)" class="tiny warnc">no recipe with this id</span>
            </label>
          </div>
          <label class="field">Intent (why this shot exists: what the viewer should feel or learn)<textarea v-model="sc.intent" class="textarea" rows="2"></textarea></label>
          <label class="field">{{ sayLabel[sc.audio] }}<textarea v-model="sc.say" class="textarea say" rows="3"></textarea></label>
          <label class="field">On-screen text<input v-model="sc.onscreen" class="input"></label>
          <template v-if="sc.picture === 'footage' || sc.picture === 'screen'">
            <div class="grid-shot">
              <label class="field">Framing<input v-model="sc.shot!.framing" class="input" list="vs-framings"></label>
              <label class="field" title="Shots with the same location are grouped together on the Shoot tab">Setup / location<input v-model="sc.shot!.location" class="input" placeholder="Door – hallway"></label>
              <label class="field">Props / app state<input v-model="sc.shot!.props" class="input"></label>
            </div>
            <label class="field">Shooting notes (movement, light, what the transition needs from this take)<textarea v-model="sc.shot!.notes" class="textarea" rows="2"></textarea></label>
          </template>
          <template v-else-if="sc.picture === 'generated'">
            <label class="field">Keyframe prompt<textarea v-model="sc.image!.prompt" class="textarea" rows="3"></textarea></label>
            <label class="field">Video prompt<textarea v-model="sc.video!.prompt" class="textarea" rows="2"></textarea></label>
          </template>
          <label v-else class="field">Notes (look of the card)<textarea v-model="sc.shot!.notes" class="textarea" rows="2"></textarea></label>
        </div>
      </article>
      <p v-if="!scenes.length" class="empty">No shots yet. Add the first one, or let Claude write <span class="mono">scenes[]</span> from brief.md.</p>
    </template>
    <p v-else-if="error" class="error-box">{{ error }}</p>
  </div>
</template>

<style scoped>
.bar-top { position: sticky; top: 0; z-index: 4; background: var(--bg); padding: 8px 0; gap: 10px; }
.warnc { color: var(--warn-text); }
.cuts { gap: 8px; }
.cutchip { font-size: 12px; color: var(--text-2); background: var(--surface-2); border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; }
.cutchip.over { border-color: var(--warn); color: var(--warn-text); }
.scene { display: flex; flex-wrap: wrap; gap: 18px; padding: 14px; }
.left { flex: 0 1 210px; display: flex; flex-direction: column; gap: 8px; }
.right { flex: 999 1 420px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.frame { width: 96px; aspect-ratio: 9 / 16; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--line-2); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: var(--text-2); text-align: center; }
.frame.screen { border-color: #4a3d47; }
.frame.generated { border-style: dashed; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.grid-title { display: grid; grid-template-columns: 2fr 1fr; gap: 8px; }
.grid-shot { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
.pick { color: var(--text-2); font-size: 12px; min-height: 28px; cursor: pointer; gap: 6px; }
.tools { gap: 4px; }
.del { color: var(--danger-text); }
.say { font-size: 15px; line-height: 1.45; }
.recipe-link { margin-left: auto; }
</style>
