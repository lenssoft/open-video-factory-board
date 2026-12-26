// Prints the current value at every mapped slot so you can confirm templates.yaml still matches the JSONs.
import fs from 'node:fs';
import path from 'node:path';
import { config, paths, run } from '../lib/config.js';
import { loadManifest, findNode } from '../lib/templates.js';
import { assertAudiocpp, loadAudiocppManifest } from '../lib/audiocpp.js';

run(async () => {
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
  const names = new Set(Object.keys(loadManifest()));
  const models = [];
  for (const [name, tpl] of Object.entries(loadAudiocppManifest())) {
    console.log(`\n${name}  (audiocpp.yaml, model ${tpl.model})`);
    for (const [param, map] of Object.entries(tpl.params)) console.log(`  ${param.padEnd(14)} → ${map.field || map}${map.invert ? '  (1 - value)' : ''}`);
    const missing = tpl.kind === 'music' ? ['lyrics', 'tags', 'seed'].filter((p) => !tpl.params[p]) : [];
    if (missing.length) { bad += missing.length; console.log(`  MISSING ${missing.join(', ')}`); }
    if (names.has(name)) { bad++; console.log('  NAME ALSO USED in templates.yaml'); }
    models.push(tpl.model, tpl.vocals);
  }
  if (config.audiocppUrl) {
    try { await assertAudiocpp(models); console.log('\naudio.cpp server: serves every model above'); }
    catch (e) { console.warn(`\nnote: ${e.message}`); }
  }
  if (bad) { console.error(`\n${bad} slot(s) missing`); process.exit(1); }
});
