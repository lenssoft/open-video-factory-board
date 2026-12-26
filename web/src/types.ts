// Shapes of the dashboard API (server/index.js, lib/overview.js) and live messages (server/live.js).

export type Kind = 'music' | 'persona' | 'keyframe' | 'video';
export type TakeKind = Exclude<Kind, 'persona'>;

export interface Asset {
  project: string;
  kind: Kind;
  item: string;
  run: number;
  variant: number;
  seed: string;
  name: string;
  rel: string; // path relative to ComfyUI output/ (local takes use the same form)
  local: boolean; // kept on this machine (audio.cpp), not on the ComfyUI share
  media: 'image' | 'audio' | 'video';
  mtime: number;
  size: number;
  approved: boolean;
  stems?: Record<string, string>;
}

export interface Scene {
  id: string;
  line?: string;
  start: number;
  duration: number;
  personas: string[];
  image: { prompt: string; negative?: string; variants?: number };
  video: { prompt: string; negative?: string; variants?: number; mute_from?: number; lipsync?: false };
  reuse?: string; // show this scene's id's approved keyframe + clip here instead of generating (repeated choruses)
  [extra: string]: unknown;
}

export interface Approval { at: string; hash: string }

export interface LyricsStatus { lyrics: string; hash: string; approved: Approval | null; isApproved: boolean }
export interface ScriptStatus { scenes: Scene[]; hash: string; approved: Approval | null; isApproved: boolean; personas: string[]; type?: ProjectSummary['type']; cuts?: Cut[] }

// Promo projects: a cut is one deliverable (TikTok, ad, page…) with a target length; scenes list the cuts they're in.
export interface Cut { id: string; label: string; target: number | null }
export type Picture = 'footage' | 'screen' | 'generated' | 'title';
export type SceneAudio = 'live' | 'vo' | 'none';
export interface PromoScene {
  id: string;
  title?: string;
  intent?: string;
  picture: Picture;
  audio: SceneAudio;
  duration: number;
  say?: string;
  onscreen?: string;
  shot?: { framing?: string; location?: string; props?: string; notes?: string };
  transition?: string;
  cuts: string[];
  personas?: string[];
  image?: { prompt: string; negative?: string };
  video?: { prompt: string; negative?: string };
  [extra: string]: unknown;
}

export interface KindStats {
  total: number;
  approved: number;
  leftovers: number;
  leftoverBytes: number;
  pending: number;
  pendingBytes: number;
}

export interface ProjectSummary {
  slug: string;
  title: string;
  error?: string;
  type: 'music-video' | 'video' | 'music' | 'promo';
  archived?: boolean;
  personas: string[];
  publishTo: string | null;
  lyrics: { isApproved: boolean; approvedAt: string | null; changed: boolean } | null;
  script: { count: number; generated?: number; isApproved: boolean; approvedAt: string | null; changed: boolean };
  approved: Record<TakeKind, string[]>;
  takes: Partial<Record<Kind, KindStats>> | null;
  edit: { fcpxml: number | null };
  cuts?: (Cut & { scenes: number })[];
  shoot?: { total: number; done: number };
}

// resolve/transitions.yaml: how a promo scene hands over to the next one (free edition of Resolve).
export interface Transition { id: string; label: string; look: string; duration: number; out: string[]; in: string[]; build: string[] }
// One thing to capture on the shoot: a camera take, a screen recording or a voice-over of a scene.
export interface ShootItem { key: string; scene: string; order: number; title: string; cuts: string[]; duration: number; what: 'camera' | 'screen' | 'voice'; setup: string }
export interface PrompterLine { key: string; label: string; text: string; duration: number }
export interface ShootPlan {
  slug: string;
  title: string;
  scenes: PromoScene[];
  cuts: Cut[];
  isApproved: boolean;
  items: ShootItem[];
  // the captured file of each item (key → input/footage|screen|voice/<scene>-…), as matched by the rough cuts
  media: Record<string, { name: string; size: number; url: string }>;
  done: Record<string, string>;
  transitions: Transition[];
  brief: string;
}

// GET /api/projects/:slug/delete: what deleting a whole project removes.
export interface DeletePlan {
  slug: string;
  title: string;
  local: { path: string; files: number; bytes: number };
  share: { mounted: true; outputs: { path: string; files: number; bytes: number }; inputs: { files: number; bytes: number } } | { mounted: false };
  published: string[];
  canTrash: boolean;
  active: { jobs: number; queued: number };
}

