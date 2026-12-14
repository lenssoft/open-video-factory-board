// Pipeline steps of a project, derived from its summary (GET /api/projects/:slug).
import { ago } from './utils';
import type { ProjectSummary } from './types';

export type StepKey = 'lyrics' | 'music' | 'script' | 'shoot' | 'keyframe' | 'video' | 'cut';
export interface Step { key: StepKey; label: string; sub: string; done: boolean; warn?: boolean; state: 'done' | 'next' | 'todo' }
export interface ProjectStatus { text: string; tone: 'ok' | 'warn' | 'idle' | 'danger'; leftovers?: number }

export function pipelineSteps(s: ProjectSummary | null | undefined): Step[] {
  if (!s || s.error) return [];
  const steps: Omit<Step, 'state'>[] = [];
  const n = s.script?.count || 0;
  const takes = s.takes || {};
  if (s.lyrics) {
    steps.push({
      key: 'lyrics', label: 'Lyrics', done: s.lyrics.isApproved,
      sub: s.lyrics.isApproved ? `approved ${ago(s.lyrics.approvedAt)}` : s.lyrics.changed ? 'changed – re-approve' : 'not approved',
      warn: s.lyrics.changed,
    });
  }
  if (s.type === 'promo') {
    // Footage, Voice and Music bed stages come next.
    steps.push({
      key: 'script', label: 'Script', done: s.script.isApproved,
      sub: n ? `${n} shots · ${s.script.isApproved ? 'approved' : s.script.changed ? 'changed' : 'not approved'}` : 'no shots yet',
      warn: s.script.changed,
    });
    const sh = s.shoot || { total: 0, done: 0 };
    steps.push({ key: 'shoot', label: 'Shoot', done: sh.total > 0 && sh.done >= sh.total, sub: sh.total ? `${sh.done}/${sh.total} captured` : 'nothing to capture yet' });
    // Music beds (ACE-Step instrumentals, music.items in project.yaml): each item is approved on its own.
    const ma = s.approved.music.length; const mt = takes.music;
    if (ma || mt?.total) steps.push({ key: 'music', label: 'Music', done: ma > 0 && !mt?.pending, sub: `${ma} approved${mt?.total ? ` · ${mt.total} takes` : ''}`, warn: !!mt?.pending });
    // Rough cuts with placeholders can be built at any time; the cut is done once everything is captured.
    steps.push({ key: 'cut', label: 'Cut', done: !!s.edit?.fcpxml && sh.total > 0 && sh.done >= sh.total, sub: s.edit?.fcpxml ? `rough cuts ${ago(s.edit.fcpxml)}` : 'not built' });
    const next = steps.find((x) => !x.done);
    return steps.map((x) => ({ ...x, state: x.done ? 'done' : x === next ? 'next' : 'todo' }));
  }
  if (s.type !== 'video') {
    const a = s.approved.music.length;
    const t = takes.music;
    steps.push({
      key: 'music', label: 'Music', done: a > 0,
      sub: a ? `${a} approved${t ? ` · ${t.total} takes` : ''}` : t?.total ? `${t.total} takes to review` : 'no takes yet',
      warn: !a && !!t?.total,
    });
  }
  if (s.type !== 'music') {
    steps.push({
      key: 'script', label: 'Script', done: s.script.isApproved,
      sub: n ? `${n} scenes · ${s.script.isApproved ? 'approved' : s.script.changed ? 'changed' : 'not approved'}` : 'no scenes yet',
      warn: s.script.changed,
    });
    const g = s.script.generated ?? n; // reused scenes (`reuse:`) borrow another scene's clip: nothing to generate
    for (const [key, label] of [['keyframe', 'Keyframes'], ['video', 'Video']] as const) {
      const a = s.approved[key].length;
      const t = takes[key];
      const bits = [`${Math.min(a, g || a)}/${g}`];
      if (t?.pending) bits.push(`${t.pending} to review`);
      if (t?.leftovers) bits.push(`${t.leftovers} leftovers`);
      steps.push({ key, label, done: g > 0 && a >= g, sub: bits.join(' · '), warn: !!t?.pending });
    }
    steps.push({ key: 'cut', label: 'Cut', done: !!s.edit?.fcpxml, sub: s.edit?.fcpxml ? `built ${ago(s.edit.fcpxml)}` : 'not built' });
  }
  const next = steps.find((x) => !x.done);
  return steps.map((x) => ({ ...x, state: x.done ? 'done' : x === next ? 'next' : 'todo' }));
}

export function nextStep(s: ProjectSummary | null | undefined): Step | null {
  return pipelineSteps(s).find((x) => !x.done) || null;
}

// One-line status for sidebar rows and overview cards.
export function projectStatus(s: ProjectSummary | null | undefined): ProjectStatus {
  if (!s || s.error) return { text: s?.error ? 'unreadable project.yaml' : '', tone: 'danger' };
  const t = s.takes || {};
  const pending = (t.music?.pending || 0) + (t.keyframe?.pending || 0) + (t.video?.pending || 0);
  const leftovers = (t.music?.leftovers || 0) + (t.keyframe?.leftovers || 0) + (t.video?.leftovers || 0);
  const next = nextStep(s);
  if (pending) return { text: `${pending} take${pending === 1 ? '' : 's'} to review`, tone: 'warn', leftovers };
  if (s.archived) return { text: 'Done', tone: 'idle', leftovers };
  if (s.publishTo && !next) return { text: `Published to ${s.publishTo.replace(/^globals\//, '')}`, tone: 'ok', leftovers };
  if (!next) return { text: s.type === 'music' ? 'Music approved' : 'Cut built', tone: 'ok', leftovers };
  if (next.key === 'cut') return { text: 'Ready to cut', tone: 'ok', leftovers };
  return { text: `${next.label} next`, tone: 'idle', leftovers };
}
