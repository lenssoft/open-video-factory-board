<script setup lang="ts">
// Retake one scene (prompt / personas editable, saved into the script and re-approved) or several scenes at once
// (current prompts, one build + queue per scene, run one after another).
import { computed, reactive, ref } from 'vue';
import type { Scene } from '../types';
import { errorText, post } from '../api';
import { toast } from '../stores';
import Modal from './Modal.vue';

const props = defineProps<{ project: string; kind: 'keyframe' | 'video'; scenes: Scene[]; personas: string[] }>();
const emit = defineEmits<{ close: []; done: [] }>();

const single = computed(() => (props.scenes.length === 1 ? props.scenes[0] : null));
const form = reactive({
  imagePrompt: single.value?.image.prompt || '',
  videoPrompt: single.value?.video.prompt || '',
  videoNegative: single.value?.video.negative || '',
  personas: [...(single.value?.personas || [])],
  count: props.kind === 'video' ? 1 : 3,
});
const busy = ref(false);
const progress = ref('');
const error = ref<string | null>(null);

function togglePersona(p: string) {
  const i = form.personas.indexOf(p);
  if (i >= 0) form.personas.splice(i, 1);
  else if (form.personas.length < 2) form.personas.push(p);
}

interface RetakeResult { edited: boolean; count: number; log: string }

async function submit() {
  busy.value = true;
  error.value = null;
  const count = Math.max(1, Math.min(8, Number(form.count) || 1));
  try {
    if (single.value) {
      const body = props.kind === 'keyframe'
        ? { kind: 'keyframe', scene: single.value.id, count, image: { prompt: form.imagePrompt }, personas: form.personas }
        : { kind: 'video', scene: single.value.id, count, video: { prompt: form.videoPrompt, negative: form.videoNegative } };
      progress.value = 'Building and queueing on ComfyUI…';
      const r = await post<RetakeResult>(`/api/projects/${props.project}/retake`, body);
      toast(`Queued ${r.count} × ${props.kind} for ${single.value.id}${r.edited ? ' · prompt saved and script re-approved' : ''}`);
    } else {
      let i = 0;
      for (const sc of props.scenes) {
        progress.value = `Queueing ${sc.id} (${++i} of ${props.scenes.length})…`;
        await post(`/api/projects/${props.project}/retake`, { kind: props.kind, scene: sc.id, count });
      }
      toast(`Queued ${count} × ${props.kind} for ${props.scenes.length} scenes`);
    }
    emit('done');
  } catch (e) {
    error.value = errorText(e);
  } finally {
    busy.value = false;
    progress.value = '';
  }
}
</script>

<template>
  <Modal :title="single ? `Retake ${kind} · ${single.id}` : `Retake ${kind} for ${scenes.length} scenes`" width="680px" :busy="busy" @close="emit('close')">
    <p v-if="single?.line" class="lyric">“{{ single.line }}”</p>

    <template v-if="single && kind === 'keyframe'">
      <label class="field">Keyframe prompt (image 1 / image 2 = the personas in order)
        <textarea v-model="form.imagePrompt" class="textarea" rows="7" autofocus></textarea>
      </label>
      <div class="field">Personas (max 2)
        <div class="row wrap">
          <label v-for="p in personas" :key="p" class="chip pick">
            <input type="checkbox" :checked="form.personas.includes(p)" :disabled="!form.personas.includes(p) && form.personas.length >= 2" @change="togglePersona(p)"> {{ p }}
          </label>
          <span v-if="!personas.length" class="tiny dim">This project has no personas.</span>
        </div>
      </div>
    </template>
    <template v-else-if="single">
      <label class="field">Video prompt
        <textarea v-model="form.videoPrompt" class="textarea" rows="6" autofocus></textarea>
      </label>
      <label class="field">Video negative (optional)
        <textarea v-model="form.videoNegative" class="textarea" rows="2"></textarea>
      </label>
      <p class="tiny dim">Uses the scene's approved keyframe and the approved song.</p>
    </template>
    <template v-else>
      <p class="muted">Each scene is built with its current prompts and queued on ComfyUI: {{ scenes.map((s) => s.id).join(', ') }}.</p>
    </template>

    <p v-if="single" class="tiny dim">Edits are saved into the scene script (and re-approved) before the retake.</p>
    <p v-if="error" class="error-box pre small">{{ error }}</p>

    <template #foot>
      <label class="row small">Takes per scene <input v-model.number="form.count" class="input count" type="number" min="1" max="8"></label>
      <span class="grow tiny warnc">{{ progress }}</span>
      <button type="button" class="btn" :disabled="busy" @click="emit('close')">Cancel</button>
      <button type="button" class="btn primary" :disabled="busy" @click="submit">{{ busy ? 'Queueing…' : 'Retake' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.lyric { color: var(--lyric); font-style: italic; }
.pick { height: 30px; cursor: pointer; color: var(--text-2); font-size: 12px; }
.count { width: 64px; }
.warnc { color: var(--warn-text); }
</style>
