#!/usr/bin/env python3
"""Dry up a take's vocal (less audible reverb/echo) and remix it with the same band, as new takes.

    .venv/bin/python scripts/vocal_dry.py <project> <take-base> [--presets gentle,medium,strong] [--voice-gain dB] [--band-gain dB]

<take-base> is a music take with vocals + instruments stems on the share or in projects/<p>/output/music, e.g.
my-song_music_song_r16_v3_s125756340306635. ACE vocals carry baked-in reverb; this applies a downward expander to the
vocal stem: wherever the voice falls more than `below` dB under its own level of the last 1.5 s (the decaying tails
between and after phrases), it is pushed further down (by `ratio`, at most `max` dB). Onsets open fast with 5 ms
lookahead. Presets (measured on one sample take, median/75th-pct tail to -30 dB: 450/1090 ms before):
  gentle  below 18, 1:2.5, max 12 → 260/790 ms, sung words untouched
  medium  below 14, 1:3,   max 18 → 240/660 ms, softer syllables ~1 dB down
  strong  below 11, 1:4,   max 24 → 240/570 ms, softer syllables ~3 dB down (can sound choppy)
Timing is unchanged, so lip-synced clips made against the source vocal still match.

Each preset becomes a variant of one new run (same seed as the source): <base'>_00001.flac (the mix),
<base'>_vocals_00001.flac and <base'>_instruments_00001.flac on the share, plus workflows/music/<base'>.postfx.json (the
record: source, settings; `queue` skips it, the Inspector shows it). Voice/band gains default to the source
workflow's mix levels (revoice/backing templates, nodes 210/211), else 0 / 0 dB.
"""
import argparse, json, os, re, subprocess, sys, tempfile, wave
from datetime import datetime, timezone
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAME = re.compile(r'^([a-z0-9-]+)_(music)_([a-z0-9-]+)_r(\d+)_v(\d+)_s(\d+)')
RATE = 44100
PRESETS = {
    'none': dict(max_red_db=0, below_db=18, ratio=1),   # cut fades only (e.g. after an AI de-reverb, see --vocal)
    'gentle': dict(max_red_db=12, below_db=18, ratio=2.5),
    'medium': dict(max_red_db=18, below_db=14, ratio=3),
    'strong': dict(max_red_db=24, below_db=11, ratio=4),
}


def env_setting(key, default):
    """A setting from the environment, else from the gitignored .env (like lib/config.js), else the default."""
    if os.environ.get(key, '').strip():
        return os.environ[key].strip()
    env_file = os.path.join(ROOT, '.env')
    if os.path.exists(env_file):
        for line in open(env_file, encoding='utf-8'):
            m = re.match(r'\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$', line)
            if m and m.group(1) == key and m.group(2):
                return re.sub(r'^([\'"])(.*)\1$', r'\2', m.group(2))
    return default


def config():
    share = env_setting('COMFY_SHARE', '/Volumes/ComfyUI')
    return os.path.join(share, 'output', env_setting('COMFY_OUTPUT_SUBDIR', 'vs'))


def find_stem(dirs, base, stem):
    for d in dirs:
        if os.path.isdir(d):
            hits = sorted(f for f in os.listdir(d) if f.startswith(f'{base}_{stem}_') and f.endswith('.flac'))
            if hits:
                return os.path.join(d, hits[-1])
    raise SystemExit(f'No {stem} stem for {base} in {", ".join(dirs)}')


