// Step 8: export an editable timeline (FCPXML 1.10) for DaVinci Resolve / Final Cut Pro.
//
//   npm run timeline -- <project> [--draft]   (--draft: unapproved scenes use their newest take)
//   Promo projects (type: promo) get one rough cut per cut instead: lib/promo-timeline.js.
//
// Layout (24 fps, 1920x1080 by default):
//   V1/A1  intro clip (own audio)
//   V1     approved scene clips, video only, each cut on its lyric line (clip head = 0.25 s handle,
//          except the first scene which starts at its clip start)
//   A1     approved song as a connected clip under the scenes (the master audio – no seams)
//   A2     voice-over (e.g. the ElevenLabs call to action), connected clip on lane -2 at a song time
//   V1/A1  outro clip (own audio)
//   markers: scene id + lyric line at every cut
//
// project.yaml (optional):
//   edit:
//     intro: globals/intros/<file>.mp4    # default: newest file in globals/intros; none = no intro
//     outro: globals/outros/<file>.mp4    # default: newest file in globals/outros
//     width: 1920
//     height: 1080
//     fps: 24
//     end: 61.5                         # optional: last song second in the cut (e.g. to stay under 60 s)
//     voiceover: { at: 59.02, file: output/music/<file> }   # default: the approved music item `cta` at the
//                                       # last scene's start (song seconds); at: end = finish on the last frame;
//                                       # none = no voice-over
//
// Output: projects/<p>/edit/<p>.fcpxml (+ timeline.md). Resolve: File → Import → Timeline…
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, paths, loadProject, projectDir, parseArgs, run } from '../lib/config.js';
import { requireApproved, approvedFiles, listGenerated } from '../lib/assets.js';
import { audioSeconds } from '../lib/audio.js';
import { scenesStatus } from '../lib/scenes.js';
import { promoTimeline } from '../lib/promo-timeline.js';

// Width/height of the first video track from an MP4/MOV header (moov → trak → tkhd, 16.16 fixed point).
function mp4Size(file) {
  const buf = fs.readFileSync(file);
  const boxes = function* (start, end) {
    for (let o = start; o + 8 <= end;) {
      let size = buf.readUInt32BE(o); const type = buf.toString('latin1', o + 4, o + 8); let hdr = 8;
      if (size === 1) { size = Number(buf.readBigUInt64BE(o + 8)); hdr = 16; } else if (size === 0) size = end - o;
      if (size < hdr) return;
      yield { type, start: o + hdr, end: o + size };
      o += size;
    }
  };
  for (const moov of boxes(0, buf.length)) {
    if (moov.type !== 'moov') continue;
    for (const trak of boxes(moov.start, moov.end)) {
      if (trak.type !== 'trak') continue;
      for (const tkhd of boxes(trak.start, trak.end)) {
        if (tkhd.type !== 'tkhd') continue;
        const width = buf.readUInt32BE(tkhd.end - 8) / 65536; const height = buf.readUInt32BE(tkhd.end - 4) / 65536;
        if (width && height) return { width, height };
      }
    }
  }
  return null;
}

// Duration from an MP4/MOV header (moov → mvhd), for files Spotlight hasn't indexed yet.
function mp4Duration(file) {
  const buf = fs.readFileSync(file);
  for (let o = 0; o + 8 <= buf.length;) {
    let size = buf.readUInt32BE(o); const type = buf.toString('latin1', o + 4, o + 8); let hdr = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(o + 8)); hdr = 16; } else if (size === 0) size = buf.length - o;
    if (size < hdr) return undefined;
    if (type === 'moov') {
      for (let m = o + hdr; m + 8 <= o + size;) {
        const ms = buf.readUInt32BE(m);
        if (ms < 8) return undefined;
        if (buf.toString('latin1', m + 4, m + 8) === 'mvhd') {
          const v = buf[m + 8];
          const ts = v === 1 ? buf.readUInt32BE(m + 28) : buf.readUInt32BE(m + 20);
          const du = v === 1 ? Number(buf.readBigUInt64BE(m + 32)) : buf.readUInt32BE(m + 24);
          return ts ? du / ts : undefined;
        }
        m += ms;
      }
    }
    o += size;
  }
  return undefined;
}

