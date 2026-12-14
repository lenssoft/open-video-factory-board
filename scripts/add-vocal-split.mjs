// One-off template patch: adds a Mel-Band RoFormer vocal split to the ACE-Step templates.
//   VAEDecodeAudio(18) ─┬─> SaveAudioAdvanced (the mix, unchanged)
//                       └─> MelBandRoFormerSampler(201) ← MelBandRoFormerModelLoader(200)
//                              └─ vocals ─> SaveAudioAdvanced(202, FLAC, prefix "<base>_vocals")
// Needs kijai/ComfyUI-MelBandRoFormer on the ComfyUI server + models/diffusion_models/MelBandRoformer_fp16.safetensors.
// Idempotent: skips templates that already have node 200. Usage: node scripts/add-vocal-split.mjs
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('workflow-templates');
const MODEL = 'MelBandRoformer_fp16.safetensors';
const aio = JSON.parse(fs.readFileSync(path.join(DIR, 'ace-step-aio.json'), 'utf8'));
const flacSave = aio.nodes.find((n) => n.id === 106); // SaveAudioAdvanced, flac

for (const name of ['ace-step-aio', 'ace-step-music', 'ace-step-cover']) {
  const file = path.join(DIR, `${name}.json`);
  const wf = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (wf.nodes.some((n) => n.id === 200)) { console.log(`${name}: already patched`); continue; }
  const dec = wf.nodes.find((n) => n.id === 18 && n.type === 'VAEDecodeAudio');
  if (!dec) throw new Error(`${name}: VAEDecodeAudio(18) not found`);
  const [x, y] = dec.pos;
  let lid = wf.last_link_id;
  const order = Math.max(...wf.nodes.map((n) => n.order ?? 0));
  const L = { model: ++lid, audio: ++lid, vocals: ++lid };

  const loader = {
    id: 200, type: 'MelBandRoFormerModelLoader', title: 'Vocal split – model', pos: [x, y + 300], size: [320, 60],
    flags: {}, order: order + 1, mode: 0,
    inputs: [{ name: 'model_name', type: 'COMBO', widget: { name: 'model_name' }, link: null }],
    outputs: [{ name: 'model', type: 'MELROFORMERMODEL', links: [L.model], slot_index: 0 }],
    properties: { 'Node name for S&R': 'MelBandRoFormerModelLoader', cnr_id: 'ComfyUI-MelBandRoFormer' },
    widgets_values: [MODEL],
  };
  const sampler = {
    id: 201, type: 'MelBandRoFormerSampler', title: 'Vocal split', pos: [x + 360, y + 300], size: [260, 70],
    flags: {}, order: order + 2, mode: 0,
    inputs: [{ name: 'model', type: 'MELROFORMERMODEL', link: L.model }, { name: 'audio', type: 'AUDIO', link: L.audio }],
    outputs: [{ name: 'vocals', type: 'AUDIO', links: [L.vocals], slot_index: 0 }, { name: 'instruments', type: 'AUDIO', links: [], slot_index: 1 }],
    properties: { 'Node name for S&R': 'MelBandRoFormerSampler', cnr_id: 'ComfyUI-MelBandRoFormer' },
  };
  const save = structuredClone(flacSave);
  Object.assign(save, { id: 202, title: 'Save vocals (FLAC)', pos: [x + 660, y + 300], order: order + 3 });
  save.inputs = save.inputs.map((i) => (i.name === 'audio' ? { ...i, link: L.vocals } : i));
  save.outputs = (save.outputs || []).map((o) => ({ ...o, links: [] }));
  save.widgets_values = ['audio/ACE_Step1.5_vocals', 'flac'];

  dec.outputs[0].links = [...(dec.outputs[0].links || []), L.audio];
  wf.nodes.push(loader, sampler, save);
  wf.links.push(
    [L.model, 200, 0, 201, 0, 'MELROFORMERMODEL'],
    [L.audio, 18, 0, 201, 1, 'AUDIO'],
    [L.vocals, 201, 0, 202, 0, 'AUDIO'],
  );
  wf.last_node_id = Math.max(wf.last_node_id, 202);
  wf.last_link_id = lid;
  fs.writeFileSync(file, JSON.stringify(wf, null, 2) + '\n');
  console.log(`${name}: added vocal split (nodes 200–202, links ${L.model}–${L.vocals})`);
}
