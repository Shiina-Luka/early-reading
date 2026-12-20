#!/usr/bin/env python3
"""Build the four new grade 7/8 packs from parsed vocab + audio alignments.

Output: resources/packs/grade{7,8}-vol{1,2}/{pack.json,vocab.json,audio/unit<N>.mp3}
"""
from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STAGE = ROOT / "artifacts" / "stage5"
PACKS = ROOT / "resources" / "packs"

TITLES = {
    "grade7-vol1": {
        1: "Let's Be Friends!",
        2: "Meet My Family!",
        3: "Our Colorful School Life",
        4: "Fun in the Sun!",
        5: "Love Mother Nature!",
        6: "Celebrating the Big Days",
    },
    "grade7-vol2": {
        7: "Being a Smart Shopper",
        8: "Our Blue Planet",
        9: "From Here to There",
        10: "Lending a Helping Hand",
        11: "Rules Matter!",
        12: "Better Together",
    },
    "grade8-vol1": {
        1: "My Dream Job",
        2: "The World of Art",
        3: "Sound Body, Sound Mind",
        4: "Changing and Growing",
        5: "Amazing Places",
        6: "Earth and Beyond",
    },
    "grade8-vol2": {
        7: "Be a Better Learner!",
        8: "Every Coin Counts!",
        9: "Forces of Nature",
        10: "World in the Cloud",
        11: "Fantastic Chinese Culture",
        12: "The Wonderland of Literature",
    },
}

BOOKS = {
    "grade7-vol1": {"grade": 7, "volume": "上册", "folder": "Grade7", "pages": (133, 147)},
    "grade7-vol2": {"grade": 7, "volume": "下册", "folder": "Grade7", "pages": (141, 152)},
    "grade8-vol1": {"grade": 8, "volume": "上册", "folder": "Grade8", "pages": (143, 156)},
    "grade8-vol2": {"grade": 8, "volume": "下册", "folder": "Grade8", "pages": (145, 157)},
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def build(book_id: str, parsed: dict, alignments: dict) -> dict:
    cfg = BOOKS[book_id]
    book = parsed[book_id]
    entries = book["entries"]
    align = alignments.get(book_id, {})
    titles = TITLES[book_id]

    words = []
    for e in entries:
        unit = e["unit"]
        unit_align = align.get(str(unit))
        if not unit_align:
            raise SystemExit(f"{book_id} U{unit}: missing alignment")
        # alignment words list matches entries of this unit in order
        unit_entries = [x for x in entries if x["unit"] == unit]
        idx = unit_entries.index(e)
        aw = unit_align["words"][idx]
        if aw is None:
            raise SystemExit(f"{book_id} U{unit} {e['word']}: no aligned timestamp")
        if aw["word"] != e["word"]:
            raise SystemExit(f"{book_id} U{unit}: alignment word mismatch {aw['word']!r} != {e['word']!r}")
        words.append({
            "unit": unit,
            "section": e["section"],
            "word": e["word"],
            "ipa": e["ipa"],
            "star": e["star"],
            "page": e["page"],
            "note": e["note"],
            "defs": e["defs"],
            "start": aw["start"],
            "end": aw["end"],
            "natural": aw["natural"],
            "end2": aw["end2"],
        })

    unit_ids = sorted(titles)
    meta = {
        "book": book["meta"]["book"],
        "source": f"课本印刷页 {cfg['pages'][0]}–{cfg['pages'][1]} / Words in Each Unit（各单元词汇表）",
        "ipa_note": "音标据课本整理，多音以「又读」并列；∗ 为小学阶段已学二级词",
        "units": [{"id": u, "title": titles[u]} for u in unit_ids],
    }

    out_dir = PACKS / book_id
    audio_dir = out_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    # clean stale audio files
    for old in audio_dir.glob("*.mp3"):
        old.unlink()

    pack_units = []
    for u in unit_ids:
        src = ROOT / "Download" / cfg["folder"] / f"Unit_{u}.mp3"
        if not src.exists():
            raise SystemExit(f"missing audio {src}")
        dest = audio_dir / f"unit{u}.mp3"
        shutil.copyfile(src, dest)
        rel = f"audio/unit{u}.mp3"
        pack_units.append({
            "id": u,
            "title": titles[u],
            "audio": rel,
            "bytes": dest.stat().st_size,
            "sha256": sha256_file(dest),
            "wordCount": sum(1 for w in words if w["unit"] == u),
        })

    scope = f"{cfg['grade']}年级{cfg['volume']} Unit {unit_ids[0]}–{unit_ids[-1]}"
    pack = {
        "schema": 1,
        "id": book_id,
        "grade": cfg["grade"],
        "volume": cfg["volume"],
        "scope": scope,
        "vocab": "vocab.json",
        "units": pack_units,
    }
    (out_dir / "vocab.json").write_text(json.dumps({"meta": meta, "words": words}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out_dir / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "book": book_id,
        "words": len(words),
        "units": [{"id": u["id"], "title": u["title"], "wordCount": u["wordCount"], "bytes": u["bytes"]} for u in pack_units],
    }


def main() -> None:
    parsed = json.loads((STAGE / "parsed_books.json").read_text(encoding="utf-8"))
    alignments = json.loads((STAGE / "alignments.json").read_text(encoding="utf-8"))
    report = []
    for book_id in BOOKS:
        info = build(book_id, parsed, alignments)
        report.append(info)
        print(f"{book_id}: {info['words']} words, units={[(u['id'], u['wordCount']) for u in info['units']]}")
    (STAGE / "pack_build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
