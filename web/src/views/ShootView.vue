<script setup lang="ts">
// Shoot: the shot list of a promo project grouped by setup (each camera location, then screen recordings, then
// voice-over), with what each take must capture for its transitions, a done checklist shared by every device
// (projects/<p>/shoot.json) and a teleprompter. /shoot/<slug> is the same page without the sidebar, for the phone.
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { PromoScene, PrompterLine, ShootItem, ShootPlan, Transition } from '../types';
import { api, errorText, put } from '../api';
import { onLive } from '../live';
import { toast } from '../stores';
import { fixed } from '../utils';
import Icon from '../components/Icon.vue';
import Prompter from '../components/Prompter.vue';

const route = useRoute();
const slug = computed(() => String(route.params.slug));
const bare = computed(() => !!route.meta.bare);
const plan = ref<ShootPlan | null>(null);
const error = ref<string | null>(null);
const lanUrls = ref<string[]>([]);

async function load() {
  try { plan.value = await api<ShootPlan>(`/api/projects/${slug.value}/shoot`); error.value = null; }
  catch (e) { error.value = errorText(e); }
}
watch(slug, load, { immediate: true });
api<{ lanUrls?: string[] }>('/api/status').then((s) => { lanUrls.value = s.lanUrls || []; }).catch(() => {});
const off = onLive('project.changed', (m) => {
  if (m.slug === slug.value && m.parts.some((p) => ['shoot', 'spec', 'brief'].includes(p))) load();
});
onUnmounted(off);

// ---- filters (remembered per project on this device) ----
const fkey = computed(() => `vs.shoot.${slug.value}`);
const saved = JSON.parse(localStorage.getItem(`vs.shoot.${String(route.params.slug)}`) || '{}');
const cut = ref<string>(saved.cut || '');
const hideDone = ref<boolean>(!!saved.hideDone);
watch([cut, hideDone], () => localStorage.setItem(fkey.value, JSON.stringify({ cut: cut.value, hideDone: hideDone.value })));

const sceneOf = (id: string) => plan.value?.scenes.find((s) => s.id === id) as PromoScene | undefined;
const recipe = (id?: string) => (id ? plan.value?.transitions.find((t) => t.id === id) : undefined);
const isDone = (key: string) => !!plan.value?.done[key];

const visible = computed(() => (plan.value?.items || []).filter((x) => (!cut.value || x.cuts.includes(cut.value)) && (!hideDone.value || !isDone(x.key))));
const groups = computed(() => {
  const order: string[] = [];
  const by = new Map<string, ShootItem[]>();
  const rank = (x: ShootItem) => (x.what === 'camera' ? 0 : x.what === 'screen' ? 1 : 2);
  for (const x of [...visible.value].sort((a, b) => rank(a) - rank(b) || a.order - b.order)) {
    if (!by.has(x.setup)) { by.set(x.setup, []); order.push(x.setup); }
    by.get(x.setup)!.push(x);
  }
  return order.map((name) => {
    const items = by.get(name)!;
    return { name, items, done: items.filter((x) => isDone(x.key)).length };
  });
});
const counts = computed(() => {
  const all = (plan.value?.items || []).filter((x) => !cut.value || x.cuts.includes(cut.value));
  return { total: all.length, done: all.filter((x) => isDone(x.key)).length };
});

// What the take must contain because of the transitions around it: this scene's own transition (`out`), the
// previous scene's (`in`), and for an inset scene the pip recipe (camera takes only).
interface Need { recipe: Transition; side: 'out' | 'in' | 'layout'; lines: string[] }
function needs(x: ShootItem): Need[] {
  const scenes = plan.value?.scenes || [];
  const i = scenes.findIndex((s) => s.id === x.scene);
  const s = scenes[i] as PromoScene | undefined;
  if (!s) return [];
  const out: Need[] = [];
  const own = recipe(s.transition);
  if (own && own.id !== 'pip' && own.out.length) out.push({ recipe: own, side: 'out', lines: own.out });
  const prev = recipe((scenes[i - 1] as PromoScene | undefined)?.transition);
  if (prev && prev.in.length) out.push({ recipe: prev, side: 'in', lines: prev.in });
  const pip = recipe('pip');
  if (x.what === 'camera' && pip && (s.layout === 'pip' || s.transition === 'pip')) out.push({ recipe: pip, side: 'layout', lines: pip.out });
  return out;
}

async function toggle(x: ShootItem) {
  if (!plan.value) return;
  const want = !isDone(x.key);
  plan.value.done = { ...plan.value.done, ...(want ? { [x.key]: new Date().toISOString() } : {}) };
  if (!want) delete plan.value.done[x.key];
  try { plan.value.done = (await put<{ done: Record<string, string> }>(`/api/projects/${slug.value}/shoot`, { key: x.key, done: want })).done; }
  catch (e) { toast(errorText(e), { tone: 'error' }); load(); }
}