def read(path):
    with tempfile.TemporaryDirectory() as t:
        wav = os.path.join(t, 'x.wav')
        subprocess.run(['afconvert', '-f', 'WAVE', '-d', f'LEI16@{RATE}', '-c', '2', path, wav], check=True)
        buf = open(wav, 'rb').read()
    # afconvert writes stereo as WAVE_FORMAT_EXTENSIBLE, which the wave module rejects: read the data chunk directly
    off = 12
    while off + 8 <= len(buf):
        cid, size = buf[off:off + 4], int.from_bytes(buf[off + 4:off + 8], 'little')
        if cid == b'data':
            data = buf[off + 8: off + 8 + size]
            return np.frombuffer(data[: len(data) // 4 * 4], '<i2').astype(np.float32).reshape(-1, 2) / 32768
        off += 8 + size + (size % 2)
    raise SystemExit(f'No data chunk in converted {path}')


def write_flac(x, out):
    pcm = (np.clip(x, -1, 1) * 32767).round().astype('<i2')
    with tempfile.TemporaryDirectory() as t:
        wav = os.path.join(t, 'x.wav')
        w = wave.open(wav, 'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(pcm.tobytes()); w.close()
        subprocess.run(['afconvert', '-f', 'flac', '-d', 'flac', wav, out + '.part'], check=True)
    os.replace(out + '.part', out)


def smooth_cuts(x, fade_ms=150, fast_ms=120, drop_db=25, audible_db=-40, silence_db=-65, min_silence_ms=100,
                fadein_ms=10, digital_db=-90):
    """Repair hard cuts the vocal split (Mel-Band RoFormer) leaves in the vocal stem.

    Cut: the voice is audible (> `audible_db`), falls more than `drop_db` within `fast_ms` (120 ms) and stays below `silence_db`
    for at least `min_silence_ms` (e.g. a phrase tail falling -35 → -58 dB in 50 ms with a
    click, then digital silence; heard as a glitch; a natural reverb tail falls only ~6–12 dB in 120 ms). The last `fade_ms`
    before the cut get a cosine fade-out. Restart: where the voice comes back out of digital silence (< `digital_db`),
    a `fadein_ms` fade-in avoids a click. Consonant gaps inside words are untouched (they don't stay silent).
    Returns (new signal, cut times in s)."""
    blk = RATE // 1000
    n = len(x) // blk
    lev = 20 * np.log10(np.sqrt((x[: n * blk].mean(axis=1).reshape(n, blk) ** 2).mean(axis=1)) + 1e-9)
    y = x.copy(); cuts = []
    i = fast_ms
    while i < n - min_silence_ms:
        if lev[i] < silence_db and lev[i - 1] >= silence_db and lev[i - fast_ms: i].max() > audible_db \
                and lev[i - fast_ms: i].max() - lev[i] > drop_db and lev[i: i + min_silence_ms].max() < silence_db:
            start = i - fast_ms + int(np.argmax(lev[i - fast_ms: i]))          # the last loud point before the plunge
            a = max(0, (start - fade_ms) * blk); b = i * blk
            y[a:b] *= (0.5 * (1 + np.cos(np.linspace(0, np.pi, b - a))))[:, None]
            cuts.append(round(start / 1000, 2))
            i += min_silence_ms
            continue
        i += 1
    # fade-ins out of digital silence
    dig = lev < digital_db
    for j in np.nonzero(dig[:-1] & ~dig[1:])[0]:
        if j >= 50 and dig[j - 50: j + 1].all():
            a = (j + 1) * blk; b = min(len(y), a + fadein_ms * blk)
            y[a:b] *= np.linspace(0, 1, b - a)[:, None]
    return y, cuts


def expander_gain(x, max_red_db, below_db=18.0, ratio=2.5, window_s=1.5, bridge_ms=0, close_ms=40, open_ms=3, smooth_ms=0):
    """Per-sample linear gain (shared by both channels).

    Gap bridging (added after the strong preset fluttered between syllables): a dip below the
    threshold that is shorter than `bridge_ms` and followed by the voice again (a consonant or breath inside a phrase)
    gets no reduction, so the gain only closes on real tails. It closes over ~`close_ms`, opens over ~`open_ms`, and
    the dB curve is then averaged over `smooth_ms`. Off by default: on the sample take both an 80 ms hold and 150 ms
    bridging let the tails ring longer (75th pct 570 → 830–950 ms), and the glitch was the vocal split's hard
    cut (fixed by smooth_cuts), not the expander. Defaults = the behaviour found to sound best."""
    blk = RATE // 1000                                   # 1 ms blocks
    n = len(x) // blk
    mono = np.abs(x[: n * blk]).max(axis=1).reshape(n, blk)
    level = 20 * np.log10(np.sqrt((mono ** 2).mean(axis=1)) + 1e-9)
    w = int(window_s * 1000)                            # running max over the last 1.5 s (the phrase's own level)
    pad = np.concatenate([np.full(w, -120.0), level])
    ref = np.lib.stride_tricks.sliding_window_view(pad, w + 1).max(axis=1)[:n]
    thr = ref - below_db
    red = np.clip((thr - level) * (ratio - 1), 0, max_red_db)   # dB of reduction wanted per block
    # bridge short closed runs that are followed by the voice again
    closed = red > 0.5
    edges = np.diff(np.concatenate([[0], closed.astype(np.int8), [0]]))
    for s0, e0 in zip(np.nonzero(edges == 1)[0], np.nonzero(edges == -1)[0]):
        if e0 - s0 < bridge_ms and s0 > 0 and e0 < n:
            red[s0:e0] = 0.0
    out = np.empty(n); g = 0.0
    a_close, a_open = np.exp(-1 / close_ms), np.exp(-1 / open_ms)
    for i in range(n):
        t = red[i]
        g = t + (g - t) * (a_close if t > g else a_open)
        out[i] = g
    if smooth_ms > 1:
        k = np.ones(smooth_ms) / smooth_ms
        out = np.convolve(np.concatenate([np.full(smooth_ms, out[0]), out, np.full(smooth_ms, out[-1])]), k, 'same')[smooth_ms:-smooth_ms]
    out = np.concatenate([out[5:], np.full(5, out[-1])])  # 5 ms lookahead so onsets aren't clipped
    gain_blk = 10 ** (-out / 20)
    gain = np.repeat(gain_blk, blk)
    return np.concatenate([gain, np.full(len(x) - len(gain), gain_blk[-1])]), out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('project'); ap.add_argument('base')
    ap.add_argument('--presets', default='gentle,medium,strong', help=f'comma list of {", ".join(PRESETS)}')
    ap.add_argument('--voice-gain', type=float); ap.add_argument('--band-gain', type=float)
    ap.add_argument('--vocal', help='use this vocal file instead of the take\'s vocal stem (e.g. an AI de-reverbed version of it; same length and timing)')
    ap.add_argument('--note', default='', help='free text stored in the .postfx.json record (e.g. the de-reverb model)')
    a = ap.parse_args()
    m = NAME.match(a.base)
    if not m or m.group(1) != a.project:
        raise SystemExit(f'{a.base} is not a music take of {a.project}')
    pdir = os.path.join(ROOT, 'projects', a.project)
    wfdir = os.path.join(pdir, 'workflows', 'music')
    outroot = config()
    sharedir = os.path.join(outroot, a.project, 'music')
    dirs = [sharedir, os.path.join(pdir, 'output', 'music'), os.path.join(pdir, 'output', 'music', '_superseded')]

    vg, bg = a.voice_gain, a.band_gain
    src_wf = os.path.join(wfdir, a.base + '.json')
    if os.path.exists(src_wf) and (vg is None or bg is None):
        nodes = {n['id']: n for n in json.load(open(src_wf))['nodes']}
        if vg is None and 210 in nodes: vg = float(nodes[210]['widgets_values'][0])
        if bg is None and 211 in nodes: bg = float(nodes[211]['widgets_values'][0])
    vg = 0.0 if vg is None else vg; bg = 0.0 if bg is None else bg

    voc = read(a.vocal if a.vocal else find_stem(dirs, a.base, 'vocals')); band = read(find_stem(dirs, a.base, 'instruments'))
    n = min(len(voc), len(band)); voc, band = voc[:n], band[:n]
    voc, cuts = smooth_cuts(voc)
    if cuts: print(f'smoothed {len(cuts)} hard cut(s) to silence in the vocal at {cuts} s')
    run = 1 + max([int(NAME.match(f).group(4)) for f in os.listdir(wfdir) if NAME.match(f)] or [0])
    seed = m.group(6)
    os.makedirs(sharedir, exist_ok=True)
    for v, preset in enumerate([s.strip() for s in a.presets.split(',')], start=1):
        if preset not in PRESETS: raise SystemExit(f'Unknown preset {preset} ({", ".join(PRESETS)})')
        kw = PRESETS[preset]
        g, red = expander_gain(voc, **kw)
        dry = voc * g[:, None]
        mix = dry * 10 ** (vg / 20) + band * 10 ** (bg / 20)
        peak = float(np.abs(mix).max())
        if peak > 0.99:
            mix *= 0.99 / peak
        base = f'{a.project}_music_{m.group(3)}_r{run:02d}_v{v}_s{seed}'
        write_flac(mix, os.path.join(sharedir, f'{base}_00001.flac'))
        write_flac(dry, os.path.join(sharedir, f'{base}_vocals_00001.flac'))
        write_flac(band, os.path.join(sharedir, f'{base}_instruments_00001.flac'))
        rec = {'builtAt': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'project': a.project, 'kind': 'music',
               'item': m.group(3), 'run': run, 'variant': v, 'source': a.base, 'process': 'vocal downward expander (scripts/vocal_dry.py)',
               'preset': preset, **kw, 'window_s': 1.5, 'close_ms': 40, 'open_ms': 3,
               'cut_fades_at_s': cuts, 'voice_gain': vg, 'band_gain': bg,
               **({'vocal_source': os.path.basename(a.vocal)} if a.vocal else {}), **({'note': a.note} if a.note else {}),
               'mean_reduction_db': round(float(red.mean()), 1), 'peak_normalised': peak > 0.99}
        json.dump(rec, open(os.path.join(wfdir, base + '.postfx.json'), 'w'), indent=2)
        print(f'{base}: {preset}, mean reduction {red.mean():.1f} dB, mix peak {20*np.log10(peak+1e-9):.1f} dBFS')


if __name__ == '__main__':
    main()
