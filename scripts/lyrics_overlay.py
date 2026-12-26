#!/usr/bin/env python3
"""Kinetic lyrics overlay: every sung word falls into place on its beat, the active word in clay orange.

  python3 scripts/lyrics_overlay.py transcribe <project>   # Whisper word timings of the vocal stem → edit/lyrics-whisper.json
  python3 scripts/lyrics_overlay.py align <project>        # scene lines + timings → edit/lyrics.json (hand-editable)
  python3 scripts/lyrics_overlay.py onsets <project>       # instead of transcribe+align, for non-English singing: lines + syllable onsets of the vocal stem → edit/lyrics.json
  python3 scripts/lyrics_overlay.py render <project>       # edit/lyrics.json → edit/<project>-lyrics.mov (ProRes 4444, alpha)

Needs a venv with faster-whisper, av, pillow and pyyaml (see scripts/lyrics-requirements.txt).
The lyric text comes from project.yaml scenes[].line (split on " / "), which follows what is actually sung;
"(intro)" / "(instrumental)" markers are skipped. Sung phrases Whisper hears outside those lines (intro/outro
chants) are added when every word is in the song's vocabulary. Timing comes from Whisper; words it missed are
interpolated inside their scene. Fix any word by editing edit/lyrics.json and re-running render.
The overlay is the song's length and starts at song time 0; npm run timeline lays it on the lane above the scenes.
Per project (project.yaml → edit.captions): active: "#87677b" sets the active-word colour; box: true shows the
active word in white on a rounded box of that colour (readable on any background); callout: {text, from[, to]}
adds a static pure-white line (e.g. the ad's call to action) one row above the lyrics, from `from` (song seconds,
default edit.voiceover.at) to `to` (default: the end of the song).
"""
import difflib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

STYLE = {
    "width": 1920, "height": 1080, "fps": 24,
    "font": "/System/Library/Fonts/Avenir Next.ttc", "font_index": 8,  # Avenir Next Heavy
    "size": 70, "max_row_width": 1600, "bottom": 950,                   # lower third, title-safe
    "white": (255, 255, 255), "active": (217, 119, 87),                  # clay orange #D97757 (her streak)
    "stroke": (10, 14, 28), "stroke_width": 4, "active_scale": 1.12,
    "fall_px": 110, "fall_in": 0.30, "land_at": 0.06,                    # word lands 60 ms after it starts
    "lead_in": 0.25, "hold": 0.70, "exit": 0.30,
}


def project_paths(slug):
    pdir = os.path.join(ROOT, "projects", slug)
    edit = os.path.join(pdir, "edit")
    os.makedirs(edit, exist_ok=True)
    return pdir, edit


def load_project(slug):
    import yaml
    pdir, _ = project_paths(slug)
    with open(os.path.join(pdir, "project.yaml")) as f:
        return yaml.safe_load(f)


def vocal_stem(slug, project):
    pdir, _ = project_paths(slug)
    m = project.get("music") or {}
    if m.get("vocals"):
        return os.path.join(pdir, "input", m["vocals"])
    out = os.path.join(pdir, "output", "music")
    stems = [f for f in os.listdir(out) if "_vocals" in f] if os.path.isdir(out) else []
    if stems:
        return os.path.join(out, sorted(stems)[-1])
    takes = [f for f in os.listdir(out) if f.endswith((".flac", ".mp3", ".wav"))]
    if not takes:
        sys.exit("No approved song")
    return os.path.join(out, sorted(takes)[-1])


def song_seconds(slug):
    pdir, _ = project_paths(slug)
    out = os.path.join(pdir, "output", "music")
    take = sorted(f for f in os.listdir(out) if f.endswith((".flac", ".mp3", ".wav")) and "_vocals" not in f)[-1]
    info = subprocess.run(["afinfo", os.path.join(out, take)], capture_output=True, text=True).stdout
    m = re.search(r"estimated duration:\s*([\d.]+)", info)
    return float(m.group(1))


