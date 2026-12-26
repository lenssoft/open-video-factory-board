import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GLOBALS, ROOT, config, paths, projectDir, personaDir, localTakesDir, assertShare, readYaml } from './config.js';
import { AUDIOCPP_EXT, parseName, baseName } from './naming.js';
import { readTemplateParams } from './templates.js';

const MEDIA = {
  image: ['.png', '.jpg', '.jpeg', '.webp'],
  audio: ['.mp3', '.wav', '.flac', '.ogg', '.m4a'],
  video: ['.mp4', '.webm', '.mov'],
};
export function mediaType(file) {
  const ext = path.extname(file).toLowerCase();
  return Object.keys(MEDIA).find((t) => MEDIA[t].includes(ext)) || null;
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ---- where a take is ----
// ComfyUI writes takes to its output/ folder (the share); audio.cpp takes are kept on this machine, in
// projects/<p>/takes/<kind>/. Both are addressed by the same `rel`: <COMFY_OUTPUT_SUBDIR>/<project>/<kind>/<file>.
const isLocal = (file) => !file.startsWith(paths.comfyOutput + path.sep);
const relOf = (file) => {
  if (!isLocal(file)) return path.relative(paths.comfyOutput, file);
  const m = parseName(file);
  return path.join(config.outputSubdir, m.project, m.kind, path.basename(file));
};
// The local file of a rel, or null when the take isn't kept here.
export function localTake(rel) {
  const m = parseName(rel);
  const file = m && path.join(localTakesDir(m.project, m.kind), path.basename(rel));
  return file && fs.existsSync(file) ? file : null;
}
export function takeFile(rel) {
  const src = path.resolve(paths.comfyOutput, rel);
  if (!src.startsWith(paths.comfyOutRoot + path.sep)) throw new Error(`Not a videostudio output: ${rel}`);
  return localTake(rel) || src;
}
// Same, for a take that must exist.
function existingTake(rel) {
  const src = takeFile(rel);
  if (!isLocal(src)) assertShare();
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`File not found: ${src}`);
  return src;
}

// Local folder holding the approved copy for a given (project, kind, item).
export function approvedDir({ project, kind, item }) {
  if (project === GLOBALS) return personaDir(item);
  return path.join(projectDir(project), 'output', kind);
}

export function approvedFiles(meta) {
  const dir = approvedDir(meta);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => { const p = parseName(f); return p && !p.stem && p.kind === meta.kind && p.item === meta.item && mediaType(f); })
    .map((f) => path.join(dir, f));
}

// Stem files (e.g. ..._s123_vocals_00001_.flac) sitting next to a take in `dir`, keyed by stem name.
// Files ComfyUI reported as written (render history) that the share's directory listing may not show yet:
// macOS caches SMB directory listings for ~30 s, while a lookup by exact path is immediate.
// Listings below add these for a few minutes, so a finished render shows up right away.
const recentOutputs = new Map(); // absolute path -> expiry (ms)
const RECENT_MS = 5 * 60_000;
export function noteOutputs(rels) {
  const until = Date.now() + RECENT_MS;
  for (const rel of rels || []) recentOutputs.set(path.join(paths.comfyOutput, rel), until);
}
function recentUnder(dir, { direct = false } = {}) {
  const now = Date.now();
  const out = [];
  for (const [p, until] of recentOutputs) {
    if (until < now) { recentOutputs.delete(p); continue; }
    if ((direct ? path.dirname(p) === dir : p.startsWith(dir + path.sep)) && fs.existsSync(p)) out.push(p);
  }
  return out;
}

function stemsOf(dir, meta) {
  if (!fs.existsSync(dir)) return {};
  const base = baseName(meta);
  const out = {};
  for (const f of new Set([...fs.readdirSync(dir), ...recentUnder(dir, { direct: true }).map((p) => path.basename(p))])) {
    const p = parseName(f);
    if (p?.stem && mediaType(f) && baseName(p) === base) out[p.stem] = path.join(dir, f);
  }
  return out;
}

// The given stem of the currently approved take (copied alongside it on approval), or null.
export function approvedStem(meta, stem) {
  const files = approvedFiles(meta);
  if (!files.length) return null;
  const take = files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  return stemsOf(path.dirname(take), parseName(take))[stem] || null;
}

