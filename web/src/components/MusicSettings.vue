<script setup lang="ts">
// Music section of the lyrics tab: style presets (workflow-templates/music-styles.yaml + globals/), the ACE
// settings in project.yaml → music, the music workflow (any `kind: music` template) and Generate music.
import { computed, onUnmounted, reactive, ref, watch } from 'vue';
import type { MusicOptions, MusicSettings, MusicStatus, MusicStyle } from '../types';
import { api, errorText, post, put } from '../api';
import { live, onLive } from '../live';
import { toast } from '../stores';
import Icon from './Icon.vue';

const props = defineProps<{ slug: string; lyricsApproved: boolean; lyricsDirty: boolean }>();

let optionsCache: Promise<MusicOptions> | null = null;
const options = ref<MusicOptions | null>(null);
const status = ref<MusicStatus | null>(null);
const error = ref<string | null>(null);
const saving = ref(false);
const generating = ref(false);
const changedOnDisk = ref(false);
const queuedCount = ref<number | null>(null);
const queuedVerb = ref('Queued');

type Form = Omit<MusicSettings, 'template'> & { template: string };
const form = reactive<Form>({ template: '', tags: '', bpm: null, keyscale: null, timesignature: null, language: null, duration: null, variants: null });
const FIELDS = ['template', 'tags', 'bpm', 'keyscale', 'timesignature', 'language', 'duration', 'variants'] as const;

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const base = computed<Form | null>(() => (status.value ? { ...status.value.settings, template: status.value.effectiveTemplate || '' } : null));
const same = (k: typeof FIELDS[number], a: unknown, b: unknown) => (k === 'tags' ? norm(String(a ?? '')) === norm(String(b ?? '')) : String(a ?? '') === String(b ?? ''));
const changes = computed(() => {
  const b = base.value;
  if (!b) return {};
  return Object.fromEntries(FIELDS.filter((k) => !same(k, form[k], b[k])).map((k) => [k, form[k]]));
});
const dirty = computed(() => Object.keys(changes.value).length > 0);

function reset() {
  if (base.value) Object.assign(form, base.value);
  changedOnDisk.value = false;
}
async function load() {
  error.value = null;
  try {
    optionsCache ||= api<MusicOptions>('/api/music/options');
    const [o, s] = await Promise.all([optionsCache, api<MusicStatus | null>(`/api/projects/${props.slug}/music`)]);
    options.value = o;
    status.value = s;
    reset();
  } catch (e) { optionsCache = null; error.value = errorText(e); }
}
watch(() => props.slug, () => { queuedCount.value = null; load(); }, { immediate: true });
const off = onLive('project.changed', (m) => {
  if (m.slug !== props.slug || !m.parts.includes('spec') || saving.value) return;
  if (dirty.value) changedOnDisk.value = true; else load();
});
onUnmounted(off);

// ---- styles ----
const activeStyle = computed(() => options.value?.styles.find((s) => norm(s.tags) === norm(form.tags)) || null);
function applyStyle(s: MusicStyle) {
  form.tags = s.tags;
  if (s.bpm != null) form.bpm = s.bpm;
  if (s.keyscale) form.keyscale = s.keyscale;
  if (s.timesignature != null) form.timesignature = s.timesignature;
}

// ---- workflow ----
const templates = computed(() => options.value?.templates || []);
const selectedTemplate = computed(() => templates.value.find((t) => t.name === form.template) || null);
const templateNote = computed(() => {
  const t = selectedTemplate.value;
  if (!t) return status.value?.error || '';
  const unmapped = ['bpm', 'keyscale', 'timesignature', 'language', 'duration'].filter((p) => !t.params.includes(p));
  return [t.description, unmapped.length ? `This workflow ignores: ${unmapped.join(', ')}.` : '', t.params.includes('vocals_prefix') ? '' : 'No vocal stem: lip sync will use the full mix.']
    .filter(Boolean).join(' ');
});

// ---- save / generate ----
async function save(): Promise<boolean> {
  if (!dirty.value) return true;
  saving.value = true;
  error.value = null;
  try {
    status.value = await put<MusicStatus>(`/api/projects/${props.slug}/music`, changes.value);
    reset();
    return true;
  } catch (e) { error.value = errorText(e); return false; }
  finally { saving.value = false; }
}
async function saveClicked() { if (await save()) toast('Music settings saved'); }

