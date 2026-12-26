<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { data, loadCounts } from '../stores';
import { ago, dateTime, fmtBytes } from '../utils';
import Icon from '../components/Icon.vue';

const route = useRoute();
const router = useRouter();
const q = ref('');
const loading = ref(false);
const KIND_ORDER: Record<string, string> = { music: 'Music', persona: 'Personas', image: 'Personas & keyframes', keyframe: 'Keyframes', video: 'Video' };

const templates = computed(() => data.templates || []);
const filtered = computed(() => {
  const s = q.value.trim().toLowerCase();
  return templates.value.filter((t) => !s || t.name.includes(s) || t.params.some((p) => p.name.includes(s)));
});
const groups = computed(() => {
  const out = new Map<string, typeof filtered.value>();
  for (const t of filtered.value) (out.get(t.kind) || out.set(t.kind, []).get(t.kind)!).push(t);
  return [...out.entries()].map(([kind, list]) => ({ kind, label: KIND_ORDER[kind] || kind, list }));
});
const current = computed(() => templates.value.find((t) => t.name === route.params.name) || templates.value[0] || null);
const allOk = computed(() => templates.value.every((t) => t.ok));
const brokenSlots = computed(() => templates.value.reduce((n, t) => n + t.params.reduce((m, p) => m + p.slots.filter((s) => !s.ok).length, 0), 0));

async function refresh() { loading.value = true; await loadCounts(); loading.value = false; }
onMounted(() => { if (!data.templates) refresh(); });
const pick = (name: string) => router.replace({ name: 'templates', params: { name } });
</script>

<template>
  <div class="tpl">
    <header class="phead">
      <div class="stack grow">
        <span class="crumbs">Library</span>
        <h1>Workflow templates</h1>
        <span class="muted">ComfyUI UI-format graphs in <span class="mono">workflow-templates/</span>, with every slot <span class="mono">build</span> writes into (<span class="mono">templates.yaml</span>), and the audio.cpp requests (<span class="mono">audiocpp.yaml</span>).</span>
      </div>
      <span v-if="templates.length" class="tag" :class="allOk ? 'ok' : 'danger'">
        <Icon :name="allOk ? 'check' : 'x'" :size="12" :stroke="3" /> {{ allOk ? 'All slots resolve' : `${brokenSlots} slot(s) missing` }}
      </span>
      <button type="button" class="btn" :disabled="loading" @click="refresh"><Icon name="retake" :size="14" /> Check again</button>
    </header>

    <div class="body">
      <nav class="list" aria-label="Templates">
        <label class="search">
          <Icon name="search" :size="14" /><span class="sr-only">Filter templates</span>
          <input v-model="q" type="search" placeholder="Filter by name or param">
        </label>
        <div v-for="g in groups" :key="g.kind" class="stack tight">
          <span class="label">{{ g.label }}</span>
          <button v-for="t in g.list" :key="t.name" type="button" class="titem" :aria-pressed="current?.name === t.name" @click="pick(t.name)">
            <span class="row">
              <span class="mono small">{{ t.name }}</span><span class="grow"></span>
              <span v-if="!t.ok" class="dot danger" title="Unresolved slots"></span>
              <span class="tiny dim">{{ t.params.length }} params</span>
            </span>
            <span class="tiny dim">{{ t.usedBy.reduce((n, u) => n + u.count, 0) }} builds · {{ t.usedBy.length }} project{{ t.usedBy.length === 1 ? '' : 's' }}</span>
          </button>
        </div>
      </nav>

      <section v-if="current" class="detail" aria-label="Template detail">
        <div class="row wrap">
          <h2 class="mono">{{ current.name }}</h2>
          <span class="tag accent">{{ current.kind }}</span>
          <span v-if="current.backend === 'audiocpp'" class="tag plain">audio.cpp</span>
          <span v-if="current.error" class="tag danger">{{ current.error }}</span>
        </div>
        <p v-if="current.intro" class="muted intro">{{ current.intro }}</p>

        <div class="facts">
          <div class="card fact"><span class="tiny dim">File</span><span class="mono small ellipsis">{{ current.file }}</span></div>
          <div class="card fact"><span class="tiny dim">Mapped params</span><strong>{{ current.params.length }}</strong></div>
          <div v-if="current.backend === 'audiocpp'" class="card fact"><span class="tiny dim">Server models</span><span class="mono small">{{ current.model }}</span></div>
          <div v-else class="card fact"><span class="tiny dim">Nodes</span><strong>{{ current.nodes ?? '—' }}</strong><span class="tiny dim">{{ current.subgraphs }} subgraph{{ current.subgraphs === 1 ? '' : 's' }}</span></div>
          <div class="card fact"><span class="tiny dim">Size · saved</span><span class="small">{{ fmtBytes(current.size) }} · {{ dateTime(current.mtime) }}</span></div>
        </div>

        <h3>{{ current.backend === 'audiocpp' ? 'Request map' : 'Slot map' }}</h3>
        <div v-if="current.backend === 'audiocpp'" class="card scroll-x">
          <table class="table">
            <thead><tr><th>Param</th><th>Request field</th><th>Note</th></tr></thead>
            <tbody>
              <tr v-for="p in current.params" :key="p.name"><td class="mono">{{ p.name }}</td><td class="mono slot">{{ p.field }}</td><td class="small muted">{{ p.comment }}</td></tr>
            </tbody>
          </table>
        </div>
        <div v-else class="card scroll-x">
          <table class="table">
            <thead><tr><th>Param</th><th>Slot [node, widget]</th><th>Node</th><th>Value in template</th><th>Note</th></tr></thead>
            <tbody>
              <template v-for="p in current.params" :key="p.name">
                <tr v-for="(s, i) in p.slots" :key="`${p.name}-${i}`" :class="{ bad: !s.ok }">
                  <td v-if="i === 0" :rowspan="p.slots.length" class="mono">{{ p.name }}</td>
                  <td class="mono slot">[{{ s.node }}, {{ s.widget }}]</td>
                  <td class="small">{{ s.title || '—' }}</td>
                  <td class="mono val">{{ s.ok ? s.value : 'MISSING' }}</td>
                  <td v-if="i === 0" :rowspan="p.slots.length" class="small muted">{{ p.comment }}</td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <h3>Used by</h3>
        <div class="row wrap">
          <RouterLink v-for="u in current.usedBy" :key="u.project" :to="u.project === '_globals' ? '/personas' : `/p/${u.project}`" class="card use">
            <span class="mono small">{{ u.project === '_globals' ? 'personas' : u.project }}</span>
            <span class="tiny dim">{{ u.count }} build{{ u.count === 1 ? '' : 's' }} · last {{ ago(u.last) }}</span>
          </RouterLink>
          <span v-if="!current.usedBy.length" class="small dim">No builds yet.</span>
        </div>
      </section>
      <p v-else class="page dim">Loading…</p>
    </div>
  </div>