export interface Persona {
  slug: string;
  name: string;
  description: string;
  canGenerate: boolean;
  portrait: string | null;
  portraitUrl: string | null;
  source: 'imported' | 'generated' | null;
  label: string | null;
  usedBy: string[];
  takes: { total: number; unapproved: number } | null;
  spec?: Record<string, unknown>;
}

export interface Clip { name: string; url: string; mtime: number; size: number; isDefault: boolean; pinnedBy: string[] }
export interface Clips { intros: Clip[]; outros: Clip[]; optedOut: { intros: string[]; outros: string[] } }

export interface TemplateSlot { node: number; widget: number; title: string | null; ok: boolean; value: string | null }
export type Backend = 'comfyui' | 'audiocpp';
// ComfyUI templates map a param to widget slots, audio.cpp ones to a request `field`.
export interface TemplateParam { name: string; comment: string | null; slots: TemplateSlot[]; ok: boolean; field?: string }
export interface Template {
  name: string;
  backend: Backend;
  model?: string;
  file: string;
  kind: string;
  intro: string | null;
  size: number | null;
  mtime: number | null;
  nodes: number | null;
  subgraphs: number | null;
  error: string | null;
  ok: boolean;
  params: TemplateParam[];
  usedBy: { project: string; count: number; last: number }[];
}

export interface ActivityEntry {
  at: string;
  project: string;
  kind: string;
  item: string | null;
  file: string | null;
  action: string;
  count?: number;
  run?: number;
  variant?: number;
}

export interface Settings { base: string; workflow: string; template?: string; builtAt?: string; params: Record<string, unknown> }

export interface EditFolder { files: { name: string; dir: boolean; size: number | null; mtime: number }[]; timeline: string | null }

// ---- live ----
export interface Status { share: boolean | null; comfy: boolean | null; audiocpp: boolean | null } // audiocpp null: no AUDIOCPP_URL

export interface QueueItem {
  promptId: string;
  number: number;
  state: 'running' | 'pending';
  startedAt: number | null;
  estimate: number | null;
  name: string | null;
  prefix?: string;
  project: string | null;
  kind: Kind | null;
  item: string | null;
  run?: number;
  variant?: number;
  seed?: string;
}
export interface Queue { running: QueueItem[]; pending: QueueItem[] }

export interface RenderEvent extends Omit<QueueItem, 'number' | 'state' | 'startedAt' | 'estimate'> {
  type: 'render';
  at: string;
  state: 'success' | 'error' | 'cancelled';
  seconds: number | null;
  outputs: string[];
  error: string | null;
}

export interface Job { id: string; label: string; project?: string; state: 'running' | 'done' | 'error'; log?: string; startedAt: number }

export type LiveMessage =
  | { type: 'hello'; status: Status; queue: Queue; renders: RenderEvent[]; jobs: Job[] }
  | { type: 'status'; status: Status }
  | { type: 'queue'; queue: Queue }
  | RenderEvent
  | { type: 'assets'; project: string; upsert: Asset[]; remove: string[]; full?: boolean }
  | { type: 'project.changed'; slug: string; parts: string[] }
  | { type: 'projects.changed'; slugs: string[] }
  | { type: 'job'; job: Job }
  | { type: 'reconnect' };

export type LiveType = LiveMessage['type'];
export type LiveOf<T extends LiveType> = Extract<LiveMessage, { type: T }>;

export type SceneState = 'approved' | 'leftover' | 'pending' | 'rendering' | 'missing';

// ---- music settings (lib/music.js) ----
export interface MusicStyle { key: string; label: string; description: string; tags: string; bpm: number | null; keyscale: string | null; timesignature: number | null; source: 'toolkit' | 'personal' }
export interface MusicTemplateInfo { name: string; backend: Backend; label: string; description: string; needsReference: boolean; params: string[] }
export interface MusicOptions { styles: MusicStyle[]; templates: MusicTemplateInfo[]; keyscales: string[]; languages: string[]; timesignatures: number[] }
export interface MusicSettings { template: string | null; tags: string; bpm: number | null; keyscale: string | null; timesignature: number | null; language: string | null; duration: number | null; variants: number | null }
export interface ClipSet { item: string; takes: string[]; variants: number | null }
export interface MusicStatus { settings: MusicSettings; model: string | null; reference: string | null; source: string | null; elevenlabs: ClipSet | null; voice: ClipSet | null; backend: Backend | null; effectiveTemplate: string | null; templateFrom: string | null; error: string | null }