const musicJob = computed(() => Object.values(live.jobs).find((j) => j.project === props.slug && j.label.startsWith('Music')) || null);
const busy = computed(() => saving.value || generating.value || !!musicJob.value);
const onAudiocpp = computed(() => selectedTemplate.value?.backend === 'audiocpp');
const elevenSource = computed(() => status.value?.source === 'elevenlabs');
const blocked = computed(() => {
  if (elevenSource.value) return null; // the server makes the ElevenLabs takes instead of ACE ones
  if (props.lyricsDirty) return 'Save and approve your lyrics edits first';
  if (!props.lyricsApproved) return 'Approve the lyrics first';
  if (!selectedTemplate.value) return 'Pick a music workflow';
  if (onAudiocpp.value && live.status.audiocpp === null) return 'Set AUDIOCPP_URL in .env to use the audio.cpp server';
  if (onAudiocpp.value && !live.status.audiocpp) return 'The audio.cpp server is offline: start it on the GPU server';
  if (selectedTemplate.value.needsReference && !status.value?.reference) return 'This cover workflow needs music.reference';
  if (!norm(form.tags)) return 'Add style tags';
  return null;
});
const hint = computed(() => {
  if (busy.value && !saving.value) return onAudiocpp.value ? 'Making the takes on the audio.cpp server…' : 'Building and queueing…';
  if (blocked.value) return blocked.value;
  if (elevenSource.value) return 'This project\'s music comes from ElevenLabs: makes its takes (music.elevenlabs) through the API';
  const n = form.variants || 5;
  return `${dirty.value ? 'Saves these settings, then builds' : 'Builds'} ${n} take${n === 1 ? '' : 's'} with ${selectedTemplate.value?.label} and ${onAudiocpp.value ? 'makes them on the audio.cpp server' : 'queues them on ComfyUI'}`;
});
// Extra ElevenLabs clips beside an ACE song (music.elevenlabs with its own item, e.g. a voice-over CTA).
const ttsBusy = ref(false);
const ttsJob = computed(() => Object.values(live.jobs).find((j) => j.project === props.slug && j.label.startsWith('ElevenLabs')) || null);
const extraClips = computed(() => (!elevenSource.value && status.value?.elevenlabs?.takes.length ? status.value.elevenlabs : null));
async function generateClips() {
  ttsBusy.value = true;
  error.value = null;
  try {
    const r = await post<{ log: string }>(`/api/projects/${props.slug}/tts`, {});
    toast(`ElevenLabs clips made for "${extraClips.value?.item}"`, { detail: r.log });
  } catch (e) { error.value = errorText(e); }
  finally { ttsBusy.value = false; }
}
// Cloned voice clips (music.voice) on the audio.cpp server.
const voiceBusy = ref(false);
const voiceJob = computed(() => Object.values(live.jobs).find((j) => j.project === props.slug && j.label.startsWith('Voice')) || null);
const voiceClips = computed(() => (status.value?.voice?.takes.length ? status.value.voice : null));
async function generateVoice() {
  voiceBusy.value = true;
  error.value = null;
  try {
    const r = await post<{ log: string }>(`/api/projects/${props.slug}/voice`, {});
    toast(`Voice clips made for "${voiceClips.value?.item}"`, { detail: r.log });
  } catch (e) { error.value = errorText(e); }
  finally { voiceBusy.value = false; }
}

async function generate() {
  if (!(await save())) return;
  generating.value = true;
  error.value = null;
  queuedCount.value = null;
  try {
    const r = await post<{ count?: number; made?: number; log: string }>(`/api/projects/${props.slug}/music/generate`, {});
    const n = r.count ?? r.made ?? null;
    queuedCount.value = n;
    queuedVerb.value = r.made ? 'Made' : 'Queued';
    toast(n ? `${queuedVerb.value} ${n} music take${n === 1 ? '' : 's'}` : 'Music takes made', { detail: r.log });
  } catch (e) { error.value = errorText(e); }
  finally { generating.value = false; }
}
</script>

