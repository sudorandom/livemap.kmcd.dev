#!/usr/bin/env python3
"""Export website soundtrack catalog metadata from music/tracks/*.csd and music/out/*.mp3.

Generates:
  - site/public/soundtracks.json   (consumed dynamically by site/public/player.js)
  - site/functions/audio/tracks.js (consumed by Cloudflare Pages Functions R2 proxy)
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CSD_DIR = ROOT / "music" / "tracks"
DEFAULT_MP3_DIR = ROOT / "music" / "out"
DEFAULT_JSON_OUT = ROOT / "site" / "public" / "soundtracks.json"
DEFAULT_FN_OUT = ROOT / "site" / "functions" / "audio" / "tracks.js"

STYLE_META: dict[str, tuple[str, str]] = {
    "synthwave": ("Synthwave", "is-chill"),
    "chillwave": ("Chillwave", "is-chill"),
    "dreamwave": ("Dreamwave", "is-lofi"),
    "outrun_chill": ("Outrun Chill", "is-chill"),
    "deep_house": ("Deep House", "is-house"),
    "ambient": ("Ambient", "is-ambient"),
    "synth_lofi": ("Lo-Fi Synth", "is-lofi"),
    "lofi_girl": ("Lo-Fi Study", "is-lofi"),
    "lofi_boy": ("Nocturnal Lo-Fi", "is-lofi"),
    "chill_beats": ("Chill Beats", "is-chill"),
    "downtempo": ("Downtempo", "is-lofi"),
    "smooth_jazz": ("Smooth Jazz", "is-jazz"),
    "acid_house": ("Acid House", "is-acid"),
    "tech_noir": ("Tech Noir", "is-acid"),
    "hacker": ("Hacker Synth", "is-hacker"),
    "suspense": ("Suspense", "is-suspense"),
}

STYLE_SORT_ORDER = [
    "synthwave",
    "chillwave",
    "dreamwave",
    "outrun_chill",
    "deep_house",
    "ambient",
    "chill_beats",
    "lofi_girl",
    "lofi_boy",
    "synth_lofi",
    "downtempo",
    "smooth_jazz",
    "acid_house",
    "tech_noir",
    "hacker",
    "suspense",
]


def parse_csd_meta(csd_path: Path) -> dict[str, str]:
    meta: dict[str, str] = {
        "title": csd_path.stem.replace("_", " "),
        "genre": "Electronic / Ambient",
        "style": "electronic",
        "bpm": "120",
        "source": csd_path.name,
    }
    text = csd_path.read_text(encoding="utf-8")
    for line in text.splitlines():
        m = re.match(r"^\s*;\s*@meta\s+(\w+)\s*:\s*(.+?)\s*$", line)
        if m:
            key = m.group(1).lower()
            if key != "key":  # Deliberately omit musical key from public site metadata
                meta[key] = m.group(2)
        elif "<CsScore>" in line:
            break
    return meta


def estimate_csd_duration_sec(csd_path: Path, bpm: int) -> int:
    text = csd_path.read_text(encoding="utf-8")
    max_beat = 0.0
    in_score = False
    for line in text.splitlines():
        if "<CsScore>" in line:
            in_score = True
            continue
        if "</CsScore>" in line:
            break
        if not in_score:
            continue
        m = re.match(r'^\s*i\s+"[^"]+"\s+([0-9.]+)\s+([0-9.]+)', line)
        if m:
            end_beat = float(m.group(1)) + float(m.group(2))
            if end_beat > max_beat:
                max_beat = end_beat
    if max_beat <= 0:
        return 300
    return max(30, int(round(max_beat * 60.0 / max(40, bpm) + 6.0)))


def probe_mp3(mp3_path: Path) -> tuple[int, int] | None:
    if not mp3_path.exists():
        return None
    size_bytes = mp3_path.stat().st_size
    if size_bytes < 1024:
        return None
    dur_sec = 0
    if shutil.which("ffprobe"):
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(mp3_path),
            ],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0:
            try:
                dur_sec = int(round(float(proc.stdout.strip())))
            except ValueError:
                dur_sec = 0
    return (dur_sec, size_bytes)


def format_size(size_bytes: int) -> str:
    mb = size_bytes / (1024.0 * 1024.0)
    if mb >= 10.0:
        return f"{mb:.0f} MB"
    return f"{mb:.1f} MB"


def build_catalog(csd_dir: Path, mp3_dir: Path) -> list[dict]:
    tracks = []
    for csd in sorted(csd_dir.glob("*.csd")):
        slug = csd.stem
        meta = parse_csd_meta(csd)
        style = meta.get("style", "electronic")
        bpm = int(re.sub(r"[^0-9]", "", meta.get("bpm", "120")) or "120")
        style_label, badge_class = STYLE_META.get(
            style, (meta["genre"].split("/")[0].strip() or "Electronic", "is-house")
        )
        if "suite" in meta["title"].lower() and style == "deep_house":
            style_label = "Ambient House"
        elif "suite" in meta["title"].lower() and style == "suspense":
            style_label = "Suspense Suite"

        probed = probe_mp3(mp3_dir / f"{slug}.mp3")
        if probed:
            dur_sec, size_bytes = probed
            if dur_sec <= 0:
                dur_sec = estimate_csd_duration_sec(csd, bpm)
            size_label = format_size(size_bytes)
        else:
            dur_sec = estimate_csd_duration_sec(csd, bpm)
            # Estimate 192 kbps MP3 size when not yet rendered locally
            size_label = format_size(int(dur_sec * 192_000 / 8))

        tracks.append(
            {
                "slug": slug,
                "title": meta["title"],
                "genre": meta["genre"],
                "style": style,
                "styleLabel": style_label,
                "badgeClass": badge_class,
                "bpm": bpm,
                "durationSec": dur_sec,
                "sizeLabel": size_label,
                "source": meta.get("source", csd.name),
            }
        )

    def sort_key(item: dict) -> tuple[int, str]:
        try:
            idx = STYLE_SORT_ORDER.index(item["style"])
        except ValueError:
            idx = len(STYLE_SORT_ORDER)
        return (idx, item["title"].lower())

    tracks.sort(key=sort_key)
    return tracks


def write_outputs(tracks: list[dict], json_out: Path, fn_out: Path) -> None:
    json_out.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "album": "BGP Live Stream Sessions",
        "artist": "livemap.kmcd.dev",
        "count": len(tracks),
        "tracks": tracks,
    }
    json_out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    fn_out.parent.mkdir(parents=True, exist_ok=True)
    filenames = sorted(f"{t['slug']}.mp3" for t in tracks)
    lines = [
        "// Auto-generated by music/export_catalog.py from music/tracks/*.csd.",
        "// Do not edit by hand; run `just music-metadata` or `just music` to update.",
        "export const ALLOWED_TRACKS = new Set([",
        *[f"  '{name}'," for name in filenames],
        "]);",
        "",
    ]
    fn_out.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Export soundtrack metadata for the website from .csd sources.")
    parser.add_argument("--csd-dir", default=str(DEFAULT_CSD_DIR))
    parser.add_argument("--mp3-dir", default=str(DEFAULT_MP3_DIR))
    parser.add_argument("--json-out", default=str(DEFAULT_JSON_OUT))
    parser.add_argument("--fn-out", default=str(DEFAULT_FN_OUT))
    args = parser.parse_args()

    csd_dir = Path(args.csd_dir).resolve()
    mp3_dir = Path(args.mp3_dir).resolve()
    json_out = Path(args.json_out).resolve()
    fn_out = Path(args.fn_out).resolve()

    tracks = build_catalog(csd_dir, mp3_dir)
    if not tracks:
        print(f"No .csd files found in {csd_dir}", file=sys.stderr)
        return 1

    write_outputs(tracks, json_out, fn_out)
    print(f"Exported {len(tracks)} soundtracks -> {json_out.relative_to(ROOT)} and {fn_out.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
