import fs from 'node:fs';
import path from 'node:path';
import { paths, readYaml } from './config.js';

export function loadManifest() {
  return readYaml(path.join(paths.templates, 'templates.yaml'));
}

// Top-level node first; otherwise a node inside a subgraph definition (e.g. the klein output size), which
// must be unique across the template's subgraphs.
export function findNode(wf, id) {
  const top = wf.nodes.find((n) => n.id === id);
  if (top) return top;
  const inner = (wf.definitions?.subgraphs || []).flatMap((sg) => sg.nodes.filter((n) => n.id === id));
  if (inner.length > 1) throw new Error(`node ${id} is ambiguous: it exists in ${inner.length} subgraphs`);
  return inner[0];
}

// Reads the named params back out of a built workflow (first slot of each), using the template recorded
// in extra.videostudio. Only mapped slots are read, so unmapped node values never leave the file.
const HIDDEN_PARAMS = new Set(['prefix', 'seed_control']);
export function readTemplateParams(wf) {
  const name = wf?.extra?.videostudio?.template;
  const tpl = name && loadManifest()[name];
  if (!tpl) return {};
  const out = {};
  for (const [param, slots] of Object.entries(tpl.params)) {
    if (HIDDEN_PARAMS.has(param)) continue;
    const [nodeId, idx] = slots[0];
    const v = findNode(wf, nodeId)?.widgets_values?.[idx];
    if (v !== undefined) out[param] = v;
  }
  return out;
}

// Returns a fresh copy of the template workflow with params applied.
export function renderTemplate(name, values) {
  const manifest = loadManifest();
  const tpl = manifest[name];
  if (!tpl) throw new Error(`Unknown template "${name}". Known: ${Object.keys(manifest).join(', ')}`);
  const wf = JSON.parse(fs.readFileSync(path.join(paths.templates, tpl.file), 'utf8'));

  for (const [param, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue;
    const slots = tpl.params[param];
    if (!slots) throw new Error(`Template "${name}" has no param "${param}"`);
    for (const [nodeId, idx] of slots) {
      const node = findNode(wf, nodeId);
      if (!node) throw new Error(`Template "${name}": node ${nodeId} (param ${param}) not found`);
      if (!Array.isArray(node.widgets_values) || idx >= node.widgets_values.length) {
        throw new Error(`Template "${name}": node ${nodeId} has no widget index ${idx} (param ${param})`);
      }
      node.widgets_values[idx] = value;
    }
  }
  // Newer ComfyUI frontends also save each node's settings by name and prefer that copy when loading, so the
  // template's old values would win over the ones set above. Without it they read widgets_values.
  for (const node of [...wf.nodes, ...(wf.definitions?.subgraphs || []).flatMap((sg) => sg.nodes)]) delete node.widgets_values_named;
  return wf;
}
