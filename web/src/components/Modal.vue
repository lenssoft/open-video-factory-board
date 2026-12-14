<script setup lang="ts">
import { onMounted, onUnmounted, ref, nextTick } from 'vue';

const props = withDefaults(defineProps<{ title?: string; width?: string; busy?: boolean }>(), { width: '560px', busy: false });
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
let lastFocus: HTMLElement | null = null;

const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !props.busy) emit('close'); };
onMounted(async () => {
  lastFocus = document.activeElement as HTMLElement | null;
  document.addEventListener('keydown', onKey);
  await nextTick();
  (panel.value?.querySelector<HTMLElement>('[autofocus], textarea, input, button.primary, button') || panel.value)?.focus();
});
onUnmounted(() => { document.removeEventListener('keydown', onKey); lastFocus?.focus?.(); });
</script>

<template>
  <Teleport to="body">
    <div class="backdrop" @mousedown.self="!busy && emit('close')">
      <div ref="panel" class="panel" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" :style="{ maxWidth: width }">
        <header v-if="title || $slots.head" class="head">
          <slot name="head"><h2>{{ title }}</h2></slot>
          <button type="button" class="btn ghost sm icon" aria-label="Close" :disabled="busy" @click="emit('close')">✕</button>
        </header>
        <div class="body"><slot /></div>
        <footer v-if="$slots.foot" class="foot"><slot name="foot" /></footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.backdrop { position: fixed; inset: 0; z-index: 50; background: rgba(5, 6, 8, 0.72); display: flex; align-items: flex-start; justify-content: center; padding: 10vh 16px 16px; overflow-y: auto; }
.panel { width: 100%; background: #17181c; border: 1px solid var(--line-2); border-radius: 14px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5); display: flex; flex-direction: column; max-height: 85vh; outline: none; }
.head { display: flex; align-items: center; gap: 12px; padding: 18px 20px 0; }
.head :deep(h2) { font-size: 18px; flex: 1; }
.body { padding: 14px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 20px 18px; }
</style>
