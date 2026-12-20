#!/usr/bin/env python3
"""Align each unit's official audio to its vocabulary list (v2).

Pipeline per unit:
  1. ffmpeg -> 16k mono PCM
  2. energy VAD -> speech bursts
  3. whole-unit tiny.en decode with word timestamps (fast, context-aware) +
     per-burst tiny.en decode for bursts the whole-unit pass left empty (cached)
  4. merge VAD fragments that form one word / announcement
  5. DP alignment of bursts to the known vocabulary order (1..MAX_READINGS bursts
     per word, variant spellings from the entry note, number words normalized)
  6. timestamps: start / end / natural / end2

Usage:
  python artifacts/stage5/align_audio.py [--books grade7-vol1,...] [--units 1,2] [--reuse]
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import subprocess
import time
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parents[2]
STAGE = ROOT / "artifacts" / "stage5"
CACHE = STAGE / "asr_cache"
WHOLE = STAGE / "asr_whole"
FF = ROOT / "artifacts" / "stage1" / "tools" / "_deps" / "imageio_ffmpeg" / "binaries" / "ffmpeg-win-x86_64-v7.1.exe"
TINY = ROOT / "artifacts" / "stage1" / "tools" / "_models" / "faster-whisper-tiny.en"
SMALL = ROOT / "artifacts" / "stage1" / "tools" / "_models" / "faster-whisper-small.en"

SR = 16000
HOP = 320  # 20 ms
THRESHOLD_DB = -40.0
MIN_BURST_S = 0.12
MERGE_GAP_S = 0.18
MAX_READINGS = 5

AUDIO_FOR_BOOK = {
    "grade7-vol1": ("Grade7", range(1, 7)),
    "grade7-vol2": ("Grade7", range(7, 13)),
    "grade8-vol1": ("Grade8", range(1, 7)),
    "grade8-vol2": ("Grade8", range(7, 13)),
}

ALIASES = {
    "mr": ["mr", "mister"],
    "ms": ["ms", "miss", "miz"],
    "mrs": ["mrs", "missus"],
    "dr": ["dr", "doctor"],
    "pe": ["pe"],
    "tv": ["tv"],
    "pm": ["pm"],
    "am": ["am"],
    "ok": ["ok", "okay"],
    "tai chi": ["tai chi", "taichi"],
    "confucius": ["confucius"],
    "maths": ["maths", "math"],
    "per cent": ["per cent", "percent"],
    "app": ["app", "ap"],
    "yoyo": ["yoyo", "yo yo"],
}

NUM_WORDS = {
    0: "zero", 1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six",
    7: "seven", 8: "eight", 9: "nine", 10: "ten", 11: "eleven", 12: "twelve",
    13: "thirteen", 14: "fourteen", 15: "fifteen", 16: "sixteen", 17: "seventeen",
    18: "eighteen", 19: "nineteen", 20: "twenty", 30: "thirty", 40: "forty",
    50: "fifty", 60: "sixty", 70: "seventy", 80: "eighty", 90: "ninety",
}
ORD_WORDS = {
    "1st": "first", "2nd": "second", "3rd": "third", "4th": "fourth", "5th": "fifth",
    "6th": "sixth", "7th": "seventh", "8th": "eighth", "9th": "ninth", "10th": "tenth",
    "11th": "eleventh", "12th": "twelfth", "13th": "thirteenth", "14th": "fourteenth",
    "15th": "fifteenth", "16th": "sixteenth", "17th": "seventeenth", "18th": "eighteenth",
    "19th": "nineteenth", "20th": "twentieth", "21st": "twenty first", "22nd": "twenty second",
    "23rd": "twenty third", "24th": "twenty fourth", "25th": "twenty fifth", "26th": "twenty sixth",
    "27th": "twenty seventh", "28th": "twenty eighth", "29th": "twenty ninth", "30th": "thirtieth",
    "31st": "thirty first",
}


def int_to_words(n: int) -> str:
    if n < 20:
        return NUM_WORDS.get(n, str(n))
    if n < 100:
        tens, rem = divmod(n, 10)
        base = NUM_WORDS.get(tens * 10)
        if not base:
            return str(n)
        return base if rem == 0 else f"{base} {NUM_WORDS.get(rem, '')}".strip()
    if n < 1000:
        hundreds, rem = divmod(n, 100)
        base = f"{NUM_WORDS.get(hundreds, str(hundreds))} hundred"
        return base if rem == 0 else f"{base} {int_to_words(rem)}"
    if n < 10000:
        thousands, rem = divmod(n, 1000)
        base = f"{NUM_WORDS.get(thousands, str(thousands))} thousand"
        return base if rem == 0 else f"{base} {int_to_words(rem)}"
    return str(n)


ORDINAL_SPECIAL = {
    "one": "first", "two": "second", "three": "third", "five": "fifth",
    "eight": "eighth", "nine": "ninth", "twelve": "twelfth",
}


def ordinalize(words: str) -> str:
    parts = words.split()
    if not parts:
        return words
    last = parts[-1]
    if last in ORDINAL_SPECIAL:
        last = ORDINAL_SPECIAL[last]
    elif last.endswith("y"):
        last = last[:-1] + "ieth"
    else:
        last = last + "th"
    parts[-1] = last
    return " ".join(parts)


def expand_numbers(text: str) -> str:
    def repl(m: re.Match) -> str:
        return int_to_words(int(m.group(0)))

    def ord_repl(m: re.Match) -> str:
        return ordinalize(int_to_words(int(m.group(1))))

    s = re.sub(r"\b(\d{1,3})(?:st|nd|rd|th)\b", ord_repl, text)
    s = re.sub(r"\b(\d{1,4})\b", repl, s)
    return s


def pcm(path: Path) -> np.ndarray:
    raw = subprocess.check_output([str(FF), "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", str(SR), "-"])
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def vad(x: np.ndarray) -> list[list[float]]:
    frames = len(x) // HOP
    rms = np.sqrt(np.mean(x[: frames * HOP].reshape(frames, HOP) ** 2, axis=1))
    db = 20 * np.log10(np.maximum(rms, 1e-9))
    active = db > THRESHOLD_DB
    raw: list[tuple[float, float]] = []
    start = None
    for i, v in enumerate(active):
        if v and start is None:
            start = i
        if start is not None and (not v or i == len(active) - 1):
            stop = i if not v else i + 1
            left, right = start * HOP / SR, stop * HOP / SR
            if right - left >= MIN_BURST_S:
                raw.append((left, right))
            start = None
    merged: list[list[float]] = []
    for left, right in raw:
        if merged and left - merged[-1][1] < MERGE_GAP_S:
            merged[-1][1] = right
        else:
            merged.append([left, right])
    return [[round(a, 3), round(b, 3)] for a, b in merged]


def norm(text: str) -> str:
    s = text.lower().replace("\u2019", "'").replace("\u2018", "'")
    s = re.sub(r"[^a-z0-9' ]+", " ", s)
    s = expand_numbers(s)
    s = s.replace("'", "")
    return re.sub(r"\s+", " ", s).strip()


def variant_words(note: str) -> list[str]:
    """Extract alternative English forms mentioned in an entry note."""
    out: list[str] = []
    if not note:
        return out
    patterns = [
        r"亦作\s*([A-Za-z][A-Za-z' .\-]*)",
        r"复数\s*([A-Za-z][A-Za-z' .\-]*)",
        r"美式拼写[：:]\s*([A-Za-z][A-Za-z' .\-]*)",
        r"＝\s*\(?\s*([A-Za-z][A-Za-z' .\-]*)",
    ]
    for pat in patterns:
        for m in re.finditer(pat, note):
            raw = m.group(1)
            raw = re.split(r"\s*/|\s*；|\s*;|\s*（|\s*\(", raw)[0].strip(" .")
            if raw and raw.lower() not in out:
                out.append(raw.lower())
    return out


def expected_texts(word: str, note: str = "") -> list[str]:
    w = word.lower().replace("\u2019", "'")
    w = re.sub(r"\([^)]*\)", " ", w)  # according (to) -> according to
    w = w.replace(".", " ")
    w = re.sub(r"[-–—]", " ", w)
    w = re.sub(r"[^a-z0-9' ]+", " ", w)
    w = re.sub(r"\s+", " ", w).strip()
    bases = [w, w.replace("'", "")]
    out: list[str] = []
    for b in bases:
        b = expand_numbers(b)
        if b and b not in out:
            out.append(b)
    for a in ALIASES.get(w, []):
        if a not in out:
            out.append(a)
    for v in variant_words(note):
        vn = norm(v)
        if vn and vn not in out:
            out.append(vn)
    return out


def compact(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s)


def similarity_texts(texts: list[str], exp_texts: list[str]) -> float:
    best = 0.0
    for t in texts:
        bt = norm(t)
        if not bt:
            continue
        bc = compact(bt)
        if not bc:
            continue
        for exp in exp_texts:
            ec = compact(exp)
            if not ec:
                continue
            if bc == ec:
                return 1.0
            r = difflib.SequenceMatcher(None, bc, ec).ratio()
            # prefix bonus: ASR may truncate long words
            if len(bc) >= 3 and len(ec) >= 3 and (ec.startswith(bc) or bc.startswith(ec)):
                r = max(r, 0.82 * min(len(bc), len(ec)) / max(len(bc), len(ec)) + 0.1)
            if r > best:
                best = r
    return best


ANN_SECTION = r"(?:(?:preparing|exploring|developing) (?:for )?(?:the )?topic|wrapping up (?:the )?topic)"


def is_announcement(text: str) -> bool:
    t = norm(text)
    if not t:
        return False
    if re.fullmatch(r"(?:the )?words in each unit", t):
        return True
    if re.fullmatch(rf"unit (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)(?: {ANN_SECTION})?", t):
        return True
    if re.fullmatch(ANN_SECTION, t):
        return True
    return False


def ann_fragment(text: str) -> bool:
    t = norm(text)
    if not t:
        return False
    return bool(re.search(r"(prepar|explor|develop|wrapp|rapping)", t)) or t == "topic"


def is_section_announcement(text: str) -> bool:
    return bool(re.fullmatch(ANN_SECTION, norm(text)))


def burst_texts(b: dict) -> list[str]:
    texts = [t for t in b.get("texts", []) if t and norm(t)]
    if not texts and b.get("text") and norm(b["text"]):
        texts = [b["text"]]
    return texts


def burst_is_ann(b: dict) -> bool:
    return bool(b.get("intro")) or any(is_announcement(t) for t in burst_texts(b))


def burst_text(b: dict) -> str:
    texts = burst_texts(b)
    if not texts:
        return ""
    # prefer the longest candidate (whole-unit phrase may combine tokens)
    return max(texts, key=len)


class Asr:
    def __init__(self) -> None:
        self.tiny: WhisperModel | None = None
        self.small: WhisperModel | None = None

    def _load(self, which: str) -> WhisperModel:
        model = getattr(self, which)
        if model is None:
            model = WhisperModel(str(TINY if which == "tiny" else SMALL), device="cpu", compute_type="int8", cpu_threads=8)
            setattr(self, which, model)
        return model

    def transcribe(self, audio: np.ndarray, which: str) -> str:
        model = self._load(which)
        segs, _ = model.transcribe(
            audio,
            language="en",
            beam_size=1,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            vad_filter=False,
            without_timestamps=True,
        )
        return " ".join(s.text.strip() for s in segs).strip()

    def transcribe_words(self, audio: np.ndarray, which: str = "tiny") -> list[dict]:
        model = self._load(which)
        segs, _ = model.transcribe(
            audio,
            language="en",
            beam_size=1,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            vad_filter=False,
            word_timestamps=True,
        )
        out: list[dict] = []
        for s in segs:
            for w in (s.words or []):
                out.append({"start": round(float(w.start), 2), "end": round(float(w.end), 2), "text": w.word.strip()})
        return out


def map_whole_tokens(tokens: list[dict], bursts: list[dict]) -> dict[int, list[str]]:
    """Assign whole-unit ASR tokens to VAD bursts by maximum overlap."""
    assign: dict[int, list[tuple[float, str]]] = {}
    for t in tokens:
        if t["end"] <= t["start"]:
            continue  # zero-length tokens are unreliable
        if not norm(t["text"]):
            continue
        best_i = None
        best_ov = 0.0
        for i, b in enumerate(bursts):
            ov = min(t["end"], b["end"]) - max(t["start"], b["start"])
            if ov > best_ov:
                best_ov = ov
                best_i = i
        if best_i is None:
            continue
        assign.setdefault(best_i, []).append((t["start"], t["text"]))
    out: dict[int, list[str]] = {}
    for i, items in assign.items():
        items.sort(key=lambda p: p[0])
        out[i] = [" ".join(x[1] for x in items)]
    return out


def merge_fragments(bursts: list[dict], words: list[dict], exps: list[list[str]]) -> list[dict]:
    """Merge VAD fragments that belong to a single word / announcement."""

    def best_sim(texts: list[str]) -> float:
        return max((similarity_texts(texts, exps[j]) for j in range(len(words))), default=0.0)

    i = 0
    while i < len(bursts) - 1:
        a, b = bursts[i], bursts[i + 1]
        gap = b["start"] - a["end"]
        if gap >= 0.6:
            i += 1
            continue
        ta, tb = burst_texts(a), burst_texts(b)
        comb = ta + tb + [" ".join(ta + tb)] if ta and tb else []
        sa, sb = best_sim(ta), best_sim(tb)
        both_strong = sa >= 0.72 and sb >= 0.72
        if both_strong and not (any(ann_fragment(t) for t in ta) or any(ann_fragment(t) for t in tb)):
            i += 1
            continue
        cs = best_sim(comb)
        strong = max(sa, sb)
        merge = False
        joined = " ".join(ta + tb)
        cs_joined = best_sim([joined]) if joined else 0.0
        if is_announcement(joined) or (
            any(ann_fragment(t) for t in ta) and any(ann_fragment(t) for t in tb) and "topic" in norm(joined)
        ):
            merge = True
        elif min(sa, sb) < 0.65 and strong < 0.85 and cs_joined >= 0.85 and cs_joined >= strong + 0.1:
            merge = True
        if merge:
            merged_texts: list[str] = []
            for t in comb:
                if t and t not in merged_texts:
                    merged_texts.append(t)
            bursts[i:i + 2] = [{
                "start": a["start"],
                "end": b["end"],
                "text": max(merged_texts, key=len),
                "texts": merged_texts,
                "mergedFrom": [a.get("start"), b.get("start")],
            }]
            continue
        i += 1
    return bursts


def align(words: list[dict], bursts: list[dict], exps: list[list[str]]) -> tuple[list[list[int]], float]:
    """DP alignment. Returns (for each word: burst indices, total cost)."""
    B, W = len(bursts), len(words)
    INF = float("inf")
    btexts = [burst_texts(b) for b in bursts]
    ann = [burst_is_ann(b) for b in bursts]
    sim = [[0.0] * W for _ in range(B)]
    for i in range(B):
        if ann[i]:
            continue
        for j in range(W):
            sim[i][j] = similarity_texts(btexts[i], exps[j])

    skip_cost = []
    for i in range(B):
        if ann[i]:
            skip_cost.append(0.02)
        elif not btexts[i]:
            skip_cost.append(0.4)
        else:
            skip_cost.append(1.15)

    def match_cost(i: int, k: int, j: int) -> float:
        if i + k > B:
            return INF
        total = 0.05 + 0.10 * (k - 1)
        for r in range(k):
            if ann[i + r]:
                return INF
            total += 0.90 * (1.0 - sim[i + r][j])
        return total

    dp = [[INF] * (W + 1) for _ in range(B + 1)]
    choice: list[list[tuple | None]] = [[None] * (W + 1) for _ in range(B + 1)]
    dp[0][0] = 0.0
    for i in range(B + 1):
        for j in range(W + 1):
            cur = dp[i][j]
            if cur == INF:
                continue
            if i < B:
                c = cur + skip_cost[i]
                if c < dp[i + 1][j]:
                    dp[i + 1][j] = c
                    choice[i + 1][j] = ("skip", i, j, 0)
                if j < W:
                    maxk = min(MAX_READINGS, B - i)
                    for k in range(1, maxk + 1):
                        c = cur + match_cost(i, k, j)
                        if c < dp[i + k][j + 1]:
                            dp[i + k][j + 1] = c
                            choice[i + k][j + 1] = ("match", i, j, k)
            if j < W:
                # word without any burst (only used if B < W); flagged later
                c = cur + 5.0
                if c < dp[i][j + 1]:
                    dp[i][j + 1] = c
                    choice[i][j + 1] = ("empty", i, j, 0)

    result: list[list[int]] = [[] for _ in range(W)]
    i, j = B, W
    while i > 0 or j > 0:
        ch = choice[i][j]
        if ch is None:
            break
        kind, pi, pj, k = ch
        if kind == "skip":
            i, j = pi, pj
        elif kind == "match":
            result[pj] = list(range(pi, pi + k))
            i, j = pi, pj
        else:
            result[pj] = []
            i, j = pi, pj
    return result, dp[B][W]


def ensure_whole(book_id: str, unit: int, audio_path: Path, asr: Asr, reuse: bool) -> list[dict]:
    path = WHOLE / f"{book_id}_u{unit}.json"
    if path.exists() and reuse:
        return json.loads(path.read_text(encoding="utf-8"))["tokens"]
    x = pcm(audio_path)
    t0 = time.time()
    tokens = asr.transcribe_words(x, "tiny")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"book": book_id, "unit": unit, "tokens": tokens}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"  [{book_id} U{unit}] whole-unit tiny: {len(tokens)} tokens ({time.time() - t0:.1f}s)", flush=True)
    return tokens


def align_unit(book_id: str, unit: int, words: list[dict], asr: Asr, reuse: bool) -> dict:
    folder, _ = AUDIO_FOR_BOOK[book_id]
    audio_path = ROOT / "Download" / folder / f"Unit_{unit}.mp3"
    cache_path = CACHE / f"{book_id}_u{unit}.json"
    exps = [expected_texts(w["word"], w.get("note", "")) for w in words]
    x = pcm(audio_path)

    tokens = ensure_whole(book_id, unit, audio_path, asr, reuse)
    cache = json.loads(cache_path.read_text(encoding="utf-8")) if cache_path.exists() else None

    if cache is None or not reuse:
        segs = vad(x)
        bursts = [{"start": left, "end": right, "text": "", "texts": []} for left, right in segs]
        t0 = time.time()
        # per-burst tiny decode (padded windows avoid short-clip hallucinations)
        for idx, b in enumerate(bursts):
            s = max(0.0, b["start"] - 0.45)
            e = b["end"] + 0.45
            if e - s < 1.1:
                pad = (1.1 - (e - s)) / 2
                s = max(0.0, s - pad)
                e = e + pad
            b["texts"] = [asr.transcribe(x[int(s * SR):int(e * SR)], "tiny")]
            if idx % 25 == 0:
                print(f"  [{book_id} U{unit}] burst asr {idx + 1}/{len(bursts)} ({time.time() - t0:.0f}s)", flush=True)
        cache = {"book": book_id, "unit": unit, "file": audio_path.name, "duration": round(len(x) / SR, 3), "bursts": bursts}
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    bursts = cache["bursts"]

    # Merge per-burst decode with whole-unit tokens (whole-unit is context-aware).
    whole_map = map_whole_tokens(tokens, bursts)
    changed = False
    for i, b in enumerate(bursts):
        cand: list[str] = []
        for t in burst_texts(b):
            if t and t not in cand:
                cand.append(t)
        for t in whole_map.get(i, []):
            if t and t not in cand:
                cand.append(t)
        b["texts"] = cand
        b["text"] = max(cand, key=len) if cand else ""
        changed = True
    if changed:
        cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")

    # Merge stop-closure fragments before DP (only when combined span is one word / announcement).
    # Kept in memory only: the on-disk cache always holds raw VAD bursts.
    bursts = merge_fragments(bursts, words, exps)

    # Anything spoken before the first section announcement is unit intro
    # ("Words in each unit.", "Unit N" — sometimes misheard as "Unit A" / "5" etc.).
    first_sec = next(
        (i for i, b in enumerate(bursts) if any(is_section_announcement(t) for t in burst_texts(b))),
        len(bursts),
    )
    if 0 < first_sec <= 6:
        for b in bursts[:first_sec]:
            if b["start"] < 8.0:
                b["intro"] = True

    mapping, cost = align(words, bursts, exps)
    low = []
    for j, w in enumerate(words):
        idxs = mapping[j]
        if not idxs:
            low.append({"word": w["word"], "reason": "no-burst", "sim": 0.0})
            continue
        s = max(similarity_texts(burst_texts(bursts[k]), exps[j]) for k in idxs)
        if s < 0.45:
            low.append({
                "word": w["word"],
                "reason": "low-sim",
                "sim": round(s, 2),
                "bursts": [burst_text(bursts[k]) for k in idxs],
            })

    # timestamps
    out_words: list[dict | None] = []
    last_end = 0.0
    for j, w in enumerate(words):
        idxs = mapping[j]
        if not idxs:
            start = round(last_end + 0.02, 2)
            end = round(start + 0.4, 2)
            out_words.append({
                "word": w["word"],
                "start": start,
                "end": end,
                "natural": 1,
                "end2": round(end + 0.15, 2),
                "bursts": [],
                "readings": 0,
                "sim": 0.0,
                "interpolated": True,
            })
            last_end = end
            continue
        b1 = bursts[idxs[0]]
        start = max(0.0, b1["start"] - 0.06)
        end = b1["end"] + 0.04
        readings = len(idxs)
        natural = 2 if readings >= 2 else 1
        if readings == 1:
            end2 = end + 0.15
        else:
            end2 = bursts[idxs[-1]]["end"] + 0.04
        out_words.append({
            "word": w["word"],
            "start": round(start, 2),
            "end": round(end, 2),
            "natural": natural,
            "end2": round(end2, 2),
            "bursts": idxs,
            "readings": readings,
            "sim": round(max(similarity_texts(burst_texts(bursts[k]), exps[j]) for k in idxs), 3),
        })
        last_end = end2

    # clamp overlaps against next word start
    for j in range(len(out_words) - 1):
        cur = out_words[j]
        nxt = out_words[j + 1]
        if cur and nxt and nxt["start"] <= cur["end2"]:
            cur["end2"] = round(max(cur["end"], nxt["start"] - 0.02), 2)
            cur["overlapClamped"] = True

    used = {k for idxs in mapping for k in idxs}
    announcements = [{"index": i, "start": b["start"], "end": b["end"], "text": burst_text(b)} for i, b in enumerate(bursts) if burst_is_ann(b)]
    skipped = [
        {"index": i, "start": b["start"], "end": b["end"], "text": burst_text(b)}
        for i, b in enumerate(bursts)
        if i not in used and not burst_is_ann(b)
    ]
    dist: dict[str, int] = {}
    for w in out_words:
        key = str(w["readings"]) if w else "0"
        dist[key] = dist.get(key, 0) + 1
    natural2 = sum(1 for w in out_words if w and w["natural"] == 2)
    report = {
        "book": book_id,
        "unit": unit,
        "file": cache["file"],
        "duration": cache["duration"],
        "bursts": len(bursts),
        "words": len(words),
        "natural2": natural2,
        "natural1": len(words) - natural2,
        "readingsDistribution": dict(sorted(dist.items(), key=lambda kv: int(kv[0]))),
        "dpCost": round(cost, 3),
        "announcements": announcements,
        "skippedNonAnnouncement": skipped,
        "lowConfidence": low,
        "wordsAligned": sum(1 for w in out_words if w),
        "interpolated": [w["word"] for w in out_words if w and w.get("interpolated")],
    }
    return {"report": report, "words": out_words}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--books", default="grade7-vol1,grade7-vol2,grade8-vol1,grade8-vol2")
    ap.add_argument("--units", default="")
    ap.add_argument("--reuse", action="store_true")
    args = ap.parse_args()

    parsed = json.loads((STAGE / "parsed_books.json").read_text(encoding="utf-8"))
    out_path = STAGE / "alignments.json"
    out = json.loads(out_path.read_text(encoding="utf-8")) if out_path.exists() else {}
    asr = Asr()

    for book_id in args.books.split(","):
        if not book_id:
            continue
        entries = parsed[book_id]["entries"]
        units = sorted({e["unit"] for e in entries})
        if args.units:
            wanted = {int(u) for u in args.units.split(",")}
            units = [u for u in units if u in wanted]
        out.setdefault(book_id, {})
        for unit in units:
            words = [e for e in entries if e["unit"] == unit]
            t0 = time.time()
            res = align_unit(book_id, unit, words, asr, args.reuse)
            out[book_id][str(unit)] = res
            out_path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
            r = res["report"]
            print(
                f"{book_id} U{unit}: words={r['words']} bursts={r['bursts']} nat2={r['natural2']} "
                f"dist={r['readingsDistribution']} ann={len(r['announcements'])} "
                f"skipped={len(r['skippedNonAnnouncement'])} low={len(r['lowConfidence'])} "
                f"interp={len(r['interpolated'])} cost={r['dpCost']} ({time.time() - t0:.0f}s)",
                flush=True,
            )
            for item in r["lowConfidence"][:8]:
                print("   LOW", item, flush=True)
            for item in r["skippedNonAnnouncement"][:6]:
                print("   SKIP", item, flush=True)


if __name__ == "__main__":
    main()
