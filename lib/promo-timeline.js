// Rough cuts of a promo project (type: promo), one per cut in project.yaml → cuts, built from what has been captured
// so far; scripts/timeline.js calls this for promo projects.
//
// Media, matched to scenes by file name (`<scene id>-anything.<ext>` or `<scene id>.<ext>`):
//   input/footage/  camera takes (footage scenes, and the inset of pip scenes = screen picture with live sound)
//   input/screen/   screen recordings (screen scenes)
//   input/voice/    voice-over recordings (audio: vo)
// A scene plays one after another for its camera take's length (the spoken line sets the pace), else for its planned
// duration. Anything missing is a placeholder still (crossed circle, scene id, title, what's missing and the line),
// made by scripts/promo_placeholder.py into edit/placeholders/, so the cut shows the progress.
//
// Output per cut: edit/<p>-<cut>.fcpxml (Resolve: File → Import → Timeline…) and edit/<p>-<cut>-preview.mp4 (a quick
// H.264 render with scene labels, to watch the progress without Resolve), plus edit/timeline.md (status table).
//
// A cut that was edited outside the scene script has `render: edit/<file>.mp4` (relative to the project) in
// project.yaml → cuts.<cut>: that finished file then is the cut (the preview is a copy, the FCPXML one clip).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ROOT, projectDir } from './config.js';
import { scenesStatus } from './scenes.js';
import { shootItems, findMedia } from './shoot.js';
import { approvedFiles } from './assets.js';

const PY = path.join(ROOT, '.venv', 'bin', 'python');
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fileUrl = (p) => 'file://' + path.resolve(p).split('/').map(encodeURIComponent).join('/');

function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' }));
  const v = j.streams.find((s) => s.codec_type === 'video');
  const rot = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation != null)?.rotation ?? v?.tags?.rotate ?? 0)) % 180 === 90;
  // iPhone MOVs also carry an APAC (spatial) track that ffmpeg can't decode: prefer AAC, else any other audio
  // (WAV voice-overs, FLAC music).
  const auds = j.streams.filter((s) => s.codec_type === 'audio' && s.codec_name !== 'apac');
  const audio = auds.find((s) => s.codec_name === 'aac') || auds[0] || null;
  return {
    duration: Number(j.format.duration),
    width: rot ? v?.height : v?.width, height: rot ? v?.width : v?.height,
    audioIndex: audio ? audio.index : null,
    hlg: v?.color_transfer === 'arib-std-b67',
  };
}