function mediaInfo(file, { video = true } = {}) {
  const read = () => {
    let out = '';
    try { out = execFileSync('mdls', ['-name', 'kMDItemDurationSeconds', '-name', 'kMDItemPixelWidth', '-name', 'kMDItemPixelHeight', file], { encoding: 'utf8' }); } catch { /* fall through */ }
    const num = (k) => { const m = new RegExp(`${k}\\s*=\\s*([\\d.]+)`).exec(out); return m ? Number(m[1]) : undefined; };
    return { duration: num('kMDItemDurationSeconds'), width: num('kMDItemPixelWidth'), height: num('kMDItemPixelHeight') };
  };
  const info = read();
  // Freshly copied files may not be in the Spotlight index yet → read the size from the MP4/MOV header instead.
  if (video && !(info.width && info.height)) Object.assign(info, mp4Size(file) || {});
  info.duration ??= (/\.(mp4|mov|m4v)$/i.test(file) ? mp4Duration(file) : undefined) ?? audioSeconds(file);
  if (!info.duration) throw new Error(`Cannot read duration of ${file}`);
  if (video && !(info.width && info.height)) throw new Error(`Cannot read frame size of ${file} (Spotlight metadata missing; try again in a moment)`);
  return info;
}

function newest(dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(mp4|mov)$/i.test(f)) : [];
  if (!files.length) return null;
  return path.join(dir, files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs)[0]);
}

