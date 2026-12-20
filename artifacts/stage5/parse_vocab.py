#!/usr/bin/env python3
"""Parse the four 仁爱版 PDF vocabulary sections into vocab JSON (no timestamps yet).

Usage: python artifacts/stage5/parse_vocab.py [--debug]
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

import pypdf

ROOT = Path(__file__).resolve().parents[2]

BOOKS = {
    "grade7-vol1": {
        "pdf": "Download/Textbooks/Grade7_Vol1.pdf",
        "pages": (133, 147),
        "grade": 7,
        "volume": "上册",
        "book": "新仁爱英语 七年级上册（2024课标）",
    },
    "grade7-vol2": {
        "pdf": "Download/Textbooks/Grade7_Vol2.pdf",
        "pages": (141, 152),
        "grade": 7,
        "volume": "下册",
        "book": "新仁爱英语 七年级下册（2024课标）",
    },
    "grade8-vol1": {
        "pdf": "Download/Textbooks/Grade8_Vol1.pdf",
        "pages": (143, 156),
        "grade": 8,
        "volume": "上册",
        "book": "新仁爱英语 八年级上册（2024课标）",
    },
    "grade8-vol2": {
        "pdf": "Download/Textbooks/Grade8_Vol2.pdf",
        "pages": (145, 157),
        "grade": 8,
        "volume": "下册",
        "book": "新仁爱英语 八年级下册（2024课标）",
    },
}

# PUA-A glyphs observed in the four PDFs (each glyph is emitted twice by pypdf).
PUA_MAP = {
    "\U00100c77": "ɑ",
    "\U00100c79": "ɡ",
    "\U00100c7a": "θ",
    "\U00100c7b": "ŋ",
    "\U001001b3": "'",
}

SECTIONS = [
    "Preparing for the Topic",
    "Exploring the Topic",
    "Developing the Topic",
    "Wrapping Up the Topic",
]

POS_TOKENS = [
    "ordinal num.",
    "modal v.",
    "art.",
    "n.",
    "v.",
    "adj.",
    "adv.",
    "prep.",
    "pron.",
    "conj.",
    "num.",
    "excl.",
    "inf.",
    "aux.",
    "det.",
    "abbr.",
    "m.",
]


def to_halfwidth(text: str) -> str:
    """Full-width ASCII (FF01-FF5E) and ideographic space -> ASCII; keep other CJK punctuation."""
    out = []
    for ch in text:
        code = ord(ch)
        if 0xFF01 <= code <= 0xFF5E:
            out.append(chr(code - 0xFEE0))
        elif code == 0x3000:
            out.append(" ")
        else:
            out.append(ch)
    return "".join(out)


def fix_pua(text: str) -> str:
    for src, dst in PUA_MAP.items():
        text = re.sub(re.escape(src) + "+", dst, text)
    return text


def clean_ipa(raw: str, multiword: bool) -> str:
    """raw includes the slashes; normalize spacing and IPA-specific glyphs."""
    s = to_halfwidth(raw)
    s = fix_pua(s)
    s = re.sub(r"\s+", " ", s).strip()
    # ɪ is printed as full-width capital I inside IPA
    s = s.replace("I", "ɪ")
    # drop spaces next to slashes
    s = re.sub(r"/\s+", "/", s)
    s = re.sub(r"\s+/", "/", s)
    if not multiword:
        # PDF justification sometimes inserts spaces inside a single word's IPA
        s = s.replace(" ", "")
    return s


def clean_headword(raw: str) -> str:
    s = to_halfwidth(raw)
    s = fix_pua(s)
    s = re.sub(r"[\u2010\u2011\u2012\u2013\u2043]", "-", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def clean_meaning(raw: str) -> str:
    s = halfwidth_alnum(raw)
    s = fix_pua(s)
    s = s.replace("\u3000", " ")
    s = re.sub(r"\s+", " ", s).strip()
    # tidy spaces before Chinese punctuation / inside parentheses
    s = re.sub(r"\s+([，。；：、）])", r"\1", s)
    s = re.sub(r"([（(])\s+", r"\1", s)
    s = re.sub(r"\s+([）)])", r"\1", s)
    # spaces between CJK characters are line-wrap artifacts
    s = re.sub(r"(?<=[\u4e00-\u9fff，；：、（）])\s+(?=[\u4e00-\u9fff，；：、（）])", "", s)
    s = re.sub(r"\s+([，。；：、])", r"\1", s)
    s = s.strip(" ;；,，")
    return s


def extract_text(pdf_path: Path, pages: tuple[int, int]) -> str:
    reader = pypdf.PdfReader(str(pdf_path))
    chunks = []
    for index in range(pages[0], pages[1]):
        chunks.append(reader.pages[index].extract_text() or "")
    return "\n".join(chunks)


HEADER_RE = re.compile(r"^(?:Words in Each Unit|Ｗｏｒｄｓ ｉｎ Ｅａｃｈ Ｕｎｉｔ|\d+|[０-９]+)$")


def strip_noise(raw: str) -> str:
    lines = []
    for line in raw.split("\n"):
        t = line.strip()
        if not t:
            continue
        if HEADER_RE.match(t):
            continue
        lines.append(t)
    text = "\n".join(lines)
    # cut trailing note
    text = re.split(r"\n?说明：", text)[0]
    # drop intro note up to first Unit 1 marker
    m = re.search(r"(?:Ｕｎｉｔ|Unit)\s*[１1]\b", text)
    if m:
        text = text[m.start():]
    return text


def halfwidth_alnum(text: str) -> str:
    """Convert only full-width ASCII letters/digits to ASCII; keep CJK punctuation."""
    out = []
    for ch in text:
        code = ord(ch)
        if 0xFF10 <= code <= 0xFF19 or 0xFF21 <= code <= 0xFF3A or 0xFF41 <= code <= 0xFF5A:
            out.append(chr(code - 0xFEE0))
        else:
            out.append(ch)
    return "".join(out)



def fix_broken_pos(rs: str, ro: str) -> tuple[str, str]:
    """Remove stray spaces inside pos labels like 'a dj.' / 'd et.' / 'ordin al num.'."""
    patterns = [
        (r"ordin\s+al\s+num\.", "ordinal num."),
        (r"ordinal\s+num\.", "ordinal num."),
        (r"mod\s+al\s+v\.", "modal v."),
        (r"modal\s+v\.", "modal v."),
    ]
    changed = True
    while changed:
        changed = False
        for pat, token in patterns:
            m = re.search(pat, rs)
            if m and m.group(0) != token:
                a, b = m.start(), m.end()
                rs = rs[:a] + token + rs[b:]
                ro = ro[:a] + token + ro[b:]
                changed = True
                break
        if changed:
            continue
        for m in re.finditer(r"(?<![A-Za-z])([a-z])\s+([a-z]+)\s*\.", rs):
            token = m.group(1) + m.group(2) + "."
            if token in POS_TOKENS:
                a, b = m.start(), m.end()
                rs = rs[:a] + token + rs[b:]
                ro = ro[:a] + token + ro[b:]
                changed = True
                break
    return rs, ro


def tidy_note(nt: str) -> str:
    """Clean IPA spans and spacing inside a note."""
    nt = re.sub(r"(?<=[A-Za-z0-9)\u4e00-\u9fff])/", " /", nt)

    def repl(m):
        inner = m.group(1)
        parts = []
        for part in re.split(r"[;；]", inner):
            part = part.strip()
            if not part:
                continue
            cleaned = clean_ipa("/" + part + "/", True)
            cleaned = re.sub(r"([ˈˌ])\s+", r"\1", cleaned)
            if cleaned not in ("//", "/") and cleaned not in parts:
                parts.append(cleaned)
        return "；".join(parts)

    nt = re.sub(r"/([^/]+)/", repl, nt)
    nt = re.sub(r"\s*[;；]\s*", "；", nt)
    nt = re.sub(r",\s*(?=[\u4e00-\u9fff])", "，", nt)
    nt = re.sub(r"\s+", " ", nt).strip()
    nt = re.sub(r"(?<=[\u4e00-\u9fff，；：、（）])\s+(?=[\u4e00-\u9fff，；：、（）])", "", nt)
    return nt


def parse_entry(entry: str, page: int) -> dict | None:
    """Parse one entry body (without the trailing page marker)."""
    o = fix_pua(entry.strip())
    if not o:
        return None
    s = to_halfwidth(o)
    star = False
    if s.startswith("∗") or s.startswith("*"):
        star = True
        o = o[1:]
        s = s[1:].lstrip()
        # keep indices aligned after stripping leading spaces
        lead = len(s) - len(s.lstrip())
        if lead:
            o = o.lstrip()
            s = s.lstrip()
        o = o.lstrip()
        s = s.lstrip()
    # o and s are now same length again (to_halfwidth is 1:1)
    if len(o) != len(s):
        return {"error": "len-mismatch", "raw": entry}

    slash = s.find("/")
    if slash > 0:
        cut = slash
    else:
        # No IPA (phrases): headword ends at the first bounded pos token or note paren.
        cands = []
        for tok in POS_TOKENS:
            for m in re.finditer(r"(?<![A-Za-z])" + re.escape(tok), s):
                before = s[m.start() - 1] if m.start() > 0 else " "
                after = s[m.end()] if m.end() < len(s) else " "
                if before in " (" and (after in " (" or ord(after) > 0x2E80):
                    cands.append(m.start())
        paren = s.find("(")
        if paren > 0:
            cands.append(paren)
        if not cands:
            return {"error": "no-cut", "raw": entry}
        cut = min(cands)
    head = clean_headword(o[:cut])
    if not head:
        return {"error": "empty-head", "raw": entry}

    rs = s[cut:].strip()
    ro = o[cut:].strip()
    # strip leading spaces consistently from both
    rs = rs.lstrip()
    ro = ro.lstrip()
    if len(rs) != len(ro):
        return {"error": "len-mismatch-2", "raw": entry}
    rs, ro = fix_broken_pos(rs, ro)

    # IPA segments at the start of rest: /.../ ( ; /.../ )*
    ipa_raw: list[str] = []
    while rs.startswith("/"):
        end = rs.find("/", 1)
        if end < 0:
            return {"error": "unterminated-ipa", "raw": entry}
        ipa_raw.append(rs[: end + 1])
        rs = rs[end + 1:].lstrip()
        ro = ro[end + 1:].lstrip()
        if rs.startswith(";"):
            rs = rs[1:].lstrip()
            ro = ro[1:].lstrip()
            continue
        break

    # '=' cross-reference before notes, e.g. "app = (application /.../) n. ..."
    eq_note = ""
    if rs.startswith("="):
        m = re.match(r"=\s*(\([^)]*\))?", rs)
        if m:
            eq_note = m.group(0).strip()
            rs = rs[m.end():].lstrip()
            ro = ro[m.end():].lstrip()

    # Parenthetical notes between IPA and the first pos token
    notes: list[str] = []
    while rs.startswith("("):
        depth = 0
        end = -1
        for i, ch in enumerate(rs):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    end = i
                    break
        if end < 0:
            break
        inner = rs[1:end].strip()
        if any(inner.startswith(tok) for tok in POS_TOKENS):
            break
        notes.append(inner)
        rs = rs[end + 1:].lstrip()
        ro = ro[end + 1:].lstrip()
    if len(rs) != len(ro):
        return {"error": "len-mismatch-3", "raw": entry}

    multiword = " " in head
    ipa: list[str] = []
    for seg in ipa_raw:
        for part in re.split(r"[;；]", seg):
            part = part.strip()
            if not part:
                continue
            if not part.startswith("/"):
                part = "/" + part
            if not part.endswith("/"):
                part = part + "/"
            cleaned = clean_ipa(part, multiword)
            if cleaned in ("//", "/"):
                continue
            if cleaned not in ipa:
                ipa.append(cleaned)

    # Notes
    note_texts: list[str] = []
    if eq_note:
        note_texts.append("＝ " + tidy_note(eq_note.lstrip("= ").strip()))
    for n in notes:
        nt = re.sub(r"\s+", " ", to_halfwidth(n)).strip()
        m = re.match(r"^pl\.\s*(.+)$", nt)
        if m:
            note_texts.append(tidy_note("复数 " + m.group(1).strip()))
            continue
        m = re.match(r"^(.+?)\s+AmE$", nt)
        if m:
            note_texts.append(tidy_note("美式拼写：" + m.group(1).strip()))
            continue
        if re.search(r"[\u4e00-\u9fff]", nt):
            # grammar / usage note in Chinese
            tidy = tidy_note(nt).replace(";", "；")
            if not re.search(r"[A-Za-z]", tidy):
                tidy = "（" + tidy + "）"
            note_texts.append(tidy)
            continue
        note_texts.append(tidy_note("亦作 " + nt))
    note = "；".join(note_texts)

    # pos + meaning groups
    pos_re = re.compile(
        r"(?<![A-Za-z])(?:" + "|".join(re.escape(t) for t in sorted(POS_TOKENS, key=len, reverse=True)) + r")"
    )
    matches = []
    for m in pos_re.finditer(rs):
        start = m.start()
        before = rs[start - 1] if start > 0 else " "
        if before not in " \t\n,;(":
            continue
        matches.append(m)

    defs: list[dict] = []
    if not matches or matches[0].start() != 0:
        meaning = clean_meaning(ro)
        if meaning:
            defs.append({"pos": "", "meaning": meaning})
        else:
            return {"error": "no-def", "raw": entry, "head": head, "ipa": ipa}
    else:
        pending_pos: list[str] = []
        for i, m in enumerate(matches):
            tok = m.group()
            seg_end = matches[i + 1].start() if i + 1 < len(matches) else len(rs)
            seg_s = rs[m.end():seg_end]
            seg_o = ro[m.end():seg_end]
            between = seg_s.strip()
            if not between or between in (",", ";", "，"):
                pending_pos.append(tok)
                continue
            meaning = clean_meaning(seg_o)
            if tok == "m." and pending_pos == ["inf."]:
                pending_pos = ["inf. m."]
                if meaning:
                    defs.append({"pos": " / ".join(pending_pos), "meaning": meaning})
                pending_pos = []
                continue
            pending_pos.append(tok)
            if meaning:
                defs.append({"pos": " / ".join(pending_pos), "meaning": meaning})
            pending_pos = []
        if pending_pos:
            if defs:
                defs[-1]["pos"] = (defs[-1]["pos"] + " / " + " / ".join(pending_pos)).strip(" /")
            else:
                return {"error": "pos-without-meaning", "raw": entry, "head": head}

    if not defs:
        return {"error": "no-def", "raw": entry, "head": head}
    if not ipa:
        # The textbook prints no IPA for a handful of phrases; keep them honest.
        note = (note + "；" if note else "") + "课本未注音标"

    return {
        "word": head,
        "ipa": ipa,
        "star": star,
        "page": page,
        "note": note,
        "defs": defs,
    }


UNIT_RE = re.compile(r"^(?:Ｕｎｉｔ|Unit)\s*(\d+)\s*$")
SECTION_LOOKUP = {re.sub(r"\s+", "", s).lower(): s for s in SECTIONS}


WORD_FIXES = {
    "Thursda y": "Thursday",
    "mo on": "moon",
    "ha ppen": "happen",
    "perio d": "period",
    "altho ugh": "although",
    "dea f": "deaf",
    "preven t": "prevent",
    "quak e": "quake",
    "no se": "nose",
}


# The textbook prints no part-of-speech label for these three entries.
POS_FIXES = {
    "Confucius": "n.",
    "according (to)": "prep.",
    "junior high school": "n.",
}


def parse_book(book_id: str) -> dict:
    cfg = BOOKS[book_id]
    raw = extract_text(ROOT / cfg["pdf"], cfg["pages"])
    text = strip_noise(raw)
    # split into lines, keep structure markers, join content lines
    unit = None
    section = None
    entries: list[dict] = []
    errors: list[dict] = []
    buf = ""
    units_seen: list[int] = []

    def flush():
        nonlocal buf
        if not buf.strip():
            buf = ""
            return
        body = buf.strip()
        # entry body ends with page number "(123)"
        m = re.match(r"^(.*?)[（(](\d{1,3})[）)]\s*$", body, re.S)
        if not m:
            errors.append({"error": "no-page-marker", "unit": unit, "section": section, "raw": body})
            buf = ""
            return
        parsed = parse_entry(m.group(1), int(m.group(2)))
        if parsed is None:
            buf = ""
            return
        if "error" in parsed:
            parsed.update({"unit": unit, "section": section})
            errors.append(parsed)
        else:
            parsed = {"unit": unit, "section": section, **parsed}
            entries.append(parsed)
        buf = ""

    for line in text.split("\n"):
        t = line.strip()
        if not t:
            continue
        um = UNIT_RE.match(t)
        if um:
            flush()
            unit = int(um.group(1))
            section = None
            units_seen.append(unit)
            continue
        low = re.sub(r"\s+", "", to_halfwidth(t)).lower()
        if low in SECTION_LOOKUP:
            flush()
            section = SECTION_LOOKUP[low]
            continue
        if unit is None:
            continue
        buf += " " + t
        # if this line ends with a page marker, flush the entry
        if re.search(r"[（(]\d{1,3}[）)]\s*$", t):
            flush()
    flush()
    # PDF line-wrap can split a single word across lines ("Thursda y"); repair known cases.
    for e in entries:
        fixed = WORD_FIXES.get(e["word"])
        if fixed:
            e["word"] = fixed
        pos_fix = POS_FIXES.get(e["word"])
        if pos_fix:
            for d in e["defs"]:
                if not d["pos"]:
                    d["pos"] = pos_fix
    return {
        "book_id": book_id,
        "meta": {"book": cfg["book"]},
        "entries": entries,
        "errors": errors,
        "units_seen": units_seen,
    }


def main() -> None:
    debug = "--debug" in sys.argv
    all_books = {}
    for book_id in BOOKS:
        result = parse_book(book_id)
        all_books[book_id] = result
        entries = result["entries"]
        print(f"== {book_id}: units={result['units_seen']} entries={len(entries)} errors={len(result['errors'])}")
        by_unit = Counter(e["unit"] for e in entries)
        print("   per unit:", dict(sorted(by_unit.items())))
        print("   sections:", dict(Counter(e["section"] for e in entries)))
        print("   stars:", sum(e["star"] for e in entries), "notes:", sum(bool(e["note"]) for e in entries))
        for err in result["errors"][:15]:
            print("   ERR", err.get("error"), "|", err.get("raw", "")[:160])
        if debug:
            for e in entries[:6]:
                print("   ", json.dumps(e, ensure_ascii=False))
    out = ROOT / "artifacts" / "stage5" / "parsed_books.json"
    out.write_text(json.dumps(all_books, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out)


if __name__ == "__main__":
    main()
