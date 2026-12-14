<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import type { Scene, ScriptStatus } from '../types';
import { api, errorText, post, put } from '../api';
import { onLive } from '../live';
import { toast, useAssets } from '../stores';
import { dateTime, fixed, mediaUrl } from '../utils';
import Icon from '../components/Icon.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const status = ref<ScriptStatus | null>(null);
const scenes = ref<Scene[]>([]);
const error = ref<string | null>(null);
const busy = ref(false);
const changedOnDisk = ref(false);
const { list } = useAssets(slug);

const snapshot = ref('');
const dirty = computed(() => JSON.stringify(scenes.value) !== snapshot.value);

function adopt(s: ScriptStatus) {
  status.value = s;
  scenes.value = structuredClone(s.scenes).map((sc) => ({ ...sc, image: { ...sc.image }, video: { ...sc.video } }));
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

const keyframeOf = (id: string) => list.value.find((a) => a.kind === 'keyframe' && a.item === id && a.approved) || null;
const total = computed(() => {
  const last = scenes.value.at(-1);
  return last ? Number(last.start) + Number(last.duration) : 0;
});

function clean(list: Scene[]): Scene[] {
  return list.map((s) => {
    const v = { ...s.video };
    if (!v.negative) delete v.negative;
    if (v.lipsync !== false) delete v.lipsync;
    const out: Scene = { ...s, start: Number(s.start), duration: Number(s.duration), video: v };
    if (!out.reuse) delete out.reuse;
    return out;
  });
}
async function send(approve: boolean) {
  busy.value = true;
  error.value = null;
  try {
    const url = `/api/projects/${slug.value}/scenes${approve ? '/approve' : ''}`;
    const body = { scenes: clean(scenes.value) };
    adopt(approve ? await post<ScriptStatus>(url, body) : await put<ScriptStatus>(url, body));
    toast(approve ? 'Scene script approved' : 'Scene script saved');
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}

function addScene() {
  const last = scenes.value.at(-1);
  scenes.value.push({
    id: `sc${String(scenes.value.length + 1).padStart(2, '0')}`, line: '',
    start: last ? Number(fixed(Number(last.start) + Number(last.duration))) : 0, duration: 5.33,
    personas: [], image: { prompt: '' }, video: { prompt: '' },
  });
}
function togglePersona(sc: Scene, p: string) {
  const i = sc.personas.indexOf(p);
  if (i >= 0) sc.personas.splice(i, 1); else if (sc.personas.length < 2) sc.personas.push(p);
}
const setLipsync = (sc: Scene, on: boolean) => { if (on) delete sc.video.lipsync; else sc.video.lipsync = false; };
// Scenes another scene can reuse: any scene with its own clip, other than this one.
const reuseOptions = (sc: Scene) => scenes.value.filter((o) => o !== sc && !o.reuse && o.id).map((o) => o.id);
</script>

<template>
  <div class="page">
    <template v-if="status">
      <div class="row wrap bar-top">
        <h2>Scene script</h2>
        <span v-if="status.isApproved" class="tag ok"><Icon name="check" :size="12" :stroke="3" /> approved {{ dateTime(status.approved?.at) }}</span>
        <span v-else-if="status.approved" class="tag warn">changed since approval, re-approve</span>
        <span v-else class="tag warn">not approved</span>
        <span class="tiny dim">{{ scenes.length }} scenes · {{ fixed(total, 1) }} s</span>
        <span v-if="dirty" class="tiny warnc">unsaved changes</span>
        <span class="grow"></span>
        <button type="button" class="btn" @click="addScene"><Icon name="plus" :size="14" /> Scene</button>
        <button type="button" class="btn" :disabled="busy || !dirty" @click="send(false)"><Icon name="save" :size="14" /> Save</button>
        <button type="button" class="btn ok solid" :disabled="busy" @click="send(true)"><Icon name="check" :size="14" :stroke="2.6" /> Approve</button>
      </div>
      <p v-if="changedOnDisk" class="notice small">project.yaml changed on disk while you were editing. <button type="button" class="btn sm" @click="load">Discard my edits and reload</button></p>
      <p v-if="error" class="error-box pre small">{{ error }}</p>

      <article v-for="(sc, i) in scenes" :key="i" class="scene card">
        <div class="left">
          <img v-if="keyframeOf(sc.reuse || sc.id)" :src="mediaUrl(keyframeOf(sc.reuse || sc.id)!.rel)" :alt="`Approved keyframe of ${sc.reuse || sc.id}`" class="thumb" loading="lazy">
          <div v-else class="thumb none tiny dim">no approved keyframe</div>
          <div class="grid3">
            <label class="field">id<input v-model="sc.id" class="input mono"></label>
            <label class="field">start s<input v-model.number="sc.start" class="input" type="number" step="0.01"></label>
            <label class="field">dur s<input v-model.number="sc.duration" class="input" type="number" step="0.01"></label>
          </div>
          <span class="tiny dim">ends {{ fixed(Number(sc.start) + Number(sc.duration)) }} s</span>
          <label class="field" title="Show another scene's approved keyframe and clip here instead of generating one (e.g. a repeated chorus)">reuse clip of
            <select v-model="sc.reuse" class="select">
              <option value="">— its own clip</option>
              <option v-for="id in reuseOptions(sc)" :key="id" :value="id">{{ id }}</option>
            </select>
          </label>
          <template v-if="!sc.reuse">
          <div class="field">personas (max 2)
            <div class="row wrap">
              <label v-for="p in status.personas" :key="p" class="row pick">
                <input type="checkbox" :checked="sc.personas.includes(p)" :disabled="!sc.personas.includes(p) && sc.personas.length >= 2" @change="togglePersona(sc, p)"> {{ p }}
              </label>
            </div>
          </div>
          <label class="row pick" title="Off: image-to-video without audio, so nobody mouths the vocals">
            <input type="checkbox" :checked="sc.video.lipsync !== false" @change="setLipsync(sc, ($event.target as HTMLInputElement).checked)"> lip sync (a2v)
          </label>
          </template>
          <button type="button" class="btn sm ghost del" @click="scenes.splice(i, 1)"><Icon name="trash" :size="13" /> Delete scene</button>
        </div>
        <div class="right">
          <label class="field">Lyric line (what's actually sung, lines split with “ / ”)<input v-model="sc.line" class="input lyric"></label>
          <p v-if="sc.reuse" class="small dim">Shows <span class="mono">{{ sc.reuse }}</span>'s approved keyframe and video at this scene's place in the song (from {{ fixed(Number(sc.start)) }} s). Nothing is generated for it; the cut lays the clip from its start.</p>
          <template v-else>
          <label class="field">Keyframe prompt (image 1 / image 2 = the personas in order)<textarea v-model="sc.image.prompt" class="textarea" rows="4"></textarea></label>
          <label class="field">Video prompt<textarea v-model="sc.video.prompt" class="textarea" rows="3"></textarea></label>
          <label class="field">Video negative (optional)<textarea v-model="sc.video.negative" class="textarea" rows="1"></textarea></label>
          </template>
        </div>
      </article>
      <p v-if="!scenes.length" class="empty">No scenes yet. Add the first one, or let Claude write <span class="mono">scenes[]</span> from the approved song.</p>
    </template>
    <p v-else-if="error" class="error-box">{{ error }}</p>
  </div>
</template>

<style scoped>
.bar-top { position: sticky; top: 0; z-index: 4; background: var(--bg); padding: 8px 0; gap: 10px; }
.warnc { color: var(--warn-text); }
.scene { display: flex; flex-wrap: wrap; gap: 18px; padding: 14px; }
.left { flex: 0 1 230px; display: flex; flex-direction: column; gap: 8px; }
.right { flex: 999 1 420px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.thumb { width: 100%; border-radius: 8px; aspect-ratio: 16 / 9; object-fit: cover; }
.thumb.none { background: var(--surface-2); display: flex; align-items: center; justify-content: center; }
.grid3 { display: grid; grid-template-columns: 1.2fr 1fr 1fr; gap: 6px; }
.pick { color: var(--text-2); font-size: 12px; min-height: 28px; cursor: pointer; gap: 6px; }
.del { align-self: flex-start; color: var(--danger-text); }
.lyric { color: var(--lyric); }
</style>
