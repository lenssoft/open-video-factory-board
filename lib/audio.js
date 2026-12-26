// Minimal audio helpers built on macOS afinfo/afconvert (no ffmpeg on this machine).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function audioSeconds(file) {
  try {
    const out = execFileSync('afinfo', [file], { encoding: 'utf8' });
    const m = /estimated duration:\s*([\d.]+)/.exec(out);
    return m ? Math.round(Number(m[1]) * 10) / 10 : undefined;
  } catch { return undefined; }
}

// Cut [start, start+duration) out of any afconvert-readable file into a 16-bit 48 kHz stereo WAV,
// with a linear fade-out of `fade` seconds. `muteFrom` (seconds into the cut) silences everything after it, with a
// 60 ms fade, e.g. so LTX stops lip-syncing a held note. Result is cached in outDir (default: next to the source).
export function trimToWav(src, start, duration, fade = 1.5, outDir = path.dirname(src), { muteFrom } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const mute = muteFrom != null ? `_mute${muteFrom}s` : '';
  const out = path.join(outDir, `${path.parse(src).name}_${start}s-${+(start + duration).toFixed(3)}s${mute}.wav`); // toFixed: 2.4 + 159.3 = 161.70000000000002
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(src).mtimeMs) return out;

  const tmp = `${out}.full.wav`;
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '2', src, tmp]);
  const buf = fs.readFileSync(tmp);
  fs.unlinkSync(tmp);

  // Locate the "data" chunk.
  let off = 12; let dataOff = -1; let dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = Math.min(len, buf.length - dataOff); break; }
    off += 8 + len + (len % 2);
  }
  if (dataOff < 0) throw new Error(`No data chunk in converted ${src}`);

  const rate = 48000; const frameBytes = 4; // 2 ch * 16 bit
  const total = Math.floor(dataLen / frameBytes);
  const a = Math.min(Math.round(start * rate), total);
  const want = Math.round(duration * rate);
  const b = Math.min(a + want, total);
  // Shorter than requested → pad with silence (e.g. a 1.6 s voice clip under a 3 s intro shot).
  const pcm = Buffer.alloc(want * frameBytes);
  buf.copy(pcm, 0, dataOff + a * frameBytes, dataOff + b * frameBytes);
  const frames = b - a; const fadeFrames = Math.min(frames, Math.round(fade * rate));
  for (let i = 0; i < fadeFrames; i++) {
    const g = 1 - (i + 1) / fadeFrames; const f = frames - fadeFrames + i;
    for (let c = 0; c < 2; c++) {
      const p = f * frameBytes + c * 2;
      pcm.writeInt16LE(Math.round(pcm.readInt16LE(p) * g), p);
    }
  }

  if (muteFrom != null) {
    const m = Math.max(0, Math.round(muteFrom * rate)); const ramp = Math.round(0.06 * rate);
    for (let f = Math.max(0, m - ramp); f < want; f++) {
      const g = f >= m ? 0 : (m - f) / ramp;
      for (let c = 0; c < 2; c++) { const p = f * frameBytes + c * 2; pcm.writeInt16LE(Math.round(pcm.readInt16LE(p) * g), p); }
    }
  }

  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVE', 8);
  hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
  hdr.writeUInt32LE(rate, 24); hdr.writeUInt32LE(rate * frameBytes, 28); hdr.writeUInt16LE(frameBytes, 32);
  hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(out, Buffer.concat([hdr, pcm]));
  return out;
}

// ---- WAV / FLAC conversion for the audio.cpp server ----
export function toWav(src, out, { rate = 48000, channels = 2 } = {}) {
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${rate}`, '-c', String(channels), src, out]);
  return fs.readFileSync(out);
}

// Writes `wav` (a Buffer) as <base>.flac and returns its path.
export function toFlac(wav, base) {
  fs.writeFileSync(`${base}.wav`, wav);
  execFileSync('afconvert', ['-f', 'flac', '-d', 'flac', `${base}.wav`, `${base}.flac`]);
  return `${base}.flac`;
}

function wavParts(buf) {
  let fmt = null;
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = buf.subarray(off + 8, off + 8 + len);
    if (id === 'data' && fmt) return { fmt, data: buf.subarray(off + 8, Math.min(off + 8 + len, buf.length)) };
    off += 8 + len + (len % 2);
  }
  throw new Error('Not a readable WAV file');
}

// Joins WAVs of the same format, with `gap` seconds of silence between them.
export function joinWavs(wavs, gap = 0) {
  if (wavs.length === 1) return wavs[0];
  const parts = wavs.map(wavParts);
  const { fmt } = parts[0];
  if (parts.some((p) => !p.fmt.equals(fmt))) throw new Error('Cannot join WAV files of different formats');
  const silence = Buffer.alloc(Math.round(gap * fmt.readUInt32LE(4)) * fmt.readUInt16LE(12));
  const data = Buffer.concat(parts.flatMap((p, i) => (i ? [silence, p.data] : [p.data])));
  const head = Buffer.alloc(20);
  head.write('RIFF', 0); head.writeUInt32LE(20 + fmt.length + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(fmt.length, 16);
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0); dataHead.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, fmt, dataHead, data]);
}
