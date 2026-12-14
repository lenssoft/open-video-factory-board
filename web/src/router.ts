import { createRouter, createWebHistory } from 'vue-router';
import OverviewView from './views/OverviewView.vue';
import ProjectView from './views/ProjectView.vue';
import LyricsView from './views/LyricsView.vue';
import ScriptStage from './views/ScriptStage.vue';
import StageTakes from './views/StageTakes.vue';
import CutView from './views/CutView.vue';
import PersonasView from './views/PersonasView.vue';
import PersonaView from './views/PersonaView.vue';
import ClipsView from './views/ClipsView.vue';
import TemplatesView from './views/TemplatesView.vue';
import QueueView from './views/QueueView.vue';
import ShootView from './views/ShootView.vue';
import TransitionsView from './views/TransitionsView.vue';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: OverviewView },
    {
      path: '/p/:slug',
      component: ProjectView,
      children: [
        { path: '', name: 'project', component: { render: () => null } },
        { path: 'lyrics', name: 'lyrics', component: LyricsView },
        { path: 'script', name: 'script', component: ScriptStage },
        { path: 'music', name: 'music', component: StageTakes, props: { kind: 'music' } },
        { path: 'keyframe', name: 'keyframe', component: StageTakes, props: { kind: 'keyframe' } },
        { path: 'video', name: 'video', component: StageTakes, props: { kind: 'video' } },
        { path: 'cut', name: 'cut', component: CutView },
        { path: 'shoot', name: 'shoot', component: ShootView },
      ],
    },
    { path: '/personas', name: 'personas', component: PersonasView },
    { path: '/personas/:slug', name: 'persona', component: PersonaView },
    { path: '/clips', name: 'clips', component: ClipsView },
    { path: '/templates/:name?', name: 'templates', component: TemplatesView },
    { path: '/queue', name: 'queue', component: QueueView },
    { path: '/transitions', name: 'transitions', component: TransitionsView },
    // Full-screen shot list for the phone on set (no sidebar).
    { path: '/shoot/:slug', name: 'shoot-bare', component: ShootView, meta: { bare: true } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: (to, from) => (to.path === from.path ? false : { top: 0 }),
});