// The single approved file for an item, or throws.
export function requireApproved(meta) {
  const files = approvedFiles(meta);
  if (files.length === 0) throw new Error(`Nothing approved yet for ${meta.project} ${meta.kind} "${meta.item}". Approve one in the preview UI or with npm run approve.`);
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

// Copy a render from the share. The Mac's SMB client can keep serving stale cached pages of a file that was read while
// ComfyUI was still writing it (same size, different bytes: a broken video), so the bytes are
// fetched from ComfyUI's own /view endpoint and checked against the share's size; plain copy only if ComfyUI is down.
export function copyRender(src, dest) {
  if (isLocal(src)) { fs.copyFileSync(src, dest); return; }
  const rel = path.relative(paths.comfyOutput, src).split(path.sep).join('/');
  const url = `${config.comfyUrl}/view?filename=${encodeURIComponent(path.posix.basename(rel))}&subfolder=${encodeURIComponent(path.posix.dirname(rel))}&type=output`;
  const tmp = `${dest}.part`;
  try {
    execFileSync('curl', ['-fsS', '--max-time', '600', '-o', tmp, url]);
    if (fs.statSync(tmp).size !== fs.statSync(src).size) throw new Error('size differs from the share');
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    console.warn(`copyRender: ComfyUI /view failed for ${rel} (${e.message.split('\n')[0]}); copying from the share`);
    fs.copyFileSync(src, dest);
  }
}

// rel = path relative to ComfyUI output/, e.g. vs/my-song/music/my-song_music_song_r01_v2_s123_00001_.mp3
export function approve(rel) {
  const src = existingTake(rel);
  const meta = parseName(src);
  if (!meta) throw new Error(`File name does not follow the naming scheme: ${path.basename(src)}`);
  if (meta.stem) throw new Error(`${path.basename(src)} is a ${meta.stem} stem – approve its take instead (the stem comes along)`);

  const dir = approvedDir(meta);
  fs.mkdirSync(dir, { recursive: true });
  const superseded = path.join(dir, '_superseded');
  for (const old of approvedFiles(meta)) {
    if (path.basename(old) === path.basename(src)) continue;
    fs.mkdirSync(superseded, { recursive: true });
    for (const f of [old, ...Object.values(stemsOf(dir, parseName(old)))]) fs.renameSync(f, path.join(superseded, path.basename(f)));
  }
  const dest = path.join(dir, path.basename(src));
  copyRender(src, dest);
  // Stems of this take (the ACE templates write <base>_vocals_*.flac next to the mix) travel with it.
  for (const stemFile of Object.values(stemsOf(path.dirname(src), meta))) copyRender(stemFile, path.join(dir, path.basename(stemFile)));

  // Projects that produce a reusable clip (intro/outro) set `publish_to: globals/intros` in project.yaml.
  if (meta.project !== GLOBALS && meta.kind === 'video') {
    const spec = readYaml(path.join(projectDir(meta.project), 'project.yaml')) || {};
    if (spec.publish_to) {
      const pub = path.resolve(ROOT, spec.publish_to);
      if (!pub.startsWith(paths.globals + path.sep)) throw new Error(`publish_to must be inside globals/: ${spec.publish_to}`);
      fs.mkdirSync(pub, { recursive: true });
      fs.copyFileSync(dest, path.join(pub, path.basename(src))); // from the verified local copy
    }
  }

  const logDir = meta.project === GLOBALS ? personaDir(meta.item) : projectDir(meta.project);
  fs.appendFileSync(path.join(logDir, 'approvals.log'),
    JSON.stringify({ at: new Date().toISOString(), file: path.basename(src), source: rel, ...meta }) + '\n');
  return dest;
}

// Delete a non-approved generation from the share (or from this machine). The workflow JSON under projects/<p>/workflows/ is kept,
// so the run stays traceable (and run numbers never get reused, as they come from the workflow folder).
export function remove(rel) {
  const src = existingTake(rel);
  const meta = parseName(src);
  if (!meta || !mediaType(src)) throw new Error(`Not a generated media file: ${path.basename(src)}`);
  if (fs.existsSync(path.join(approvedDir(meta), path.basename(src)))) throw new Error(`${path.basename(src)} is approved – approve another variant first`);

  if (!meta.stem) for (const stemFile of Object.values(stemsOf(path.dirname(src), meta))) fs.unlinkSync(stemFile);
  fs.unlinkSync(src);
  const logDir = meta.project === GLOBALS ? personaDir(meta.item) : projectDir(meta.project);
  if (fs.existsSync(logDir)) fs.appendFileSync(path.join(logDir, 'approvals.log'),
    JSON.stringify({ at: new Date().toISOString(), action: 'delete', file: path.basename(src), source: rel, ...meta }) + '\n');
  return rel;
}

// The settings a generation was built with, read from its workflow JSON (or audio.cpp / ElevenLabs request record).
export function settingsFor(rel) {
  const src = takeFile(rel);
  const meta = parseName(src);
  if (!meta) throw new Error(`File name does not follow the naming scheme: ${path.basename(src)}`);
  const base = baseName(meta);
  const wfDir = path.join(meta.project === GLOBALS ? personaDir(meta.item) : projectDir(meta.project), 'workflows', meta.kind);
  const wfFile = path.join(wfDir, `${base}.json`);
  const elFile = path.join(wfDir, `${base}.elevenlabs.json`);
  if (fs.existsSync(wfFile)) {
    const wf = JSON.parse(fs.readFileSync(wfFile, 'utf8'));
    const { template, builtAt, ...extra } = wf.extra?.videostudio || {};
    for (const k of ['project', 'kind', 'item', 'run', 'variant', 'seed']) delete extra[k];
    return { base, workflow: path.relative(ROOT, wfFile), template, builtAt, params: { ...readTemplateParams(wf), ...extra } };
  }
  const acFile = path.join(wfDir, `${base}${AUDIOCPP_EXT}`);
  if (fs.existsSync(acFile)) {
    const { template, builtAt, model, settings, seed } = JSON.parse(fs.readFileSync(acFile, 'utf8'));
    return { base, workflow: path.relative(ROOT, acFile), template, builtAt, params: { ...settings, seed, model } };
  }
  if (fs.existsSync(elFile)) {
    const { builtAt, project, kind, item, run, variant, ...params } = JSON.parse(fs.readFileSync(elFile, 'utf8'));
    return { base, workflow: path.relative(ROOT, elFile), template: 'elevenlabs', builtAt, params };
  }
  // Post-processed takes (scripts/vocal_dry.py): the source take + the processing settings.
  const fxFile = path.join(wfDir, `${base}.postfx.json`);
  if (fs.existsSync(fxFile)) {
    const { builtAt, project, kind, item, run, variant, ...params } = JSON.parse(fs.readFileSync(fxFile, 'utf8'));
    return { base, workflow: path.relative(ROOT, fxFile), template: 'postfx', builtAt, params };
  }
  throw new Error(`No workflow JSON found for ${base} (looked in ${path.relative(ROOT, wfDir)})`);
}

// All generations of a project, on the share (when it's mounted) and on this machine, + approval flags.
export function listGenerated(project) {
  const root = path.join(paths.comfyOutRoot, project);
  const local = path.dirname(localTakesDir(project, 'music'));
  // Stems are not separate generations: they are listed under their take (`stems: { vocals: rel }`).
  return [...new Set([...walk(root), ...recentUnder(root), ...walk(local)])]
    .filter((f) => mediaType(f) && parseName(f) && !parseName(f).stem)
    .map((f) => {
      const meta = parseName(f);
      const approved = fs.existsSync(path.join(approvedDir(meta), path.basename(f)));
      const stems = Object.fromEntries(Object.entries(stemsOf(path.dirname(f), meta)).map(([k, p]) => [k, relOf(p)]));
      const st = fs.statSync(f);
      return {
        ...meta,
        name: path.basename(f),
        rel: relOf(f),
        local: isLocal(f),
        media: mediaType(f),
        mtime: st.mtimeMs,
        size: st.size,
        approved,
        ...(Object.keys(stems).length ? { stems } : {}),
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

// Copy a local file into ComfyUI's input/ folder (flat, prefixed) and return the name LoadImage/LoadAudio expect.
export function stageInput(project, localFile) {
  assertShare();
  const name = `vs__${project}__${path.basename(localFile)}`;
  const dest = path.join(paths.comfyInput, name);
  if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(localFile).size) fs.copyFileSync(localFile, dest);
  return name;
}