export function promoTimeline(slug, project, { preview = true } = {}) {
  const st = scenesStatus(project);
  const dir = projectDir(slug);
  const fmt = project.format?.video || {};
  const W = fmt.width || 1080; const H = fmt.height || 1920; const FPS = fmt.fps || 30;
  const fr = (sec) => Math.round(sec * FPS);
  const T = (frames) => `${frames}/${FPS}s`;
  const tc = (f) => { const s = f / FPS; return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`; };
  const outDir = path.join(dir, 'edit');
  const phDir = path.join(outDir, 'placeholders');
  fs.mkdirSync(phDir, { recursive: true });
  if (!st.isApproved) console.log('note: the scene script is not approved (or edited since); building anyway');

  const needs = new Map();
  for (const it of shootItems(project)) needs.set(`${it.scene}:${it.what}`, true);

  const placeholder = (s, missing, w = W, h = H) => {
    const out = path.join(phDir, `${s.id}-${missing.replace(/[^a-z]+/gi, '-').toLowerCase()}-${w}x${h}.png`);
    execFileSync(PY, [path.join(ROOT, 'scripts/promo_placeholder.py'), 'card', out, String(w), String(h), s.id, s.title || '', missing, w === W ? (s.say || s.onscreen || '') : '']);
    return out;
  };

  // On-screen text (scene `onscreen`) as a transparent full-frame overlay.
  const captionFor = (s) => {
    if (!s.onscreen) return null;
    const out = path.join(phDir, `${s.id}-caption-${W}x${H}.png`);
    execFileSync(PY, [path.join(ROOT, 'scripts/promo_placeholder.py'), 'caption', out, String(W), String(H), s.onscreen]);
    return out;
  };

  // ---- what each scene has ----
  const scenes = st.scenes.filter((s) => s.picture).map((s) => {
    const cam = needs.has(`${s.id}:camera`) ? findMedia(path.join(dir, 'input/footage'), s.id) : null;
    const screen = needs.has(`${s.id}:screen`) ? findMedia(path.join(dir, 'input/screen'), s.id) : null;
    const voice = needs.has(`${s.id}:voice`) ? findMedia(path.join(dir, 'input/voice'), s.id) : null;
    const titleCard = (id) => {
      const d = path.join(dir, 'input/title');
      const f = fs.existsSync(d) && fs.readdirSync(d).filter((n) => n.startsWith(`${id}-`) && /\.png$/i.test(n)).sort()[0];
      return f ? path.join(d, f) : null;
    };
    const camInfo = cam && probe(cam);
    const len = fr(camInfo ? camInfo.duration : (voice ? probe(voice).duration : s.duration || 3));
    const pip = s.picture === 'screen' && needs.has(`${s.id}:camera`);
    const status = [];
    let main; let inset = null;
    if (s.picture === 'footage') {
      main = cam ? { file: cam, info: camInfo, audio: true } : { still: placeholder(s, 'camera take missing') };
      status.push(cam ? '✓ camera' : '✗ camera');
    } else if (s.picture === 'screen') {
      main = screen ? { file: screen, info: probe(screen), audio: false } : { still: placeholder(s, 'screen recording missing') };
      status.push(screen ? '✓ screen' : '✗ screen');
      if (pip) {
        inset = cam ? { file: cam, info: camInfo, audio: true } : { still: placeholder(s, 'camera take missing', 540, 960) };
        status.push(cam ? '✓ camera' : '✗ camera');
      }
    } else if (s.picture === 'title' && titleCard(s.id)) {
      // A designed card (input/title/<id>-….png, e.g. rendered from design/<id>-….html) replaces the placeholder.
      main = { still: titleCard(s.id), ready: true };
      status.push('✓ title');
    } else {
      main = { still: placeholder(s, s.picture === 'title' ? 'title card to design' : `${s.picture} clip missing`) };
      status.push(`✗ ${s.picture}`);
    }
    if (needs.has(`${s.id}:voice`)) status.push(voice ? '✓ voice' : '✗ voice');
    const done = status.every((x) => x.startsWith('✓'));
    return { s, len, main, inset, caption: main.ready ? null : captionFor(s), voice: voice ? { file: voice, info: probe(voice) } : null, status, done };
  });

  // ---- FCPXML per cut ----
  const cuts = st.cuts.length ? st.cuts : [{ id: 'all', label: 'All scenes', target: null }];
  const md = [`# ${project.title || slug} – rough cuts (${W}x${H} @ ${FPS} fps)`, '',
    `Captured: ${scenes.filter((x) => x.done).length} of ${scenes.length} scenes complete.`, ''];
  const outputs = [];
  for (const cut of cuts) {
    const render = finishedRender(dir, cut, project.cuts?.[cut.id]?.render, FPS);
    const list = render ? [render] : scenes.filter((x) => cut.id === 'all' || x.s.cuts.includes(cut.id));
    if (!list.length) continue;
    const assets = []; const formats = new Map();
    const formatFor = (w, h) => {
      const k = `${w}x${h}`;
      if (!formats.has(k)) formats.set(k, { id: `r${formats.size + 2}`, w, h });
      return formats.get(k).id;
    };
    const assetFor = (m) => {
      const file = m.file || m.still;
      let a = assets.find((x) => x.file === file);
      if (a) return a;
      if (m.still) {
        const b = fs.readFileSync(file);
        const w = b.readUInt32BE(16); const h = b.readUInt32BE(20);
        a = { id: `a${assets.length + 1}`, file, still: true, format: formatFor(w, h) };
      } else {
        const i = m.info;
        a = { id: `a${assets.length + 1}`, file, frames: Math.floor(i.duration * FPS + 0.01), // ffprobe rounds 730/30 s to 24.333333: don't lose that frame
          video: !!i.width, audio: i.audioIndex != null, format: i.width ? formatFor(i.width, i.height) : null };
      }
      assets.push(a);
      return a;
    };
    const conform = '<adjust-conform type="fill"/>';
    // Inset: bottom right, 32 % of the frame; FCPXML positions are in % of the frame height, y up.
    const S = 0.32; const ix = ((W / 2 - (W * S) / 2 - 36) / H) * 100; const iy = (-(H / 2 - (H * S) / 2 - 150) / H) * 100;
    const insetXf = `<adjust-transform position="${ix.toFixed(2)} ${iy.toFixed(2)}" scale="${S} ${S}"/>`;
    const spine = []; let offset = 0;
    const rows = [];
    const total = list.reduce((n, x) => n + x.len, 0);
    const music = render ? { tracks: [] } : cutMusic(slug, project.cuts?.[cut.id]?.music, total / FPS);
    if (music.note) md.push(`> ${cut.label}: ${music.note}`, '');
    for (const x of list) {
      const { s, len } = x;
      const name = xmlEsc(`${s.id} ${s.title || ''}`.trim());
      const marker = `<marker start="0s" duration="${T(1)}" value="${xmlEsc(`${s.id} – ${x.status.join(' ')}`)}"/>`;
      const connected = [];
      if (x.inset) {
        const a = assetFor(x.inset);
        connected.push(a.still
          ? `<video ref="${a.id}" name="${xmlEsc(`${s.id} camera (missing)`)}" lane="1" offset="0s" start="0s" duration="${T(len)}">${conform}${insetXf}</video>`
          : `<asset-clip ref="${a.id}" name="${xmlEsc(`${s.id} camera`)}" lane="1" offset="0s" start="0s" duration="${T(Math.min(len, a.frames))}" format="${a.format}" tcFormat="NDF">${conform}${insetXf}</asset-clip>`);
      }
      if (x.caption) {
        const a = assetFor({ still: x.caption });
        connected.push(`<video ref="${a.id}" name="${xmlEsc(`${s.id} on-screen text`)}" lane="2" offset="0s" start="0s" duration="${T(len)}"/>`);
      }
      // The music hangs on the first scene and runs under the whole cut (lanes -2 and -3).
      if (x === list[0]) {
        for (const [i, t] of music.tracks.entries()) {
          const wav = resolveAudio(t.file);
          const ma = assetFor({ file: wav, info: probe(wav) });
          connected.push(`<asset-clip ref="${ma.id}" name="${xmlEsc(`music ${t.item}`)}" lane="${-2 - i}" offset="${T(fr(t.at))}" start="${T(fr(t.from))}" duration="${T(fr(t.len))}" audioRole="music"><adjust-volume amount="${t.db}dB"/></asset-clip>`);
        }
      }
      if (x.voice) {
        const a = assetFor(x.voice);
        connected.push(`<asset-clip ref="${a.id}" name="${xmlEsc(`${s.id} voice`)}" lane="-1" offset="0s" start="0s" duration="${T(Math.min(len, a.frames))}" audioRole="dialogue"/>`);
      }
      const a = assetFor(x.main);
      const inner = `${conform}${connected.length ? '\n            ' + connected.join('\n            ') : ''}\n            ${marker}`;
      if (a.still) spine.push(`          <video ref="${a.id}" name="${name}${x.main.ready ? '' : ' (missing)'}" offset="${T(offset)}" start="0s" duration="${T(len)}">${inner}\n          </video>`);
      else {
        const dur = Math.min(len, a.frames);
        spine.push(`          <asset-clip ref="${a.id}" name="${name}" offset="${T(offset)}" start="0s" duration="${T(dur)}" format="${a.format}"${x.main.audio ? '' : ' srcEnable="video"'} tcFormat="NDF">${inner}\n          </asset-clip>`);
        if (dur < len) spine.push(`          <gap name="${xmlEsc(`${s.id} short`)}" offset="${T(offset + dur)}" start="0s" duration="${T(len - dur)}"/>`);
      }
      rows.push(`| ${tc(offset)} | ${(len / FPS).toFixed(1)} s (plan ${s.duration} s) | ${s.id} ${s.title || ''} | ${s.picture}${x.inset ? ' + pip' : ''} / ${s.audio} | ${x.status.join(' ')} |`);
      offset += len;
    }
    const fmtXml = [`    <format id="r1" name="FFVideoFormatRateUndefined" frameDuration="1/${FPS}s" width="${W}" height="${H}"/>`,
      ...[...formats.values()].map((f) => `    <format id="${f.id}" name="FFVideoFormatRateUndefined" frameDuration="1/${FPS}s" width="${f.w}" height="${f.h}"/>`)];
    const assetXml = assets.map((a) => a.still
      ? `    <asset id="${a.id}" name="${xmlEsc(path.basename(a.file))}" start="0s" duration="0s" hasVideo="1" format="${a.format}" hasAudio="0">\n      <media-rep kind="original-media" src="${fileUrl(a.file)}"/>\n    </asset>`
      : `    <asset id="${a.id}" name="${xmlEsc(path.basename(a.file))}" start="0s" duration="${T(a.frames)}" hasVideo="${a.video ? 1 : 0}"${a.format ? ` format="${a.format}"` : ''}${a.audio ? ' hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"' : ' hasAudio="0"'}>\n      <media-rep kind="original-media" src="${fileUrl(a.file)}"/>\n    </asset>`);
    const name = `${project.title || slug} – ${cut.label}`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
${fmtXml.join('\n')}
${assetXml.join('\n')}
  </resources>
  <library>
    <event name="${xmlEsc(slug)}">
      <project name="${xmlEsc(name)}">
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
    const xmlOut = path.join(outDir, `${slug}-${cut.id}.fcpxml`);
    fs.writeFileSync(xmlOut, xml);
    const target = cut.target ? ` / target ${cut.target} s` : '';
    md.push(`## ${cut.label} (\`${cut.id}\`): ${(offset / FPS).toFixed(1)} s${target}`, '',
      '| at | length | scene | picture / audio | status |', '|---|---|---|---|---|', ...rows, '');
    let mp4 = null;
    if (preview && render) fs.copyFileSync(render.main.file, mp4 = path.join(outDir, `${slug}-${cut.id}-preview.mp4`));
    else if (preview) mp4 = renderPreview(slug, cut, list, { W, H, FPS, outDir, phDir, music });
    outputs.push({ cut: cut.id, seconds: offset / FPS, target: cut.target, xml: xmlOut, mp4, render: render && path.basename(render.main.file) });
  }
  md.push('Missing pieces are crossed-circle placeholders. Media is matched by file name: `input/footage/<scene>-…` (camera), `input/screen/<scene>-…` (screen), `input/voice/<scene>-…` (voice-over).', '');
  fs.writeFileSync(path.join(outDir, 'timeline.md'), md.join('\n'));
  const complete = scenes.filter((x) => x.done).length;
  console.log(`${complete}/${scenes.length} scenes complete`);
  for (const o of outputs) console.log(`  ${o.cut}: ${o.seconds.toFixed(1)} s${o.target ? ` (target ${o.target} s)` : ''} → ${path.relative(ROOT, o.xml)}${o.mp4 ? ` + ${path.basename(o.mp4)}` : ''}${o.render ? ` (finished render ${o.render})` : ''}`);
  return outputs;
}