<template>
  <section v-if="status && options" class="card music stack">
    <div class="row wrap">
      <h3>Music</h3>
      <span class="tag">{{ activeStyle ? `style: ${activeStyle.label}` : 'custom style' }}</span>
      <span v-if="dirty" class="tiny warnc">unsaved changes</span>
      <span class="grow"></span>
      <button type="button" class="btn" :disabled="!dirty || busy" @click="reset">Revert</button>
      <button type="button" class="btn" :disabled="!dirty || busy" @click="saveClicked"><Icon name="save" :size="14" /> Save</button>
    </div>

    <p v-if="changedOnDisk" class="notice small">The music settings changed on disk while you were editing. <button type="button" class="btn sm" @click="load">Discard my edits and reload</button></p>

    <div class="stack tight">
      <span class="label">Style preset</span>
      <div class="seg wrap" role="group" aria-label="Style preset">
        <button v-for="s in options.styles" :key="s.key" type="button" :aria-pressed="activeStyle?.key === s.key" :title="s.description" @click="applyStyle(s)">
          {{ s.label }}<span v-if="s.source === 'personal'" class="count">mine</span>
        </button>
      </div>
      <p class="tiny dim">A preset fills in the tags, tempo, key and time signature. Edit them freely afterwards; nothing is saved until you save or generate.</p>
    </div>

    <label class="field">Style tags (genre, instruments, vocals, mood)
      <textarea v-model="form.tags" class="textarea" rows="4" spellcheck="false"></textarea>
    </label>

    <div class="grid">
      <label class="field">BPM <input v-model.number="form.bpm" class="input" type="number" min="30" max="300"></label>
      <label class="field">Key
        <select v-model="form.keyscale" class="select">
          <option v-for="k in options.keyscales" :key="k" :value="k">{{ k }}</option>
        </select>
      </label>
      <label class="field">Time signature
        <select v-model.number="form.timesignature" class="select">
          <option v-for="t in options.timesignatures" :key="t" :value="t">{{ t }}/4</option>
        </select>
      </label>
      <label class="field">Language
        <select v-model="form.language" class="select">
          <option v-for="l in options.languages" :key="l" :value="l">{{ l }}</option>
        </select>
      </label>
      <label class="field">Length (s) <input v-model.number="form.duration" class="input" type="number" min="5" max="600" step="1"></label>
      <label class="field">Takes <input v-model.number="form.variants" class="input" type="number" min="1" max="10" placeholder="5"></label>
    </div>

    <label class="field">Music workflow
      <select v-model="form.template" class="select">
        <option v-if="!selectedTemplate" value="" disabled>Pick a workflow</option>
        <option v-for="t in templates" :key="t.name" :value="t.name" :disabled="t.needsReference && !status.reference">
          {{ t.label }}{{ t.needsReference && !status.reference ? ' (needs music.reference)' : '' }}
        </option>
      </select>
      <span class="tiny dim">{{ templateNote }} Template <span class="mono">{{ form.template }}</span>. To offer another workflow, add a <span class="mono">kind: music</span> entry to workflow-templates/templates.yaml (ComfyUI) or audiocpp.yaml.</span>
    </label>

    <p v-if="error" class="error-box pre small">{{ error }}</p>

    <div class="row wrap">
      <button type="button" class="btn solid" :disabled="busy || !!blocked" @click="generate"><Icon name="music" :size="14" /> Generate music</button>
      <span class="tiny dim">{{ hint }}</span>
      <span class="grow"></span>
      <RouterLink v-if="queuedCount" class="small" :to="`/p/${slug}/music`">{{ queuedVerb }} {{ queuedCount }} take{{ queuedCount === 1 ? '' : 's' }}: review them in Music <Icon name="chevron" :size="12" /></RouterLink>
    </div>

    <div v-if="extraClips" class="row wrap clips">
      <button type="button" class="btn" :disabled="ttsBusy || !!ttsJob" @click="generateClips"><Icon name="mic" :size="14" /> {{ ttsJob ? 'Making clips…' : 'Generate voice clips' }}</button>
      <span class="tiny dim">ElevenLabs item <span class="mono">{{ extraClips.item }}</span>: {{ extraClips.takes.join(', ') }}{{ extraClips.variants ? ` × ${extraClips.variants}` : '' }}. Paid API calls; review them in Music.</span>
    </div>

    <div v-if="voiceClips" class="row wrap clips">
      <button type="button" class="btn" :disabled="voiceBusy || !!voiceJob || !live.status.audiocpp" @click="generateVoice"><Icon name="mic" :size="14" /> {{ voiceJob ? 'Making clips…' : 'Generate cloned voice' }}</button>
      <span class="tiny dim">Item <span class="mono">{{ voiceClips.item }}</span>: {{ voiceClips.takes.join(', ') }} × {{ voiceClips.variants || 2 }}, spoken in the voice of your recording by the audio.cpp server{{ live.status.audiocpp ? '. Review them in Music.' : ', which is offline.' }}</span>
    </div>
  </section>
  <p v-else-if="error" class="error-box pre small">{{ error }}</p>
</template>

<style scoped>
.music { padding: 16px 18px; gap: 14px; }
h3 { margin: 0; font-size: 15px; }
.tight { gap: 6px; }
.seg.wrap { flex-wrap: wrap; align-self: flex-start; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
.warnc { color: var(--warn-text); }
.clips { border-top: 1px solid var(--line); padding-top: 12px; }
</style>
