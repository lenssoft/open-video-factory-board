<script setup lang="ts">
// Review board for one kind of take: scene-grouped cards (with live render placeholders), a song timeline,
// filters, multi-select bulk actions (retake / delete) and the inspector.
import { computed, reactive, ref, toRef, watch } from 'vue';
import type { Asset, Kind, Scene, SceneState } from '../types';
import { useAssets, markApproved, toast } from '../stores';
import { live, queueFor } from '../live';
import { errorText, post } from '../api';
import { fixed, fmtBytes, mediaUrl, personaTint, runLabel } from '../utils';
import Icon from './Icon.vue';
import TakeCard from './TakeCard.vue';
import RenderCard from './RenderCard.vue';
import SongStrip from './SongStrip.vue';
import Inspector from './Inspector.vue';
import RetakeDialog from './RetakeDialog.vue';
import DeleteDialog from './DeleteDialog.vue';
import Lightbox from './Lightbox.vue';

const props = withDefaults(defineProps<{
  project: string;
  kind: Kind;
  item?: string;
  scenes?: Scene[];
  personas?: string[];
  canRetake?: boolean;
}>(), { scenes: () => [], personas: () => [], canRetake: false });

type Filter = 'all' | 'unapproved' | 'approved' | 'rendering';
const { state, list } = useAssets(toRef(props, 'project'));

const assets = computed(() => list.value.filter((a) => a.kind === props.kind && (!props.item || a.item === props.item)));
const queued = computed(() => queueFor(props.project, props.kind, props.item));
const approvedItems = computed(() => new Set(assets.value.filter((a) => a.approved).map((a) => a.item)));
const isLeftover = (a: Asset) => !a.approved && approvedItems.value.has(a.item);
const sceneById = computed(() => Object.fromEntries(props.scenes.map((s) => [s.id, s])));
const pendingPositions = computed(() => Object.fromEntries(live.queue.pending.map((q, i) => [q.promptId, i + 1])));

// ---- view state (persisted per kind) ----
const filter = ref<Filter>('all');
const latestKey = `vs.latest.${props.kind}`;
const latestOnly = ref(localStorage.getItem(latestKey) === '1');
watch(latestOnly, (v) => localStorage.setItem(latestKey, v ? '1' : '0'));
const focus = ref<string | null>(null);
const inspectRel = ref<string | null>(null);

// ---- grouping ----
const order = { approved: 0, unapproved: 1 } as const;
const groups = computed(() => {
  const byItem = new Map<string, Asset[]>();
  for (const a of assets.value) (byItem.get(a.item) || byItem.set(a.item, []).get(a.item)!).push(a);
  const ids = new Set<string>([...props.scenes.map((s) => s.id), ...byItem.keys(), ...queued.value.map((q) => q.item || '')]);
  ids.delete('');
  const sceneIds = props.scenes.map((s) => s.id);
  const sorted = [...ids].sort((a, b) => {
    const ia = sceneIds.indexOf(a); const ib = sceneIds.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    if (a === 'song') return -1;
    if (b === 'song') return 1;
    return a.localeCompare(b);
  });
  return sorted.map((id) => {
    const all = byItem.get(id) || [];
    const maxRun = Math.max(0, ...all.map((a) => a.run));
    let takes = all.filter((a) => filter.value === 'all' || (filter.value === 'approved' ? a.approved : filter.value === 'unapproved' ? !a.approved : false));
    if (latestOnly.value) takes = takes.filter((a) => a.approved || a.run === maxRun);
    takes = takes.slice().sort((a, b) => order[a.approved ? 'approved' : 'unapproved'] - order[b.approved ? 'approved' : 'unapproved'] || b.run - a.run || a.variant - b.variant);
    const renders = filter.value === 'all' || filter.value === 'rendering' ? queued.value.filter((q) => q.item === id) : [];
    const candidates = all.filter((a) => !a.approved);
    return {
      id,
      scene: sceneById.value[id] || null,
      takes,
      renders,
      all,
      candidates,
    };
  }).filter((g) => (filter.value === 'all' ? g.scene || g.all.length || g.renders.length : g.takes.length || g.renders.length));
});

const counts = computed(() => ({
  all: assets.value.length,
  unapproved: assets.value.filter((a) => !a.approved).length,
  approved: assets.value.filter((a) => a.approved).length,
  rendering: queued.value.length,
}));
const filters: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All takes' }, { key: 'unapproved', label: 'Unapproved' }, { key: 'approved', label: 'Approved' }, { key: 'rendering', label: 'Rendering' },
];