// A cut's finished render (cuts.<cut>.render) as the one entry of its timeline, or null when it has none.
function finishedRender(dir, cut, rel, fps) {
  if (!rel) return null;
  const file = path.resolve(dir, rel);
  if (!fs.existsSync(file)) throw new Error(`cuts.${cut.id}.render: ${rel} doesn't exist in the project folder (remove the line to assemble the cut from its scenes)`);
  const info = probe(file);
  return {
    s: { id: cut.id, title: `finished render (${path.basename(file)})`, picture: 'render', audio: 'mixed', duration: cut.target ?? Number(info.duration.toFixed(1)) },
    len: Math.round(info.duration * fps), main: { file, info, audio: true }, inset: null, caption: null, voice: null, status: ['✓ render'], done: true,
  };
}

// Resolve (free) doesn't reliably import FLAC through FCPXML: hand it a 48 kHz 24-bit WAV copy in edit/audio/.
function resolveAudio(file) {
  if (!/\.flac$/i.test(file)) return file;
  const dir = path.join(path.dirname(file), '..', '..', 'edit', 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, path.basename(file).replace(/\.flac$/i, '.wav'));
  if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(file).mtimeMs) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map_metadata', '-1', '-ar', '48000', '-c:a', 'pcm_s24le', out]);
  }
  return out;
}

