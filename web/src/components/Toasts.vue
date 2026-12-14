<script setup lang="ts">
import { toasts, dismissToast } from '../stores';
import Icon from './Icon.vue';
</script>

<template>
  <div class="toasts" role="status" aria-live="polite">
    <div v-for="t in toasts" :key="t.id" class="toast" :class="t.tone">
      <Icon :name="t.tone === 'error' ? 'x' : t.tone === 'info' ? 'info' : 'check'" :stroke="2.6" />
      <div class="txt">
        <span>{{ t.text }}</span>
        <span v-if="t.detail" class="detail mono">{{ t.detail }}</span>
      </div>
      <button type="button" class="btn ghost sm" @click="dismissToast(t.id)">Dismiss</button>
    </div>
  </div>
</template>

<style scoped>
.toasts { position: fixed; right: 20px; bottom: 20px; z-index: 60; display: flex; flex-direction: column; gap: 8px; max-width: min(460px, calc(100vw - 40px)); }
.toast { display: flex; align-items: flex-start; gap: 10px; background: #22252b; border: 1px solid #30343b; border-radius: 10px; padding: 10px 8px 10px 14px; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4); }
.toast > svg { margin-top: 2px; flex: none; }
.toast.ok > svg { color: var(--ok-text); }
.toast.info > svg { color: var(--accent-text); }
.toast.warn > svg { color: var(--warn-text); }
.toast.error { border-color: var(--danger-line); }
.toast.error > svg { color: var(--danger-text); }
.txt { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; padding-top: 1px; }
.detail { font-size: 11px; color: var(--muted); white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; }
</style>
