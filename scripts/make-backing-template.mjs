// Derives two mix templates from workflow-templates/ace-step-cover.json. In both, the cover re-sings the reference
// (the user's own recording) and Mel-Band RoFormer (201) splits the result into vocals and instruments.
//
// ace-step-backing.json: "your voice + a generated band" (the cover's singing is dropped)
//   LoadAudio(112, reference) ─> AudioAdjustVolume(210, voice_gain) ─┐
//   RoFormer(201).instruments ─> AudioAdjustVolume(211, backing_gain) ─┴─> AudioMerge(212, add) ─> SaveAudioAdvanced(111, the take)
//   stems: vocals (202) = the reference itself (lip sync uses the real voice), instruments (203) = the generated band
//
// ace-step-revoice.json: "the cover's voice + a chosen band" (e.g. the band of an approved-quality backing take)
//   RoFormer(201).vocals ─> AudioAdjustVolume(210, voice_gain) ─┐
//   LoadAudio(213, band) ─> AudioAdjustVolume(211, backing_gain) ─┴─> AudioMerge(212, add) ─> SaveAudioAdvanced(111, the take)
//   stems: vocals (202) = the cover's voice, instruments (203) = the chosen band
//
// Both keep the reference's timing; use it at its own pitch (music.reference_pitch unset/0) so voice and band share a key.
// Re-run after ace-step-cover.json changes: node scripts/make-backing-template.mjs
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('workflow-templates');
const COVER = fs.readFileSync(path.join(DIR, 'ace-step-cover.json'), 'utf8');

