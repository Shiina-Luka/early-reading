"""Offline validation for the phase-2 acceptance checklist and confirmed map."""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "artifacts/stage2/阶段2功能清单.md"
MAP = ROOT / "artifacts/stage1/audio_map.confirmed.json"
HTML = ROOT / "九上英语早读跟读词汇.html"
EXPECTED_COUNTS = {"P": 11, "N": 8, "A": 11, "L": 12, "F": 9, "D": 7, "S": 9, "K": 9, "T": 8}
EXPECTED_UNITS = {
    1: (1, "d3ff94b08e0e881561d22b33c67f3c0d14de98a9457f2ac46b398311cb5f7857"),
    2: (3, "b58fddb9a655b4e6b162091e08394a6ad11ee6a21cf3c09cddbd8a698c357510"),
    3: (2, "eb1a93f8cbf41a94da11cb037113b66ef4fab1ec0647fb00ea23de13f8236465"),
    4: (4, "3685d941bd872504dcdd91439ffc5838a8c1a61ddf0dbb61eb31ce620c27cf0f"),
    5: (5, "8691df2d68fe8fb26a0995b4fd5bdc1683c5f3d29d1df16ff1ea22695f5383a8"),
    6: (6, "e4e3b6d0e6836c51e36e290674d658512eef102d11b2421f79c7c1da9afcb4bb"),
}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    errors: list[str] = []
    text = REPORT.read_text(encoding="utf-8")
    ids = re.findall(r"(?m)^\| ((?:P|N|A|L|F|D|S|K|T)-\d{2}) \|", text)
    actual_counts = Counter(item.split("-")[0] for item in ids)
    if len(ids) != 84 or len(set(ids)) != 84:
        errors.append(f"checklist ID count: {len(ids)} total/{len(set(ids))} unique")
    if dict(actual_counts) != EXPECTED_COUNTS:
        errors.append(f"checklist category counts differ: {dict(actual_counts)}")
    if "共 **84** 条" not in text:
        errors.append("stated checklist total is not 84")

    mp = json.loads(MAP.read_text(encoding="utf-8"))
    if mp.get("confirmed") is not True or len(mp.get("mapping", [])) != 6:
        errors.append("confirmed map is not confirmed with 6 entries")
    for entry in mp["mapping"]:
        unit = entry["logical_unit"]
        expected_source_unit, expected_hash = EXPECTED_UNITS[unit]
        source = ROOT / entry["source_original"]
        if source.name != f"Unit_{expected_source_unit}.mp3":
            errors.append(f"U{unit}: unexpected source {source.name}")
        if entry["pack_audio"] != f"audio/unit{unit}.mp3":
            errors.append(f"U{unit}: unexpected normalized destination {entry['pack_audio']}")
        if not source.is_file():
            errors.append(f"U{unit}: missing source {source}")
            continue
        if source.stat().st_size != entry["bytes"] or sha256(source) != expected_hash or entry["sha256"] != expected_hash:
            errors.append(f"U{unit}: bytes/hash mismatch")

    links = re.findall(r"\]\(([^)]+)\)", text)
    link_checks = []
    for rel in links:
        target = (REPORT.parent / rel.split("#", 1)[0]).resolve()
        exists = target.is_file()
        link_checks.append({"target": rel, "exists": exists})
        if not exists:
            errors.append(f"report link target missing: {rel}")

    # Any listed cross-reference such as "见 A-02/L-01" must point at an actual row.
    referenced = set(re.findall(r"\b[PNALFDSKT]-\d{2}\b", text))
    dangling = sorted(referenced - set(ids))
    if dangling:
        errors.append(f"dangling checklist IDs: {dangling}")

    # Each contiguous Markdown table must have one consistent number of cells per row.
    table_blocks = []
    current_table: list[str] = []
    for line in text.splitlines() + [""]:
        if line.startswith("|"):
            current_table.append(line)
        elif current_table:
            table_blocks.append(current_table)
            current_table = []
    bad_tables = []
    for block_index, block in enumerate(table_blocks, start=1):
        cell_counts = [len(re.findall(r"(?<!\\)\|", line)) - 1 for line in block]
        if len(set(cell_counts)) != 1:
            bad_tables.append({"table": block_index, "cell_counts": cell_counts})
    if bad_tables:
        errors.append(f"malformed Markdown tables: {bad_tables}")

    html_text = HTML.read_text(encoding="utf-8")
    evidence = {
        "startAuto_identifier_occurrences": len(re.findall(r"\bstartAuto\b", html_text)),
        "startAuto_call_expression_occurrences": len(re.findall(r"\bstartAuto\s*\(", html_text)),
        "autoStep_identifier_occurrences": len(re.findall(r"\bautoStep\b", html_text)),
        "input_tag_occurrences": len(re.findall(r"<input\b", html_text, flags=re.I)),
        "playBtn_id_declarations": len(re.findall(r'id=["\']playBtn["\']', html_text)),
        "state_query_assignments": len(re.findall(r"state\.query\s*=(?!=)", html_text)),
    }
    expected_evidence = {
        "startAuto_identifier_occurrences": 1,
        "startAuto_call_expression_occurrences": 1,
        "input_tag_occurrences": 0,
        "playBtn_id_declarations": 0,
        "state_query_assignments": 0,
    }
    for key, expected in expected_evidence.items():
        if evidence[key] != expected:
            errors.append(f"static evidence {key}: expected {expected}, got {evidence[key]}")

    if (ROOT / "resources/packs/grade9-vol1/pack.json").exists():
        errors.append("pack.json should not exist before phase 3 confirmation")

    result = {
        "status": "PASS" if not errors else "FAIL",
        "errors": errors,
        "checklist_id_count": len(ids),
        "checklist_counts": dict(actual_counts),
        "confirmed_map_count": len(mp.get("mapping", [])),
        "markdown_link_count": len(link_checks),
        "markdown_link_checks": link_checks,
        "markdown_table_count": len(table_blocks),
        "dangling_checklist_ids": dangling,
        "source_evidence": evidence,
        "observed_autoStep_occurrences": evidence["autoStep_identifier_occurrences"],
        "note": "startAuto definition counts as one call-pattern match; no other call exists. Original files are read-only here.",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    sys.exit(main())
