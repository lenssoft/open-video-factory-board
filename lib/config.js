import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Settings come from environment variables, usually set in the gitignored .env (copy .env.example). A variable
// already set in the real environment wins over .env.
export function loadEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
loadEnv();

const env = (key, fallback) => (process.env[key] ?? '').trim() || fallback;

export const config = {
  // ComfyUI server (its web UI / API).
  comfyUrl: env('COMFY_URL', 'http://127.0.0.1:8188').replace(/\/$/, ''),
  // The ComfyUI folder (the one holding input/ and output/), mounted locally, e.g. over SMB.
  comfyShare: env('COMFY_SHARE', '/Volumes/ComfyUI'),
  // Subfolder of ComfyUI's output/ that this tool's generations go to.
  outputSubdir: env('COMFY_OUTPUT_SUBDIR', 'vs'),
  // audio.cpp server for the music workflows in audiocpp.yaml and cloned voice clips; empty = not used.
  audiocppUrl: env('AUDIOCPP_URL', '').replace(/\/$/, ''),
  previewPort: Number(env('PREVIEW_PORT', 4321)),
  chromeDebugPort: Number(env('CHROME_DEBUG_PORT', 9222)),
};

// Pseudo-project name used for global assets (personas).
export const GLOBALS = '_globals';

export const paths = {
  globals: path.join(ROOT, 'globals'),
  personas: path.join(ROOT, 'globals', 'personas'),
  templates: path.join(ROOT, 'workflow-templates'),
  projects: path.join(ROOT, 'projects'),
  comfyInput: path.join(config.comfyShare, 'input'),
  comfyOutput: path.join(config.comfyShare, 'output'),
  // Where this tool's generations land in the ComfyUI output folder.
  comfyOutRoot: path.join(config.comfyShare, 'output', config.outputSubdir),
};

// A fresh checkout has no globals/ (it's gitignored): create the folders the dashboard lists.
for (const sub of ['personas', 'intros', 'outros', 'voices']) fs.mkdirSync(path.join(paths.globals, sub), { recursive: true });

export function assertShare() {
  if (!fs.existsSync(paths.comfyOutput)) {
    throw new Error(`ComfyUI SMB share not mounted at ${config.comfyShare} (expected ${paths.comfyOutput}). Mount the ComfyUI folder there or set COMFY_SHARE in .env.`);
  }
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function assertSlug(slug, what = 'slug') {
  if (!SLUG_RE.test(slug || '')) throw new Error(`Invalid ${what} "${slug}": use lowercase letters, digits and dashes (no underscores).`);
}

export const projectDir = (slug) => path.join(paths.projects, slug);
export const personaDir = (slug) => path.join(paths.personas, slug);
// Takes that are kept on this machine instead of the ComfyUI share (everything audio.cpp makes).
export const localTakesDir = (project, kind) => path.join(project === GLOBALS ? paths.globals : projectDir(project), 'takes', kind);

export function readYaml(file) {
  return YAML.parse(fs.readFileSync(file, 'utf8'));
}

export function loadProject(slug) {
  assertSlug(slug, 'project');
  const file = path.join(projectDir(slug), 'project.yaml');
  if (!fs.existsSync(file)) throw new Error(`No project.yaml for project "${slug}" (${file})`);
  return readYaml(file);
}

export function loadPersona(slug) {
  assertSlug(slug, 'persona');
  const file = path.join(personaDir(slug), 'persona.yaml');
  if (!fs.existsSync(file)) throw new Error(`Unknown persona "${slug}" (${file})`);
  return readYaml(file);
}

export function parseArgs(argv = process.argv.slice(2)) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) opts[key] = true;
      else { opts[key] = next; i++; }
    } else pos.push(a);
  }
  return { pos, opts };
}

export function run(main) {
  Promise.resolve().then(main).catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
