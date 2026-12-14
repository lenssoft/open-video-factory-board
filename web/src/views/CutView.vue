<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { EditFolder } from '../types';
import { api, errorText, post } from '../api';
import { live, onLive } from '../live';
import { projectBySlug, toast } from '../stores';
import { dateTime, fmtBytes } from '../utils';
import Icon from '../components/Icon.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const folder = ref<EditFolder | null>(null);
const error = ref<string | null>(null);
const log = ref<string | null>(null);
const busy = ref(false);
const running = computed(() => Object.values(live.jobs).find((j) => j.project === slug.value && j.label.startsWith('Timeline')) || null);

async function load() {
  try { folder.value = await api<EditFolder>(`/api/projects/${slug.value}/edit`); error.value = null; }
  catch (e) { error.value = errorText(e); }
}
watch(slug, load, { immediate: true });
const off = onLive('project.changed', (m) => { if (m.slug === slug.value && m.parts.includes('edit')) load(); });
onUnmounted(off);

// ---- lyrics overlay (scripts/lyrics_overlay.py): transcribe → align → render ----
type Step = 'transcribe' | 'align' | 'render';
const has = (name: string) => !!folder.value?.files.some((f) => f.name === name);
const overlay = computed(() => ({
  transcribe: has('lyrics-whisper.json'),
  align: has('lyrics.json'),
  render: has(`${slug.value}-lyrics.mov`),
}));
const stepJob = computed(() => Object.values(live.jobs).find((j) => j.project === slug.value && j.label.startsWith('Lyrics ')) || null);
const stepBusy = ref<Step | null>(null);
const STEPS: { key: Step; label: string; what: string; needs?: Step }[] = [
  { key: 'transcribe', label: 'Transcribe', what: 'Whisper word timings of the approved take\'s vocal stem → edit/lyrics-whisper.json (a few minutes)' },
  { key: 'align', label: 'Align', what: 'Matches the scene lines to those timings → edit/lyrics.json (hand-editable)', needs: 'transcribe' },
  { key: 'render', label: 'Render', what: 'Transparent ProRes 4444 overlay → the timeline puts it above the scenes', needs: 'align' },
];
async function runStep(step: Step) {
  if (step === 'align' && overlay.value.align && !window.confirm('Align again? This overwrites edit/lyrics.json, including any hand edits.')) return;
  stepBusy.value = step;
  error.value = null;
  try {
    const r = await post<{ log: string }>(`/api/projects/${slug.value}/overlay`, { step });
    log.value = r.log;
    toast(`Lyrics overlay: ${step} done`);
    load();
  } catch (e) { error.value = errorText(e); }
  finally { stepBusy.value = null; }
}

// ---- DaVinci Resolve import (scripts/resolve_import.py; Resolve must be running with External scripting: Local) ----
const resolveName = ref('');
watch(slug, () => { resolveName.value = projectBySlug(slug.value)?.title || slug.value; }, { immediate: true });
const resolveJob = computed(() => Object.values(live.jobs).find((j) => j.label.startsWith('Resolve import')) || null);
const importing = ref(false);
const hasFcpxml = computed(() => has(`${slug.value}.fcpxml`));
async function importResolve() {
  importing.value = true;
  error.value = null;
  try {
    const r = await post<{ log: string }>(`/api/projects/${slug.value}/resolve`, { name: resolveName.value });
    log.value = r.log;
    toast(`Imported into Resolve project "${resolveName.value}"`);
  } catch (e) { error.value = errorText(e); }
  finally { importing.value = false; }
}

// Promo projects: one rough cut per cut (lib/promo-timeline.js), each with a preview MP4.
const isPromo = computed(() => projectBySlug(slug.value)?.type === 'promo');
const previews = computed(() => (folder.value?.files || [])
  .filter((f) => f.name.startsWith(`${slug.value}-`) && f.name.endsWith('-preview.mp4'))
  .map((f) => ({ ...f, cut: f.name.slice(slug.value.length + 1, -'-preview.mp4'.length), url: `/media/projects/${encodeURIComponent(slug.value)}/edit/${encodeURIComponent(f.name)}?v=${Math.round(f.mtime)}` }))
  .sort((a, b) => a.name.localeCompare(b.name)));
const ORDER = ['short', 'ad', 'page'];
const sortedPreviews = computed(() => [...previews.value].sort((a, b) => (ORDER.indexOf(a.cut) + 99) % 100 - (ORDER.indexOf(b.cut) + 99) % 100));

async function build(draft: boolean) {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ log: string }>(`/api/projects/${slug.value}/timeline`, { draft });
    log.value = r.log;
    toast(draft ? 'Draft timeline built' : 'Timeline built');
    load();
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}
</script>