// ---- teleprompter: the spoken items in the order shown ----
const lines = computed<PrompterLine[]>(() => visible.value
  .filter((x) => x.what !== 'screen' && sceneOf(x.scene)?.say)
  .sort((a, b) => a.order - b.order)
  .map((x) => ({ key: x.key, label: `${x.scene} · ${x.title || ''}${x.what === 'voice' ? ' (voice-over)' : ''}`, text: String(sceneOf(x.scene)?.say || ''), duration: x.duration })));
const prompt = ref<number | null>(null);
const openPrompter = (key?: string) => { prompt.value = Math.max(0, key ? lines.value.findIndex((l) => l.key === key) : 0); };

const WHAT: Record<ShootItem['what'], { label: string; icon: string }> = {
  camera: { label: 'Camera', icon: 'camera' }, screen: { label: 'Screen recording', icon: 'phone' }, voice: { label: 'Voice-over', icon: 'mic' },
};
const shootUrl = (base: string) => `${base}/shoot/${slug.value}`;
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch { toast(text, { tone: 'info' }); }
}
</script>

<template>
  <div class="page shoot" :class="{ bare }">
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-if="plan">
      <div v-if="bare" class="row wrap bare-head">
        <h1 class="grow">{{ plan.title }}</h1>
        <RouterLink :to="`/p/${slug}/shoot`" class="small dim">Dashboard</RouterLink>
      </div>
      <div class="row wrap bar-top">
        <h2>Shot list</h2>
        <span class="tag" :class="counts.done >= counts.total && counts.total ? 'ok' : 'plain'">{{ counts.done }}/{{ counts.total }} captured</span>
        <span v-if="!plan.isApproved" class="tag warn" title="The shot script isn't approved yet: this list follows the current draft">draft script</span>
        <span class="grow"></span>
        <button type="button" class="btn primary" :disabled="!lines.length" @click="openPrompter()"><Icon name="play" :size="13" /> Teleprompter</button>
      </div>

      <div class="row wrap filters">
        <div class="seg" role="group" aria-label="Show shots for cut">
          <button type="button" :aria-pressed="!cut" @click="cut = ''">All cuts</button>
          <button v-for="c in plan.cuts" :key="c.id" type="button" :aria-pressed="cut === c.id" @click="cut = c.id">{{ c.label }}</button>
        </div>
        <label class="row pick"><input v-model="hideDone" type="checkbox"> hide captured</label>
      </div>

      <details v-if="!bare && lanUrls.length" class="card pad phone">
        <summary><Icon name="phone" :size="14" /> Open this list on your phone (same Wi-Fi)</summary>
        <div class="stack">
          <span v-for="u in lanUrls" :key="u" class="row wrap">
            <a :href="shootUrl(u)" class="mono small" target="_blank" rel="noopener">{{ shootUrl(u) }}</a>
            <button type="button" class="btn sm" @click="copy(shootUrl(u))"><Icon name="copy" :size="12" /> Copy</button>
          </span>
          <span class="tiny dim">No login: anyone on this network can open it. Ticks you make there show up here live.</span>
        </div>
      </details>

      <details v-if="plan.brief" class="card pad brief">
        <summary>Brief: the thinking behind the shots</summary>
        <pre class="brieftext">{{ plan.brief }}</pre>
      </details>

      <section v-for="g in groups" :key="g.name" class="group">
        <h3 class="row"><span class="grow">{{ g.name }}</span><span class="small dim">{{ g.done }}/{{ g.items.length }}</span></h3>
        <article v-for="x in g.items" :key="x.key" class="card shot" :class="{ done: isDone(x.key) }">
          <button type="button" class="tick" :aria-pressed="isDone(x.key)" :aria-label="`${isDone(x.key) ? 'Captured' : 'Not captured'}: ${x.scene} ${WHAT[x.what].label}`" @click="toggle(x)">
            <Icon v-if="isDone(x.key)" name="check" :size="20" :stroke="3" />
          </button>
          <div class="body">
            <div class="row wrap head">
              <strong class="mono">{{ x.scene }}</strong>
              <span class="ttl">{{ x.title }}</span>
              <span class="chip"><Icon :name="WHAT[x.what].icon" :size="12" /> {{ WHAT[x.what].label }}</span>
              <span class="tiny dim">{{ fixed(x.duration, 1) }} s</span>
              <span v-for="c in x.cuts" :key="c" class="tag plain tiny">{{ c }}</span>
            </div>
            <div v-if="plan.media?.[x.key]" class="take">
              <video v-if="x.what !== 'voice'" :src="plan.media[x.key].url" controls preload="metadata" playsinline class="clip" :class="x.what"></video>
              <audio v-else :src="plan.media[x.key].url" controls preload="metadata"></audio>
              <span class="tiny dim mono">{{ plan.media[x.key].name }} · {{ fixed(plan.media[x.key].size / 1048576, 1) }} MB</span>
            </div>
            <p v-else-if="!bare" class="tiny dim">No file yet: input/{{ x.what === 'camera' ? 'footage' : x.what }}/{{ x.scene }}-….</p>
            <p v-if="sceneOf(x.scene)?.intent" class="intent">{{ sceneOf(x.scene)?.intent }}</p>
            <blockquote v-if="x.what !== 'screen' && sceneOf(x.scene)?.say" class="say" @click="openPrompter(x.key)">„{{ sceneOf(x.scene)?.say }}"</blockquote>
            <p v-if="x.what === 'screen' && sceneOf(x.scene)?.onscreen" class="small"><span class="dim">On screen:</span> {{ sceneOf(x.scene)?.onscreen }}</p>
            <dl v-if="x.what !== 'voice'" class="details small">
              <template v-for="k in (['framing', 'location', 'props', 'notes'] as const)" :key="k">
                <template v-if="sceneOf(x.scene)?.shot?.[k] && !(x.what === 'screen' && (k === 'location' || k === 'framing'))">
                  <dt>{{ k }}</dt><dd>{{ sceneOf(x.scene)?.shot?.[k] }}</dd>
                </template>
              </template>
            </dl>
            <div v-for="n in needs(x)" :key="n.recipe.id + n.side" class="need">
              <RouterLink :to="`/transitions#${n.recipe.id}`" class="small needhead">
                {{ n.side === 'out' ? '→ Into the next shot' : n.side === 'in' ? '← From the previous shot' : '▣ Layout' }} · {{ n.recipe.label }}
              </RouterLink>
              <ul><li v-for="(l, i) in n.lines" :key="i">{{ l }}</li></ul>
            </div>
          </div>
        </article>
      </section>
      <p v-if="!groups.length" class="empty">{{ plan.items.length ? 'Everything in this view is captured.' : 'Nothing to capture yet: write the shot script first.' }}</p>
    </template>
    <Prompter v-if="prompt !== null && lines.length" :lines="lines" :start="prompt" @close="prompt = null" />
  </div>