function derive(mode) {
  const wf = JSON.parse(COVER);
  const node = (id) => { const n = wf.nodes.find((x) => x.id === id); if (!n) throw new Error(`node ${id} not found`); return n; };
  for (const id of [210, 211, 212, 213, 203]) if (wf.nodes.some((n) => n.id === id)) throw new Error(`ace-step-cover.json already has node ${id}`);
  let lid = wf.last_link_id;
  let order = Math.max(...wf.nodes.map((n) => n.order ?? 0));

  function unlinkInput(toId, inputName) {
    const inp = node(toId).inputs.find((i) => i.name === inputName);
    if (inp?.link == null) return;
    const l = wf.links.find((x) => x[0] === inp.link);
    if (l) {
      const src = node(l[1]);
      src.outputs[l[2]].links = (src.outputs[l[2]].links || []).filter((x) => x !== inp.link);
      wf.links = wf.links.filter((x) => x[0] !== inp.link);
    }
    inp.link = null;
  }
  function link(fromId, fromSlot, toId, inputName, type) {
    unlinkInput(toId, inputName);
    const to = node(toId);
    const slot = to.inputs.findIndex((i) => i.name === inputName);
    if (slot < 0) throw new Error(`node ${toId} has no input ${inputName}`);
    const id = ++lid;
    to.inputs[slot].link = id;
    const src = node(fromId);
    src.outputs[fromSlot].links = [...(src.outputs[fromSlot].links || []), id];
    wf.links.push([id, fromId, fromSlot, toId, slot, type]);
  }

  const ref = node(112);
  const [x, y] = ref.pos;
  const volume = (id, title, db, dy) => ({
    id, type: 'AudioAdjustVolume', title, pos: [x + 420, y + dy], size: [300, 82], flags: {}, order: ++order, mode: 0,
    inputs: [{ name: 'audio', type: 'AUDIO', link: null }, { name: 'volume', type: 'INT', widget: { name: 'volume' }, link: null }],
    outputs: [{ name: 'AUDIO', type: 'AUDIO', links: [], slot_index: 0 }],
    properties: { 'Node name for S&R': 'AudioAdjustVolume' }, widgets_values: [db],
  });
  const merge = {
    id: 212, type: 'AudioMerge', title: 'Mix: voice + band', pos: [x + 780, y + 60], size: [300, 82], flags: {}, order: ++order, mode: 0,
    inputs: [{ name: 'audio1', type: 'AUDIO', link: null }, { name: 'audio2', type: 'AUDIO', link: null },
      { name: 'merge_method', type: 'COMBO', widget: { name: 'merge_method' }, link: null }],
    outputs: [{ name: 'AUDIO', type: 'AUDIO', links: [], slot_index: 0 }],
    properties: { 'Node name for S&R': 'AudioMerge' }, widgets_values: ['add'],
  };
  const instSave = structuredClone(node(202));
  Object.assign(instSave, { id: 203, title: 'Save instruments (FLAC)', pos: [node(202).pos[0], node(202).pos[1] + 160], order: ++order });
  instSave.inputs = instSave.inputs.map((i) => ({ ...i, link: null }));
  instSave.outputs = (instSave.outputs || []).map((o) => ({ ...o, links: [] }));
  instSave.widgets_values = ['audio/ACE_Step1.5_instruments', 'flac'];
  wf.nodes.push(volume(210, 'Voice level (dB)', 0, 0), volume(211, 'Band level (dB)', -8, 140), merge, instSave);

  let bandSource; // [nodeId, slot] of the band
  if (mode === 'backing') {
    bandSource = [201, 1];
    link(112, 0, 210, 'audio', 'AUDIO');
    link(112, 0, 202, 'audio', 'AUDIO'); // vocal stem = the user's own voice
    node(202).title = 'Save vocals = your recording (FLAC)';
    node(111).title = 'Save the take: your voice + band';
  } else {
    const band = structuredClone(ref);
    Object.assign(band, { id: 213, title: 'Band (instrumental stem to sing over)', pos: [x, y + 220], order: ++order });
    band.outputs = band.outputs.map((o) => ({ ...o, links: [] }));
    band.widgets_values = ['band.flac', null];
    wf.nodes.push(band);
    bandSource = [213, 0];
    link(201, 0, 210, 'audio', 'AUDIO'); // the cover's voice (the vocal stem 202 already saves it)
    node(111).title = 'Save the take: new voice + band';
  }
  link(bandSource[0], bandSource[1], 211, 'audio', 'AUDIO');
  link(bandSource[0], bandSource[1], 203, 'audio', 'AUDIO');
  link(210, 0, 212, 'audio1', 'AUDIO');
  link(211, 0, 212, 'audio2', 'AUDIO');
  link(212, 0, 111, 'audio', 'AUDIO'); // the take = the mix (was: the ACE song from VAEDecodeAudio 18)

  const note = wf.nodes.find((n) => n.id === 114 && n.type === 'MarkdownNote');
  if (note) {
    note.widgets_values = [mode === 'backing'
      ? '## Backing mode (videostudio)\nThe cover re-sings your recording (LoadAudio 112); its vocals are split off and dropped, and its instruments are mixed under your own voice.\nLevels: nodes 210 (voice) and 211 (band), in dB. The band is saved by 203, your voice as the vocal stem by 202.\nGenerated by scripts/make-backing-template.mjs from ace-step-cover.json.'
      : '## Revoice mode (videostudio)\nThe cover re-sings your recording (LoadAudio 112) with a new voice; its own band is dropped and the voice is mixed over the band in LoadAudio 213 (e.g. the instruments stem of a backing take).\nLevels: nodes 210 (voice) and 211 (band), in dB. The new voice is saved as the vocal stem by 202, the band by 203.\nGenerated by scripts/make-backing-template.mjs from ace-step-cover.json.'];
  }
  wf.last_node_id = Math.max(wf.last_node_id, mode === 'backing' ? 212 : 213);
  wf.last_link_id = lid;
  const out = `ace-step-${mode}.json`;
  fs.writeFileSync(path.join(DIR, out), JSON.stringify(wf, null, 2) + '\n');
  console.log(`${out} written (links up to ${lid})`);
}

derive('backing');
derive('revoice');
