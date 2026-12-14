<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { ScriptStatus, TakeKind } from '../types';
import { api } from '../api';
import { onLive } from '../live';
import { projectBySlug } from '../stores';
import TakesBoard from '../components/TakesBoard.vue';
import GenerateBar from '../components/GenerateBar.vue';

const props = defineProps<{ kind: TakeKind }>();
const route = useRoute();
const slug = computed(() => String(route.params.slug));
const summary = computed(() => projectBySlug(slug.value));
const script = ref<ScriptStatus | null>(null);
// Scenes with `reuse:` borrow another scene's keyframe and clip, so the boards and the generate bar skip them.
const ownScenes = computed(() => (script.value?.scenes || []).filter((s) => !s.reuse));

async function loadScript() {
  if (props.kind === 'music') return;
  script.value = await api<ScriptStatus>(`/api/projects/${slug.value}/scenes`).catch(() => null);
}
watch(slug, loadScript, { immediate: true });
const off = onLive('project.changed', (m) => { if (m.slug === slug.value && m.parts.includes('spec')) loadScript(); });
onUnmounted(off);
</script>

<template>
  <div class="stage">
    <p v-if="kind !== 'music' && script && !script.isApproved" class="notice warnline">
      The scene script {{ script.approved ? 'changed since it was approved' : 'is not approved' }}, so builds and retakes are refused.
      <RouterLink :to="{ name: 'script', params: { slug } }">Review the script</RouterLink>
    </p>
    <GenerateBar v-if="summary?.type !== 'music' || kind === 'music'" :project="slug" :kind="kind" :scenes="ownScenes" :script-approved="!!script?.isApproved" />
    <TakesBoard :project="slug" :kind="kind" :scenes="ownScenes" :personas="summary?.personas || []"
      :can-retake="kind !== 'music' && !!script?.isApproved" />
  </div>
</template>

<style scoped>
.stage { display: flex; flex-direction: column; flex: 1; }
.warnline { margin: 16px 28px 0; }
</style>