<template>
  <div class="page">
    <div class="row wrap">
      <div class="stack grow">
        <h2>Cut</h2>
        <p v-if="isPromo" class="small muted">One rough cut per cut: <span class="mono">edit/{{ slug }}-&lt;cut&gt;.fcpxml</span> for DaVinci Resolve plus a preview MP4. Camera takes, screen recordings and voice-overs are matched by file name in <span class="mono">input/footage|screen|voice/&lt;scene&gt;-…</span>; anything not captured yet is a crossed-circle placeholder.</p>
        <p v-else class="small muted">Writes <span class="mono">edit/{{ slug }}.fcpxml</span> for DaVinci Resolve: intro, the scenes cut on their lyric lines over the master song, outro. 1920×1080 at 24 fps.</p>
      </div>
      <button v-if="!isPromo" type="button" class="btn" :disabled="busy || !!running" title="Unapproved scenes use their newest take" @click="build(true)">Build draft</button>
      <button type="button" class="btn primary" :disabled="busy || !!running" @click="build(false)"><Icon name="timeline" /> {{ busy || running ? 'Building…' : isPromo ? 'Build rough cuts' : 'Build timeline' }}</button>
    </div>
    <p v-if="error" class="error-box pre small">{{ error }}</p>
    <pre v-if="log" class="log mono">{{ log }}</pre>

    <section v-if="isPromo" class="card pad stack">
      <h3>Rough cuts</h3>
      <div v-if="sortedPreviews.length" class="previews">
        <figure v-for="p in sortedPreviews" :key="p.name" class="preview">
          <video :src="p.url" controls preload="metadata" playsinline></video>
          <figcaption class="small"><strong>{{ projectBySlug(slug)?.cuts?.find((c) => c.id === p.cut)?.label || p.cut }}</strong> <span class="dim mono tiny">{{ p.name }}</span></figcaption>
        </figure>
      </div>
      <p v-else class="dim small">No rough cuts yet: Build rough cuts.</p>
    </section>

    <div v-if="!isPromo" class="cols">
      <section class="card pad stack">
        <h3>Lyrics overlay <span class="tiny dim">optional, before the timeline</span></h3>
        <ol class="steps">
          <li v-for="(st, i) in STEPS" :key="st.key" class="row">
            <span class="num" :class="{ done: overlay[st.key] }">{{ overlay[st.key] ? '✓' : i + 1 }}</span>
            <div class="stack grow tight">
              <span class="small">{{ st.label }}</span>
              <span class="tiny dim">{{ st.what }}</span>
            </div>
            <button type="button" class="btn sm" :disabled="!!stepBusy || !!stepJob || (st.needs && !overlay[st.needs])" @click="runStep(st.key)">
              {{ stepBusy === st.key ? 'Running…' : overlay[st.key] ? 'Again' : 'Run' }}
            </button>
          </li>
        </ol>
        <p class="tiny dim">The timeline includes the overlay when it exists (<span class="mono">edit.lyrics: none</span> leaves it out). Rebuild the timeline after rendering.</p>
      </section>
      <section class="card pad stack">
        <h3>DaVinci Resolve</h3>
        <label class="field">Resolve project (created if it doesn't exist)
          <input v-model="resolveName" class="input" maxlength="100">
        </label>
        <div class="row wrap">
          <button type="button" class="btn" :disabled="!hasFcpxml || importing || !!resolveJob || !resolveName.trim()" @click="importResolve">
            <Icon name="external" :size="14" /> {{ importing ? 'Importing…' : 'Import timeline into Resolve' }}
          </button>
          <span v-if="!hasFcpxml" class="tiny dim">Build the timeline first.</span>
        </div>
        <p class="tiny dim">Resolve has to be running on this Mac with Preferences → System → General → External scripting using: Local. Each import adds a new timeline version.</p>
      </section>
    </div>

    <div class="cols">
      <section class="card pad stack">
        <h3>edit/</h3>
        <table v-if="folder?.files.length" class="table">
          <thead><tr><th>Name</th><th class="num">Size</th><th>Changed</th></tr></thead>
          <tbody>
            <tr v-for="f in folder.files" :key="f.name">
              <td class="mono">{{ f.name }}{{ f.dir ? '/' : '' }}</td>
              <td class="num">{{ f.dir ? '' : fmtBytes(f.size) }}</td>
              <td class="dim nowrap">{{ dateTime(f.mtime) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="dim small">Nothing built yet.</p>
      </section>
      <section class="card pad stack md">
        <h3>timeline.md</h3>
        <pre v-if="folder?.timeline" class="mono tl">{{ folder.timeline }}</pre>
        <p v-else class="dim small">No timeline.md yet.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.previews { display: flex; flex-wrap: wrap; gap: 16px; }
.preview { margin: 0; display: flex; flex-direction: column; gap: 6px; width: 260px; }
.preview video { width: 100%; aspect-ratio: 9 / 16; background: #000; border-radius: 10px; }
.cols { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
.cols > .card { flex: 1 1 380px; min-width: 0; }
.cols > .md { flex: 2 1 480px; }
.steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.steps .num { width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--line-2); display: inline-flex; align-items: center; justify-content: center; font-size: 11px; color: var(--dim); flex: none; }
.steps .num.done { border-color: var(--ok, #3a7); color: var(--ok, #3a7); }
.tight { gap: 2px; }
.log, .tl { margin: 0; white-space: pre-wrap; font-size: 12px; line-height: 1.55; color: var(--text-2); max-height: 560px; overflow: auto; }
.log { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; max-height: 240px; }
</style>
