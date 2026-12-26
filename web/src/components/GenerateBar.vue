<script setup lang="ts">
// "Generate" row above a project's takes board: music → more takes with the saved music settings;
// keyframe / video → build + queue for a chosen set of scenes (POST /api/projects/:slug/generate).
import { computed, ref, toRef, watch } from 'vue';
import type { Scene, TakeKind } from '../types';
import { errorText, post } from '../api';
import { live, queueFor } from '../live';
import { projectBySlug, toast, useAssets } from '../stores';
import Icon from './Icon.vue';

const props = defineProps<{ project: string; kind: TakeKind; scenes: Scene[]; scriptApproved: boolean }>();

const { list } = useAssets(toRef(props, 'project'));
const summary = computed(() => projectBySlug(props.project));
const busy = ref(false);
const error = ref<string | null>(null);
const variants = ref<number | ''>('');
const job = computed(() => Object.values(live.jobs).find((j) => j.project === props.project && /^(Generate|Music|Retake|ElevenLabs)/.test(j.label)) || null);
const noun = computed(() => (props.kind === 'keyframe' ? 'keyframes' : props.kind === 'video' ? 'videos' : 'music'));
const defaultTakes = computed(() => (props.kind === 'keyframe' ? 3 : props.kind === 'video' ? 1 : 5));

// ---- per-scene state ----
const rows = computed(() => props.scenes.map((s) => {
  const takes = list.value.filter((a) => a.kind === props.kind && a.item === s.id);
  return {
    id: s.id,
    takes: takes.length,
    approved: takes.some((a) => a.approved),
    rendering: queueFor(props.project, props.kind as 'keyframe' | 'video', s.id).length,
    keyframe: list.value.some((a) => a.kind === 'keyframe' && a.item === s.id && a.approved),
  };
}));
type Scope = 'missing' | 'unapproved' | 'all';
const scopes = computed(() => {
  const r = rows.value;
  return {
    missing: r.filter((x) => !x.takes && !x.rendering).map((x) => x.id),
    unapproved: r.filter((x) => !x.approved).map((x) => x.id),
    all: r.map((x) => x.id),
  } as Record<Scope, string[]>;
});
const scope = ref<Scope>('missing');
const userPicked = ref(false);
// Follow the most useful selection (scenes without takes, then unapproved, then all) until the user picks one.
watch(scopes, (s) => {
  if (!s.all.length || (userPicked.value && s[scope.value].length)) return;
  scope.value = s.missing.length ? 'missing' : s.unapproved.length ? 'unapproved' : 'all';
}, { immediate: true });
const scopeLabels: Record<Scope, string> = { missing: 'Scenes without takes', unapproved: 'Scenes without an approved take', all: 'All scenes' };

const target = computed(() => scopes.value[scope.value]);
const needKeyframe = computed(() => (props.kind === 'video' ? target.value.filter((id) => !rows.value.find((r) => r.id === id)?.keyframe) : []));
const ready = computed(() => target.value.filter((id) => !needKeyframe.value.includes(id)));
const needSong = computed(() => props.kind === 'video' && summary.value?.type === 'music-video' && !summary.value?.approved.music.length);

const blocked = computed(() => {
  if (props.kind === 'music') return null;
  if (!props.scenes.length) return 'Write the scene script first';
  if (!props.scriptApproved) return 'Approve the scene script first';
  if (needSong.value) return 'Approve a music take first (the videos lip-sync to it)';
  if (!target.value.length) return 'No scenes in this selection';
  if (!ready.value.length) return 'Approve a keyframe for these scenes first';
  return null;
});
const hint = computed(() => {
  if (job.value) return `${job.value.label}…`;
  if (blocked.value) return blocked.value;
  if (props.kind === 'music') return 'More takes with the music settings from the Lyrics tab';
  const n = variants.value || null;
  const each = n ? `${n} take${n === 1 ? '' : 's'}` : 'the default takes';
  const skip = needKeyframe.value.length ? ` · skips ${needKeyframe.value.join(', ')} (no approved keyframe)` : '';
  return `${ready.value.join(', ')} · ${each} each${skip}`;
});

async function generate() {
  busy.value = true;
  error.value = null;
  try {
    const body = variants.value === '' ? {} : { variants: variants.value };
    if (props.kind === 'music') {
      const r = await post<{ count?: number; made?: number; log: string }>(`/api/projects/${props.project}/music/generate`, body);
      toast(r.count ? `Queued ${r.count} music take${r.count === 1 ? '' : 's'}` : r.made ? `Made ${r.made} music take${r.made === 1 ? '' : 's'}` : 'Music takes made', { detail: r.log });
    } else {
      const r = await post<{ built: string[]; failed: { scene: string; error: string }[]; count: number; log: string }>(
        `/api/projects/${props.project}/generate`, { kind: props.kind, scenes: ready.value, ...body });
      toast(`Queued ${r.count} ${props.kind} take${r.count === 1 ? '' : 's'} for ${r.built.join(', ')}`, { detail: r.log });
      if (r.failed.length) error.value = r.failed.map((f) => `${f.scene}: ${f.error}`).join('\n');
    }
  } catch (e) { error.value = errorText(e); }
  finally { busy.value = false; }
}
</script>

<template>
  <section class="genbar">
    <div class="row wrap">
      <template v-if="kind !== 'music'">
        <label class="sr-only" for="gen-scope">Which scenes</label>
        <select id="gen-scope" v-model="scope" class="select scope" @change="userPicked = true">
          <option v-for="(ids, key) in scopes" :key="key" :value="key" :disabled="!ids.length">{{ scopeLabels[key] }} ({{ ids.length }})</option>
        </select>
      </template>
      <label class="row small">Takes{{ kind === 'music' ? '' : ' per scene' }}
        <input v-model.number="variants" class="input count" type="number" min="1" :max="kind === 'music' ? 10 : 8" :placeholder="String(defaultTakes)">
      </label>
      <button type="button" class="btn solid" :disabled="busy || !!job || !!blocked" @click="generate">
        <Icon :name="kind === 'music' ? 'music' : kind === 'video' ? 'film' : 'image'" :size="14" />
        Generate {{ noun }}{{ kind !== 'music' && ready.length && !blocked ? ` for ${ready.length} scene${ready.length === 1 ? '' : 's'}` : '' }}
      </button>
      <span class="tiny dim hint">{{ hint }}</span>
      <RouterLink v-if="kind === 'music'" class="small" :to="`/p/${project}/lyrics`">Style &amp; workflow settings</RouterLink>
    </div>
    <p v-if="error" class="error-box pre small">{{ error }}</p>
  </section>
</template>

<style scoped>
.genbar { padding: 14px 28px 0; display: flex; flex-direction: column; gap: 8px; }
.count { width: 64px; }
.scope { width: auto; }
.hint { flex: 1 1 200px; }
</style>