# ---------------------------------------------------------------- transcribe
def transcribe(slug):
    from faster_whisper import WhisperModel
    from faster_whisper.tokenizer import _LANGUAGE_CODES
    project = load_project(slug)
    # English gets the English-only model; any other music.language the multilingual one (fine for speech, weaker on singing).
    lang = str((project.get("music") or {}).get("language") or "en").lower()
    lang = lang if lang in _LANGUAGE_CODES else "en"
    name = "medium.en" if lang == "en" else "medium"
    audio = vocal_stem(slug, project)
    _, edit = project_paths(slug)
    print(f"transcribing {os.path.relpath(audio, ROOT)} ({name}, language {lang}, CPU – a few minutes)")
    model = WhisperModel(name, device="cpu", compute_type="int8")
    # No initial prompt (it gets echoed over instrumentals) and no conditioning on previous text.
    # Decoded here (afconvert): faster-whisper's own decoder breaks with av >= 19 ("metadata_errors").
    samples, _ = read_wav_mono(audio, 16000)
    segs, _ = model.transcribe(samples, language=lang, word_timestamps=True, beam_size=5,
                               condition_on_previous_text=False, vad_filter=False)
    words = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3), "p": round(w.probability, 3)}
             for s in segs for w in s.words]
    path = os.path.join(edit, "lyrics-whisper.json")
    with open(path, "w") as f:
        json.dump({"audio": os.path.relpath(audio, ROOT), "words": words}, f, indent=1)
    print(f"{len(words)} words → {os.path.relpath(path, ROOT)}")


# ---------------------------------------------------------------- align
def norm(tok):
    import unicodedata
    t = unicodedata.normalize("NFKD", tok.lower().replace("’", "'"))
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = {"404": "fouroh four"}.get(t, t)
    return re.sub(r"[^a-z0-9]", "", t)


def scene_lines(project):
    lines = []
    for s in project.get("scenes") or []:
        parts = [p.strip() for p in str(s.get("line") or "").split(" / ") if p.strip()]
        parts = [p for p in parts if not re.fullmatch(r"\((intro|instrumental|outro)[^)]*\)", p, re.I)]
        t0, dur = float(s["start"]), float(s["duration"])
        for i, p in enumerate(parts):  # each line gets its share of the scene window (a hint for interpolation)
            a = t0 + dur * i / len(parts)
            lines.append({"scene": s["id"], "text": p.strip("()") if p.startswith("(") else p,
                          "win": [round(a, 3), round(a + dur / len(parts), 3)]})
    return lines


# ---------------------------------------------------------------- onsets (language-independent)
VOWELS = set("aáâăeéiíîoóöőuúüűy")


def syllables(word):
    """Sung syllables of a word = its vowel groups (Hungarian/Romanian: one vowel = one syllable)."""
    w = word.lower()
    n = sum(1 for i, c in enumerate(w) if c in VOWELS and (i == 0 or w[i - 1] not in VOWELS or c == w[i - 1]))
    return max(1, n)


def read_wav_mono(path, sr=22050):
    import numpy as np, tempfile
    with tempfile.TemporaryDirectory() as t:
        wav = os.path.join(t, "x.wav")
        subprocess.run(["afconvert", "-f", "WAVE", "-d", f"LEI16@{sr}", "-c", "1", path, wav], check=True)
        buf = open(wav, "rb").read()
    off = 12
    while off + 8 <= len(buf):
        cid, size = buf[off:off + 4], int.from_bytes(buf[off + 4:off + 8], "little")
        if cid == b"data":
            return np.frombuffer(buf[off + 8:off + 8 + size], "<i2").astype(np.float32) / 32768, sr
        off += 8 + size + (size % 2)
    sys.exit(f"no audio data in {path}")


