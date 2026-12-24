#!/usr/bin/env python3
"""Render standard Csound (.csd) files in parallel, apply two-pass linear
EBU R128 loudness normalization to 192 kbps 44.1 kHz stereo MP3 with full
ID3v2.3 + ID3v1 tags, and verify full-duration audio continuity and clean
quiet endings.
"""

import argparse
import concurrent.futures
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def parse_csd_meta(csd_path: Path) -> dict[str, str]:
    meta: dict[str, str] = {}
    with csd_path.open("r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s.startswith("; @meta "):
                rest = s[len("; @meta ") :]
                if ":" in rest:
                    k, v = rest.split(":", 1)
                    meta[k.strip().lower()] = v.strip()
            elif s.startswith("<CsScore>"):
                break
    stem = csd_path.stem
    meta.setdefault("title", stem.replace("_", " "))
    meta.setdefault("genre", "Electronic / Ambient")
    meta.setdefault("style", "electronic")
    meta.setdefault("bpm", "120")
    meta.setdefault("key", "Cm")
    meta.setdefault("source", csd_path.name)
    return meta


def render_csound(csd_path: Path, wav_path: Path) -> None:
    cmd = [
        "csound",
        "-W",
        "-3",
        "-m0",
        "-d",
        "-o",
        str(wav_path),
        str(csd_path),
    ]
    res = subprocess.run(cmd, cwd=str(csd_path.parent), capture_output=True, text=True)
    if res.returncode != 0 or not wav_path.exists() or wav_path.stat().st_size < 44100:
        raise RuntimeError(f"csound failed for {csd_path.name} (rc={res.returncode}):\n{res.stderr}\n{res.stdout}")


def encode_mp3(
    wav_path: Path,
    mp3_path: Path,
    meta: dict[str, str],
    track_num: int,
    track_total: int,
    target_lufs: float,
) -> None:
    # Pass 1: measure loudness stats
    p1 = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(wav_path),
            "-af",
            f"loudnorm=I={target_lufs:.1f}:TP=-1.0:LRA=11:print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.S)
    if not m:
        raise RuntimeError(f"Could not parse loudnorm JSON for {wav_path.name}")
    st = json.loads(m.group(0))
    ln = (
        f"loudnorm=I={target_lufs:.1f}:TP=-1.0:LRA=11:"
        f"measured_I={st['input_i']}:measured_LRA={st['input_lra']}:"
        f"measured_TP={st['input_tp']}:measured_thresh={st['input_thresh']}:"
        f"offset={st['target_offset']}:linear=true"
    )

    bpm_int = str(int(round(float(meta.get("bpm", "120")))))
    comment = (
        f"Style: {meta['style']} | Key: {meta['key']} | "
        f"{bpm_int} BPM | Engine: Csound 7 | Source: {meta['source']}"
    )

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(wav_path),
            "-af",
            ln,
            "-ar",
            "44100",
            "-ac",
            "2",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            "-id3v2_version",
            "3",
            "-write_id3v1",
            "1",
            "-metadata",
            f"title={meta['title']}",
            "-metadata",
            "artist=livemap.kmcd.dev",
            "-metadata",
            "album_artist=livemap.kmcd.dev",
            "-metadata",
            "album=BGP Live Stream Sessions",
            "-metadata",
            f"genre={meta['genre']}",
            "-metadata",
            f"track={track_num}/{track_total}",
            "-metadata",
            "date=2026",
            "-metadata",
            f"TBPM={bpm_int}",
            "-metadata",
            f"TKEY={meta['key']}",
            "-metadata",
            f"comment={comment}",
            str(mp3_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )


def verify_mp3(mp3_path: Path) -> tuple[bool, float, float, float, str, list[int]]:
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(mp3_path), "-f", "s16le", "-ac", "2", "-ar", "44100", "-"],
        capture_output=True,
        check=True,
    ).stdout
    nframes = len(pcm) // 4
    dur = nframes / 44100.0
    total_secs = int(dur)

    min_body = 0.0
    silent_secs: list[int] = []
    end_active = max(3, total_secs - 13)
    for s in range(2, end_active):
        chunk = pcm[s * 44100 * 4 : (s + 1) * 44100 * 4]
        sq = 0.0
        cnt = 0
        for off in range(0, len(chunk) - 3, 40):
            l, r = struct.unpack_from("<hh", chunk, off)
            sq += (l / 32768.0) ** 2 + (r / 32768.0) ** 2
            cnt += 2
        rms = math.sqrt(sq / max(1, cnt))
        db = 20.0 * math.log10(max(rms, 1e-9))
        if db < min_body:
            min_body = db
        if db < -52.0:
            silent_secs.append(s)

    tail_chunk = pcm[max(0, len(pcm) - 44100 * 2) :]
    tail_sq = 0.0
    tail_cnt = 0
    for off in range(0, len(tail_chunk) - 3, 40):
        l, r = struct.unpack_from("<hh", tail_chunk, off)
        tail_sq += (l / 32768.0) ** 2 + (r / 32768.0) ** 2
        tail_cnt += 2
    tail_db = 20.0 * math.log10(max(math.sqrt(tail_sq / max(1, tail_cnt)), 1e-9))

    chk = subprocess.run(
        ["ffmpeg", "-i", str(mp3_path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    )
    kept = [
        line.strip()
        for line in chk.stderr.splitlines()
        if any(line.strip().startswith(k) for k in ("I:", "LRA:", "Peak:"))
    ][-3:]
    ok = (len(silent_secs) == 0) and (tail_db < -38.0)
    return ok, dur, min_body, tail_db, " | ".join(kept), silent_secs


INCLUDE_RE = re.compile(r'^\s*#include\s+"([^"]+)"')


def collect_dependencies(csd_path: Path) -> list[Path]:
    """Return csd_path plus all transitively #included local files."""
    seen: set[Path] = set()
    stack: list[Path] = [csd_path.resolve()]
    deps: list[Path] = []
    while stack:
        cur = stack.pop()
        if cur in seen or not cur.is_file():
            continue
        seen.add(cur)
        deps.append(cur)
        try:
            text = cur.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for line in text.splitlines():
            m = INCLUDE_RE.match(line)
            if m:
                inc = (cur.parent / m.group(1)).resolve()
                if inc not in seen and inc.is_file():
                    stack.append(inc)
    return deps


def is_up_to_date(csd_path: Path, mp3_path: Path) -> bool:
    if not mp3_path.exists() or mp3_path.stat().st_size <= 100_000:
        return False
    mp3_mtime = mp3_path.stat().st_mtime
    for dep in collect_dependencies(csd_path):
        if dep.stat().st_mtime > mp3_mtime:
            return False
    return True


def process_one(
    csd_path: Path,
    out_dir: Path,
    tmp_dir: Path,
    track_num: int,
    track_total: int,
    target_lufs: float,
    force: bool,
) -> tuple[bool, float, str]:
    mp3_path = out_dir / f"{csd_path.stem}.mp3"
    if not force and is_up_to_date(csd_path, mp3_path):
        return True, 0.0, f"SKIP {mp3_path.name} (up to date)"

    meta = parse_csd_meta(csd_path)
    wav_path = tmp_dir / f"{csd_path.stem}.wav"
    try:
        render_csound(csd_path, wav_path)
        encode_mp3(wav_path, mp3_path, meta, track_num, track_total, target_lufs)
        ok, dur, min_body, tail_db, summary, silent = verify_mp3(mp3_path)
        mins, secs = int(dur) // 60, int(dur) % 60
        if not ok:
            return (
                False,
                dur,
                f"FAIL {mp3_path.name} ({mins}:{secs:02d}) min_body={min_body:.1f} tail={tail_db:.1f} silent={silent}",
            )
        return (
            True,
            dur,
            f"OK   {mp3_path.name:<32s} ({meta['style']:<10s} {meta['bpm']:>3s} BPM {mins:2d}:{secs:02d}) | {summary}",
        )
    finally:
        if wav_path.exists():
            wav_path.unlink()


def main() -> int:
    parser = argparse.ArgumentParser(description="Render Csound (.csd) tracks to loudness-matched MP3s.")
    parser.add_argument("--in", dest="in_dir", default=str(ROOT / "tracks"), help="Directory of .csd files")
    parser.add_argument("--out", default=str(ROOT / "out"), help="Output directory for MP3 files")
    parser.add_argument("--track", default="", help="Render only .csd files whose name contains this substring")
    parser.add_argument("--lufs", type=float, default=-13.5, help="Target EBU R128 loudness in LUFS")
    parser.add_argument("--workers", type=int, default=os.cpu_count() or 4, help="Parallel render workers")
    parser.add_argument("--force", action="store_true", help="Overwrite existing MP3s")
    args = parser.parse_args()

    if not shutil.which("csound"):
        print("ERROR: csound not found on PATH (install with: brew install csound)", file=sys.stderr)
        return 1
    if not shutil.which("ffmpeg"):
        print("ERROR: ffmpeg not found on PATH", file=sys.stderr)
        return 1

    in_dir = Path(args.in_dir).resolve()
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    csds = sorted(in_dir.glob("*.csd"))
    if args.track:
        needle = args.track.lower()
        csds = [p for p in csds if needle in p.stem.lower()]
    if not csds:
        print(f"No .csd files found in {in_dir}", file=sys.stderr)
        return 1

    workers = max(1, min(args.workers, len(csds)))
    print(f"Rendering {len(csds)} Csound .csd track(s) into {out_dir} using {workers} workers...")
    t0 = time.time()
    failed = 0
    total_sec = 0.0

    with tempfile.TemporaryDirectory(prefix="livemap-csound-") as tmp:
        tmp_dir = Path(tmp)
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [
                ex.submit(process_one, csd, out_dir, tmp_dir, i + 1, len(csds), args.lufs, args.force)
                for i, csd in enumerate(csds)
            ]
            done = 0
            for fut in concurrent.futures.as_completed(futs):
                done += 1
                try:
                    ok, dur, msg = fut.result()
                except Exception as exc:
                    failed += 1
                    print(f"  [{done:3d}/{len(csds)}] ERR  {exc}", file=sys.stderr)
                    continue
                total_sec += dur
                if not ok:
                    failed += 1
                    print(f"  [{done:3d}/{len(csds)}] {msg}", file=sys.stderr)
                else:
                    print(f"  [{done:3d}/{len(csds)}] {msg}")

    elapsed = int(time.time() - t0)
    print(f"\nFinished {len(csds) - failed}/{len(csds)} tracks ({total_sec / 3600.0:.2f} hours rendered) in {elapsed}s.")
    if not failed and in_dir == (ROOT / "tracks").resolve():
        export_script = ROOT / "export_catalog.py"
        if export_script.exists():
            subprocess.run(
                [sys.executable, str(export_script), "--csd-dir", str(in_dir), "--mp3-dir", str(out_dir)],
                check=False,
            )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
