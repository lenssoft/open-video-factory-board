// Pitch shift and time stretch for cover references (music.reference_pitch / reference_stretch), dependency-free:
// a phase vocoder with identity phase locking (Laroche & Dolson) stretches time by pitch ratio × stretch, then a
// cubic resampler undoes the pitch part of the stretch. Formants move with the pitch, which is fine for a reference
// that ACE-Step re-sings anyway.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RATE = 48000;

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k; const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci; const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const wrap = (p) => p - 2 * Math.PI * Math.round(p / (2 * Math.PI));

// Shift mono samples x by `semitones` and make them `stretch` times longer (1 = same length).
export function pitchShift(x, semitones, { N = 2048, Ha = 256, stretch = 1 } = {}) {
  const Hs = Math.max(1, Math.round(Ha * 2 ** (semitones / 12) * stretch));
  const tRatio = Hs / Ha; // phase-vocoder time ratio
  const ratio = tRatio / stretch; // the pitch ratio the hops give (within ~2 cents of the request)
  const half = N / 2;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const frames = Math.max(1, Math.ceil((x.length) / Ha) + 1);
  const outLen = (frames - 1) * Hs + N;
  const y = new Float64Array(outLen); const wsum = new Float64Array(outLen);
  const re = new Float64Array(N); const im = new Float64Array(N);
  const mag = new Float64Array(half + 1); const ph = new Float64Array(half + 1);
  const prevPh = new Float64Array(half + 1); const synPh = new Float64Array(half + 1);
  const cutoff = ratio > 1 ? Math.floor((half / ratio) * 0.97) : half; // anti-alias before the resampler squeezes
  const peaks = [];

  for (let t = 0; t < frames; t++) {
    const pos = t * Ha - half; // centre frames on t*Ha
    for (let i = 0; i < N; i++) { const s = pos + i; re[i] = (s >= 0 && s < x.length ? x[s] : 0) * win[i]; im[i] = 0; }
    fft(re, im, false);
    peaks.length = 0;
    for (let k = 0; k <= half; k++) { mag[k] = Math.hypot(re[k], im[k]); ph[k] = Math.atan2(im[k], re[k]); }
    for (let k = 2; k <= half - 2; k++) {
      const m = mag[k];
      if (m > mag[k - 1] && m >= mag[k + 1] && m > mag[k - 2] && m >= mag[k + 2]) peaks.push(k);
    }
    if (t === 0) synPh.set(ph);
    else {
      if (!peaks.length) peaks.push(1);
      const adv = new Map();
      for (const k of peaks) {
        const omega = (2 * Math.PI * k * Ha) / N;
        const dev = wrap(ph[k] - prevPh[k] - omega);
        adv.set(k, synPh[k] + (omega + dev) * tRatio);
      }
      // Each bin follows the peak of its region (boundary = lowest bin between neighbouring peaks).
      let p = 0;
      for (let k = 0; k <= half; k++) {
        while (p + 1 < peaks.length) {
          const a = peaks[p]; const b = peaks[p + 1];
          let lo = a; for (let j = a; j <= b; j++) if (mag[j] < mag[lo]) lo = j;
          if (k > lo) p++; else break;
        }
        const pk = peaks[p];
        synPh[k] = adv.get(pk) + (k === pk ? 0 : ph[k] - ph[pk]);
      }
      for (const [k, v] of adv) synPh[k] = v;
    }
    prevPh.set(ph);
    for (let k = 0; k <= half; k++) {
      const m = k > cutoff ? 0 : mag[k];
      re[k] = m * Math.cos(synPh[k]); im[k] = m * Math.sin(synPh[k]);
      if (k > 0 && k < half) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }
    im[0] = 0; im[half] = 0;
    fft(re, im, true);
    const o = t * Hs;
    for (let i = 0; i < N; i++) { y[o + i] += re[i] * win[i]; wsum[o + i] += win[i] * win[i]; }
  }
  for (let i = 0; i < outLen; i++) if (wsum[i] > 1e-6) y[i] /= wsum[i];

  // Resample: output sample i reads the stretched signal at i*ratio (+ the half-frame offset of frame 0).
  const out = new Float64Array(Math.round(x.length * stretch));
  for (let i = 0; i < out.length; i++) {
    const s = half + i * ratio; const j = Math.floor(s); const f = s - j;
    const p0 = y[j - 1] ?? 0; const p1 = y[j] ?? 0; const p2 = y[j + 1] ?? 0; const p3 = y[j + 2] ?? 0;
    out[i] = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  }
  return { samples: out, ratio };
}

function readMono(file) {
  const tmp = `${file}.${process.pid}.mono.wav`;
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', file, tmp]);
  const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); const len = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const n = Math.floor(Math.min(len, buf.length - off - 8) / 2); const x = new Float64Array(n);
      for (let i = 0; i < n; i++) x[i] = buf.readInt16LE(off + 8 + i * 2) / 32768;
      return x;
    }
    off += 8 + len + (len % 2);
  }
  throw new Error(`No data chunk in converted ${file}`);
}

function writeStereo16(out, x) {
  const pcm = Buffer.alloc(x.length * 4);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767)));
    pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVE', 8);
  hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
  hdr.writeUInt32LE(RATE, 24); hdr.writeUInt32LE(RATE * 4, 28); hdr.writeUInt16LE(4, 32);
  hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(out, Buffer.concat([hdr, pcm]));
}

// Any afconvert-readable file → <outDir>/<name>_pitch+N[_xS].wav (48 kHz 16-bit stereo, peak -1 dBFS), cached.
export function pitchShiftWav(src, semitones = 0, outDir = path.dirname(src), stretch = 1) {
  const st = Number(semitones); const sx = Number(stretch);
  if (!Number.isFinite(st) || Math.abs(st) > 12) throw new Error(`music.reference_pitch must be -12…12 semitones (got ${semitones})`);
  if (!Number.isFinite(sx) || sx < 0.5 || sx > 2) throw new Error(`music.reference_stretch must be 0.5…2 (got ${stretch})`);
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${path.parse(src).name}_pitch${st >= 0 ? '+' : ''}${st}${sx !== 1 ? `_x${sx}` : ''}.wav`);
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(src).mtimeMs) return out;
  const { samples } = pitchShift(readMono(src), st, { stretch: sx });
  let peak = 0; for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 0.891 / peak : 1;
  for (let i = 0; i < samples.length; i++) samples[i] *= g;
  writeStereo16(out, samples);
  return out;
}