def onsets(slug):
    """Time the known lyric lines from the vocal stem itself: no speech recognition (Whisper is unreliable on
    Hungarian or Romanian singing). Each line starts on a phrase start of the voice (after >= 0.12 s of quiet), matched
    (or a dip of >= 10 dB, slightly penalised; it must lead into >= 0.3 s of singing) to the lines in order near their scene windows (+-4 s,
    >= 2.8 s apart); inside the line, its syllables (vowel groups) are placed on the strongest syllable onsets (spectral
    flux of the voice band, in order, at least 0.12 s apart); a word starts on its first syllable."""
    import numpy as np
    project = load_project(slug)
    _, edit = project_paths(slug)
    audio = vocal_stem(slug, project)
    x, sr = read_wav_mono(audio)
    hop, n = sr // 100, 2048                                            # 10 ms frames
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::hop] * np.hanning(n)
    S = np.abs(np.fft.rfft(frames, axis=1)); f = np.fft.rfftfreq(n, 1 / sr)
    band = (f > 250) & (f < 5000)
    L = np.log1p(200 * S[:, band])
    flux = np.concatenate([[0], np.maximum(np.diff(L, axis=0), 0).sum(1)])
    flux = np.convolve(flux, np.ones(3) / 3, "same")
    level = 20 * np.log10(np.sqrt((frames ** 2).mean(1)) + 1e-9)
    voiced = level > np.percentile(level, 90) - 30
    strength = flux * voiced
    T = lambda i: round(i * hop / sr, 3)
    I = lambda t: int(max(0, min(len(strength) - 1, round(t * sr / hop))))

    lines = scene_lines(project)
    # Line starts: phrase starts of the voice (it comes back after >= 0.12 s of quiet), matched to the lines in order.
    # The scene windows are only a loose prior (+-3 s): a re-sung vocal (e.g. ElevenLabs) can drift from the script.
    quiet = level < np.percentile(level, 90) - 30
    hard = {i for i in range(12, len(level)) if not quiet[i] and quiet[i - 12:i].all()}
    # legato singing often has no silence between lines, only a dip: >= 10 dB under the last 0.6 s, then a rise
    sm = np.convolve(level, np.ones(5) / 5, "same"); soft = set()
    for i in range(30, len(sm) - 5):
        lo_ = sm[i - 8:i].min()
        if sm[i] > sm[i - 1] and lo_ < sm[max(0, i - 60):i].max() - 10 and sm[i + 5] > lo_ + 8:
            soft.add(i)
    # keep only starts that lead into real singing (>= 0.3 s loud within the next 0.4 s), not breaths or noise blips
    sung = level > np.percentile(level, 90) - 22
    cands = sorted(i for i in hard | soft if sung[i:i + 40].sum() >= 30)
    if not cands:
        sys.exit("no phrase starts found in the vocal stem")
    cs = np.array(cands)
    penalty = np.array([0.0 if c in hard else 0.5 for c in cands])   # prefer starts after a real silence
    exp = [ln["win"][0] + 0.25 for ln in lines]
    K, C = len(lines), len(cs)
    # DP over (line, candidate): cost = distance to the expected start (s), lines >= 2.8 s apart, in order
    BIG = 1e9
    cost = np.full((K, C), BIG); back = np.full((K, C), -1, int)
    dist = lambda k, j: abs(cs[j] / 100 - exp[k]) + penalty[j]
    for j in range(C):
        if abs(cs[j] / 100 - exp[0]) <= 4: cost[0][j] = dist(0, j)
    for k in range(1, K):
        best = BIG; arg = -1; i = 0
        for j in range(C):
            while i < C and cs[i] <= cs[j] - 280:       # all candidates at least 2.8 s earlier become available
                if cost[k - 1][i] < best: best, arg = cost[k - 1][i], i
                i += 1
            if arg >= 0 and abs(cs[j] / 100 - exp[k]) <= 4:
                cost[k][j] = best + dist(k, j); back[k][j] = arg
    j = int(np.argmin(cost[K - 1]))
    if cost[K - 1][j] >= BIG:
        sys.exit("could not match the lyric lines to phrase starts (try transcribe+align, or edit lyrics.json)")
    starts = [0] * K
    for k in range(K - 1, -1, -1):
        starts[k] = int(cs[j]); j = back[k][j]
    end_of_song = len(strength) - 1
    for k, ln in enumerate(lines):
        words = ln["text"].split()
        syl = [syllables(w) for w in words]; N = sum(syl)
        a = starts[k]; b = (starts[k + 1] - 5) if k + 1 < len(starts) else min(end_of_song, I(ln["win"][1] + 2))
        # Where the line is actually sung: from its start to the last loud frame before the next line.
        loud = level > np.percentile(level, 90) - 25
        e_ = b
        while e_ > a + 50 and not loud[e_ - 1]:
            e_ -= 1
        span = max(e_ - a, 50)
        # Rhythm prior: syllables spread over the first ~85 % of the sung span (the last one usually holds), each
        # snapping to the strongest onset near its expected spot; DP keeps them in order and >= 0.12 s apart.
        seg = strength[a:b]
        top = seg[:span].max() if span > 0 and seg[:span].max() > 0 else 1.0
        cand = [0] + [i for i in range(12, min(len(seg) - 1, span)) if seg[i] > 0 and seg[i] >= seg[i - 1] and seg[i] >= seg[i + 1]]
        step = span * 0.85 / max(N - 1, 1) if N > 1 else span
        expect = [i * step for i in range(N)]
        gap = 12
        NEG = -1e18
        dp = np.full((N, len(cand)), NEG); prev = np.full((N, len(cand)), -1, int)
        dp[0][0] = 1.0
        for s_ in range(1, N):
            for j in range(1, len(cand)):
                fit = seg[cand[j]] / top - ((cand[j] - expect[s_]) / max(step, 1)) ** 2
                for i in range(j):
                    if dp[s_ - 1][i] > NEG and cand[j] - cand[i] >= gap and dp[s_ - 1][i] + fit > dp[s_][j]:
                        dp[s_][j] = dp[s_ - 1][i] + fit; prev[s_][j] = i
        times = []
        j = int(np.argmax(dp[N - 1])) if N > 1 else 0
        if N == 1:
            times = [0]
        elif dp[N - 1][j] > NEG:
            for s_ in range(N - 1, -1, -1):
                times.append(cand[j]); j = prev[s_][j]
            times = sorted(times)
        if not times:                                                    # too few onsets: spread evenly
            times = [int(round(e)) for e in expect]
        sy = [a + t for t in times]
        # word starts on its first syllable; it ends where the next word starts, the last where the voice fades
        out, si = [], 0
        for w, c in zip(words, syl):
            out.append({"t": w, "s": T(sy[si])}); si += c
        last = sy[-1]
        tail = last
        while tail < b and level[tail] > np.percentile(level, 90) - 28:
            tail += 1
        for i, w in enumerate(out):
            w["e"] = out[i + 1]["s"] if i + 1 < len(out) else T(max(tail, last + 30))
        ln["words"] = out
    path = os.path.join(edit, "lyrics.json")
    with open(path, "w") as f:
        json.dump({"note": "s/e = seconds on the song; timed by `onsets` from the vocal stem (syllable onsets); "
                           "edit and re-run render", "audio": os.path.relpath(audio, ROOT), "lines": lines},
                  f, ensure_ascii=False, indent=1)
    print(f"{len(lines)} lines, {sum(len(l['words']) for l in lines)} words timed from "
          f"{os.path.relpath(audio, ROOT)} → {os.path.relpath(path, ROOT)}")
    for ln in lines[:4] + lines[-2:]:
        print("  " + "  ".join(f"{w['t']}@{w['s']:.2f}" for w in ln["words"]))


