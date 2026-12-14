<script setup lang="ts">
import { computed } from 'vue';
import type { Asset } from '../types';
import { fileName, mediaUrl, runLabel } from '../utils';
import Icon from './Icon.vue';

const props = defineProps<{ asset: Asset; selected: boolean; inspected: boolean; leftover: boolean }>();
const emit = defineEmits<{ toggle: []; inspect: []; zoom: []; approve: []; delete: [] }>();

const src = computed(() => mediaUrl(props.asset.rel));
// Stems saved next to the take (vocal split, and the band in backing mode), each with its own player.
const STEM_ORDER = ['vocals', 'instruments'];
const stems = computed(() => Object.entries(props.asset.stems || {})
  .sort(([a], [b]) => STEM_ORDER.indexOf(a) - STEM_ORDER.indexOf(b))
  .map(([name, rel]) => ({ name, rel, url: mediaUrl(rel), label: `${name} only` })));
</script>

<template>
  <article class="take" :class="{ approved: asset.approved, selected, inspected, audio: asset.media === 'audio', square: asset.kind === 'persona' }">
    <div class="media" @click="emit('inspect')">
      <!-- One media element per take: keep this v-if / v-else-if / v-else chain unbroken (nothing in between). -->
      <img v-if="asset.media === 'image'" :src="src" :alt="asset.name" loading="lazy" title="Full-resolution preview" @click.stop="emit('zoom')">
      <video v-else-if="asset.media === 'video'" :src="src" preload="metadata" controls playsinline title="Double-click for fullscreen preview"
        @click.stop="emit('inspect')" @dblclick.prevent.stop="emit('zoom')"></video>
      <div v-else class="audio-box" @click.stop>
        <div class="track">
          <audio :src="src" controls preload="none"></audio>
          <a class="dl" :href="src" :download="fileName(asset.rel)" :aria-label="`Download ${fileName(asset.rel)}`" title="Download song"><Icon name="download" :size="15" /></a>
        </div>
        <template v-for="st in stems" :key="st.name">
          <span class="tiny dim">{{ st.label }}</span>
          <div class="track">
            <audio :src="st.url" controls preload="none"></audio>
            <a class="dl" :href="st.url" :download="fileName(st.rel)" :aria-label="`Download ${fileName(st.rel)}`" :title="`Download ${st.name}`"><Icon name="download" :size="15" /></a>
          </div>
        </template>
      </div>

      <button v-if="asset.media === 'image'" type="button" class="zoom" :aria-label="`Full-resolution preview of ${asset.name}`" @click.stop="emit('zoom')"><Icon name="search" :size="14" /></button>
      <button v-else-if="asset.media === 'video'" type="button" class="zoom top" :aria-label="`Fullscreen preview of ${asset.name}`" title="Fullscreen preview" @click.stop="emit('zoom')"><Icon name="expand" :size="14" /></button>

      <label v-if="!asset.approved" class="sel" :title="leftover ? 'Leftover: this item already has an approved take' : 'Not reviewed yet'" @click.stop>
        <input type="checkbox" :checked="selected" :aria-label="`Select ${asset.name}`" @change="emit('toggle')">
      </label>
      <span v-else class="tag ok badge"><Icon name="check" :size="12" :stroke="3" /> Approved</span>
      <span v-if="!asset.approved && !leftover" class="tag warn new">to review</span>
    </div>
    <footer>
      <button type="button" class="ident" :aria-label="`Inspect ${asset.name}`" @click="emit('inspect')">
        <span class="mono">{{ runLabel(asset) }}</span>
        <span class="mono dim ellipsis">s{{ asset.seed }}</span>
      </button>
      <template v-if="!asset.approved">
        <button type="button" class="btn sm ghost icon" :aria-label="`Delete ${asset.name}`" title="Delete from the ComfyUI share" @click="emit('delete')"><Icon name="trash" :size="14" /></button>
        <button type="button" class="btn sm ok" @click="emit('approve')">Approve</button>
      </template>
      <span v-else class="lock" title="Approved files can't be deleted"><Icon name="lock" :size="14" /></span>
    </footer>
  </article>
</template>

<style scoped>
.take { background: #15161a; border: 1px solid #26292e; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; min-width: 0; }
.take.approved { border-color: var(--ok-line); }
.take.selected { border-color: #5d6bc4; }
.take.inspected { box-shadow: 0 0 0 2px var(--accent); }
.media { position: relative; background: #08090a; cursor: pointer; }
.media img, .media video { width: 100%; aspect-ratio: 16 / 9; object-fit: contain; background: #08090a; }
.take.audio .media { cursor: default; }
.take.square .media img { aspect-ratio: 1 / 1; object-fit: cover; }
.media img { cursor: zoom-in; }
.zoom { position: absolute; right: 8px; bottom: 8px; width: 30px; height: 30px; border: 0; border-radius: 7px; background: rgba(14, 15, 17, 0.75); color: #e8e9ec; display: flex; align-items: center; justify-content: center; cursor: pointer; opacity: 0; transition: opacity 0.12s; }
.media:hover .zoom, .zoom:focus-visible { opacity: 1; }
.zoom.top { top: 38px; bottom: auto; } /* clear of the video controls and the status tag */
.audio-box { padding: 40px 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.track { display: flex; align-items: center; gap: 6px; }
.track audio { flex: 1; min-width: 0; }
.dl { flex: none; width: 32px; height: 32px; border-radius: 7px; display: flex; align-items: center; justify-content: center; color: var(--text-2); background: var(--surface-2); border: 1px solid #2a2d33; }
.dl:hover { color: var(--text); border-color: var(--accent); }
.dl:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.sel { position: absolute; left: 6px; top: 6px; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; background: rgba(14, 15, 17, 0.75); border-radius: 7px; cursor: pointer; }
.badge { position: absolute; left: 8px; top: 8px; background: rgba(14, 32, 24, 0.9); }
.new { position: absolute; right: 8px; top: 8px; background: rgba(42, 34, 18, 0.92); }
footer { display: flex; align-items: center; gap: 6px; padding: 8px 10px; min-height: 46px; }
.ident { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; background: none; border: 0; padding: 4px 0; cursor: pointer; text-align: left; font-size: 12px; }
.ident .mono { white-space: nowrap; }
.ident .dim { font-size: 11px; }
.lock { color: var(--dim); display: flex; padding: 0 6px; }
</style>
