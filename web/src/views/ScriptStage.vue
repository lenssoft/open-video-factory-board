<script setup lang="ts">
// The script stage: lyric-timed scenes for music videos, a shot list for promo projects.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { projectBySlug } from '../stores';
import ScriptView from './ScriptView.vue';
import PromoScriptView from './PromoScriptView.vue';

const route = useRoute();
const promo = computed(() => projectBySlug(String(route.params.slug))?.type === 'promo');
</script>

<template>
  <PromoScriptView v-if="promo" />
  <ScriptView v-else />
</template>