// The music of a cut (project.yaml → cuts.<cut>.music), from approved music items:
//   music: { open: hit, open_from: 0, open_seconds: 2, close_seconds: 4, close_from: 76, close_db: -6, bed: bed, open_db: -3, bed_db: -16, xfade: 0.4 }
// `open` plays from 0 for open_seconds and crossfades (xfade s) into `bed`, which runs to the end of the cut.
// When open and bed are the same item (one track that opens loud), the bed continues where the opener is, so the
// crossfade is only a drop in level. Either may be left out. Returns the tracks (file, timeline at/from/len in seconds, gain) and a note if unchosen.
function cutMusic(slug, cfg, seconds) {
  if (!cfg) return { tracks: [] };
  const pick = (item) => item && approvedFiles({ project: slug, kind: 'music', item })[0];
  const open = pick(cfg.open); const bed = pick(cfg.bed);
  const missing = [cfg.open && !open && cfg.open, cfg.bed && !bed && cfg.bed].filter(Boolean);
  const xf = cfg.xfade ?? 0.4; const os = cfg.open_seconds ?? 2;
  const tracks = [];
  if (open) tracks.push({ item: cfg.open, file: open, at: 0, from: cfg.open_from ?? 0, len: bed ? os + xf / 2 : seconds, db: cfg.open_db ?? -3, fadeOut: bed ? xf : 1 });
  if (bed) {
    const at = open ? os - xf / 2 : 0; const from = cfg.bed === cfg.open ? (cfg.open_from ?? 0) + at : 0;
    // close_seconds: the bed's own track comes back up (close_db) for the last seconds, e.g. over the end card.
    const cs = cfg.close_seconds;
    const closeAt = cs ? seconds - cs - xf / 2 : seconds;
    tracks.push({ item: cfg.bed, file: bed, at, from, len: (cs ? closeAt + xf : seconds) - at, db: cfg.bed_db ?? -16, fadeIn: open ? xf : 0, fadeOut: cs ? xf : 1.2 });
    // close_from: where the track's own ending starts (s), for a cut shorter than the track: the bed crossfades into
    // that ending so it lands on the last close_seconds of the cut.
    if (cs) tracks.push({ item: cfg.bed, file: bed, at: closeAt, from: cfg.close_from != null ? cfg.close_from - xf / 2 : from + closeAt - at, len: seconds - closeAt, db: cfg.close_db ?? cfg.open_db ?? -4, fadeIn: xf, fadeOut: 1.2 });
  }
  return { tracks, note: missing.length ? `music not chosen yet: approve a take of ${missing.join(' and ')} (Music tab)` : null };
}