// ---- song strip ----
const sceneStates = computed<Record<string, SceneState>>(() => {
  const out: Record<string, SceneState> = {};
  for (const s of props.scenes) {
    const all = assets.value.filter((a) => a.item === s.id);
    const rendering = queued.value.some((q) => q.item === s.id);
    const approved = all.some((a) => a.approved);
    const others = all.some((a) => !a.approved);
    out[s.id] = rendering ? 'rendering' : approved ? (others ? 'leftover' : 'approved') : others ? 'pending' : 'missing';
  }
  return out;
});
const songLabel = computed(() => {
  const song = list.value.find((a) => a.kind === 'music' && a.item === 'song' && a.approved);
  return song ? `music song ${runLabel(song)} · s${song.seed}` : 'no approved song';
});
function pick(id: string) {
  focus.value = id;
  document.getElementById(`grp-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---- selection ----
const selected = reactive(new Set<string>());
const selectable = computed(() => assets.value.filter((a) => !a.approved));
const selectedAssets = computed(() => selectable.value.filter((a) => selected.has(a.rel)));
const visibleRels = computed(() => new Set(groups.value.flatMap((g) => g.takes.map((a) => a.rel))));
const hiddenSelected = computed(() => selectedAssets.value.filter((a) => !visibleRels.value.has(a.rel)).length);
const leftovers = computed(() => selectable.value.filter(isLeftover));
const pendingRels = computed(() => new Set(selectable.value.filter((a) => !isLeftover(a)).map((a) => a.rel)));
const selectedBytes = computed(() => selectedAssets.value.reduce((n, a) => n + (a.size || 0), 0));
const selectedScenes = computed(() => [...new Set(selectedAssets.value.map((a) => a.item))].map((id) => sceneById.value[id]).filter(Boolean) as Scene[]);

function toggle(rel: string) { if (selected.has(rel)) selected.delete(rel); else selected.add(rel); }
function selectSet(list: Asset[]) { selected.clear(); for (const a of list) selected.add(a.rel); }
function toggleGroup(cands: Asset[]) {
  const all = cands.length > 0 && cands.every((a) => selected.has(a.rel));
  for (const a of cands) { if (all) selected.delete(a.rel); else selected.add(a.rel); }
}
watch(selectable, (now) => { const keep = new Set(now.map((a) => a.rel)); for (const r of [...selected]) if (!keep.has(r)) selected.delete(r); });

// ---- actions ----
const inspected = computed(() => (inspectRel.value ? state.value.byRel[inspectRel.value] || null : null));
const inspectedKeyframe = computed(() => (props.kind === 'video' && inspected.value
  ? list.value.find((a) => a.kind === 'keyframe' && a.item === inspected.value!.item && a.approved) || null : null));
const approvedKeyframe = (id: string) => (props.kind === 'video' ? list.value.find((a) => a.kind === 'keyframe' && a.item === id && a.approved) || null : null);

async function approve(a: Asset) {
  try {
    const r = await post<{ dest: string }>('/api/approve', { rel: a.rel });
    markApproved(props.project, a.rel);
    selected.delete(a.rel);
    toast(`Approved ${a.item} ${runLabel(a)} → ${r.dest}`);
  } catch (e) { toast(errorText(e), { tone: 'error', timeout: 12000 }); }
}

const deleting = ref<Asset[] | null>(null);
const retaking = ref<Scene[] | null>(null);
function onDeleted(rels: string[]) {
  for (const r of rels) selected.delete(r);
  if (inspectRel.value && rels.includes(inspectRel.value)) inspectRel.value = null;
}
const retakeable = computed(() => props.canRetake && (props.kind === 'keyframe' || props.kind === 'video'));

// ---- full-resolution / fullscreen preview: every image or clip on the board in display order, or one image
// (the approved keyframe next to a video scene) ----
const boardImages = computed(() => groups.value.flatMap((g) => g.takes).filter((a) => a.media === 'image' || a.media === 'video'));
const zoomRel = ref<string | null>(null);
const zoomOnly = ref<Asset[] | null>(null);
const zoomItems = computed(() => zoomOnly.value || boardImages.value);
const leftoverRels = computed(() => new Set(leftovers.value.map((a) => a.rel)));
function zoom(a: Asset) {
  zoomOnly.value = boardImages.value.some((b) => b.rel === a.rel) ? null : [a];
  zoomRel.value = a.rel;
}
function closeZoom() { zoomRel.value = null; zoomOnly.value = null; }
watch(zoomRel, (rel) => { if (rel && !zoomOnly.value && state.value.byRel[rel]) inspectRel.value = rel; });
</script>

<template>
  <div class="board">
    <section class="col">
      <SongStrip v-if="scenes.length && (kind === 'keyframe' || kind === 'video')" :scenes="scenes" :states="sceneStates" :focus="focus" :label="songLabel" @pick="pick" />

      <div class="row wrap toolbar">
        <div class="seg" role="group" aria-label="Filter takes">
          <button v-for="f in filters" :key="f.key" type="button" :aria-pressed="filter === f.key" @click="filter = f.key">
            {{ f.label }} <span class="count">{{ counts[f.key] }}</span>
          </button>
        </div>
        <label class="row check"><input v-model="latestOnly" type="checkbox"> Latest run + approved only</label>
        <span class="grow"></span>
        <button type="button" class="btn" :disabled="!leftovers.length" title="Unapproved takes of items that already have an approved take" @click="selectSet(leftovers)">
          <Icon name="broom" :size="14" /> Select leftovers <span class="dim">{{ leftovers.length }}</span>
        </button>
        <button type="button" class="btn" :disabled="!selectable.length" @click="selectSet(selectable)">
          <Icon name="select" :size="14" /> Select all unapproved <span class="dim">{{ selectable.length }}</span>
        </button>
      </div>

      <div v-if="selectedAssets.length" class="bulk" role="region" aria-label="Bulk actions">
        <strong>{{ selectedAssets.length }} selected</strong>
        <span class="muted small">
          {{ fmtBytes(selectedBytes) }}<template v-if="hiddenSelected"> · {{ hiddenSelected }} not shown by the current filter</template> · approved takes are locked
        </span>
        <span class="grow"></span>
        <button v-if="retakeable && selectedScenes.length" type="button" class="btn sm" @click="retaking = selectedScenes">
          <Icon name="retake" :size="14" /> Retake {{ selectedScenes.length }} scene{{ selectedScenes.length === 1 ? '' : 's' }}
        </button>
        <button type="button" class="btn sm danger" @click="deleting = selectedAssets"><Icon name="trash" :size="14" /> Delete {{ selectedAssets.length }}…</button>
        <button type="button" class="btn sm ghost icon" aria-label="Clear selection" @click="selected.clear()"><Icon name="x" :size="14" /></button>
      </div>

      <p v-if="state.error" class="error-box">{{ state.error }}</p>
      <p v-else-if="!state.loaded" class="dim">Loading takes…</p>

      <article v-for="g in groups" :id="`grp-${g.id}`" :key="g.id" class="group" :class="{ focus: focus === g.id }">
        <header class="ghead">
          <input v-if="g.candidates.length" type="checkbox" :aria-label="`Select unapproved takes of ${g.id}`"
            :checked="g.candidates.every((a) => selected.has(a.rel))" @change="toggleGroup(g.candidates)">
          <h2>{{ g.id }}</h2>
          <span v-if="g.scene" class="mono tiny time">{{ fixed(g.scene.start) }} – {{ fixed(g.scene.start + g.scene.duration) }} s</span>
          <span v-if="g.scene?.line" class="lyric">“{{ g.scene.line }}”</span>
          <span class="grow"></span>
          <template v-if="g.scene">
            <span v-for="p in g.scene.personas" :key="p" class="persona">
              <span class="av" :style="{ background: personaTint(p)[0], color: personaTint(p)[1] }">{{ p.charAt(0).toUpperCase() }}</span>{{ p }}
            </span>
            <span v-if="kind === 'video'" class="tag" :class="g.scene.video.lipsync === false ? 'plain' : 'accent'"
              :title="g.scene.video.lipsync === false ? 'image-to-video, no audio conditioning' : 'audio-to-video on the vocal stem'">
              {{ g.scene.video.lipsync === false ? 'no lip sync · i2v' : 'lip sync · a2v' }}
            </span>
            <span v-if="kind === 'video' && g.scene.video.mute_from != null" class="tag plain">mute from {{ g.scene.video.mute_from }} s</span>
          </template>
          <span v-if="g.candidates.length" class="tiny dim">{{ g.candidates.length }} unapproved</span>
          <button v-if="retakeable && g.scene" type="button" class="btn sm" @click="retaking = [g.scene]"><Icon name="retake" :size="13" /> Retake</button>
        </header>
        <div v-if="g.scene" class="prompt-row">
          <img v-if="approvedKeyframe(g.id)" class="kf" title="Full-resolution preview" @click="zoom(approvedKeyframe(g.id)!)" :src="mediaUrl(approvedKeyframe(g.id)!.rel)" :alt="`Approved keyframe of ${g.id}`" loading="lazy">
          <p class="prompt">{{ kind === 'keyframe' ? g.scene.image.prompt : g.scene.video.prompt }}</p>
        </div>
        <div v-if="g.takes.length || g.renders.length" class="cards" :class="{ wide: kind === 'music' }">
          <RenderCard v-for="q in g.renders" :key="q.promptId" :q="q" :position="pendingPositions[q.promptId]" />
          <TakeCard v-for="a in g.takes" :key="a.rel" :asset="a" :selected="selected.has(a.rel)" :inspected="inspectRel === a.rel"
            :leftover="isLeftover(a)" @toggle="toggle(a.rel)" @inspect="inspectRel = a.rel" @zoom="zoom(a)" @approve="approve(a)" @delete="deleting = [a]" />
        </div>
        <p v-else class="tiny dim">
          {{ g.all.length ? `${g.all.length} take${g.all.length === 1 ? '' : 's'} hidden by the filter.` : 'No takes yet.' }}
        </p>
      </article>

      <p v-if="state.loaded && !groups.length" class="empty">
        {{ filter === 'all' ? 'Nothing generated yet.' : 'Nothing matches this filter.' }}
      </p>
    </section>

    <Inspector class="insp" :asset="inspected" :scene="inspected ? sceneById[inspected.item] : null" :keyframe="inspectedKeyframe"
      :leftover="inspected ? isLeftover(inspected) : false" :can-retake="retakeable && !!(inspected && sceneById[inspected.item])"
      @close="inspectRel = null" @approve="inspected && approve(inspected)" @delete="inspected && (deleting = [inspected])"
      @retake="inspected && (retaking = [sceneById[inspected.item]])" @zoom="zoom" />

    <Lightbox v-if="zoomRel" v-model:rel="zoomRel" :items="zoomItems" :scenes="sceneById" :leftovers="leftoverRels" :paused="!!deleting || !!retaking"
      @close="closeZoom" @approve="approve" @delete="(a) => (deleting = [a])" />

    <DeleteDialog v-if="deleting" :project="project" :assets="deleting" :pending-rels="pendingRels" @close="deleting = null" @done="onDeleted" />
    <RetakeDialog v-if="retaking && (kind === 'keyframe' || kind === 'video')" :project="project" :kind="kind" :scenes="retaking" :personas="personas"
      @close="retaking = null" @done="retaking = null; selected.clear()" />
  </div>
</template>

<style scoped>
.board { display: flex; flex-wrap: wrap; align-items: flex-start; flex: 1; }
.col { flex: 999 1 520px; min-width: 0; padding: 20px 28px 48px; display: flex; flex-direction: column; gap: 16px; }
.insp { flex: 1 1 330px; max-width: 100%; align-self: stretch; }
@media (min-width: 1100px) {
  .insp { flex: 0 0 360px; position: sticky; top: 0; max-height: 100vh; overflow-y: auto; align-self: flex-start; min-height: 100vh; }
}
.toolbar { gap: 10px; }
.check { color: var(--text-2); height: 36px; padding: 0 4px; cursor: pointer; }
.bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; background: var(--accent-bg); border: 1px solid var(--accent-line); border-radius: 10px; padding: 8px 10px 8px 14px; position: sticky; top: 8px; z-index: 5; }
.group { border-top: 1px solid #1f2125; padding-top: 16px; display: flex; flex-direction: column; gap: 12px; scroll-margin-top: 64px; }
.group.focus h2 { color: var(--accent-text); }
.ghead { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.time { color: var(--muted); background: var(--surface-2); border-radius: 5px; padding: 2px 7px; }
.lyric { color: var(--lyric); font-style: italic; }
.persona { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-2); background: var(--surface-2); border: 1px solid #25282d; border-radius: 999px; padding: 2px 8px 2px 3px; }
.av { width: 18px; height: 18px; border-radius: 50%; font-size: 10px; font-weight: 600; display: flex; align-items: center; justify-content: center; }
.prompt-row { display: flex; gap: 12px; align-items: flex-start; }
.kf { width: 112px; border-radius: 6px; flex: none; cursor: zoom-in; }
.prompt { max-width: 900px; color: var(--muted); line-height: 1.5; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
.cards.wide { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
</style>
