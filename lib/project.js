// Small line edits to project.yaml that leave the rest of the file byte-identical.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import YAML from 'yaml';
import { ROOT, paths, projectDir, assertSlug, readYaml } from './config.js';

// `archived: true` hides a finished project from the sidebar (the overview lists it under "Done").
// The line sits right after `type:` (or at the top); un-archiving removes it.
export function setArchived(slug, archived) {
  assertSlug(slug, 'project');
  const file = path.join(projectDir(slug), 'project.yaml');
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n').filter((l) => !/^archived:/.test(l));
  if (archived) {
    const at = lines.findIndex((l) => /^type:/.test(l));
    lines.splice(at >= 0 ? at + 1 : 0, 0, 'archived: true          # done: hidden from the sidebar (Reopen on the project page)');
  }
  const out = lines.join('\n');
  const before = YAML.parse(src) || {};
  const after = YAML.parse(out) || {};
  delete before.archived; delete after.archived;
  if (JSON.stringify(before) !== JSON.stringify(after) || !!YAML.parse(out)?.archived !== !!archived) {
    throw new Error('Internal error: archived flag did not round-trip; project.yaml left unchanged');
  }
  if (out !== src) fs.writeFileSync(file, out);
  fs.appendFileSync(path.join(projectDir(slug), 'approvals.log'),
    JSON.stringify({ at: new Date().toISOString(), kind: 'project', project: slug, action: archived ? 'archive' : 'reopen' }) + '\n');
  return { slug, archived: !!archived };
}

// ---- Delete a whole project ----
// The local folder (spec, brief, approved files, workflows, edit/) goes to the macOS Trash, so it can be put back.
// The project's takes on the ComfyUI share (output/vs/<slug>/) and its staged inputs (input/vs__<slug>__*) have no
// Trash: with `share` they are deleted for good. Copies published to globals/ (intros/outros) are kept.
const TRASH = '/usr/bin/trash';

function tally(dir) {
  let files = 0; let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const t = tally(p); files += t.files; bytes += t.bytes; }
    else if (e.isFile()) { files++; bytes += fs.statSync(p).size; }
  }
  return { files, bytes };
}

export function deletePlan(slug) {
  assertSlug(slug, 'project');
  const dir = projectDir(slug);
  if (!fs.existsSync(path.join(dir, 'project.yaml'))) throw new Error(`No project ${slug}`);
  const spec = readYaml(path.join(dir, 'project.yaml')) || {};
  const shareMounted = fs.existsSync(paths.comfyOutput);
  const outDir = path.join(paths.comfyOutRoot, slug);
  const prefix = `vs__${slug}__`; // the `__` delimiter keeps my-song from matching my-song-2
  const inputs = shareMounted && fs.existsSync(paths.comfyInput)
    ? fs.readdirSync(paths.comfyInput).filter((f) => f.startsWith(prefix)).map((f) => path.join(paths.comfyInput, f)) : [];
  let published = [];
  if (spec.publish_to) {
    const pub = path.resolve(ROOT, spec.publish_to);
    if (pub.startsWith(paths.globals + path.sep) && fs.existsSync(pub)) published = fs.readdirSync(pub).filter((f) => f.startsWith(`${slug}_`));
  }
  return {
    slug,
    title: spec.title || slug,
    local: { path: path.relative(ROOT, dir), ...tally(dir) },
    share: shareMounted ? {
      mounted: true,
      outputs: { path: path.relative(paths.comfyOutput, outDir), ...tally(outDir) },
      inputs: { files: inputs.length, bytes: inputs.reduce((n, f) => n + fs.statSync(f).size, 0) },
    } : { mounted: false },
    published: published.map((f) => path.join(spec.publish_to, f)),
    canTrash: fs.existsSync(TRASH),
  };
}

export function deleteProject(slug, { share = true } = {}) {
  const plan = deletePlan(slug);
  if (!plan.canTrash) throw new Error(`${TRASH} is missing (macOS 15 or later); nothing was deleted`);
  const dir = projectDir(slug);
  if (path.dirname(dir) !== paths.projects) throw new Error(`Refusing to delete outside projects/: ${dir}`);
  // Local folder first: if the Trash refuses, nothing has been touched yet.
  execFileSync(TRASH, [dir], { stdio: 'pipe' });
  if (fs.existsSync(dir)) throw new Error(`The Trash did not take ${plan.local.path}; nothing else was deleted`);

  const removed = { outputs: 0, inputs: 0 };
  if (share && plan.share.mounted) {
    const outDir = path.join(paths.comfyOutRoot, slug);
    if (path.dirname(outDir) !== paths.comfyOutRoot) throw new Error(`Refusing to delete outside the share's vs/: ${outDir}`);
    removed.outputs = plan.share.outputs.files;
    fs.rmSync(outDir, { recursive: true, force: true });
    for (const f of fs.readdirSync(paths.comfyInput).filter((x) => x.startsWith(`vs__${slug}__`))) {
      fs.unlinkSync(path.join(paths.comfyInput, f));
      removed.inputs++;
    }
  }
  // The project's own approvals.log went to the Trash with it; keep a record next to the other projects.
  fs.appendFileSync(path.join(paths.projects, 'deleted.log'), JSON.stringify({
    at: new Date().toISOString(), project: slug, title: plan.title, local: 'trash', ...plan.local,
    share: share && plan.share.mounted ? removed : 'kept', published: plan.published,
  }) + '\n');
  return { ...plan, removed, shareDeleted: !!(share && plan.share.mounted) };
}