// iPhone footage is HLG HDR (BT.2020, 10-bit). HLG is made to look right as-is on an SDR screen, but ffmpeg copies
// its HDR tags into the encode, and players then show those segments with HDR brightness (washed out, too white).
// So convert only the YUV matrix to BT.709 and tag every segment as plain Rec.709 SDR.
const toSdr = (m) => (m && !m.still && m.info?.hlg ? 'scale=in_color_matrix=bt2020:in_range=tv:out_color_matrix=bt709:out_range=tv,' : '');

// A quick H.264 render of one cut: every scene as its own segment (scaled to fill, pip inset, scene label), then
// joined without re-encoding.
function renderPreview(slug, cut, list, { W, H, FPS, outDir, phDir, music }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'));
  const segs = [];
  list.forEach((x, i) => {
    const sec = (x.len / FPS).toFixed(3);
    const label = path.join(phDir, `${x.s.id}-label.png`);
    if (!fs.existsSync(label)) execFileSync(PY, [path.join(ROOT, 'scripts/promo_placeholder.py'), 'label', label, x.s.id, x.s.title || '']);
    const args = ['-y', '-loglevel', 'error'];
    const input = (m) => { if (m.still) args.push('-loop', '1', '-t', sec, '-i', m.still); else args.push('-i', m.file); return args.filter((a) => a === '-i').length - 1; };
    const im = input(x.main);
    const ii = x.inset ? input(x.inset) : null;
    let ic = null;
    if (x.caption) { args.push('-loop', '1', '-i', x.caption); ic = args.filter((a) => a === '-i').length - 1; }
    args.push('-loop', '1', '-i', label); const il = args.filter((a) => a === '-i').length - 1;
    let ia = null; let aStream = null;
    const audioSrc = [x.main, x.inset].find((m) => m && !m.still && m.audio && m.info.audioIndex != null);
    if (audioSrc) { ia = audioSrc === x.main ? im : ii; aStream = audioSrc.info.audioIndex; } else if (x.voice) { args.push('-i', x.voice.file); ia = il + 1; aStream = 'a:0'; }
    if (ia == null) { args.push('-f', 'lavfi', '-t', sec, '-i', 'anullsrc=r=48000:cl=stereo'); ia = args.filter((a) => a === '-i').length - 1; aStream = 'a:0'; }
    const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`;
    const pad = `tpad=stop_mode=clone:stop_duration=${sec},trim=duration=${sec},setpts=PTS-STARTPTS`;
    let fc = `[${im}:v]${toSdr(x.main)}${fill},${pad}[m]`;
    let last = 'm';
    if (ii != null) {
      const iw = Math.round(W * 0.32 / 2) * 2; const ih = Math.round(H * 0.32 / 2) * 2;
      fc += `;[${ii}:v]${toSdr(x.inset)}scale=${iw}:${ih}:force_original_aspect_ratio=increase,crop=${iw}:${ih},setsar=1,fps=${FPS},${pad}[in];[m][in]overlay=W-w-36:H-h-150[mi]`;
      last = 'mi';
    }
    if (ic != null) { fc += `;[${last}][${ic}:v]overlay=0:0:shortest=1[mc]`; last = 'mc'; }
    fc += `;[${last}][${il}:v]overlay=24:24:shortest=1,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v]`;
    fc += `;[${ia}:${typeof aStream === 'number' ? aStream : aStream}]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=${sec}[a]`;
    const seg = path.join(tmp, `${String(i).padStart(3, '0')}.mp4`);
    args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-t', sec, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', seg);
    execFileSync('ffmpeg', args);
    segs.push(seg);
  });
  fs.writeFileSync(path.join(tmp, 'list.txt'), segs.map((s) => `file '${s}'`).join('\n'));
  const out = path.join(outDir, `${slug}-${cut.id}-preview.mp4`);
  if (!music?.tracks.length) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'), '-c', 'copy', '-movflags', '+faststart', out]);
  } else {
    // Music under the scenes' own sound: each track trimmed, faded, placed and mixed (no normalising, so levels hold).
    const args = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt')];
    let fc = ''; const labels = [];
    music.tracks.forEach((t, k) => {
      args.push('-i', t.file);
      const fades = [t.fadeIn ? `afade=t=in:d=${t.fadeIn}` : '', t.fadeOut ? `afade=t=out:st=${(t.len - t.fadeOut).toFixed(3)}:d=${t.fadeOut}` : ''].filter(Boolean).join(',');
      fc += `[${k + 1}:a]atrim=start=${t.from}:duration=${t.len.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo${fades ? ',' + fades : ''},volume=${t.db}dB,adelay=${Math.round(t.at * 1000)}:all=1[m${k}];`;
      labels.push(`[m${k}]`);
    });
    fc += `[0:a]${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:normalize=0[a]`;
    args.push('-filter_complex', fc, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out);
    execFileSync('ffmpeg', args);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}
