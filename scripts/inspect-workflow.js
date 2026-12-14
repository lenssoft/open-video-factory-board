// Dump node ids, titles and widget values of a workflow JSON — used to map a new template in templates.yaml.
//   npm run inspect -- workflow-templates/foo.json
import fs from 'node:fs';
import { parseArgs, run } from '../lib/config.js';

run(() => {
  const { pos } = parseArgs();
  const wf = JSON.parse(fs.readFileSync(pos[0], 'utf8'));
  const subgraphs = Object.fromEntries((wf.definitions?.subgraphs || []).map((s) => [s.id, s]));
  for (const n of wf.nodes) {
    if (['MarkdownNote', 'Note'].includes(n.type)) continue;
    const sg = subgraphs[n.type];
    console.log(`${n.id}  ${sg ? `[subgraph] ${sg.name}` : n.type}${n.title ? `  "${n.title}"` : ''}`);
    // Widgets driven by a link (e.g. a Primitive node) ignore their own value — patch the source node instead.
    const linked = (n.inputs || []).filter((i) => i.link != null && i.widget).map((i) => i.widget.name);
    if (linked.length) console.log(`    linked widgets: ${linked.join(', ')}`);
    if (sg) console.log(`    subgraph inputs: ${sg.inputs.map((i) => i.name).join(', ')}`);
    (n.widgets_values || []).forEach((v, i) => console.log(`    [${i}] ${JSON.stringify(v).slice(0, 90)}`));
  }
});
