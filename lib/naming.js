import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// Base name of every generated artifact:
//   <project>_<kind>_<item>_r<NN>_v<N>_s<seed>
// ComfyUI appends a counter + extension, e.g. ..._s12345_00001_.mp3
// project/kind/item are slugs without underscores, so "_" is a safe separator.
export const KINDS = ['music', 'persona', 'keyframe', 'video'];

// Optional stem suffix after the seed: ..._s12345_vocals_00001_.flac is the vocal stem of ..._s12345 (same take).
export const STEMS = ['vocals', 'instruments'];
const NAME_RE = /^([a-z0-9-]+|_globals)_(music|persona|keyframe|video)_([a-z0-9-]+)_r(\d+)_v(\d+)_s(\d+)(?:_(vocals|instruments)(?=[_.]|$))?/;

export function baseName({ project, kind, item, run, variant, seed }) {
  return `${project}_${kind}_${item}_r${String(run).padStart(2, '0')}_v${variant}_s${seed}`;
}

// filename_prefix for ComfyUI Save* nodes: subfolder under ComfyUI output/ + base name.
export function comfyPrefix(meta) {
  return `${config.outputSubdir}/${meta.project}/${meta.kind}/${baseName(meta)}`;
}

export function parseName(filename) {
  const m = NAME_RE.exec(path.basename(filename));
  if (!m) return null;
  const meta = { project: m[1], kind: m[2], item: m[3], run: Number(m[4]), variant: Number(m[5]), seed: m[6] };
  if (m[7]) meta.stem = m[7];
  return meta;
}

// Request records of takes that didn't come from a ComfyUI workflow sit next to the workflow JSONs.
export const AUDIOCPP_EXT = '.audiocpp.json';
const RECORD_EXTS = [AUDIOCPP_EXT, '.elevenlabs.json', '.postfx.json'];
export const isComfyWorkflow = (f) => f.endsWith('.json') && !RECORD_EXTS.some((x) => f.endsWith(x)) && !!parseName(f);
export const isAudiocppRecord = (f) => f.endsWith(AUDIOCPP_EXT) && !!parseName(f);

// Next run number for (project, kind, item), derived from workflow files already built.
export function nextRun(workflowDir, project, kind, item) {
  let max = 0;
  if (fs.existsSync(workflowDir)) {
    for (const f of fs.readdirSync(workflowDir)) {
      const p = parseName(f);
      if (p && p.project === project && p.kind === kind && p.item === item) max = Math.max(max, p.run);
    }
  }
  return max + 1;
}
