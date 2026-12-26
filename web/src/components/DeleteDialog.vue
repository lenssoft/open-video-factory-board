<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Asset } from '../types';
import { errorText, post } from '../api';
import { dropAssets, toast } from '../stores';
import { fmtBytes } from '../utils';
import Modal from './Modal.vue';

const props = defineProps<{ project: string; assets: Asset[]; pendingRels: Set<string> }>();
const emit = defineEmits<{ close: []; done: [deleted: string[]] }>();

const busy = ref(false);
const error = ref<string | null>(null);
const bytes = computed(() => props.assets.reduce((n, a) => n + (a.size || 0), 0));
const pending = computed(() => props.assets.filter((a) => props.pendingRels.has(a.rel)).length);
const where = computed(() => (props.assets.every((a) => a.local) ? 'on this machine' : props.assets.some((a) => a.local) ? 'on the ComfyUI share and this machine' : 'on the ComfyUI share'));
const folder = computed(() => props.assets[0]?.rel.split('/').slice(0, -1).join('/') || '');

interface DeleteResult { deleted: string[]; errors: { rel: string; error: string }[] }

async function go() {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<DeleteResult>('/api/delete', { rels: props.assets.map((a) => a.rel) });
    dropAssets(props.project, r.deleted);
    if (r.errors.length) {
      error.value = r.errors.map((e) => `${e.rel.split('/').pop()}: ${e.error}`).join('\n');
      toast(`Deleted ${r.deleted.length}, ${r.errors.length} refused`, { tone: 'warn' });
      emit('done', r.deleted);
      return;
    }
    toast(`Deleted ${r.deleted.length} take${r.deleted.length === 1 ? '' : 's'} · logged to approvals.log`);
    emit('done', r.deleted);
    emit('close');
  } catch (e) {
    error.value = errorText(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="assets.length === 1 ? 'Delete this take?' : `Delete ${assets.length} unapproved takes?`" :busy="busy" @close="emit('close')">
    <p class="muted">
      The files ({{ fmtBytes(bytes) }}) are removed from <span class="mono">{{ folder }}/</span> {{ where }} and can't be recovered.
      Approved takes are never touched.
    </p>
    <p v-if="pending" class="notice small">
      {{ pending }} of these {{ pending === 1 ? 'belongs' : 'belong' }} to an item with no approved take yet, so {{ pending === 1 ? 'it hasn\'t' : 'they haven\'t' }} been decided on.
    </p>
    <ul class="files mono">
      <li v-for="a in assets" :key="a.rel" class="ellipsis">{{ a.name }}</li>
    </ul>
    <ul class="small muted notes">
      <li>Workflow JSONs stay, so every run stays traceable and run numbers are never reused.</li>
      <li>Each deletion is written to approvals.log.</li>
    </ul>
    <p v-if="error" class="error-box pre small">{{ error }}</p>
    <template #foot>
      <button type="button" class="btn" :disabled="busy" @click="emit('close')">Cancel</button>
      <button type="button" class="btn danger solid" :disabled="busy" @click="go">{{ busy ? 'Deleting…' : `Delete ${assets.length}` }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.files { list-style: none; margin: 0; padding: 10px 12px; background: #0f1012; border: 1px solid var(--line); border-radius: 8px; max-height: 200px; overflow: auto; font-size: 11px; color: var(--text-2); display: flex; flex-direction: column; gap: 4px; }
.notes { margin: 0; padding-left: 18px; line-height: 1.7; }
</style>
