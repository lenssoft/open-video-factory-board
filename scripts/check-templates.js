// Prints the current value at every mapped slot so you can confirm templates.yaml still matches the JSONs.
import fs from 'node:fs';
import path from 'node:path';
import { paths, run } from '../lib/config.js';
import { loadManifest, findNode } from '../lib/templates.js';

run(() => {
  let bad = 0;
  for (const [name, tpl] of Object.entries(loadManifest())) {
    const wf = JSON.parse(fs.readFileSync(path.join(paths.templates, tpl.file), 'utf8'));
    console.log(`\n${name}  (${tpl.file})`);
    for (const [param, slots] of Object.entries(tpl.params)) {
      for (const [id, idx] of slots) {
        const node = findNode(wf, id);
        const v = node?.widgets_values?.[idx];
        if (v === undefined) bad++;
        const shown = v === undefined ? 'MISSING' : JSON.stringify(v).replace(/\\n/g, ' ').slice(0, 70);
        console.log(`  ${param.padEnd(14)} ${String(id).padStart(5)}[${idx}] ${node ? node.title || node.type.slice(0, 20) : '?'}: ${shown}`);
      }
    }
  }
  if (bad) { console.error(`\n${bad} slot(s) missing`); process.exit(1); }
});
