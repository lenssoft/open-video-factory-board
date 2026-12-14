<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { errorText, post } from '../api';
import { data, loadCounts, toast } from '../stores';
import { personaTint } from '../utils';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';

const router = useRouter();
type F = 'all' | 'generated' | 'imported' | 'unused';
const filter = ref<F>('all');
const list = computed(() => (data.personas || []).filter((p) => filter.value === 'all'
  || (filter.value === 'unused' ? !p.usedBy.length : p.source === filter.value)));
const filters: { key: F; label: string }[] = [{ key: 'all', label: 'All' }, { key: 'generated', label: 'Generated' }, { key: 'imported', label: 'Imported crops' }, { key: 'unused', label: 'Unused' }];

const creating = ref(false);
const form = reactive({ slug: '', busy: false, error: '' });
async function create() {
  form.busy = true;
  form.error = '';
  try {
    await post('/api/personas', { slug: form.slug });
    await loadCounts();
    toast(`Persona ${form.slug} created · fill in persona.yaml, then build and queue a portrait`);
    creating.value = false;
    router.push(`/personas/${form.slug}`);
  } catch (e) { form.error = errorText(e); }
  finally { form.busy = false; }
}
onMounted(loadCounts);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="titles">
        <span class="crumbs">Globals · shared by every project</span>
        <h1>Personas</h1>
        <span class="muted">The approved portrait is the identity reference for every keyframe that names the persona.</span>
      </div>
      <RouterLink to="/clips" class="btn"><Icon name="film" /> Intros &amp; outros</RouterLink>
      <button type="button" class="btn primary" @click="creating = true"><Icon name="plus" :stroke="2.6" /> New persona</button>
    </div>
    <div class="seg" role="group" aria-label="Filter personas">
      <button v-for="f in filters" :key="f.key" type="button" :aria-pressed="filter === f.key" @click="filter = f.key">{{ f.label }}</button>
    </div>
    <div class="grid">
      <RouterLink v-for="p in list" :key="p.slug" :to="`/personas/${p.slug}`" class="pc">
        <div class="portrait" :style="{ background: personaTint(p.slug)[0] }">
          <img v-if="p.portraitUrl" :src="p.portraitUrl" :alt="`${p.name} portrait`" loading="lazy">
          <span v-else class="initial" :style="{ color: personaTint(p.slug)[1] }">{{ p.slug.charAt(0).toUpperCase() }}</span>
          <span v-if="p.source" class="tag src" :class="p.source === 'imported' ? 'warn' : 'accent'">{{ p.source === 'imported' ? 'imported crop' : `generated ${p.label}` }}</span>
          <span v-else class="tag warn src">no portrait</span>
          <span v-if="p.takes?.unapproved" class="tag plain cand">{{ p.takes.unapproved }} to review</span>
        </div>
        <div class="stack info">
          <div class="row"><strong>{{ p.name }}</strong></div>
          <span class="mono tiny dim">{{ p.slug }}</span>
          <p class="small muted clamp">{{ p.description }}</p>
          <div class="row wrap"><span v-for="u in p.usedBy" :key="u" class="chip mono">{{ u }}</span><span v-if="!p.usedBy.length" class="tiny dim">unused</span></div>
        </div>
      </RouterLink>
    </div>
    <p v-if="data.personas && !list.length" class="empty">No personas match.</p>

    <Modal v-if="creating" title="New persona" width="440px" :busy="form.busy" @close="creating = false">
      <label class="field">Slug (lowercase letters, digits and dashes)
        <input v-model.trim="form.slug" class="input mono" placeholder="anna" autofocus @keydown.enter="create">
      </label>
      <p class="tiny dim">Creates globals/personas/&lt;slug&gt;/persona.yaml. Fill in its description and image prompt, then press Generate portraits on the persona's page (or import a crop named _globals_persona_&lt;slug&gt;_r00_v1_s0.png).</p>
      <p v-if="form.error" class="error-box small">{{ form.error }}</p>
      <template #foot>
        <button type="button" class="btn" @click="creating = false">Cancel</button>
        <button type="button" class="btn primary" :disabled="form.busy || !form.slug" @click="create">Create</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.pc { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; color: var(--text); text-decoration: none; display: flex; flex-direction: column; }
.pc:hover { border-color: var(--line-2); color: var(--text); }
.portrait { position: relative; aspect-ratio: 4 / 5; display: flex; align-items: center; justify-content: center; overflow: hidden; }
.portrait img { width: 100%; height: 100%; object-fit: cover; }
.initial { font-size: 56px; font-weight: 700; }
.src { position: absolute; right: 8px; top: 8px; background: rgba(14, 15, 17, 0.85); }
.cand { position: absolute; left: 8px; bottom: 8px; background: rgba(14, 15, 17, 0.85); }
.info { padding: 12px 14px 14px; gap: 6px; }
.clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
</style>
