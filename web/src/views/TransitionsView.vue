<script setup lang="ts">
// Transition recipes (resolve/transitions.yaml): what each looks like, what the shoot must capture, how to build it
// in the free edition of DaVinci Resolve.
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import type { Transition } from '../types';
import { api, errorText } from '../api';

const route = useRoute();
const list = ref<Transition[]>([]);
const error = ref<string | null>(null);
const focus = computed(() => String(route.hash || '').replace(/^#/, ''));
onMounted(async () => {
  try { list.value = await api<Transition[]>('/api/transitions'); }
  catch (e) { error.value = errorText(e); }
  if (focus.value) setTimeout(() => document.getElementById(focus.value)?.scrollIntoView({ block: 'start' }), 50);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="titles">
        <h1>Transition recipes</h1>
        <span class="muted">Footage ↔ screen recording, built in the free edition of DaVinci Resolve. A promo scene's <span class="mono">transition</span> names one of these; the Shoot tab shows what each needs from the takes.</span>
      </div>
    </div>
    <p v-if="error" class="error-box">{{ error }}</p>
    <article v-for="t in list" :id="t.id" :key="t.id" class="card pad stack recipe" :class="{ on: focus === t.id }">
      <div class="row wrap">
        <h2>{{ t.label }}</h2>
        <span class="chip mono">{{ t.id }}</span>
        <span v-if="t.duration" class="tiny dim">{{ t.duration }} frames</span>
      </div>
      <p class="look">{{ t.look }}</p>
      <div class="cols">
        <section v-if="t.out.length">
          <h3>Shot before it must have</h3>
          <ul><li v-for="(x, i) in t.out" :key="i">{{ x }}</li></ul>
        </section>
        <section v-if="t.in.length">
          <h3>Shot after it must have</h3>
          <ul><li v-for="(x, i) in t.in" :key="i">{{ x }}</li></ul>
        </section>
      </div>
      <details>
        <summary>Build it in Resolve ({{ t.build.length }} steps)</summary>
        <ol><li v-for="(x, i) in t.build" :key="i">{{ x }}</li></ol>
      </details>
    </article>
  </div>
</template>

<style scoped>
.recipe { gap: 10px; }
.recipe.on { border-color: var(--accent); }
.look { color: var(--text-2); margin: 0; }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 6px; }
ul, ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; color: var(--text-2); font-size: 13px; }
summary { cursor: pointer; color: var(--accent-text); font-weight: 600; margin-bottom: 8px; }
</style>
