<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Asset, Scene, Settings } from '../types';
import { api, errorText } from '../api';
import { dateTime, fileName, fixed, fmtBytes, mediaUrl, runLabel } from '../utils';
import Icon from './Icon.vue';

const props = defineProps<{ asset: Asset | null; scene?: Scene | null; keyframe?: Asset | null; leftover: boolean; canRetake: boolean }>();
const emit = defineEmits<{ approve: []; delete: []; retake: []; close: []; zoom: [a: Asset] }>();

const settings = ref<Settings | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);

watch(() => props.asset?.rel, async (rel) => {
  settings.value = null;
  error.value = null;
  if (!rel) return;
  loading.value = true;
  try {
    const s = await api<Settings>(`/api/settings?rel=${encodeURIComponent(rel)}`);
    if (props.asset?.rel === rel) settings.value = s;
  } catch (e) { if (props.asset?.rel === rel) error.value = errorText(e); }
  finally { loading.value = false; }
}, { immediate: true });

const fmt = (v: unknown) => (typeof v === 'object' && v !== null ? JSON.stringify(v, null, 2) : String(v));
const params = computed(() => {
  const entries = Object.entries(settings.value?.params || {});
  const long = entries.filter(([, v]) => fmt(v).length > 48 || fmt(v).includes('\n'));
  return { short: entries.filter((e) => !long.includes(e)), long };
});
const src = computed(() => (props.asset ? mediaUrl(props.asset.rel) : ''));
</script>

<template>
  <aside class="inspector" aria-label="Take inspector">
    <div class="row">
      <span class="label">Inspector</span>
      <span class="grow"></span>
      <template v-if="asset">
        <span v-if="asset.approved" class="tag ok">Approved</span>
        <span v-else-if="leftover" class="tag plain">Leftover</span>
        <span v-else class="tag warn">To review</span>
        <button type="button" class="btn ghost sm icon" aria-label="Close inspector" @click="emit('close')"><Icon name="x" :size="14" /></button>
      </template>
    </div>

    <p v-if="!asset" class="empty small">Click a take to see the settings it was generated with.</p>

    <template v-else>
      <div class="preview">
        <img v-if="asset.media === 'image'" class="zoomable" :src="src" :alt="asset.name" title="Full-resolution preview" @click="emit('zoom', asset)">
        <video v-else-if="asset.media === 'video'" :key="src" :src="src" controls preload="metadata" playsinline title="Double-click for fullscreen preview" @dblclick.prevent="emit('zoom', asset)"></video>
        <audio v-else :key="src" :src="src" controls preload="none"></audio>
        <button v-if="asset.media !== 'audio'" type="button" class="btn sm expand" title="Fullscreen preview" @click="emit('zoom', asset)"><Icon name="expand" :size="13" /> Preview</button>
      </div>
      <div class="stack tight">
        <h2>{{ asset.item }} · {{ runLabel(asset) }}</h2>
        <span class="mono tiny dim break">{{ asset.name }}</span>
      </div>

      <dl class="facts">
        <template v-if="scene">
          <dt>Song window</dt><dd class="mono">{{ fixed(scene.start) }} s + {{ fixed(scene.duration) }} s</dd>
        </template>
        <dt>Seed</dt><dd class="mono">{{ asset.seed }}</dd>
        <template v-if="settings?.template">
          <dt>Template</dt><dd><RouterLink class="mono" :to="`/templates/${settings.template}`">{{ settings.template }}</RouterLink></dd>
        </template>
        <template v-if="settings?.builtAt"><dt>Built</dt><dd>{{ dateTime(settings.builtAt) }}</dd></template>
        <dt>File</dt><dd>{{ fmtBytes(asset.size) }} · {{ dateTime(asset.mtime) }}</dd>
        <template v-if="keyframe">
          <dt>Keyframe</dt>
          <dd><img class="kf zoomable" title="Full-resolution preview" @click="emit('zoom', keyframe)" :src="mediaUrl(keyframe.rel)" :alt="`Approved keyframe ${keyframe.name}`"><span class="mono tiny">{{ runLabel(keyframe) }}</span></dd>
        </template>
        <template v-for="[k, v] in params.short" :key="k">
          <dt>{{ k }}</dt><dd class="mono break">{{ fmt(v) }}</dd>
        </template>
      </dl>

      <div v-for="[k, v] in params.long" :key="k" class="stack tight">
        <span class="label">{{ k }}</span>
        <p class="longv pre">{{ fmt(v) }}</p>
      </div>
      <p v-if="loading" class="tiny dim">Loading settings…</p>
      <p v-if="error" class="tiny dangerc">{{ error }}</p>
      <p v-if="settings" class="mono tiny dim break">{{ settings.workflow }}</p>

      <div class="stack">
        <button v-if="!asset.approved" type="button" class="btn ok solid lg" @click="emit('approve')"><Icon name="check" :stroke="2.6" /> Approve this take</button>
        <div class="two">
          <a class="btn" :href="src" target="_blank" rel="noopener"><Icon name="external" :size="14" /> Open file</a>
          <a class="btn" :href="src" :download="fileName(asset.rel)"><Icon name="download" :size="14" /> {{ asset.media === 'audio' ? 'Download song' : 'Download' }}</a>
          <a v-for="(rel, name) in asset.stems || {}" :key="name" class="btn" :href="mediaUrl(rel)" :download="fileName(rel)"><Icon name="download" :size="14" /> Download {{ name }}</a>
          <button v-if="canRetake" type="button" class="btn" @click="emit('retake')"><Icon name="retake" :size="14" /> Retake scene</button>
          <button v-if="!asset.approved" type="button" class="btn danger" @click="emit('delete')"><Icon name="trash" :size="14" /> Delete</button>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.inspector { background: var(--panel); border-left: 1px solid var(--line); padding: 20px; display: flex; flex-direction: column; gap: 14px; }
.preview { background: #08090a; border-radius: 10px; overflow: hidden; }
.preview img, .preview video { width: 100%; aspect-ratio: 16 / 9; object-fit: contain; }
.zoomable { cursor: zoom-in; }
.preview { position: relative; }
.expand { position: absolute; right: 6px; top: 6px; background: rgba(14, 15, 17, 0.8); }
.preview audio { margin: 16px 0; }
.tight { gap: 4px; }
.break { word-break: break-all; }
.facts { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 8px 10px; margin: 0; font-size: 12px; }
.facts dt { color: var(--dim); }
.facts dd { margin: 0; min-width: 0; }
.kf { width: 120px; border-radius: 6px; margin-bottom: 4px; }
.longv { font-size: 12.5px; line-height: 1.5; color: var(--text-2); background: var(--surface-2); border: 1px solid #25282d; border-radius: 8px; padding: 10px 12px; max-height: 260px; overflow: auto; }
.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.dangerc { color: var(--danger-text); }
</style>