def align(slug):
    project = load_project(slug)
    _, edit = project_paths(slug)
    with open(os.path.join(edit, "lyrics-whisper.json")) as f:
        wh = [w for w in json.load(f)["words"] if norm(w["w"])]
    lines = scene_lines(project)
    toks = []  # (line index, display token)
    for li, ln in enumerate(lines):
        ln["words"] = [{"t": t} for t in ln["text"].split()]
        toks += [(li, wi) for wi in range(len(ln["words"]))]
    A = [norm(lines[li]["words"][wi]["t"]) for li, wi in toks]
    B = [norm(w["w"]) for w in wh]
    used = set()
    sm = difflib.SequenceMatcher(None, A, B, autojunk=False)
    for op, a0, a1, b0, b1 in sm.get_opcodes():
        if op == "equal":
            for k in range(a1 - a0):
                li, wi = toks[a0 + k]
                w = wh[b0 + k]
                lines[li]["words"][wi].update(s=w["s"], e=w["e"])
                used.add(b0 + k)
        elif op == "replace":  # spread the heard span over the lyric words by length
            s, e = wh[b0]["s"], wh[b1 - 1]["e"]
            lens = [max(1, len(A[a])) for a in range(a0, a1)]
            tot, acc = sum(lens), 0
            for k, a in enumerate(range(a0, a1)):
                li, wi = toks[a]
                ws = s + (e - s) * acc / tot
                acc += lens[k]
                lines[li]["words"][wi].update(s=round(ws, 3), e=round(s + (e - s) * acc / tot, 3), fuzzy=True)
            used.update(range(b0, b1))
    # A match far outside its scene window is a mis-alignment (repeated chorus lines): drop it.
    for ln in lines:
        a, b = ln["win"]
        for w in ln["words"]:
            if "s" in w and not (a - 2.0 <= w["s"] <= b + 2.0):
                for k in ("s", "e", "fuzzy"):
                    w.pop(k, None)
    # Fill gaps: interpolate inside the line between known words, else spread over the line's window.
    for ln in lines:
        ws = ln["words"]
        known = [i for i, w in enumerate(ws) if "s" in w]
        if not known:
            a, b = ln["win"][0] + 0.15, ln["win"][1] - 0.4
            for i, w in enumerate(ws):
                w.update(s=round(a + (b - a) * i / len(ws), 3), e=round(a + (b - a) * (i + 1) / len(ws), 3), guessed=True)
            continue
        for i, w in enumerate(ws):
            if "s" in w:
                continue
            prev = max([k for k in known if k < i], default=None)
            nxt = min([k for k in known if k > i], default=None)
            if prev is not None and nxt is not None:
                a, b, n = ws[prev]["e"], ws[nxt]["s"], nxt - prev
                w.update(s=round(a + (b - a) * (i - prev - 1) / max(1, n - 1), 3), guessed=True)
            elif prev is not None:
                w.update(s=round(ws[prev]["e"] + 0.25 * (i - prev - 1), 3), guessed=True)
            else:
                w.update(s=round(ws[nxt]["s"] - 0.3 * (nxt - i), 3), guessed=True)
            w["e"] = round(w["s"] + 0.25, 3)
    # Sung phrases outside the scene lines (intro/outro chants): runs of unused, confident, in-vocabulary words.
    vocab = set(A)
    spans = [(ln["words"][0]["s"] - 0.3, ln["words"][-1]["e"] + 0.3) for ln in lines]
    run = []
    extras = []

    def flush():
        if len(run) >= 2:
            extras.append({"scene": None, "text": " ".join(w["w"] for w in run), "extra": True,
                           "words": [{"t": w["w"], "s": w["s"], "e": w["e"]} for w in run]})
        run.clear()

    for i, w in enumerate(wh):
        inside = any(a <= w["s"] <= b for a, b in spans)
        ok = i not in used and not inside and w["p"] >= 0.5 and norm(w["w"]) in vocab
        if ok and (not run or w["s"] - run[-1]["e"] < 1.2):
            run.append(w)
        else:
            flush()
            if ok:
                run.append(w)
    flush()
    allines = sorted(lines + extras, key=lambda l: l["words"][0]["s"])
    for ln in allines:  # monotonic
        last = -1
        for w in ln["words"]:
            w["s"] = max(w["s"], last)
            w["e"] = max(w["e"], w["s"] + 0.05)
            last = w["s"]
    path = os.path.join(edit, "lyrics.json")
    with open(path, "w") as f:
        json.dump({"note": "s/e = seconds on the song; edit and re-run render", "lines": allines}, f, indent=1)
    n = sum(len(l["words"]) for l in allines)
    g = sum(1 for l in allines for w in l["words"] if w.get("guessed"))
    print(f"{len(allines)} lines ({len(extras)} extra from the vocal), {n} words, {g} interpolated → {os.path.relpath(path, ROOT)}")
    for ln in allines:
        flag = " [extra]" if ln.get("extra") else ""
        miss = sum(1 for w in ln["words"] if w.get("guessed"))
        print(f"  {ln['words'][0]['s']:7.2f}–{ln['words'][-1]['e']:7.2f} {ln.get('scene') or '':5} {ln['text']}{flag}"
              + (f"  ({miss} interpolated)" if miss else ""))


