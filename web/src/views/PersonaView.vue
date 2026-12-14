<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { Persona } from '../types';
import { api, errorText, post } from '../api';
import { onLive } from '../live';
import { personaTint } from '../utils';
import { live } from '../live';
import { toast } from '../stores';
import Icon from '../components/Icon.vue';
import TakesBoard from '../components/TakesBoard.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const persona = ref<Persona | null>(null);
const error = ref<string | null>(null);

async function load() {
  try { persona.value = await api<Persona>(`/api/personas/${slug.value}`); error.value = null; }
  catch (e) { error.value = errorText(e); }
}
watch(slug, load, { immediate: true });
const off = onLive('project.changed', (m) => { if (m.slug === '_globals' && m.parts.includes('personas')) load(); });
onUnmounted(off);
// New portraits: build _globals persona <slug> + queue, as a server job.
const variants = ref<number | ''>('');
const busy = ref(false);
const job = computed(() => Object.values(live.jobs).find((j) => j.label.startsWith(`Portraits ${slug.value}`)) || null);
async function generate() {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ count: number; log: string }>(`/api/personas/${slug.value}/generate`, variants.value === '' ? {} : { variants: variants.value });
    toast(`Queued ${r.count} portrait${r.count === 1 ? '' : 's'} of ${slug.value}`, { detail: r.log });
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}
</script>

<template>
  <div class="persona">
    <p v-if="error" class="page error-box">{{ error }}</p>
    <header v-else-if="persona" class="phead">
      <div class="portrait" :style="{ background: personaTint(slug)[0] }">
        <img v-if="persona.portraitUrl" :src="persona.portraitUrl" :alt="`${persona.name} portrait`">
        <span v-else :style="{ color: personaTint(slug)[1] }">{{ slug.charAt(0).toUpperCase() }}</span>
      </div>
      <div class="stack grow">
        <div class="crumbs"><RouterLink to="/personas">Personas</RouterLink><span aria-hidden="true">/</span><span class="mono">{{ slug }}</span></div>
        <h1>{{ persona.name }}</h1>
        <p class="muted desc">{{ persona.description }}</p>
        <div class="row wrap small">
          <span class="dim">Used in</span>
          <RouterLink v-for="u in persona.usedBy" :key="u" :to="`/p/${u}`" class="chip mono">{{ u }}</RouterLink>
          <span v-if="!persona.usedBy.length" class="dim">no project yet</span>
          <span class="dim">·</span>
          <span v-if="persona.portrait" class="mono tiny dim">{{ persona.portrait }}</span>
          <span v-else class="tag warn">no approved portrait</span>
        </div>
        <div v-if="persona.canGenerate" class="row wrap">
          <label class="row small">Portraits <input v-model.number="variants" class="input count" type="number" min="1" max="8" placeholder="4"></label>
          <button type="button" class="btn solid" :disabled="busy || !!job" @click="generate"><Icon name="user" :size="14" /> {{ job ? 'Queueing…' : 'Generate portraits' }}</button>
          <span class="tiny dim">From the image prompt in globals/personas/{{ slug }}/persona.yaml; approve one below.</span>
        </div>
        <p v-else class="tiny dim">Imported persona (no image prompt in persona.yaml), so there's nothing to generate.</p>
      </div>
    </header>
    <TakesBoard project="_globals" kind="persona" :item="slug" />
  </div>
</template>

<style scoped>
.persona { display: flex; flex-direction: column; flex: 1; }
.phead { display: flex; flex-wrap: wrap; gap: 20px; padding: 22px 28px; background: #111215; border-bottom: 1px solid var(--line); }
.portrait { width: 140px; aspect-ratio: 4 / 5; border-radius: 12px; overflow: hidden; display: flex; align-items: center; justify-content: center; font-size: 48px; font-weight: 700; flex: none; }
.portrait img { width: 100%; height: 100%; object-fit: cover; }
.desc { max-width: 820px; line-height: 1.5; }
.count { width: 64px; }
</style>
