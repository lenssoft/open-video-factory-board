<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import type { LyricsStatus } from '../types';
import { api, errorText, post, put } from '../api';
import { onLive } from '../live';
import { toast } from '../stores';
import { dateTime, syllables } from '../utils';
import Icon from '../components/Icon.vue';
import MusicSettings from '../components/MusicSettings.vue';
import LyricPacer from '../components/LyricPacer.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const status = ref<LyricsStatus | null>(null);
const text = ref('');
const error = ref<string | null>(null);
const busy = ref(false);
const changedOnDisk = ref(false);
const missing = ref(false);

const dirty = computed(() => !!status.value && text.value.trim() !== status.value.lyrics.trim());


async function load() {
  error.value = null;
  try {
    status.value = await api<LyricsStatus | null>(`/api/projects/${slug.value}/lyrics`);
    missing.value = !status.value;
    text.value = status.value?.lyrics || '';
    changedOnDisk.value = false;
  } catch (e) { error.value = errorText(e); }
}
watch(slug, load, { immediate: true });
const off = onLive('project.changed', (m) => {
  if (m.slug !== slug.value || !m.parts.includes('spec') || busy.value) return;
  if (dirty.value) changedOnDisk.value = true; else load();
});
onUnmounted(off);

onBeforeRouteLeave(() => !dirty.value || window.confirm('Leave without saving your lyrics edits?'));

const lines = computed(() => text.value.split('\n'));
const gutter = computed(() => {
  const counts = lines.value.map((l) => (l.trim() && !/^\s*\[.*\]\s*$/.test(l) ? syllables(l) : null));
  const freq = new Map<number, number>();
  for (const c of counts) if (c) freq.set(c, (freq.get(c) || 0) + 1);
  const mode = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return counts.map((c) => ({ c, odd: c != null && c !== mode }));
});

async function send(approve: boolean) {
  busy.value = true;
  error.value = null;
  try {
    const url = `/api/projects/${slug.value}/lyrics${approve ? '/approve' : ''}`;
    status.value = approve ? await post<LyricsStatus>(url, { lyrics: text.value }) : await put<LyricsStatus>(url, { lyrics: text.value });
    text.value = status.value.lyrics;
    changedOnDisk.value = false;
    toast(approve ? 'Lyrics approved' : 'Lyrics saved');
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}
</script>

<template>
  <div class="page narrow">
    <p v-if="missing" class="empty">This project has no <span class="mono">music.lyrics</span> block in project.yaml.</p>
    <template v-else-if="status">
      <div class="row wrap">
        <h2>Lyrics</h2>
        <span v-if="status.isApproved" class="tag ok"><Icon name="check" :size="12" :stroke="3" /> approved {{ dateTime(status.approved?.at) }}</span>
        <span v-else-if="status.approved" class="tag warn">changed since approval, re-approve</span>
        <span v-else class="tag warn">not approved</span>
        <span v-if="dirty" class="tiny warnc">unsaved changes</span>
        <span class="grow"></span>
        <button type="button" class="btn" :disabled="busy || !dirty" @click="send(false)"><Icon name="save" :size="14" /> Save</button>
        <button type="button" class="btn ok solid" :disabled="busy" @click="send(true)"><Icon name="check" :size="14" :stroke="2.6" /> Approve</button>
      </div>
      <p class="small dim">Numbers on the left are syllables per line; amber means the count differs from the most common one. Saving an edit clears the approval, and <span class="mono">build music</span> refuses unapproved lyrics.</p>
      <p v-if="changedOnDisk" class="notice small">project.yaml changed on disk while you were editing. <button type="button" class="btn sm" @click="load">Discard my edits and reload</button></p>
      <p v-if="error" class="error-box pre small">{{ error }}</p>
      <div class="editor">
        <div class="gutter mono" aria-hidden="true">
          <div v-for="(g, i) in gutter" :key="i" :class="{ odd: g.odd }">{{ g.c ?? '' }}</div>
        </div>
        <textarea v-model="text" class="mono" spellcheck="false" :rows="lines.length + 1" aria-label="Lyrics"></textarea>
      </div>
      <LyricPacer :lyrics="text" :storage-key="slug" />
      <MusicSettings :slug="slug" :lyrics-approved="status.isApproved" :lyrics-dirty="dirty" />
    </template>
    <p v-else-if="error" class="error-box">{{ error }}</p>
  </div>
</template>

<style scoped>
.narrow { max-width: 900px; }
.warnc { color: var(--warn-text); }
.editor { display: flex; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; font-size: 13px; line-height: 24px; overflow: hidden; }
.gutter { padding: 10px 8px; text-align: right; color: var(--dim); border-right: 1px solid var(--line); min-width: 36px; user-select: none; }
.gutter div { height: 24px; }
.gutter .odd { color: var(--warn); }
textarea { flex: 1; background: transparent; border: 0; outline: none; resize: none; padding: 10px 14px; line-height: 24px; white-space: pre; overflow-x: auto; color: var(--text); font-size: 13px; }
</style>