</template>

<style scoped>
.shoot { max-width: 900px; }
.shoot.bare { padding: 16px 14px 40px; margin: 0 auto; }
.bare-head h1 { font-size: 20px; }
.bar-top { position: sticky; top: 0; z-index: 4; background: var(--bg); padding: 8px 0; gap: 10px; }
.filters { gap: 12px; }
.pick { color: var(--text-2); font-size: 13px; gap: 6px; cursor: pointer; min-height: 36px; }
.phone summary, .brief summary { cursor: pointer; font-weight: 600; display: flex; gap: 8px; align-items: center; }
.phone .stack { margin-top: 10px; gap: 8px; }
.brieftext { white-space: pre-wrap; font-family: inherit; font-size: 13px; color: var(--text-2); margin: 10px 0 0; max-height: 60vh; overflow: auto; }
.group { display: flex; flex-direction: column; gap: 10px; }
.group h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 14px 0 0; }
.shot { display: flex; gap: 14px; padding: 14px; }
.shot.done { opacity: .55; }
.tick { flex: none; width: 40px; height: 40px; border-radius: 10px; border: 2px solid var(--line-2); background: var(--surface-2); color: var(--ok); display: flex; align-items: center; justify-content: center; cursor: pointer; }
.tick[aria-pressed='true'] { border-color: var(--ok); background: #13261b; }
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.head { gap: 8px; }
.ttl { font-weight: 600; }
.intent { margin: 0; color: var(--muted); font-style: italic; font-size: 13px; }
.say { margin: 0; padding: 10px 14px; border-left: 3px solid var(--accent); background: var(--surface-2); border-radius: 0 8px 8px 0; font-size: 18px; line-height: 1.4; cursor: pointer; }
.details { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 0; }
.details dt { color: var(--dim); text-transform: capitalize; }
.details dd { margin: 0; color: var(--text-2); }
.take { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.take .clip { width: 200px; max-height: 360px; border-radius: 10px; background: #000; }
.take audio { width: min(100%, 360px); }
.need { border: 1px dashed var(--line-2); border-radius: 8px; padding: 8px 10px; }
.needhead { font-weight: 600; color: var(--accent-text); text-decoration: none; }
.need ul { margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--text-2); }
</style>