# ---------------------------------------------------------------- render
def ease_out_back(x, k=1.6):
    x -= 1
    return 1 + x * x * ((k + 1) * x + k)


def render(slug, start=None, end=None, out=None):
    import av
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    st = dict(STYLE)
    W, H, FPS = st["width"], st["height"], st["fps"]
    ed = (load_project(slug).get("edit") or {})
    cap = ed.get("captions") or {}
    if cap.get("active"):
        hx = str(cap["active"]).lstrip("#")
        st["active"] = tuple(int(hx[i:i + 2], 16) for i in (0, 2, 4))
    boxed = bool(cap.get("box"))
    if boxed:
        st["active_scale"] = 1.0
    callout = cap.get("callout")
    _, edit = project_paths(slug)
    with open(os.path.join(edit, "lyrics.json")) as f:
        lines = json.load(f)["lines"]
    font = ImageFont.truetype(st["font"], st["size"], index=st["font_index"])
    font_big = ImageFont.truetype(st["font"], round(st["size"] * st["active_scale"]), index=st["font_index"])
    space = font.getlength(" ")

    def sprite(text, fnt, color):
        pad = 30
        l, t, r, b = fnt.getbbox(text, stroke_width=st["stroke_width"])
        img = Image.new("RGBA", (int(r - l) + 2 * pad, int(b - t) + 2 * pad), (0, 0, 0, 0))
        shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
        ImageDraw.Draw(shadow).text((pad - l, pad - t + 5), text, font=fnt, fill=(0, 0, 0, 150),
                                    stroke_width=st["stroke_width"] + 2, stroke_fill=(0, 0, 0, 150))
        img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(7)))
        ImageDraw.Draw(img).text((pad - l, pad - t), text, font=fnt, fill=color + (255,),
                                 stroke_width=st["stroke_width"], stroke_fill=st["stroke"] + (235,))
        return img, pad - l, pad - t  # sprite, offset of the text origin inside it

    def box_sprite(text, fnt, color):
        pad, (up, down) = 30, fnt.getmetrics()
        l, _, r, _ = fnt.getbbox(text)
        img = Image.new("RGBA", (int(r - l) + 2 * pad, up + down + 2 * pad), (0, 0, 0, 0))
        rect = (pad - 13, pad + round(up * 0.12), img.width - pad + 13, pad + up + round(down * 0.75))
        ImageDraw.Draw(img).rounded_rectangle((rect[0], rect[1] + 5, rect[2], rect[3] + 5), 16, fill=(0, 0, 0, 150))
        img = img.filter(ImageFilter.GaussianBlur(6))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle(rect, 16, fill=color + (255,))
        d.text((pad - l, pad), text, font=fnt, fill=st["white"] + (255,))
        return img, pad - l, pad

    # Layout every line once (final positions), so words never shift while others land.
    asc = font.getmetrics()[0]
    row_h = round(st["size"] * 1.28)
    for ln in lines:
        rows, cur, wsum = [], [], 0
        for w in ln["words"]:
            wl = font.getlength(w["t"])
            if cur and wsum + space + wl > st["max_row_width"]:
                rows.append((cur, wsum)); cur, wsum = [], 0
            wsum += (space if cur else 0) + wl
            cur.append((w, wl))
        rows.append((cur, wsum))
        top = st["bottom"] - row_h * len(rows)
        for r, (ws, total) in enumerate(rows):
            x = (W - total) / 2
            for w, wl in ws:
                w["_x"], w["_y"], w["_w"] = x, top + r * row_h, wl
                w["_white"] = sprite(w["t"], font, st["white"])
                w["_active"] = (box_sprite if boxed else sprite)(w["t"], font_big, st["active"])
                x += wl + space
        # visibility window of the whole line
        ln["_in"] = ln["words"][0]["s"] - st["lead_in"]
        ln["_out"] = ln["words"][-1]["e"] + st["hold"]
    for a, b in zip(lines, lines[1:]):  # one line on screen at a time
        a["_out"] = min(a["_out"], b["_in"] + 0.02)
    for ln in lines:
        ws = ln["words"]
        for i, w in enumerate(ws):
            w["_act_end"] = ws[i + 1]["s"] if i + 1 < len(ws) else max(w["e"], w["s"] + 0.25)
            w["_act_end"] = min(w["_act_end"], ln["_out"])

    co = None
    if callout and callout.get("text"):
        vo = ed.get("voiceover")
        c_from = float(callout.get("from", vo.get("at") if isinstance(vo, dict) and isinstance(vo.get("at"), (int, float)) else 0))
        c_img, c_ox, c_oy = sprite(str(callout["text"]), font, (255, 255, 255))  # pure white, same outline/shadow
        c_text_w = c_img.width - 2 * c_ox
        co = {"img": c_img, "x": (W - c_text_w) / 2 - c_ox, "y": st["bottom"] - 2 * row_h - 18 - c_oy,
              "from": c_from, "to": float(callout["to"]) if callout.get("to") is not None else None}

    def with_alpha(img, a):
        if a >= 0.999:
            return img
        im = img.copy()
        im.putalpha(im.getchannel("A").point(lambda v: int(v * a)))
        return im

    total = song_seconds(slug)
    f0 = round((start or 0) * FPS)
    f1 = round((end if end is not None else total) * FPS)
    out = out or os.path.join(edit, f"{slug}-lyrics.mov")
    container = av.open(out, "w")
    stream = container.add_stream("prores_ks", rate=FPS)
    stream.width, stream.height, stream.pix_fmt = W, H, "yuva444p10le"
    stream.options = {"profile": "4444", "vendor": "apl0", "alpha_bits": "16"}
    blank = np.zeros((H, W, 4), dtype=np.uint8)
    li = 0
    for fi in range(f0, f1):
        t = fi / FPS
        while li < len(lines) and lines[li]["_out"] <= t:
            li += 1
        frame = None
        canvas = None
        if co and co["from"] - 0.0 <= t and (co["to"] is None or t < co["to"]):
            canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            p = min(1.0, (t - co["from"]) / 0.35)
            canvas.alpha_composite(with_alpha(co["img"], p), (int(round(co["x"])), int(round(co["y"] + 24 * (1 - ease_out_back(p))))))
            frame = np.asarray(canvas)
        if li < len(lines) and lines[li]["_in"] <= t:
            ln = lines[li]
            canvas = canvas or Image.new("RGBA", (W, H), (0, 0, 0, 0))
            exit_k = min(1.0, max(0.0, (t - (ln["_out"] - st["exit"])) / st["exit"]))
            # a boxed active word goes under its neighbours' outlines, so draw it first
            for w in sorted(ln["words"], key=lambda w: not (boxed and w["s"] <= t < w["_act_end"])):
                land = w["s"] + st["land_at"]
                begin = land - st["fall_in"]
                if t < begin:
                    continue
                p = min(1.0, (t - begin) / st["fall_in"])
                dy = -st["fall_px"] * (1 - ease_out_back(p)) + 50 * exit_k * exit_k
                alpha = min(1.0, p / 0.45) * (1 - exit_k)
                active = w["s"] <= t < w["_act_end"]
                img, ox, oy = w["_active"] if active else w["_white"]
                x = w["_x"] + w["_w"] / 2 - (img.width - 2 * ox) / 2 - ox if active else w["_x"] - ox
                y = w["_y"] - oy + dy - ((st["active_scale"] - 1) * asc / 2 if active else 0)
                if alpha > 0.01:
                    canvas.alpha_composite(with_alpha(img, alpha), (int(round(x)), int(round(y))))
            frame = np.asarray(canvas)
        vf = av.VideoFrame.from_ndarray(frame if frame is not None else blank, format="rgba")
        for pkt in stream.encode(vf):
            container.mux(pkt)
        if fi % (FPS * 20) == 0:
            print(f"  {t:6.1f}s / {f1 / FPS:.1f}s", flush=True)
    for pkt in stream.encode():
        container.mux(pkt)
    container.close()
    print(f"{(f1 - f0) / FPS:.2f}s overlay → {os.path.relpath(out, ROOT)}")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in ("transcribe", "align", "onsets", "render"):
        sys.exit(__doc__)
    cmd, slug = sys.argv[1], sys.argv[2]
    if cmd == "transcribe":
        transcribe(slug)
    elif cmd == "align":
        align(slug)
    elif cmd == "onsets":
        onsets(slug)
    else:
        # optional: --from 30 --to 45 --out file.mov for a quick test render
        args = sys.argv[3:]
        opt = {args[i].lstrip("-"): args[i + 1] for i in range(0, len(args) - 1, 2)}
        render(slug, float(opt["from"]) if "from" in opt else None, float(opt["to"]) if "to" in opt else None, opt.get("out"))