// Width/height from a PNG header (IHDR), for keyframe stills.
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 12, 16) !== 'IHDR') throw new Error(`Not a PNG: ${file}`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fileUrl = (p) => 'file://' + path.resolve(p).split('/').map(encodeURIComponent).join('/');

run(() => {
  const { pos, opts } = parseArgs();
  const [slug] = pos;
  const project = loadProject(slug);
  // Promo projects: one rough cut per cut, scenes in order, placeholders for what isn't captured yet.
  if (project.type === 'promo') return void promoTimeline(slug, project, { preview: !opts['no-preview'] });
  const st = scenesStatus(project);
  if (!st.isApproved) throw new Error('Scene script is not approved');
  const ed = project.edit || {};
  const W = ed.width || 1920; const H = ed.height || 1080; const FPS = ed.fps || 24;
  const fr = (sec) => Math.round(sec * FPS);           // seconds → frames
  const T = (frames) => `${frames}/${FPS}s`;            // frames → FCPXML rational time

  // ---- media ----
  const pick = (v, dir) => (v === 'none' || v === false ? null : v ? path.resolve(ROOT, v) : newest(path.join(paths.globals, dir)));
  const introFile = pick(ed.intro, 'intros');
  const outroFile = pick(ed.outro, 'outros');
  const songFile = requireApproved({ project: slug, kind: 'music', item: 'song' });
  // --draft: scenes without an approved video use their newest take from the share (copied to edit/draft/),
  // so a rough cut can be watched end to end. Those clips are named "<id> DRAFT" and listed in timeline.md.
  const generated = opts.draft ? listGenerated(slug).filter((g) => g.kind === 'video') : [];
  const drafts = [];
  // `reuse: <id>` scenes take that scene's clip (and keyframe still) and place it at their own start.
  const src = (s) => s.reuse || s.id;
  const scenes = st.scenes.map((s) => {
    if (approvedFiles({ project: slug, kind: 'video', item: src(s) }).length || !opts.draft) {
      return { ...s, file: requireApproved({ project: slug, kind: 'video', item: src(s) }) };
    }
    const take = generated.find((g) => g.item === src(s)); // newest first
    if (!take) throw new Error(`Scene ${src(s)}: nothing approved and no generated video on the share`);
    const dir = path.join(projectDir(slug), 'edit', 'draft');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, take.name);
    if (!fs.existsSync(file)) fs.copyFileSync(path.join(paths.comfyOutput, take.rel), file);
    drafts.push(s.id);
    return { ...s, file, draft: true };
  });
  if (drafts.length) console.log(`draft: ${drafts.length} unapproved scene(s) use their newest take: ${drafts.join(' ')}`);

  const assets = []; const formats = new Map();
  const formatFor = (w, h) => {
    const key = `${w}x${h}`;
    if (!formats.has(key)) formats.set(key, { id: `r${formats.size + 2}`, w, h });
    return formats.get(key).id;
  };
  const addAsset = (file, { video = true, audio = true } = {}) => {
    const info = mediaInfo(file, { video });
    const a = { id: `a${assets.length + 1}`, file, name: path.basename(file), frames: Math.floor(info.duration * FPS + 1e-6), video, audio, ...info };
    if (video) a.format = formatFor(info.width, info.height);
    assets.push(a);
    return a;
  };

  // Keyframe stills fill the few frames between two clips that don't touch (LTX rounds clip lengths down).
  const stills = new Map();
  const addStill = (file) => {
    if (stills.has(file)) return stills.get(file);
    const { width, height } = pngSize(file);
    const a = { id: `a${assets.length + 1}`, file, name: path.basename(file), frames: 0, video: true, audio: false, still: true, width, height, format: formatFor(width, height) };
    assets.push(a); stills.set(file, a);
    return a;
  };

  // ---- cuts on the song timeline ----
  const songInfo = mediaInfo(songFile, { video: false });
  const song = addAsset(songFile, { video: false });
  // Kinetic lyrics overlay (scripts/lyrics_overlay.py render): song-length ProRes 4444 with alpha, laid on lane 1.
  const lyricsFile = ed.lyrics === 'none' ? null : path.resolve(projectDir(slug), ed.lyrics || `edit/${slug}-lyrics.mov`);
  const lyrics = lyricsFile && fs.existsSync(lyricsFile) ? addAsset(lyricsFile, { audio: false }) : null;
  // Every clip sits at its own song time (clip frame 0 = song time s.start), so picture and song never drift.
  // Overlapping scenes: cut on the lyric line (s.start + 0.25 s handle), clamped to what both clips cover.
  // Clips that don't touch (LTX rounds frame counts down to 8n+1): the next scene's approved keyframe – the
  // image its clip starts from – holds the gap as a still.
  const items = scenes.map((s) => {
    const a = addAsset(s.file, { audio: false }); // scene clips carry a copy of the song – use the master song instead
    const cs = fr(s.start);
    return { s, a, cs, ce: cs + a.frames, fill: 0 };
  });
  items.forEach((it, i) => {
    if (i === 0) { it.cut = it.cs; return; }
    const prev = items[i - 1];
    if (it.cs <= prev.ce) it.cut = Math.min(Math.max(fr(it.s.start + 0.25), it.cs), prev.ce);
    else {
      it.cut = it.cs; it.fill = it.cs - prev.ce;
      it.still = addStill(requireApproved({ project: slug, kind: 'keyframe', item: it.s.reuse || it.s.id }));
    }
  });
  const songEnd = Math.min(fr(songInfo.duration), items[items.length - 1].ce, ed.end != null ? fr(ed.end) : Infinity);
  items.forEach((it, i) => {
    const next = items[i + 1];
    it.end = next ? (next.fill ? it.ce : next.cut) : songEnd;
    it.srcIn = it.cut - it.cs;                          // frames into the clip
    it.len = it.end - it.cut;
    if (it.len <= 0) throw new Error(`Scene ${it.s.id} has no usable frames`);
  });

  // ---- voice-over (lane -2), hung on the scene clip that contains its song time ----
  let vo = null;
  if (ed.voiceover !== 'none' && ed.voiceover !== false) {
    const cfg = typeof ed.voiceover === 'object' && ed.voiceover ? ed.voiceover : {};
    const voFile = cfg.file ? path.resolve(projectDir(slug), cfg.file) : approvedFiles({ project: slug, kind: 'music', item: 'cta' })[0];
    if (cfg.file && !fs.existsSync(voFile)) throw new Error(`edit.voiceover.file not found: ${voFile}`);
    if (voFile) {
      const voA = addAsset(voFile, { video: false });
      const at = cfg.at === 'end' ? songEnd - voA.frames : fr(cfg.at ?? scenes[scenes.length - 1].start);
      const host = [...items].reverse().find((it) => it.cut <= at) || items[0];
      vo = { a: voA, at, host };
    }
  }

  // ---- spine ----
  const intro = introFile ? addAsset(introFile) : null;
  const outro = outroFile ? addAsset(outroFile) : null;
  const spine = []; let offset = 0;
  const conform = '<adjust-conform type="fill"/>';
  if (intro) {
    spine.push(`        <asset-clip ref="${intro.id}" name="Intro" offset="${T(offset)}" start="0s" duration="${T(intro.frames)}" format="${intro.format}" tcFormat="NDF">${conform}</asset-clip>`);
    offset += intro.frames;
  }
  const songStartFrame = items[0].cut;
  items.forEach((it, i) => {
    const songClip = i === 0
      ? `\n          <asset-clip ref="${song.id}" name="Song" lane="-1" offset="${T(it.srcIn)}" start="${T(songStartFrame)}" duration="${T(songEnd - songStartFrame)}" audioRole="music"/>`
        + (lyrics ? `\n          <asset-clip ref="${lyrics.id}" name="Lyrics" lane="1" offset="${T(it.srcIn)}" start="${T(songStartFrame)}" duration="${T(Math.min(songEnd, lyrics.frames) - songStartFrame)}" format="${lyrics.format}" tcFormat="NDF"/>` : '')
      : '';
    const voClip = vo && vo.host === it
      ? `\n          <asset-clip ref="${vo.a.id}" name="Voice-over" lane="-2" offset="${T(it.srcIn + vo.at - it.cut)}" start="0s" duration="${T(vo.a.frames)}" audioRole="dialogue"/>`
      : '';
    if (it.fill) {
      spine.push(`        <video ref="${it.still.id}" name="${xmlEsc(`${it.s.id} hold`)}" offset="${T(offset)}" start="0s" duration="${T(it.fill)}">${conform}</video>`);
      it.holdIn = offset;
      offset += it.fill;
    }
    const marker = `<marker start="${T(it.srcIn)}" duration="${T(1)}" value="${xmlEsc(`${it.s.id} – ${it.s.line || ''}`)}"/>`;
    spine.push(`        <asset-clip ref="${it.a.id}" name="${xmlEsc(it.s.draft ? `${it.s.id} DRAFT` : it.s.id)}" offset="${T(offset)}" start="${T(it.srcIn)}" duration="${T(it.len)}" format="${it.a.format}" srcEnable="video" tcFormat="NDF">${conform}\n          ${marker}${songClip}${voClip}\n        </asset-clip>`);
    it.timelineIn = offset;
    offset += it.len;
  });
  if (outro) {
    spine.push(`        <asset-clip ref="${outro.id}" name="Outro" offset="${T(offset)}" start="0s" duration="${T(outro.frames)}" format="${outro.format}" tcFormat="NDF">${conform}</asset-clip>`);
    offset += outro.frames;
  }

  // ---- resources ----
  const fmtXml = [`    <format id="r1" name="FFVideoFormat${H}p${FPS}" frameDuration="1/${FPS}s" width="${W}" height="${H}"/>`,
    ...[...formats.values()].map((f) => `    <format id="${f.id}" name="FFVideoFormatRateUndefined" frameDuration="1/${FPS}s" width="${f.w}" height="${f.h}"/>`)];
  const assetXml = assets.map((a) => a.still ? `    <asset id="${a.id}" name="${xmlEsc(a.name)}" start="0s" duration="0s" hasVideo="1" format="${a.format}" hasAudio="0">
      <media-rep kind="original-media" src="${fileUrl(a.file)}"/>
    </asset>` : `    <asset id="${a.id}" name="${xmlEsc(a.name)}" start="0s" duration="${T(a.frames)}" hasVideo="${a.video ? 1 : 0}"${a.video ? ` format="${a.format}"` : ''}${a.audio ? ' hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"' : ' hasAudio="0"'}>
      <media-rep kind="original-media" src="${fileUrl(a.file)}"/>
    </asset>`);

  const title = project.title || slug;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
${fmtXml.join('\n')}
${assetXml.join('\n')}
  </resources>
  <library>
    <event name="${xmlEsc(slug)}">
      <project name="${xmlEsc(title)}">
        <sequence format="r1" duration="${T(offset)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
${spine.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;

  const outDir = path.join(projectDir(slug), 'edit');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${slug}.fcpxml`);
  fs.writeFileSync(out, xml);

  // Human-readable cut list
  const tc = (f) => { const s = f / FPS; return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`; };
  const md = [`# ${title} – timeline (${W}x${H} @ ${FPS} fps, ${tc(offset)})`, '',
    '| timeline | dur | clip | in-point | lyric |', '|---|---|---|---|---|',
    ...(intro ? [`| ${tc(0)} | ${tc(intro.frames)} | intro: ${intro.name} | 0 | – |`] : []),
    ...items.flatMap((it) => [...(it.fill ? [`| ${tc(it.holdIn)} | ${tc(it.fill)} | ${it.s.id} hold: ${it.still.name} (keyframe still, ${it.fill} fr) | – | |`] : []), `| ${tc(it.timelineIn)} | ${tc(it.len)} | ${it.s.id}${it.s.draft ? ' **DRAFT**' : ''}: ${it.a.name} | +${(it.srcIn / FPS).toFixed(2)}s | ${it.s.line || ''} |`]),
    ...(outro ? [`| ${tc(offset - outro.frames)} | ${tc(outro.frames)} | outro: ${outro.name} | 0 | – |`] : []),
    ...(drafts.length ? ['', `**Draft cut**: ${drafts.length} scene(s) not approved yet, newest take used: ${drafts.join(', ')}.`] : []),
    '', `Song: ${song.name} from ${(songStartFrame / FPS).toFixed(2)}s, under the scenes (connected clip, lane -1).`, ...(lyrics ? [`Lyrics overlay: ${lyrics.name} on lane 1 above the scenes.`] : []),
    ...(vo ? [`Voice-over: ${vo.a.name} (${(vo.a.frames / FPS).toFixed(2)} s) at timeline ${tc(vo.host.timelineIn + vo.at - vo.host.cut)} (song ${(vo.at / FPS).toFixed(2)} s), lane -2.`] : []), ''].join('\n');
  fs.writeFileSync(path.join(outDir, 'timeline.md'), md);

  console.log(`timeline ${tc(offset)} → ${path.relative(process.cwd(), out)}`);
  console.log(`  intro ${intro ? intro.name : '—'} | ${items.length} scenes | outro ${outro ? outro.name : '—'} | lyrics ${lyrics ? lyrics.name : '—'} | voice-over ${vo ? `${vo.a.name} @ song ${(vo.at / FPS).toFixed(2)}s` : '—'}`);
  console.log(`  formats: ${[...formats.keys()].join(', ')} → conformed (fill) to ${W}x${H}`);
});