</template>

<style scoped>
.tpl { display: flex; flex-direction: column; flex: 1; }
.phead { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 14px; padding: 22px 28px 18px; background: #111215; border-bottom: 1px solid var(--line); }
.body { display: flex; flex-wrap: wrap; flex: 1; }
.list { flex: 1 1 280px; max-width: 100%; border-right: 1px solid var(--line); padding: 18px 14px; display: flex; flex-direction: column; gap: 16px; }
@media (min-width: 1000px) { .list { flex: 0 0 300px; } }
.search { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 10px; background: var(--bg); border: 1px solid #25282d; border-radius: 8px; color: var(--dim); }
.search input { flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: var(--text); }
.tight { gap: 4px; }
.titem { display: flex; flex-direction: column; gap: 3px; padding: 9px 10px; background: transparent; border: 1px solid transparent; border-radius: 8px; cursor: pointer; text-align: left; }
.titem:hover { background: #16171b; }
.titem[aria-pressed='true'] { background: var(--accent-bg); border-color: var(--accent-line); }
.detail { flex: 999 1 520px; min-width: 0; padding: 22px 28px 48px; display: flex; flex-direction: column; gap: 16px; }
.intro { max-width: 820px; line-height: 1.5; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.fact { padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.slot { color: var(--accent-text); white-space: nowrap; }
.val { max-width: 360px; word-break: break-word; color: var(--text-2); font-size: 11px; }
tr.bad td { color: var(--danger-text); }
.use { padding: 10px 12px; display: flex; flex-direction: column; gap: 3px; text-decoration: none; color: var(--text); }
</style>
