#!/usr/bin/env python3
"""Generate standard, standalone Csound (.csd) track files!

Supports:
  1. Emitting the 10 curated signature tracks into music/tracks/
     (including 4 Mr. Robot-inspired suspense tracks and two ~10-min suites).
  2. Emitting a deterministic 5-10+ hour catalog of varied .csd files
     across all 6 styles (deep_house, tech_noir, synth_lofi, acid_house,
     downtempo, suspense), ~80% around 5 minutes and ~20% 10-14 minute
     three-act suites.

Every generated .csd file is 100% standard Csound that can be rendered
directly with `csound -W -o track.wav track.csd` or played live with
`csound -odac track.csd`.
"""

import argparse
import math
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent

NOTE_PC = {
    "C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4,
    "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9,
    "A#": 10, "Bb": 10, "B": 11,
}
PC_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

CHORD_INTERVALS = {
    "": [0, 4, 7, 12, 16],
    "m": [0, 3, 7, 12, 15],
    "m7": [0, 7, 10, 15, 19],
    "m9": [0, 7, 10, 14, 15],
    "m11": [0, 7, 10, 14, 17],
    "Maj7": [0, 7, 11, 16, 19],
    "Maj9": [0, 7, 11, 14, 16],
    "6": [0, 7, 9, 12, 16],
    "6/9": [0, 7, 9, 14, 16],
    "add9": [0, 7, 12, 14, 16],
    "sus2": [0, 7, 12, 14, 19],
    "7": [0, 7, 10, 12, 16],
    "9": [0, 7, 10, 14, 16],
    "13": [0, 10, 14, 16, 21],
    "7sus4": [0, 7, 10, 12, 17],
    "7b13": [0, 7, 10, 13, 16],
    "m7b5": [0, 6, 10, 14, 15],
    "5": [0, 7, 12, 19, 24],
    "mb2": [0, 1, 7, 12, 15],
    "mb6": [0, 3, 7, 8, 14],
    "tritone": [0, 6, 7, 12, 15],
}

SCALE_IVS = {
    "minor": [0, 2, 3, 5, 7, 8, 10],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
}


def parse_note(s: str) -> int:
    s = s.strip()
    nlen = 2 if len(s) >= 3 and s[1] in "#b" else 1
    pc = NOTE_PC[s[:nlen]]
    octv = int(s[nlen:])
    return (octv + 1) * 12 + pc


def parse_chord(sym: str) -> tuple[int, list[int]]:
    raw = sym.strip()
    bass_override = None
    base = raw
    if "/" in raw:
        lhs, rhs = raw.rsplit("/", 1)
        if rhs in NOTE_PC:
            bass_override = NOTE_PC[rhs]
            base = lhs
    nlen = 2 if len(base) >= 2 and base[1] in "#b" else 1
    root_pc = NOTE_PC[base[:nlen]]
    qual = base[nlen:]
    ivs = CHORD_INTERVALS.get(qual, CHORD_INTERVALS["m9"])

    bpc = bass_override if bass_override is not None else root_pc
    bass = 36 + bpc
    if bass > 46:
        bass -= 12
    if bass < 33:
        bass += 12

    roct = 48 + root_pc
    if roct > 56:
        roct -= 12
    notes = [roct + iv for iv in ivs[:5]]
    return bass, notes


def voice_lead(chord_syms: list[str], center: float = 60.0) -> list[tuple[int, list[int]]]:
    parsed = [parse_chord(s) for s in chord_syms]
    out: list[tuple[int, list[int]]] = []
    for i, (bass, notes) in enumerate(parsed):
        ns = list(notes)
        if i > 0:
            for k in range(1, len(ns)):
                best = ns[k]
                bd = abs(best - center)
                for sh in (-12, 12):
                    c = ns[k] + sh
                    if 48 <= c <= 72 and abs(c - center) < bd:
                        bd = abs(c - center)
                        best = c
                ns[k] = best
            ns.sort()
        out.append((bass, ns[:5]))
    return out


def flatten_chord_table(chords: list[tuple[int, list[int]]]) -> str:
    vals: list[str] = []
    for bass, notes in chords:
        vals.append(str(bass))
        for n in notes[:5]:
            vals.append(str(n))
    return " ".join(vals)


def scale_midi(tonic: int, mode: str, deg: int, oct_off: int = 0) -> int:
    ivs = SCALE_IVS[mode]
    d = deg - 1
    o = oct_off
    while d < 0:
        d += 7
        o -= 1
    while d >= 7:
        d -= 7
        o += 1
    return tonic + o * 12 + ivs[d]


STYLE_DEFAULTS = {
    "deep_house": dict(
        genre="Deep House / Electronica", kit=0, drum_mode=1,
        pad_cut=880, pad_form=0.56, arp_cut=500, arp_res=0.36,
        bass_cut=220, bass_env=1450, bass_res=0.44, lead_cut=1850,
        rev_dec=0.85, rev_damp=5200, del_fb=0.46, sc_pad=0.44, sc_bass=0.34,
        tape_wow=0.0, tape_dust=0.0, tilt=-0.2, lp=16500,
    ),
    "tech_noir": dict(
        genre="Dark Synth / Electronic", kit=1, drum_mode=3,
        pad_cut=680, pad_form=0.14, arp_cut=260, arp_res=0.46,
        bass_cut=155, bass_env=720, bass_res=0.36, lead_cut=1680,
        rev_dec=0.86, rev_damp=4400, del_fb=0.48, sc_pad=0.35, sc_bass=0.26,
        tape_wow=0.22, tape_dust=0.0, tilt=-0.5, lp=15000,
    ),
    "synth_lofi": dict(
        genre="Lo-Fi Synth", kit=2, drum_mode=5,
        pad_cut=620, pad_form=0.18, arp_cut=380, arp_res=0.28,
        bass_cut=165, bass_env=380, bass_res=0.20, lead_cut=1480,
        rev_dec=0.83, rev_damp=3600, del_fb=0.42, sc_pad=0.26, sc_bass=0.18,
        tape_wow=1.30, tape_dust=0.0080, tilt=-1.6, lp=12500,
    ),
    "acid_house": dict(
        genre="Progressive Acid House", kit=0, drum_mode=1,
        pad_cut=920, pad_form=0.44, arp_cut=580, arp_res=0.34,
        bass_cut=210, bass_env=1850, bass_res=0.54, lead_cut=1850,
        rev_dec=0.85, rev_damp=5400, del_fb=0.45, sc_pad=0.48, sc_bass=0.34,
        tape_wow=0.0, tape_dust=0.0, tilt=-0.2, lp=16500,
    ),
    "downtempo": dict(
        genre="Ambient Lo-Fi / Downtempo", kit=3, drum_mode=6,
        pad_cut=700, pad_form=0.25, arp_cut=340, arp_res=0.38,
        bass_cut=160, bass_env=500, bass_res=0.24, lead_cut=1600,
        rev_dec=0.85, rev_damp=4000, del_fb=0.46, sc_pad=0.28, sc_bass=0.20,
        tape_wow=0.88, tape_dust=0.0052, tilt=-1.1, lp=14200,
    ),
    "suspense": dict(
        genre="Dark Synth / Suspense", kit=1, drum_mode=9,
        pad_cut=540, pad_form=0.08, arp_cut=230, arp_res=0.54,
        bass_cut=165, bass_env=1350, bass_res=0.44, lead_cut=1520,
        rev_dec=0.89, rev_damp=4200, del_fb=0.52, sc_pad=0.34, sc_bass=0.24,
        tape_wow=0.20, tape_dust=0.0, tilt=-0.6, lp=14800,
    ),
    "chill_beats": dict(
        genre="Chill Beats / Space Hop", kit=2, drum_mode=5,
        pad_cut=760, pad_form=0.34, arp_cut=460, arp_res=0.32,
        bass_cut=175, bass_env=520, bass_res=0.26, lead_cut=1640,
        rev_dec=0.86, rev_damp=4200, del_fb=0.48, sc_pad=0.34, sc_bass=0.24,
        tape_wow=0.42, tape_dust=0.0028, tilt=-0.7, lp=14800,
    ),
    "lofi_girl": dict(
        genre="Lo-Fi Study Beats", kit=2, drum_mode=5,
        pad_cut=580, pad_form=0.20, arp_cut=340, arp_res=0.24,
        bass_cut=150, bass_env=320, bass_res=0.18, lead_cut=1340,
        rev_dec=0.82, rev_damp=3200, del_fb=0.40, sc_pad=0.24, sc_bass=0.16,
        tape_wow=1.45, tape_dust=0.0095, tilt=-1.9, lp=11600,
    ),
    "lofi_boy": dict(
        genre="Nocturnal Lo-Fi", kit=3, drum_mode=6,
        pad_cut=540, pad_form=0.16, arp_cut=310, arp_res=0.30,
        bass_cut=148, bass_env=390, bass_res=0.22, lead_cut=1380,
        rev_dec=0.87, rev_damp=3400, del_fb=0.46, sc_pad=0.28, sc_bass=0.20,
        tape_wow=1.18, tape_dust=0.0072, tilt=-1.5, lp=12200,
    ),
    "smooth_jazz": dict(
        genre="Smooth Jazz / Fusion", kit=3, drum_mode=6,
        pad_cut=820, pad_form=0.42, arp_cut=480, arp_res=0.22,
        bass_cut=190, bass_env=620, bass_res=0.20, lead_cut=1780,
        rev_dec=0.84, rev_damp=4800, del_fb=0.38, sc_pad=0.18, sc_bass=0.12,
        tape_wow=0.18, tape_dust=0.0012, tilt=-0.35, lp=15800,
    ),
    "hacker": dict(
        genre="Cyberpunk / Dark Electro", kit=1, drum_mode=10,
        pad_cut=620, pad_form=0.12, arp_cut=420, arp_res=0.58,
        bass_cut=195, bass_env=1680, bass_res=0.52, lead_cut=1920,
        rev_dec=0.84, rev_damp=4900, del_fb=0.46, sc_pad=0.44, sc_bass=0.32,
        tape_wow=0.08, tape_dust=0.0, tilt=-0.25, lp=16200,
    ),
}

BASS_PRESETS = {
    "bubbling": (
        "0 0 1.5 0.90 0.10  3 0 1.2 0.78 0.30  6 12 1.6 0.82 0.65  8 0 1.4 0.85 0.10  11 7 1.2 0.74 0.40  14 10 1.5 0.80 0.50",
        "0 0 1.5 0.92 0.20  3 0 1.2 0.76 0.20  6 7 1.4 0.82 0.45   10 12 1.5 0.88 0.75  12 10 1.2 0.75 0.30  14 7 1.6 0.80 0.35",
    ),
    "offbeat_deep": (
        "0 0 2.2 0.90 0.15  6 0 1.8 0.82 0.35  10 7 2.0 0.80 0.45  14 12 1.5 0.84 0.55",
        "0 0 2.2 0.90 0.15  6 12 1.6 0.84 0.55  10 10 1.8 0.78 0.30  14 7 1.8 0.82 0.35",
    ),
    "rolling_acid": (
        "0 0 0.9 0.90 0.15  2 0 0.8 0.72 0.00  3 12 1.3 0.86 0.75  4 0 0.9 0.78 0.00  6 7 1.2 0.84 0.55  8 0 0.9 0.86 0.10  10 10 1.4 0.88 0.85  11 12 0.8 0.82 0.40  12 0 0.9 0.76 0.00  14 7 1.3 0.84 0.60",
        "0 0 0.9 0.90 0.15  2 0 0.8 0.72 0.00  3 12 1.3 0.86 0.75  4 0 0.9 0.78 0.00  6 10 1.2 0.84 0.65  8 0 0.9 0.86 0.10  10 7 1.4 0.86 0.75  12 0 0.9 0.78 0.10  14 12 1.3 0.86 0.70",
    ),
    "moog_sustained": (
        "0 0 11.5 0.90 0.25  12 7 3.8 0.78 0.15",
        "0 0 7.5 0.90 0.20   8 0 5.5 0.85 0.10  14 12 1.8 0.72 0.45",
    ),
    "mellow_sub": (
        "0 0 6.5 0.86 0.00  7 0 3.0 0.70 0.00  10 0 5.2 0.78 0.00",
        "0 0 6.5 0.86 0.00  7 0 3.0 0.70 0.00  10 7 5.2 0.78 0.00",
    ),
    "warm_down": (
        "0 0 9.5 0.86 0.15  10 0 5.5 0.78 0.10",
        "0 0 6.5 0.85 0.10  10 7 5.5 0.74 0.20",
    ),
    "suspense_pulse": (
        "0 0 0.9 0.92 0.35  2 0 0.8 0.74 0.10  3 0 0.9 0.86 0.55  4 0 0.9 0.78 0.15  6 1 1.0 0.88 0.75  8 0 0.9 0.90 0.30  10 0 0.8 0.74 0.10  11 7 1.0 0.86 0.65  14 1 1.2 0.84 0.70",
        "0 0 0.9 0.92 0.35  2 0 0.8 0.74 0.10  3 12 0.9 0.88 0.70  4 0 0.9 0.78 0.15  6 7 1.0 0.84 0.50  8 0 0.9 0.90 0.30  10 8 1.1 0.86 0.65  12 7 0.9 0.80 0.35  14 1 1.2 0.88 0.80",
    ),
    "deep_stealth": (
        "0 0 13.5 0.90 0.25",
        "0 0 9.5 0.88 0.20  10 1 5.5 0.82 0.50",
    ),
    "space_hop": (
        "0 0 4.2 0.88 0.12  6 7 2.4 0.74 0.18  10 0 3.8 0.82 0.10  14 10 1.8 0.72 0.22",
        "0 0 4.2 0.88 0.12  6 12 2.2 0.76 0.22  10 7 3.6 0.80 0.14  14 5 1.8 0.74 0.18",
    ),
    "walking_jazz": (
        "0 0 3.4 0.84 0.08  4 4 3.2 0.76 0.10  8 7 3.4 0.80 0.12  12 11 3.2 0.74 0.15",
        "0 0 3.4 0.84 0.08  4 7 3.2 0.78 0.10  8 9 3.4 0.80 0.12  12 5 3.2 0.76 0.14",
    ),
    "hacker_drive": (
        "0 0 0.85 0.92 0.30  2 0 0.8 0.78 0.10  3 12 1.1 0.88 0.72  6 7 1.0 0.86 0.55  8 0 0.9 0.90 0.25  10 10 1.2 0.88 0.78  12 0 0.85 0.80 0.15  14 7 1.1 0.86 0.65",
        "0 0 0.85 0.92 0.30  2 0 0.8 0.78 0.10  4 12 1.0 0.88 0.75  6 10 1.1 0.84 0.58  8 0 0.9 0.90 0.25  10 7 1.2 0.88 0.72  12 12 0.9 0.84 0.60  14 10 1.1 0.86 0.68",
    ),
}


def emit_csd(spec: dict, out_path: Path, lib_rel: str = "../lib") -> float:
    """Write a complete, standalone standard Csound .csd file and return its duration in seconds."""
    style = spec["style"]
    cfg = dict(STYLE_DEFAULTS[style])
    cfg.update(spec.get("cfg", {}))

    bpm = float(spec["bpm"])
    swing = float(spec.get("swing", 0.08))
    bpc_beats = int(spec.get("bars_per_chord", 2)) * 4
    arp_stride = int(spec.get("arp_stride", 1))
    arp_oct_up = 1 if spec.get("arp_oct_up", False) else 0
    arp_glass = 1 if spec.get("arp_glass", False) else 0
    arp_cell = spec.get("arp_cell", "0 2 4 3 1 4 2 3")
    bass_p1, bass_p2 = BASS_PRESETS[spec.get("bass_preset", "bubbling")]

    progs = spec["progs"]  # dict name -> list[chord_sym]
    prog_tables = {}
    for pname, syms in progs.items():
        prog_tables[pname] = flatten_chord_table(voice_lead(syms))

    prog_ids = {"A": 10, "B": 11, "C": 12, "End": 13}

    # Build standard Csound score: function tables + tempo + events
    score_lines: list[str] = ["; Function tables (chords, arpeggiator cell, bass grooves)"]
    for pname, vals in prog_tables.items():
        tid = prog_ids[pname]
        score_lines.append(f"f {tid:2d} 0 -{len(vals.split())} -2 {vals}  ; Prog {pname}")
    score_lines.append(f"f 20 0 -{len(arp_cell.split())} -2 {arp_cell}  ; Arp cell")
    score_lines.append(f"f 30 0 -{len(bass_p1.split())} -2 {bass_p1}  ; Bass bar 1")
    score_lines.append(f"f 31 0 -{len(bass_p2.split())} -2 {bass_p2}  ; Bass bar 2")
    score_lines.append("")
    score_lines.append(f"t 0 {bpm:.1f}")
    score_lines.append("")
    cur_beat = 0.0
    resolve_beat = None

    def prog_sym(name: str) -> str:
        return str(prog_ids[name])

    def emit_motif(motif_notes: list[tuple], inst: str, sec_start: float, sec_bars: int) -> None:
        if not motif_notes:
            return
        max_bar = max(int(n[0]) for n in motif_notes)
        period = 4 if max_bar < 4 else (8 if max_bar < 8 else 16)
        for rep in range(0, sec_bars, period):
            for (boff, step16, dur16, midi, vel) in motif_notes:
                if rep + boff >= sec_bars:
                    continue
                sw = 0.25 * swing if (int(step16) % 2 == 1) else 0.0
                when = sec_start + (rep + boff) * 4.0 + step16 * 0.25 + sw
                dur = dur16 * 0.25
                if inst == "SynthLead":
                    score_lines.append(f'i "SynthLead"    {when:8.3f} {dur:6.3f} {midi:2d} {vel:.2f} {cfg["lead_cut"]:.0f} -0.14')
                elif inst == "Rhodes":
                    score_lines.append(f'i "Rhodes"       {when:8.3f} {dur:6.3f} {midi:2d} {vel:.2f} 0.56 0.10')
                elif inst == "GlassPluck":
                    score_lines.append(f'i "GlassPluck"   {when:8.3f} {dur + 1.2:6.3f} {midi:2d} {vel:.2f} 0.18')
                elif inst == "EerieStrings":
                    score_lines.append(f'i "EerieStrings" {when:8.3f} {dur:6.3f} {midi:2d} {vel:.2f}')

    motifs = spec.get("motifs", {})

    for sec in spec["sections"]:
        bars = sec["bars"]
        dur_b = bars * 4.0
        name = sec["name"]
        score_lines.append(f"; --- {name} ({bars} bars) ---")

        if sec.get("resolve"):
            resolve_beat = cur_beat
            score_lines.append(
                f'i "ResolveEnd"   {cur_beat:8.3f} {dur_b:6.2f} 13 {cfg["pad_cut"]:.0f} {cfg["pad_form"]:.2f} {arp_glass} {cfg["kit"]}'
            )
            cur_beat += dur_b
            continue

        c0, c1 = sec.get("cutoff", (0.92, 0.92))
        score_lines.append(f'i "Macro"        {cur_beat:8.3f} {dur_b:6.2f} {c0:.2f} {c1:.2f}')

        if sec.get("impact"):
            score_lines.append(f'i "SubImpact"    {cur_beat:8.3f} 4.00 0.92')
        if sec.get("down"):
            score_lines.append(f'i "NoiseSweep"   {cur_beat:8.3f} 7.20 0.18 3600 240')
        if sec.get("riser", 0) > 0:
            rb = sec["riser"] * 4.0
            score_lines.append(f'i "NoiseSweep"   {cur_beat + dur_b - rb:8.3f} {rb:6.2f} 0.22 220 4600')

        # Handle multi-progression sections like "B,A,A" in 8-bar (32-beat) chunks
        prog_list = [p.strip() for p in sec.get("prog", "A").split(",")]
        if len(prog_list) == 1:
            chunks = [(cur_beat, dur_b, prog_list[0])]
        else:
            chunks = []
            off = 0.0
            idx = 0
            while off < dur_b - 0.01:
                cd = min(32.0, dur_b - off)
                chunks.append((cur_beat + off, cd, prog_list[idx % len(prog_list)]))
                off += cd
                idx += 1

        for cb, cd, pname in chunks:
            ptab = prog_sym(pname)
            if sec.get("pad", 0) > 0:
                score_lines.append(
                    f'i "ChordPad"     {cb:8.3f} {cd:6.2f} {ptab} {bpc_beats} {sec["pad"] * 0.72:.2f} {cfg["pad_cut"]:.0f} {cfg["pad_form"]:.2f}'
                )
            if sec.get("drone", 0) > 0:
                score_lines.append(f'i "DroneBed"     {cb:8.3f} {cd:6.2f} {ptab} {sec["drone"]:.2f}')
            if sec.get("rhodes", 0) > 0:
                score_lines.append(
                    f'i "RhodesComp"   {cb:8.3f} {cd:6.2f} {ptab} {bpc_beats} {sec["rhodes"] * 0.74:.2f} {swing:.2f} 0.48'
                )
            if sec.get("bass", 0) > 0:
                score_lines.append(
                    f'i "BassSeq"      {cb:8.3f} {cd:6.2f} {ptab} {bpc_beats} 30 31 {sec["bass"]:.2f} {cfg["bass_cut"]:.0f} {cfg["bass_env"]:.0f} {cfg["bass_res"]:.2f} {swing:.2f}'
                )
            if sec.get("arp", 0) > 0:
                thin = 1 if (sec.get("drums") == "strip" or "intro" in name or "outro" in name) else 0
                score_lines.append(
                    f'i "ArpSeq"       {cb:8.3f} {cd:6.2f} {ptab} {bpc_beats} 20 {arp_stride} {sec["arp"]:.2f} {cfg["arp_cut"]:.0f} {cfg["arp_res"]:.2f} {swing:.2f} {arp_oct_up} {arp_glass} {thin}'
                )

        # Drums
        d_mode_str = sec.get("drums", "")
        if d_mode_str:
            dmode = cfg["drum_mode"]
            dint = 2
            if d_mode_str == "clock":
                dmode, dint = 7, 1
            elif d_mode_str == "build":
                dmode, dint = 8, 1
            elif d_mode_str == "tension":
                dmode, dint = 9, 2
            elif d_mode_str == "chase":
                dmode, dint = 10, 2
            elif d_mode_str == "core":
                dint = 1
            elif d_mode_str == "strip":
                dint = 0
            score_lines.append(f'i "DrumSeq"      {cur_beat:8.3f} {dur_b:6.2f} {dmode} {dint} {swing:.2f} {cfg["kit"]}')

        # Explicit melodic motifs
        if sec.get("lead"):
            emit_motif(motifs[sec["lead"]], "SynthLead", cur_beat, bars)
        if sec.get("keys"):
            m_inst, m_notes = motifs[sec["keys"]]
            emit_motif(m_notes, m_inst, cur_beat, bars)
        if sec.get("strings"):
            emit_motif(motifs[sec["strings"]], "EerieStrings", cur_beat, bars)

        cur_beat += dur_b

    # Extra 3 beats (~1.5-2s) tail for reverbsc to decay cleanly to silence
    end_beat = cur_beat + 4.0
    score_lines.append(f"e {end_beat:.2f}")

    total_sec = end_beat * (60.0 / bpm)
    tape_fade_sec = (resolve_beat * (60.0 / bpm)) if resolve_beat is not None else max(1.0, total_sec - 8.0)
    del_sec = (15.0 / bpm) * 3.0  # dotted 8th delay

    csd = f"""; @meta title: {spec['title']}
; @meta genre: {cfg['genre']}
; @meta style: {style}
; @meta bpm: {int(round(bpm))}
; @meta key: {spec['key']}
; @meta source: {out_path.name}
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "{lib_rel}/studio.inc"
#include "{lib_rel}/sequencer.inc"

; Track mix & global parameters
giBPM           = {bpm:.2f}
gkDelaySec      = {del_sec:.4f}
gkDelayFb       = {cfg['del_fb']:.2f}
gkRevDecay      = {cfg['rev_dec']:.2f}
gkRevDamp       = {cfg['rev_damp']:.0f}
gkSidePad       = {cfg['sc_pad']:.2f}
gkSideBass      = {cfg['sc_bass']:.2f}
gkTapeWow       = {cfg['tape_wow']:.2f}
gkTapeDust      = {cfg['tape_dust']:.5f}
gkTapeFadeStart = {tape_fade_sec:.2f}
gkWarmthTilt    = {cfg['tilt']:.2f}
gkStyleLp       = {cfg['lp']:.0f}

</CsInstruments>
<CsScore>
{chr(10).join(score_lines)}
</CsScore>
</CsoundSynthesizer>
"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(csd, encoding="utf-8")
    return total_sec


def notes_from_sym(items: list[tuple[int, float, float, str, float]]) -> list[tuple]:
    return [(b, s, d, parse_note(nm), v) for (b, s, d, nm, v) in items]


def signature_specs() -> list[dict]:
    """The 10 hand-authored signature tracks (including 4 Mr. Robot suspense cues and 2 extended suites)."""
    return [
        # 1. Submarine Fiber Pulse (~5:00 Deep House / Hackers spirit)
        dict(
            slug="Submarine_Fiber_Pulse", title="Submarine Fiber Pulse", style="deep_house",
            bpm=122, key="Fm", swing=0.12, bars_per_chord=2, bass_preset="bubbling",
            arp_cell="0 2 4 3 1 4 2 3 0 3 4 2 1 3 4 2", arp_stride=1,
            progs=dict(
                A=["Fm9", "DbMaj9", "AbMaj9", "Eb6/9"],
                B=["Bbm9", "Fm9", "DbMaj9", "C7sus4"],
                C=["AbMaj9", "Eb6/9", "Bbm9", "Fm9"],
                End=["Fm9"],
            ),
            motifs=dict(
                theme_a=notes_from_sym([
                    (0, 0, 5.5, "F4", 0.76), (0, 6, 2.0, "Ab4", 0.72), (0, 8, 6.0, "C5", 0.80),
                    (1, 0, 4.0, "Bb4", 0.72), (1, 6, 4.0, "Ab4", 0.70), (1, 12, 4.0, "G4", 0.68),
                    (2, 0, 6.0, "F4", 0.74), (2, 6, 2.0, "G4", 0.70), (2, 8, 6.0, "Ab4", 0.78),
                    (3, 0, 8.0, "C5", 0.74), (3, 10, 4.0, "Bb4", 0.68),
                    (4, 0, 5.5, "C5", 0.80), (4, 6, 2.0, "Eb5", 0.76), (4, 8, 6.5, "F5", 0.82),
                    (5, 0, 4.5, "Eb5", 0.74), (5, 6, 4.0, "C5", 0.72), (5, 12, 4.0, "Bb4", 0.70),
                    (6, 0, 6.0, "Ab4", 0.74), (6, 8, 6.0, "G4", 0.70), (7, 0, 12.0, "F4", 0.68),
                ]),
                breakdown_keys=("Rhodes", notes_from_sym([
                    (0, 0, 8, "Bb4", 0.68), (0, 10, 6, "C5", 0.62), (1, 0, 12, "Db5", 0.66),
                    (2, 0, 8, "C5", 0.68), (2, 10, 6, "Ab4", 0.60), (3, 0, 12, "G4", 0.64),
                    (4, 0, 8, "F4", 0.66), (4, 10, 6, "Ab4", 0.62), (5, 0, 12, "C5", 0.70),
                    (6, 0, 8, "Bb4", 0.66), (6, 10, 6, "G4", 0.62), (7, 0, 12, "F4", 0.64),
                    (8, 0, 6, "Db5", 0.72), (8, 8, 8, "F5", 0.74), (10, 0, 8, "Eb5", 0.72),
                    (10, 10, 6, "C5", 0.68), (12, 0, 8, "Db5", 0.74), (12, 8, 8, "Eb5", 0.76), (14, 0, 14, "C5", 0.74),
                ])),
                drift_glass=("GlassPluck", notes_from_sym([
                    (0, 0, 6, "C5", 0.68), (0, 8, 6, "Eb5", 0.72), (1, 0, 10, "G5", 0.70),
                    (2, 0, 6, "F5", 0.72), (2, 8, 6, "Eb5", 0.68), (3, 0, 12, "C5", 0.66),
                    (4, 0, 6, "Db5", 0.70), (4, 8, 6, "F5", 0.74), (5, 0, 10, "Eb5", 0.70),
                    (6, 0, 8, "C5", 0.68), (7, 0, 12, "Ab4", 0.66),
                ])),
            ),
            sections=[
                dict(name="intro", bars=12, prog="A", pad=0.72, arp=0.60, cutoff=(0.40, 0.96), riser=2),
                dict(name="groove_a", bars=16, prog="A", drums="core", bass=0.96, pad=0.82, arp=0.90, cutoff=(0.88, 1.00)),
                dict(name="theme_a", bars=24, prog="A", drums="full", bass=1.00, pad=0.86, arp=0.92, lead="theme_a", cutoff=(0.95, 1.08), down=True),
                dict(name="breakdown", bars=16, prog="B", drums="build", pad=1.00, arp=0.86, keys="breakdown_keys", cutoff=(0.64, 1.42), riser=4),
                dict(name="climax_1", bars=24, prog="B,A,A", drums="full", bass=1.00, pad=0.95, arp=1.00, lead="theme_a", cutoff=(1.08, 1.16), down=True),
                dict(name="movement_c", bars=24, prog="C", drums="core", bass=0.90, pad=0.92, rhodes=0.78, keys="drift_glass", cutoff=(0.74, 1.18), riser=4),
                dict(name="climax_2", bars=24, prog="B,A,A", drums="full", bass=1.00, pad=0.96, arp=1.02, lead="theme_a", cutoff=(1.08, 1.18), down=True),
                dict(name="outro", bars=8, prog="A", drums="strip", bass=0.80, pad=0.72, arp=0.62, cutoff=(0.90, 0.34)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 2. Autonomous System Zero (~5:00 Dark Analog Tech-Noir / Mr. Robot spirit)
        dict(
            slug="Autonomous_System_Zero", title="Autonomous System Zero", style="tech_noir",
            bpm=112, key="Dm", swing=0.04, bars_per_chord=2, bass_preset="moog_sustained",
            arp_cell="0 2 1 4 2 3 1 2", arp_stride=1,
            progs=dict(
                A=["Dm9", "Dm9/C", "BbMaj9", "A7sus4"],
                B=["Gm9", "Dm9", "EbMaj9", "A7"],
                C=["BbMaj9", "FMaj9", "Gm9", "A7sus4"],
                End=["Dm9"],
            ),
            motifs=dict(
                mel_keys=("Rhodes", notes_from_sym([
                    (0, 0, 6, "D5", 0.72), (0, 6, 4, "C5", 0.62), (0, 10, 6, "A4", 0.66),
                    (2, 0, 8, "C5", 0.70), (2, 10, 6, "G4", 0.60), (4, 0, 6, "A4", 0.68),
                    (4, 6, 4, "G4", 0.60), (4, 10, 6, "F4", 0.66), (6, 0, 10, "E4", 0.68), (6, 12, 4, "A4", 0.56),
                ])),
                dark_keys=("Rhodes", notes_from_sym([
                    (0, 0, 6, "F5", 0.74), (0, 6, 4, "D5", 0.64), (0, 10, 6, "Bb4", 0.66),
                    (2, 0, 8, "D5", 0.70), (2, 10, 6, "A4", 0.62), (4, 0, 6, "Eb5", 0.74),
                    (4, 6, 4, "D5", 0.65), (4, 10, 6, "Bb4", 0.68), (6, 0, 12, "A4", 0.70),
                ])),
                susp_lead=notes_from_sym([
                    (0, 0, 12, "A4", 0.68), (1, 0, 12, "G4", 0.64), (2, 0, 10, "F4", 0.66),
                    (3, 0, 12, "E4", 0.68), (4, 0, 8, "A4", 0.72), (4, 8, 8, "C5", 0.74),
                    (6, 0, 14, "D5", 0.78), (7, 0, 12, "C5", 0.72),
                ]),
                glass_c=("GlassPluck", notes_from_sym([
                    (0, 0, 8, "F5", 0.68), (1, 0, 8, "E5", 0.64), (2, 0, 8, "C5", 0.66), (3, 0, 10, "A4", 0.64),
                    (4, 0, 8, "D5", 0.70), (5, 0, 8, "C5", 0.66), (6, 0, 8, "A4", 0.68), (7, 0, 12, "E4", 0.64),
                ])),
            ),
            sections=[
                dict(name="intro", bars=8, prog="A", arp=0.74, cutoff=(0.35, 0.70)),
                dict(name="pulse_in", bars=16, prog="A", drums="clock", bass=0.88, pad=0.74, arp=0.88, cutoff=(0.70, 0.94)),
                dict(name="theme_a", bars=24, prog="A", drums="core", bass=0.94, pad=0.84, arp=0.95, keys="mel_keys", cutoff=(0.88, 1.04)),
                dict(name="tension_b", bars=16, prog="B", drums="full", bass=1.00, pad=0.88, arp=1.00, keys="dark_keys", cutoff=(0.98, 1.14)),
                dict(name="suspension", bars=16, prog="C", drums="clock", pad=0.96, arp=0.76, keys="glass_c", lead="susp_lead", cutoff=(0.44, 1.24), riser=4),
                dict(name="climax_1", bars=24, prog="B,A,C", drums="full", bass=1.00, pad=0.94, arp=1.04, keys="dark_keys", lead="susp_lead", cutoff=(1.06, 1.18), down=True),
                dict(name="reprise_a", bars=24, prog="A", drums="full", bass=0.98, pad=0.90, arp=0.98, keys="mel_keys", lead="susp_lead", cutoff=(1.02, 0.90)),
                dict(name="outro", bars=8, prog="A", drums="clock", bass=0.72, pad=0.68, arp=0.60, cutoff=(0.86, 0.28)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 3. Solar Terminator Lo-Fi (~5:05 Nocturnal Synth Lo-Fi)
        dict(
            slug="Solar_Terminator_LoFi", title="Solar Terminator Lo-Fi", style="synth_lofi",
            bpm=86, key="Cm", swing=0.25, bars_per_chord=1, bass_preset="mellow_sub",
            arp_cell="0 1 2 3 4 2 1 3", arp_stride=2, arp_oct_up=True,
            progs=dict(
                A=["Cm9", "AbMaj9", "Fm11", "G7b13"],
                B=["Fm9", "EbMaj9", "Dm7b5", "G7"],
                C=["AbMaj9", "Bb6/9", "Cm9", "EbMaj9"],
                End=["Fm11", "Cm9"],
            ),
            motifs=dict(
                melody=notes_from_sym([
                    (0, 2, 4, "G4", 0.68), (0, 6, 4, "Bb4", 0.64), (0, 10, 6, "C5", 0.72),
                    (1, 2, 5, "D5", 0.72), (1, 8, 6, "C5", 0.66), (2, 0, 4, "Bb4", 0.64),
                    (2, 4, 4, "G4", 0.62), (2, 10, 6, "F4", 0.66), (3, 2, 8, "G4", 0.62),
                    (4, 2, 4, "C5", 0.70), (4, 6, 4, "D5", 0.68), (4, 10, 6, "Eb5", 0.74),
                    (5, 2, 6, "D5", 0.70), (5, 10, 6, "C5", 0.66), (6, 0, 5, "Bb4", 0.68),
                    (6, 6, 4, "Ab4", 0.64), (6, 10, 6, "G4", 0.68), (7, 0, 10, "Eb4", 0.64),
                ]),
                dawn_glass=("GlassPluck", notes_from_sym([
                    (0, 0, 6, "Eb5", 0.64), (0, 8, 6, "G5", 0.68), (1, 0, 10, "F5", 0.66),
                    (2, 0, 6, "D5", 0.64), (2, 8, 6, "Eb5", 0.68), (3, 0, 10, "C5", 0.64),
                    (4, 0, 6, "G5", 0.68), (4, 8, 6, "F5", 0.66), (5, 0, 10, "Eb5", 0.64),
                    (6, 0, 8, "D5", 0.64), (7, 0, 12, "C5", 0.62),
                ])),
            ),
            sections=[
                dict(name="intro", bars=8, prog="A", rhodes=0.88, pad=0.45, cutoff=(0.68, 0.88)),
                dict(name="groove_a", bars=12, prog="A", drums="full", bass=0.92, pad=0.68, rhodes=1.00, cutoff=(0.88, 0.96)),
                dict(name="theme_a", bars=16, prog="A", drums="full", bass=0.95, pad=0.72, rhodes=1.00, arp=0.52, lead="melody", cutoff=(0.94, 1.02)),
                dict(name="bridge_b", bars=16, prog="B", drums="core", bass=0.90, pad=0.78, rhodes=1.00, arp=0.56, cutoff=(0.92, 1.04)),
                dict(name="spotlight", bars=8, prog="C", pad=0.86, rhodes=1.04, keys="dawn_glass", cutoff=(0.80, 0.98)),
                dict(name="movement_c", bars=16, prog="C", drums="core", bass=0.92, pad=0.80, rhodes=1.00, arp=0.58, keys="dawn_glass", cutoff=(0.94, 1.04)),
                dict(name="return_a", bars=24, prog="A", drums="full", bass=0.95, pad=0.74, rhodes=1.00, arp=0.58, lead="melody", cutoff=(0.98, 0.86)),
                dict(name="outro", bars=4, prog="A", drums="strip", bass=0.75, pad=0.64, rhodes=0.88, cutoff=(0.82, 0.55)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 4. Convergence Wave (~5:02 Progressive Acid-Inflected House)
        dict(
            slug="Convergence_Wave", title="Convergence Wave", style="acid_house",
            bpm=124, key="Am", swing=0.08, bars_per_chord=2, bass_preset="rolling_acid",
            arp_cell="0 2 4 3 2 4 1 3", arp_stride=2, arp_oct_up=True,
            progs=dict(
                A=["Am9", "FMaj9", "G6", "Em7"],
                B=["FMaj9", "G6/9", "Am9", "CMaj7/E"],
                C=["Dm9", "Am9", "FMaj9", "E7sus4"],
                End=["Am9"],
            ),
            motifs=dict(
                hook=notes_from_sym([
                    (0, 0, 3, "A4", 0.76), (0, 3, 3, "C5", 0.74), (0, 6, 4, "D5", 0.80), (0, 12, 4, "C5", 0.72),
                    (1, 0, 6, "A4", 0.74), (1, 8, 6, "G4", 0.68), (2, 0, 3, "G4", 0.74), (2, 3, 3, "A4", 0.72),
                    (2, 6, 6, "C5", 0.80), (3, 0, 10, "B4", 0.70), (4, 0, 3, "C5", 0.78), (4, 3, 3, "D5", 0.76),
                    (4, 6, 4, "E5", 0.84), (4, 12, 4, "D5", 0.76), (5, 0, 6, "C5", 0.76), (5, 8, 6, "A4", 0.72),
                    (6, 0, 6, "G4", 0.74), (6, 6, 6, "A4", 0.70), (7, 0, 12, "E4", 0.68),
                ]),
                glass_c=("GlassPluck", notes_from_sym([
                    (0, 0, 6, "D5", 0.68), (0, 8, 6, "F5", 0.72), (1, 0, 10, "E5", 0.70),
                    (2, 0, 6, "C5", 0.68), (2, 8, 6, "E5", 0.72), (3, 0, 10, "A4", 0.68),
                    (4, 0, 6, "F5", 0.72), (4, 8, 6, "G5", 0.74), (5, 0, 10, "E5", 0.70),
                    (6, 0, 8, "D5", 0.68), (7, 0, 12, "B4", 0.66),
                ])),
            ),
            sections=[
                dict(name="intro", bars=8, prog="A", pad=0.80, cutoff=(0.42, 0.74)),
                dict(name="acid_in", bars=16, prog="A", drums="core", bass=0.88, pad=0.85, cutoff=(0.65, 0.96)),
                dict(name="groove_a", bars=16, prog="A", drums="full", bass=1.00, pad=0.90, arp=0.85, cutoff=(0.90, 1.04), riser=2),
                dict(name="hook_a", bars=24, prog="A", drums="full", bass=1.00, pad=0.92, arp=0.92, lead="hook", cutoff=(0.98, 1.10), down=True),
                dict(name="breakdown", bars=16, prog="B", drums="build", pad=1.00, rhodes=0.84, arp=1.04, cutoff=(0.56, 1.44), riser=4),
                dict(name="climax_1", bars=24, prog="B,B,A", drums="full", bass=1.00, pad=0.96, arp=1.00, lead="hook", cutoff=(1.10, 1.18), down=True),
                dict(name="acid_c", bars=16, prog="C", drums="core", bass=0.96, pad=0.88, keys="glass_c", cutoff=(0.78, 1.18), riser=4),
                dict(name="climax_2", bars=24, prog="C,A,A", drums="full", bass=1.00, pad=0.96, arp=1.02, lead="hook", cutoff=(1.10, 1.16), down=True),
                dict(name="outro", bars=8, prog="A", drums="strip", bass=0.80, pad=0.72, arp=0.62, cutoff=(0.88, 0.30)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 5. Packet Loss at 3AM (~5:13 Ambient Downtempo)
        dict(
            slug="Packet_Loss_at_3AM", title="Packet Loss at 3AM", style="downtempo",
            bpm=92, key="Gm", swing=0.16, bars_per_chord=2, bass_preset="warm_down",
            arp_cell="0 2 4 2 1 3 2 4", arp_stride=2, arp_oct_up=True,
            progs=dict(
                A=["Gm9", "EbMaj9", "Cm9", "D7sus4"],
                B=["EbMaj9", "BbMaj9", "Fadd9", "Gm9"],
                C=["Cm9", "Gm9", "EbMaj9", "D7sus4"],
                End=["Gm9"],
            ),
            motifs=dict(
                night_lead=notes_from_sym([
                    (0, 0, 6, "D5", 0.70), (0, 8, 6, "F5", 0.74), (1, 0, 10, "G5", 0.76), (1, 12, 4, "F5", 0.66),
                    (2, 0, 6, "Eb5", 0.72), (2, 8, 6, "D5", 0.68), (3, 0, 12, "Bb4", 0.68),
                    (4, 0, 6, "C5", 0.70), (4, 8, 6, "D5", 0.72), (5, 0, 8, "Eb5", 0.76), (5, 10, 6, "D5", 0.68),
                    (6, 0, 10, "C5", 0.70), (6, 12, 4, "A4", 0.64), (7, 0, 12, "G4", 0.68),
                ]),
                night_glass=("GlassPluck", notes_from_sym([
                    (0, 0, 6, "G5", 0.64), (0, 8, 6, "F5", 0.62), (1, 0, 10, "D5", 0.66),
                    (2, 0, 6, "Eb5", 0.66), (2, 8, 6, "D5", 0.64), (3, 0, 10, "Bb4", 0.62),
                    (4, 0, 6, "C5", 0.66), (4, 8, 6, "Eb5", 0.68), (5, 0, 10, "F5", 0.68),
                    (6, 0, 8, "D5", 0.64), (7, 0, 12, "A4", 0.62),
                ])),
            ),
            sections=[
                dict(name="intro", bars=8, prog="A", pad=0.80, arp=0.76, cutoff=(0.54, 0.86)),
                dict(name="groove_a", bars=16, prog="A", drums="full", bass=0.92, pad=0.86, rhodes=0.90, arp=0.88, cutoff=(0.84, 0.96)),
                dict(name="theme_a", bars=16, prog="A", drums="full", bass=0.96, pad=0.90, rhodes=0.94, arp=0.92, lead="night_lead", cutoff=(0.90, 1.02)),
                dict(name="bridge_b", bars=16, prog="B", drums="core", bass=0.92, pad=0.94, rhodes=0.96, arp=0.95, cutoff=(0.88, 1.06)),
                dict(name="pocket", bars=8, prog="C", pad=0.98, rhodes=1.00, keys="night_glass", cutoff=(0.76, 0.98)),
                dict(name="movement_c", bars=16, prog="C", drums="core", bass=0.92, pad=0.92, rhodes=0.94, arp=0.92, keys="night_glass", cutoff=(0.94, 1.06)),
                dict(name="return_a", bars=24, prog="A,B,A", drums="full", bass=0.94, pad=0.90, rhodes=0.94, arp=0.90, lead="night_lead", cutoff=(0.98, 0.88)),
                dict(name="outro", bars=8, prog="A", drums="strip", bass=0.76, pad=0.74, rhodes=0.82, arp=0.65, cutoff=(0.84, 0.40)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 6. Midnight Backbone Suite (~10:35 Extended 3-Act Progressive House Opus)
        dict(
            slug="Midnight_Backbone_Suite", title="Midnight Backbone Suite", style="deep_house",
            bpm=118, key="Em", swing=0.10, bars_per_chord=2, bass_preset="offbeat_deep",
            arp_cell="0 2 4 3 1 4 2 3", arp_stride=1,
            cfg=dict(genre="Progressive Electronica / Ambient House"),
            progs=dict(
                A=["Em9", "CMaj9", "G6/9", "Dadd9"],
                B=["Am9", "Em9", "CMaj9", "B7sus4"],
                C=["CMaj9", "Dadd9", "Em9", "G6/9"],
                End=["Em9"],
            ),
            motifs=dict(
                act1_theme=notes_from_sym([
                    (0, 0, 6, "E4", 0.74), (0, 8, 6, "G4", 0.72), (1, 0, 10, "B4", 0.78),
                    (2, 0, 6, "A4", 0.74), (2, 8, 6, "G4", 0.70), (3, 0, 12, "F#4", 0.70),
                    (4, 0, 6, "G4", 0.76), (4, 8, 6, "B4", 0.80), (5, 0, 10, "D5", 0.82),
                    (6, 0, 8, "B4", 0.76), (7, 0, 12, "E4", 0.72),
                ]),
                act2_glass=("GlassPluck", notes_from_sym([
                    (0, 0, 8, "B4", 0.66), (1, 0, 8, "D5", 0.68), (2, 0, 8, "E5", 0.70), (3, 0, 10, "G5", 0.72),
                    (4, 0, 8, "F#5", 0.68), (5, 0, 8, "E5", 0.66), (6, 0, 8, "D5", 0.66), (7, 0, 12, "B4", 0.64),
                ])),
                act3_dawn=notes_from_sym([
                    (0, 0, 5.5, "B4", 0.78), (0, 6, 2.5, "D5", 0.76), (0, 8, 6.0, "E5", 0.84),
                    (1, 0, 8.0, "D5", 0.76), (1, 10, 4.0, "B4", 0.72), (2, 0, 6.0, "A4", 0.74),
                    (2, 8, 6.0, "B4", 0.78), (3, 0, 12.0, "G4", 0.74), (4, 0, 6.0, "C5", 0.80),
                    (4, 8, 6.0, "D5", 0.82), (5, 0, 10.0, "E5", 0.84), (6, 0, 8.0, "D5", 0.76), (7, 0, 12.0, "B4", 0.72),
                ]),
                bridge_rh=("Rhodes", notes_from_sym([
                    (0, 0, 8, "A4", 0.68), (1, 0, 10, "C5", 0.70), (2, 0, 8, "B4", 0.68), (3, 0, 10, "G4", 0.66),
                    (4, 0, 8, "C5", 0.72), (5, 0, 10, "D5", 0.74), (6, 0, 8, "B4", 0.70), (7, 0, 12, "F#4", 0.66),
                ])),
            ),
            sections=[
                dict(name="act1_intro", bars=16, prog="A", pad=0.72, arp=0.58, rhodes=0.55, cutoff=(0.35, 0.88), riser=4),
                dict(name="act1_groove", bars=32, prog="A", drums="core", bass=0.94, pad=0.84, arp=0.88, cutoff=(0.84, 1.00)),
                dict(name="act1_theme", bars=32, prog="A", drums="full", bass=1.00, pad=0.88, arp=0.94, lead="act1_theme", cutoff=(0.96, 1.10), down=True),
                dict(name="act1_bridge", bars=16, prog="B", drums="core", bass=0.94, pad=0.94, rhodes=0.86, keys="bridge_rh", cutoff=(0.88, 1.08)),
                dict(name="act1_peak", bars=32, prog="B,A,A", drums="full", bass=1.00, pad=0.94, arp=1.00, lead="act1_theme", cutoff=(1.06, 1.14)),
                dict(name="act2_descent", bars=16, prog="C", drums="clock", bass=0.76, pad=0.92, arp=0.72, cutoff=(0.92, 0.50)),
                dict(name="act2_ambient", bars=32, prog="C", pad=1.00, rhodes=0.96, keys="act2_glass", cutoff=(0.46, 0.98)),
                dict(name="act2_emerge", bars=16, prog="B", drums="build", pad=0.98, arp=0.92, keys="bridge_rh", cutoff=(0.66, 1.42), riser=4),
                dict(name="act3_reentry", bars=32, prog="C,B,A", drums="full", bass=1.00, pad=0.96, arp=1.02, lead="act3_dawn", cutoff=(1.08, 1.18), down=True),
                dict(name="act3_groove", bars=32, prog="A", drums="full", bass=1.00, pad=0.90, arp=0.98, rhodes=0.78, cutoff=(0.92, 1.12)),
                dict(name="act3_finale", bars=32, prog="B,A,A", drums="full", bass=1.00, pad=0.98, arp=1.04, lead="act3_dawn", keys="bridge_rh", cutoff=(1.10, 1.18), down=True),
                dict(name="outro_strip", bars=16, prog="A", drums="strip", bass=0.80, pad=0.76, arp=0.64, cutoff=(0.90, 0.32)),
                dict(name="resolve", bars=6, resolve=True),
            ],
        ),
        # 7. Zero Day Intrusion (~5:05 Mr. Robot High-Suspense Thriller)
        dict(
            slug="Zero_Day_Intrusion", title="Zero Day Intrusion", style="suspense",
            bpm=118, key="Cm", swing=0.02, bars_per_chord=2, bass_preset="suspense_pulse",
            arp_cell="0 1 2 1 0 3 2 1", arp_stride=1,
            progs=dict(
                A=["Cmb2", "Cmb6", "C5", "G7sus4"],
                B=["DbMaj7", "Cm9", "Gbtritone", "G7"],
                C=["Fm9", "DbMaj9", "Cmb2", "G7sus4"],
                End=["C5"],
            ),
            motifs=dict(
                piano=("Rhodes", notes_from_sym([
                    (0, 0, 10, "C5", 0.74), (1, 0, 10, "Db5", 0.70), (2, 0, 12, "G4", 0.68), (3, 8, 8, "Ab4", 0.64),
                    (4, 0, 10, "C5", 0.72), (5, 0, 10, "B4", 0.70), (6, 0, 14, "G4", 0.66), (7, 8, 8, "Db5", 0.62),
                ])),
                h_str=notes_from_sym([
                    (0, 0, 28, "G5", 0.68), (2, 0, 28, "Ab5", 0.72), (4, 0, 28, "Db6", 0.66), (6, 0, 28, "C6", 0.64),
                ]),
                u_lead=notes_from_sym([
                    (0, 0, 6, "C5", 0.76), (0, 6, 4, "Db5", 0.78), (0, 10, 6, "G4", 0.74),
                    (2, 0, 8, "Ab4", 0.76), (2, 8, 8, "G4", 0.72), (4, 0, 6, "C5", 0.80),
                    (4, 6, 4, "Eb5", 0.82), (4, 10, 6, "Db5", 0.78), (6, 0, 12, "B4", 0.76), (7, 0, 12, "C5", 0.74),
                ]),
            ),
            sections=[
                dict(name="cold_open", bars=12, prog="A", drone=0.95, drums="clock", arp=0.55, cutoff=(0.28, 0.68), riser=4),
                dict(name="coil_1", bars=16, prog="A", drone=0.85, drums="tension", bass=0.88, arp=0.88, keys="piano", cutoff=(0.58, 1.04), impact=True),
                dict(name="escalate_1", bars=24, prog="B,A,A", drone=0.75, drums="chase", bass=1.00, pad=0.72, arp=1.02, lead="u_lead", cutoff=(0.95, 1.22), impact=True),
                dict(name="void_drop", bars=16, prog="A", drone=1.00, strings="h_str", keys="piano", cutoff=(0.35, 0.72), impact=True),
                dict(name="tick_build", bars=16, prog="C", drone=0.90, drums="tension", bass=0.82, arp=0.85, strings="h_str", cutoff=(0.55, 1.38), riser=4),
                dict(name="breach_peak", bars=24, prog="B,C,A", drone=0.80, drums="chase", bass=1.00, pad=0.82, arp=1.08, lead="u_lead", strings="h_str", cutoff=(1.10, 1.28), impact=True, down=True),
                dict(name="aftermath", bars=24, prog="A", drone=0.85, drums="tension", bass=0.86, arp=0.84, keys="piano", cutoff=(0.92, 0.48)),
                dict(name="cooldown", bars=12, prog="A", drone=0.90, drums="clock", arp=0.45, strings="h_str", cutoff=(0.48, 0.26)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 8. Route Hijack Protocol (~4:55 Midnight NOC Investigation Suspense)
        dict(
            slug="Route_Hijack_Protocol", title="Route Hijack Protocol", style="suspense",
            bpm=108, key="F#m", swing=0.03, bars_per_chord=2, bass_preset="moog_sustained",
            arp_cell="0 2 1 3 0 4 2 1", arp_stride=1,
            progs=dict(
                A=["F#m9", "GMaj7/F#", "Em7/F#", "C#7sus4"],
                B=["Bm9", "F#m9", "GMaj7", "C#7"],
                C=["F#tritone", "GMaj7/F#", "Am9", "C#7sus4"],
                End=["F#m9"],
            ),
            motifs=dict(
                stark=("Rhodes", notes_from_sym([
                    (0, 0, 8, "F#4", 0.72), (0, 10, 6, "G4", 0.70), (2, 0, 10, "A4", 0.72), (3, 0, 12, "G#4", 0.66),
                    (4, 0, 8, "C#5", 0.74), (5, 0, 10, "D5", 0.72), (6, 0, 14, "C#5", 0.68), (7, 8, 8, "A4", 0.64),
                ])),
                trit=notes_from_sym([
                    (0, 0, 30, "C#5", 0.66), (2, 0, 30, "D5", 0.70), (4, 0, 30, "C5", 0.72), (6, 0, 30, "C#5", 0.64),
                ]),
                trace=notes_from_sym([
                    (0, 0, 8, "C#5", 0.76), (1, 0, 8, "D5", 0.78), (2, 0, 10, "B4", 0.74), (3, 0, 12, "A4", 0.72),
                    (4, 0, 6, "C#5", 0.78), (4, 8, 8, "E5", 0.80), (6, 0, 10, "D5", 0.76), (7, 0, 12, "C#5", 0.74),
                ]),
            ),
            sections=[
                dict(name="scan_intro", bars=12, prog="A", drone=0.95, arp=0.58, cutoff=(0.30, 0.70)),
                dict(name="investigate", bars=16, prog="A", drone=0.85, drums="tension", bass=0.90, arp=0.86, keys="stark", cutoff=(0.64, 0.98), impact=True),
                dict(name="confirm_b", bars=24, prog="B,A,A", drone=0.75, drums="chase", bass=1.00, pad=0.74, arp=0.98, keys="stark", cutoff=(0.92, 1.14), impact=True),
                dict(name="lockout", bars=16, prog="C", drone=1.00, drums="clock", strings="trit", keys="stark", cutoff=(0.36, 0.88), impact=True, riser=4),
                dict(name="reroute", bars=24, prog="B,C,A", drone=0.80, drums="chase", bass=1.00, pad=0.82, arp=1.04, lead="trace", strings="trit", cutoff=(1.04, 1.22), impact=True, down=True),
                dict(name="hold_line", bars=24, prog="A", drone=0.85, drums="tension", bass=0.90, pad=0.76, arp=0.88, lead="trace", cutoff=(0.96, 0.62)),
                dict(name="clear_out", bars=12, prog="A", drone=0.88, drums="clock", arp=0.48, keys="stark", cutoff=(0.56, 0.28)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 9. Silent Exfiltration (~5:02 Stealthy Slow-Burn Psychological Suspense)
        dict(
            slug="Silent_Exfiltration", title="Silent Exfiltration", style="suspense",
            bpm=96, key="Bm", swing=0.06, bars_per_chord=2, bass_preset="deep_stealth",
            arp_cell="0 2 1 4 0 3 2 1", arp_stride=2,
            progs=dict(
                A=["Bm9", "CMaj7/B", "Bmb6", "F#7sus4"],
                B=["Em9", "Bm9", "GMaj7", "F#7"],
                C=["GMaj9", "F#7sus4", "Em9", "Bm9"],
                End=["Bm9"],
            ),
            motifs=dict(
                mpiano=("Rhodes", notes_from_sym([
                    (0, 0, 12, "B4", 0.70), (1, 8, 8, "C5", 0.66), (2, 0, 12, "F#4", 0.68), (3, 8, 8, "G4", 0.64),
                    (4, 0, 12, "D5", 0.72), (5, 8, 8, "C#5", 0.68), (6, 0, 14, "B4", 0.66), (7, 8, 8, "F#4", 0.62),
                ])),
                s_str=notes_from_sym([
                    (0, 0, 30, "F#5", 0.64), (2, 0, 30, "G5", 0.68), (4, 0, 30, "C6", 0.66), (6, 0, 30, "B5", 0.62),
                ]),
                cry=notes_from_sym([
                    (0, 0, 10, "F#4", 0.74), (1, 0, 10, "G4", 0.76), (2, 0, 12, "B4", 0.80), (3, 0, 12, "A4", 0.74),
                    (4, 0, 8, "D5", 0.82), (4, 8, 8, "C#5", 0.78), (6, 0, 12, "B4", 0.76), (7, 0, 14, "F#4", 0.72),
                ]),
            ),
            sections=[
                dict(name="shadow_in", bars=12, prog="A", drone=0.96, arp=0.52, cutoff=(0.30, 0.62)),
                dict(name="creep_a", bars=16, prog="A", drone=0.88, drums="clock", bass=0.86, arp=0.76, keys="mpiano", cutoff=(0.58, 0.88), impact=True),
                dict(name="stealth_b", bars=16, prog="B", drone=0.82, drums="tension", bass=0.94, pad=0.74, arp=0.88, keys="mpiano", cutoff=(0.82, 1.04)),
                dict(name="stillness", bars=12, prog="A", drone=1.00, strings="s_str", keys="mpiano", cutoff=(0.34, 0.76), impact=True, riser=4),
                dict(name="exfil_peak", bars=24, prog="B,C,A", drone=0.82, drums="chase", bass=1.00, pad=0.86, arp=0.98, lead="cry", strings="s_str", cutoff=(0.96, 1.18), impact=True, down=True),
                dict(name="retreat", bars=24, prog="C,A,A", drone=0.86, drums="tension", bass=0.88, pad=0.78, arp=0.82, keys="mpiano", cutoff=(0.92, 0.56)),
                dict(name="vanish", bars=12, prog="A", drone=0.92, drums="clock", strings="s_str", cutoff=(0.52, 0.28)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
        # 10. Blackout Cascade Suite (~9:15 Extended 3-Act Outage Suspense Thriller)
        dict(
            slug="Blackout_Cascade_Suite", title="Blackout Cascade Suite", style="suspense",
            bpm=114, key="Dm", swing=0.03, bars_per_chord=2, bass_preset="suspense_pulse",
            arp_cell="0 1 2 4 2 1 3 0", arp_stride=1,
            progs=dict(
                A=["Dmb2", "Dmb6", "Dm9", "A7sus4"],
                B=["Gm9", "Dm9", "EbMaj7", "A7"],
                C=["BbMaj9", "Gm9", "EbMaj9", "A7sus4"],
                End=["Dm9"],
            ),
            motifs=dict(
                apiano=("Rhodes", notes_from_sym([
                    (0, 0, 10, "D5", 0.72), (1, 0, 10, "Eb5", 0.70), (2, 0, 12, "A4", 0.68), (3, 8, 8, "Bb4", 0.64),
                    (4, 0, 10, "D5", 0.72), (5, 0, 10, "C#5", 0.70), (6, 0, 14, "A4", 0.66), (7, 8, 8, "F4", 0.62),
                ])),
                bstr=notes_from_sym([
                    (0, 0, 30, "A5", 0.68), (2, 0, 30, "Bb5", 0.72), (4, 0, 30, "Eb6", 0.66), (6, 0, 30, "D6", 0.64),
                ]),
                bglass=("GlassPluck", notes_from_sym([
                    (0, 0, 8, "F5", 0.64), (1, 0, 8, "E5", 0.62), (2, 0, 10, "D5", 0.66), (3, 0, 10, "A4", 0.62),
                    (4, 0, 8, "Bb4", 0.66), (5, 0, 8, "A4", 0.64), (6, 0, 10, "G4", 0.64), (7, 0, 12, "E4", 0.60),
                ])),
                rlead=notes_from_sym([
                    (0, 0, 6, "A4", 0.76), (0, 8, 6, "Bb4", 0.78), (1, 0, 10, "D5", 0.82), (2, 0, 8, "C5", 0.76),
                    (2, 8, 8, "A4", 0.74), (4, 0, 6, "D5", 0.80), (4, 8, 6, "F5", 0.84), (5, 0, 10, "E5", 0.80),
                    (6, 0, 10, "D5", 0.78), (7, 0, 12, "A4", 0.74),
                ]),
            ),
            sections=[
                dict(name="act1_drone", bars=16, prog="A", drone=0.95, drums="clock", arp=0.52, cutoff=(0.28, 0.66), riser=4),
                dict(name="act1_coil", bars=24, prog="A", drone=0.86, drums="tension", bass=0.88, arp=0.86, keys="apiano", cutoff=(0.58, 0.98), impact=True),
                dict(name="act1_surge", bars=24, prog="B,A,A", drone=0.78, drums="chase", bass=1.00, pad=0.76, arp=1.00, keys="apiano", cutoff=(0.94, 1.16), impact=True),
                dict(name="act1_peak", bars=24, prog="B,C,A", drone=0.76, drums="chase", bass=1.00, pad=0.84, arp=1.04, lead="rlead", cutoff=(1.06, 1.22)),
                dict(name="act2_drop", bars=16, prog="A", drone=1.00, strings="bstr", keys="apiano", cutoff=(0.38, 0.56), impact=True),
                dict(name="act2_void", bars=32, prog="C", drone=0.96, pad=0.74, strings="bstr", keys="bglass", cutoff=(0.34, 0.78)),
                dict(name="act2_rebuild", bars=16, prog="B", drone=0.90, drums="tension", bass=0.80, arp=0.84, strings="bstr", cutoff=(0.55, 1.38), riser=4),
                dict(name="act3_breach", bars=32, prog="B,C,A,A", drone=0.80, drums="chase", bass=1.00, pad=0.88, arp=1.08, lead="rlead", strings="bstr", cutoff=(1.08, 1.26), impact=True, down=True),
                dict(name="act3_hold", bars=32, prog="A,B,A,A", drone=0.82, drums="chase", bass=0.98, pad=0.84, arp=1.00, keys="apiano", lead="rlead", cutoff=(1.04, 1.12)),
                dict(name="act3_settle", bars=24, prog="C,A,A", drone=0.86, drums="tension", bass=0.84, pad=0.78, arp=0.78, keys="apiano", cutoff=(0.88, 0.48)),
                dict(name="act3_quiet", bars=16, prog="A", drone=0.90, drums="clock", arp=0.42, strings="bstr", cutoff=(0.46, 0.26)),
                dict(name="resolve", bars=6, resolve=True),
            ],
        ),

        # 11. Orbital Station Bump (Toonami Bumps - Chill Beats)
        dict(
            slug="Orbital_Station_Bump", title="Orbital Station Bump", style="chill_beats",
            bpm=94, key="Fm", swing=0.22, bars_per_chord=1, bass_preset="space_hop",
            arp_cell="0 2 3 4 2 1 3 4", arp_stride=2,
            progs=dict(
                A=["Fm9", "Bbm9", "DbMaj9", "C7sus4"],
                B=["DbMaj9", "Cm7", "Bbm9", "C7b13"],
                C=["AbMaj9", "Fm9", "DbMaj9", "Eb6/9"],
                End=["Bbm9", "Fm9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 2, 4, "C5", 0.70), (0, 8, 4, "Eb5", 0.68), (0, 12, 4, "F5", 0.72),
                    (1, 2, 6, "G5", 0.74), (1, 10, 6, "F5", 0.66),
                    (2, 0, 4, "Eb5", 0.68), (2, 6, 4, "C5", 0.64), (2, 12, 4, "Bb4", 0.64),
                    (3, 2, 10, "C5", 0.66),
                    (4, 2, 4, "F5", 0.72), (4, 8, 4, "G5", 0.74), (4, 12, 4, "Ab5", 0.76),
                    (5, 2, 6, "G5", 0.70), (5, 10, 6, "Eb5", 0.66),
                    (6, 0, 6, "F5", 0.70), (6, 8, 6, "C5", 0.64),
                    (7, 0, 10, "Ab4", 0.62),
                ]),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "Ab5", 0.62), (1, 4, 10, "F5", 0.60), (2, 0, 10, "Eb5", 0.64), (3, 4, 10, "C5", 0.58),
                    (4, 0, 10, "Bb5", 0.64), (5, 4, 10, "Ab5", 0.62), (6, 0, 10, "F5", 0.62), (7, 4, 12, "Eb5", 0.58),
                ])),
            ),
            sections=[
                dict(name="dock_intro", bars=8, prog="A", pad=0.42, rhodes=0.68, keys="glass", cutoff=(0.56, 0.86)),
                dict(name="bump_a", bars=16, prog="A", pad=0.52, rhodes=0.74, bass=0.92, drums="lofi_swing", cutoff=(0.86, 0.98)),
                dict(name="bump_theme", bars=16, prog="A", pad=0.56, rhodes=0.72, bass=0.94, arp=0.56, drums="lofi_swing", lead="lead", cutoff=(0.94, 1.06)),
                dict(name="transmit_b", bars=16, prog="B", pad=0.60, rhodes=0.76, bass=0.90, arp=0.62, drums="downtempo", keys="glass", cutoff=(0.90, 1.04)),
                dict(name="zero_g_break", bars=8, prog="C", pad=0.64, rhodes=0.78, keys="glass", cutoff=(0.74, 0.94)),
                dict(name="orbit_c", bars=16, prog="C", pad=0.58, rhodes=0.74, bass=0.94, arp=0.58, drums="lofi_swing", lead="lead", cutoff=(0.94, 1.06)),
                dict(name="outro", bars=12, prog="A", pad=0.50, rhodes=0.68, bass=0.72, drums="lofi_swing", drum_vel=1, cutoff=(0.88, 0.54)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 12. Absolution Drift (Toonami Bumps - Chill Beats)
        dict(
            slug="Absolution_Drift", title="Absolution Drift", style="chill_beats",
            bpm=98, key="Dm", swing=0.18, bars_per_chord=1, bass_preset="space_hop",
            arp_cell="0 1 3 4 2 3 1 4", arp_stride=2,
            progs=dict(
                A=["Dm9", "Gm9", "BbMaj9", "A7sus4"],
                B=["BbMaj9", "Am7", "Gm9", "A7b13"],
                C=["FMaj9", "Dm9", "Gm9", "C9"],
                End=["Gm9", "Dm9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 0, 5, "A4", 0.70), (0, 6, 4, "C5", 0.68), (0, 12, 4, "D5", 0.72),
                    (1, 2, 6, "F5", 0.74), (1, 10, 6, "E5", 0.68),
                    (2, 0, 6, "D5", 0.70), (2, 8, 6, "C5", 0.66),
                    (3, 0, 12, "A4", 0.64),
                    (4, 0, 4, "D5", 0.72), (4, 6, 4, "E5", 0.70), (4, 12, 4, "F5", 0.74),
                    (5, 2, 6, "G5", 0.74), (5, 10, 6, "F5", 0.68),
                    (6, 0, 6, "E5", 0.68), (6, 8, 6, "C5", 0.64),
                    (7, 0, 12, "D5", 0.66),
                ]),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "F5", 0.62), (1, 6, 10, "D5", 0.60), (2, 0, 10, "C5", 0.62), (3, 6, 10, "A4", 0.58),
                    (4, 0, 10, "G5", 0.64), (5, 6, 10, "F5", 0.62), (6, 0, 10, "E5", 0.60), (7, 6, 12, "D5", 0.58),
                ])),
            ),
            sections=[
                dict(name="signal_open", bars=8, prog="A", pad=0.44, rhodes=0.66, arp=0.42, cutoff=(0.54, 0.84)),
                dict(name="drift_a", bars=16, prog="A", pad=0.54, rhodes=0.72, bass=0.92, drums="downtempo", cutoff=(0.86, 0.98)),
                dict(name="drift_lead", bars=16, prog="A", pad=0.58, rhodes=0.72, bass=0.95, arp=0.60, drums="lofi_swing", lead="lead", cutoff=(0.94, 1.06)),
                dict(name="deck_b", bars=16, prog="B", pad=0.60, rhodes=0.76, bass=0.90, arp=0.58, drums="lofi_swing", keys="glass", cutoff=(0.90, 1.04)),
                dict(name="nebula_break", bars=8, prog="C", pad=0.66, rhodes=0.78, keys="glass", cutoff=(0.76, 0.92)),
                dict(name="return_c", bars=16, prog="C", pad=0.60, rhodes=0.74, bass=0.94, arp=0.62, drums="lofi_swing", lead="lead", cutoff=(0.94, 1.08)),
                dict(name="fade_out", bars=12, prog="A", pad=0.48, rhodes=0.68, bass=0.70, drums="downtempo", drum_vel=1, cutoff=(0.88, 0.52)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 13. Rain on the Fiber Glass (Lo-Fi Girl)
        dict(
            slug="Rain_on_the_Fiber_Glass", title="Rain on the Fiber Glass", style="lofi_girl",
            bpm=78, key="F", swing=0.28, bars_per_chord=1, bass_preset="mellow_sub",
            arp_cell="0 1 2 3 4 2 1 3", arp_stride=2,
            progs=dict(
                A=["FMaj9", "Dm9", "Gm9", "C13"],
                B=["BbMaj9", "Am7", "Gm9", "C9"],
                C=["Dm9", "BbMaj9", "FMaj9", "C7sus4"],
                End=["Gm9", "FMaj9"],
            ),
            motifs=dict(
                rhodes=("Rhodes", notes_from_sym([
                    (0, 2, 6, "A4", 0.66), (0, 10, 6, "C5", 0.64),
                    (1, 2, 6, "D5", 0.68), (1, 10, 6, "C5", 0.62),
                    (2, 2, 6, "Bb4", 0.66), (2, 10, 6, "A4", 0.62),
                    (3, 2, 10, "G4", 0.60),
                    (4, 2, 6, "C5", 0.68), (4, 10, 6, "D5", 0.66),
                    (5, 2, 6, "E5", 0.70), (5, 10, 6, "D5", 0.64),
                    (6, 2, 6, "C5", 0.66), (6, 10, 6, "A4", 0.62),
                    (7, 2, 10, "F4", 0.60),
                ])),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "C5", 0.56), (1, 4, 10, "A4", 0.54), (2, 0, 10, "G4", 0.56), (3, 4, 10, "E4", 0.52),
                    (4, 0, 10, "D5", 0.58), (5, 4, 10, "C5", 0.56), (6, 0, 10, "A4", 0.54), (7, 4, 12, "F4", 0.52),
                ])),
            ),
            sections=[
                dict(name="window_intro", bars=8, prog="A", pad=0.36, rhodes=0.72, cutoff=(0.64, 0.86)),
                dict(name="study_a", bars=12, prog="A", pad=0.46, rhodes=0.78, bass=0.88, drums="lofi_swing", cutoff=(0.86, 0.96)),
                dict(name="study_melody", bars=16, prog="A", pad=0.48, rhodes=0.76, bass=0.90, drums="lofi_swing", keys="rhodes", cutoff=(0.92, 1.00)),
                dict(name="rain_b", bars=12, prog="B", pad=0.52, rhodes=0.78, bass=0.88, arp=0.42, drums="lofi_swing", drum_vel=1, keys="glass", cutoff=(0.88, 0.98)),
                dict(name="warm_break", bars=8, prog="C", pad=0.56, rhodes=0.80, keys="glass", cutoff=(0.76, 0.92)),
                dict(name="study_return", bars=16, prog="C", pad=0.50, rhodes=0.76, bass=0.90, arp=0.44, drums="lofi_swing", keys="rhodes", cutoff=(0.92, 1.00)),
                dict(name="settle", bars=8, prog="A", pad=0.42, rhodes=0.72, bass=0.68, drums="lofi_swing", drum_vel=1, cutoff=(0.84, 0.52)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 14. Window Seat Telemetry (Lo-Fi Girl)
        dict(
            slug="Window_Seat_Telemetry", title="Window Seat Telemetry", style="lofi_girl",
            bpm=82, key="Eb", swing=0.26, bars_per_chord=1, bass_preset="mellow_sub",
            arp_cell="0 2 1 3 4 2 3 1", arp_stride=2,
            progs=dict(
                A=["EbMaj9", "Cm9", "AbMaj9", "Bb6/9"],
                B=["AbMaj9", "Gm7", "Fm9", "Bb13"],
                C=["Cm9", "AbMaj9", "EbMaj9", "Bb7sus4"],
                End=["AbMaj9", "EbMaj9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 2, 5, "G4", 0.64), (0, 8, 5, "Bb4", 0.66),
                    (1, 2, 6, "C5", 0.68), (1, 10, 6, "Bb4", 0.62),
                    (2, 2, 6, "Ab4", 0.64), (2, 10, 6, "G4", 0.60),
                    (3, 2, 10, "F4", 0.60),
                    (4, 2, 5, "Bb4", 0.68), (4, 8, 5, "C5", 0.68),
                    (5, 2, 6, "D5", 0.70), (5, 10, 6, "C5", 0.64),
                    (6, 2, 6, "Bb4", 0.66), (6, 10, 6, "G4", 0.62),
                    (7, 2, 10, "Eb4", 0.58),
                ]),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "Bb4", 0.56), (1, 4, 10, "G4", 0.54), (2, 0, 10, "F4", 0.56), (3, 4, 10, "D4", 0.52),
                    (4, 0, 10, "C5", 0.58), (5, 4, 10, "Bb4", 0.56), (6, 0, 10, "G4", 0.54), (7, 4, 12, "Eb4", 0.52),
                ])),
            ),
            sections=[
                dict(name="intro", bars=8, prog="A", pad=0.38, rhodes=0.72, cutoff=(0.66, 0.86)),
                dict(name="groove_a", bars=12, prog="A", pad=0.48, rhodes=0.76, bass=0.88, drums="lofi_swing", cutoff=(0.86, 0.96)),
                dict(name="theme_a", bars=16, prog="A", pad=0.50, rhodes=0.76, bass=0.90, arp=0.44, drums="lofi_swing", lead="lead", cutoff=(0.92, 1.00)),
                dict(name="bridge_b", bars=12, prog="B", pad=0.54, rhodes=0.78, bass=0.86, arp=0.48, drums="lofi_swing", drum_vel=1, cutoff=(0.88, 0.98)),
                dict(name="spotlight", bars=8, prog="C", pad=0.58, rhodes=0.80, keys="glass", cutoff=(0.76, 0.94)),
                dict(name="movement_c", bars=16, prog="C", pad=0.52, rhodes=0.76, bass=0.90, arp=0.46, drums="lofi_swing", lead="lead", cutoff=(0.92, 1.00)),
                dict(name="outro", bars=8, prog="A", pad=0.44, rhodes=0.72, bass=0.66, drums="lofi_swing", drum_vel=1, cutoff=(0.84, 0.54)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 15. Neon Terminal 3AM (Lo-Fi Boy)
        dict(
            slug="Neon_Terminal_3AM", title="Neon Terminal 3AM", style="lofi_boy",
            bpm=84, key="Cm", swing=0.20, bars_per_chord=1, bass_preset="warm_down",
            arp_cell="0 1 3 2 4 3 1 0", arp_stride=2,
            progs=dict(
                A=["Cm9", "AbMaj9", "Fm11", "G7sus4"],
                B=["Fm11", "EbMaj9", "Dm7b5", "G7b13"],
                C=["AbMaj9", "Bb6/9", "Cm9", "EbMaj9"],
                End=["Fm9", "Cm9"],
            ),
            motifs=dict(
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 8, "G5", 0.62), (0, 8, 8, "Eb5", 0.58),
                    (1, 0, 8, "F5", 0.60), (1, 8, 8, "C5", 0.56),
                    (2, 0, 8, "Eb5", 0.60), (2, 8, 8, "Bb4", 0.56),
                    (3, 0, 12, "D5", 0.58),
                    (4, 0, 8, "Ab5", 0.64), (4, 8, 8, "G5", 0.60),
                    (5, 0, 8, "F5", 0.60), (5, 8, 8, "Eb5", 0.58),
                    (6, 0, 8, "D5", 0.58), (6, 8, 8, "C5", 0.56),
                    (7, 0, 12, "G4", 0.54),
                ])),
                lead=notes_from_sym([
                    (0, 4, 6, "G4", 0.64), (0, 12, 4, "Bb4", 0.62),
                    (1, 0, 8, "C5", 0.68), (1, 10, 6, "Bb4", 0.62),
                    (2, 0, 8, "Ab4", 0.66), (2, 10, 6, "G4", 0.62),
                    (3, 2, 10, "F4", 0.60),
                    (4, 4, 6, "C5", 0.68), (4, 12, 4, "D5", 0.66),
                    (5, 0, 8, "Eb5", 0.70), (5, 10, 6, "D5", 0.64),
                    (6, 0, 8, "C5", 0.66), (6, 10, 6, "Bb4", 0.62),
                    (7, 2, 10, "G4", 0.60),
                ]),
            ),
            sections=[
                dict(name="midnight_in", bars=8, prog="A", pad=0.44, rhodes=0.66, keys="glass", cutoff=(0.56, 0.84)),
                dict(name="nocturne_a", bars=12, prog="A", pad=0.54, rhodes=0.72, bass=0.92, drums="downtempo", cutoff=(0.84, 0.96)),
                dict(name="terminal_lead", bars=16, prog="A", pad=0.56, rhodes=0.72, bass=0.94, arp=0.52, drums="downtempo", lead="lead", cutoff=(0.90, 1.02)),
                dict(name="drift_b", bars=12, prog="B", pad=0.60, rhodes=0.74, bass=0.90, arp=0.56, drums="lofi_swing", drum_vel=1, keys="glass", cutoff=(0.86, 0.98)),
                dict(name="static_break", bars=8, prog="C", pad=0.64, rhodes=0.76, keys="glass", cutoff=(0.72, 0.90)),
                dict(name="night_c", bars=16, prog="C", pad=0.58, rhodes=0.72, bass=0.94, arp=0.54, drums="downtempo", lead="lead", cutoff=(0.90, 1.02)),
                dict(name="cool_down", bars=8, prog="A", pad=0.48, rhodes=0.68, bass=0.70, drums="downtempo", drum_vel=1, cutoff=(0.82, 0.50)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 16. Subway Packet Drift (Lo-Fi Boy)
        dict(
            slug="Subway_Packet_Drift", title="Subway Packet Drift", style="lofi_boy",
            bpm=80, key="Bm", swing=0.22, bars_per_chord=1, bass_preset="warm_down",
            arp_cell="0 2 3 1 4 2 1 3", arp_stride=2,
            progs=dict(
                A=["Bm9", "GMaj9", "Em11", "F#7sus4"],
                B=["Em11", "DMaj9", "C#m7b5", "F#7b13"],
                C=["GMaj9", "A6/9", "Bm9", "DMaj9"],
                End=["Em9", "Bm9"],
            ),
            motifs=dict(
                rhodes=("Rhodes", notes_from_sym([
                    (0, 2, 6, "F#4", 0.66), (0, 10, 6, "A4", 0.64),
                    (1, 2, 6, "B4", 0.68), (1, 10, 6, "A4", 0.62),
                    (2, 2, 6, "G4", 0.64), (2, 10, 6, "F#4", 0.62),
                    (3, 2, 10, "E4", 0.60),
                    (4, 2, 6, "B4", 0.68), (4, 10, 6, "C#5", 0.66),
                    (5, 2, 6, "D5", 0.70), (5, 10, 6, "C#5", 0.64),
                    (6, 2, 6, "B4", 0.66), (6, 10, 6, "A4", 0.62),
                    (7, 2, 10, "F#4", 0.60),
                ])),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "F#5", 0.58), (1, 4, 10, "D5", 0.56), (2, 0, 10, "B4", 0.58), (3, 4, 10, "A4", 0.54),
                    (4, 0, 10, "G5", 0.60), (5, 4, 10, "F#5", 0.58), (6, 0, 10, "D5", 0.56), (7, 4, 12, "B4", 0.54),
                ])),
            ),
            sections=[
                dict(name="platform_in", bars=8, prog="A", pad=0.46, rhodes=0.68, cutoff=(0.58, 0.84)),
                dict(name="tunnel_a", bars=12, prog="A", pad=0.54, rhodes=0.72, bass=0.90, drums="downtempo", cutoff=(0.84, 0.96)),
                dict(name="drift_melody", bars=16, prog="A", pad=0.56, rhodes=0.72, bass=0.92, arp=0.48, drums="downtempo", keys="rhodes", cutoff=(0.90, 1.00)),
                dict(name="station_b", bars=12, prog="B", pad=0.60, rhodes=0.74, bass=0.88, arp=0.54, drums="lofi_swing", drum_vel=1, keys="glass", cutoff=(0.86, 0.98)),
                dict(name="rain_break", bars=8, prog="C", pad=0.64, rhodes=0.76, keys="glass", cutoff=(0.74, 0.90)),
                dict(name="last_train_c", bars=16, prog="C", pad=0.56, rhodes=0.72, bass=0.92, arp=0.50, drums="downtempo", keys="rhodes", cutoff=(0.90, 1.02)),
                dict(name="outro", bars=8, prog="A", pad=0.48, rhodes=0.68, bass=0.68, drums="downtempo", drum_vel=1, cutoff=(0.82, 0.50)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 17. Velvet Peering Lounge (Smooth Jazz)
        dict(
            slug="Velvet_Peering_Lounge", title="Velvet Peering Lounge", style="smooth_jazz",
            bpm=96, key="Bb", swing=0.20, bars_per_chord=1, bass_preset="walking_jazz",
            arp_cell="0 2 4 3 1 2 4 3", arp_stride=2,
            progs=dict(
                A=["BbMaj9", "Gm9", "Cm9", "F13"],
                B=["EbMaj9", "Dm7", "Cm9", "F9"],
                C=["Gm9", "EbMaj9", "Cm11", "F7sus4"],
                End=["Cm9", "BbMaj9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 2, 5, "D5", 0.72), (0, 8, 4, "F5", 0.74), (0, 12, 4, "G5", 0.70),
                    (1, 0, 8, "A5", 0.76), (1, 10, 6, "G5", 0.70),
                    (2, 0, 6, "F5", 0.72), (2, 8, 6, "D5", 0.68),
                    (3, 0, 10, "C5", 0.66),
                    (4, 2, 5, "G5", 0.74), (4, 8, 4, "A5", 0.76), (4, 12, 4, "Bb5", 0.78),
                    (5, 0, 8, "A5", 0.74), (5, 10, 6, "F5", 0.70),
                    (6, 0, 6, "G5", 0.72), (6, 8, 6, "D5", 0.68),
                    (7, 0, 12, "C5", 0.64),
                ]),
                rhodes=("Rhodes", notes_from_sym([
                    (0, 0, 6, "A4", 0.68), (0, 8, 6, "C5", 0.70),
                    (1, 0, 8, "D5", 0.72), (1, 10, 6, "C5", 0.66),
                    (2, 0, 8, "Bb4", 0.68), (2, 10, 6, "A4", 0.64),
                    (3, 0, 10, "G4", 0.62),
                    (4, 0, 6, "C5", 0.70), (4, 8, 6, "D5", 0.72),
                    (5, 0, 8, "F5", 0.74), (5, 10, 6, "D5", 0.68),
                    (6, 0, 8, "C5", 0.70), (6, 10, 6, "A4", 0.66),
                    (7, 0, 12, "Bb4", 0.64),
                ])),
            ),
            sections=[
                dict(name="lounge_in", bars=8, prog="A", pad=0.40, rhodes=0.76, cutoff=(0.68, 0.88)),
                dict(name="groove_a", bars=16, prog="A", pad=0.48, rhodes=0.80, bass=0.90, drums="downtempo", cutoff=(0.88, 0.98)),
                dict(name="melody_a", bars=16, prog="A", pad=0.50, rhodes=0.76, bass=0.92, drums="downtempo", lead="lead", cutoff=(0.94, 1.04)),
                dict(name="bridge_b", bars=16, prog="B", pad=0.54, rhodes=0.80, bass=0.90, arp=0.44, drums="lofi_swing", drum_vel=1, keys="rhodes", cutoff=(0.90, 1.02)),
                dict(name="piano_solo", bars=8, prog="C", pad=0.56, rhodes=0.82, bass=0.82, keys="rhodes", cutoff=(0.84, 0.98)),
                dict(name="reprise_c", bars=16, prog="C", pad=0.52, rhodes=0.78, bass=0.92, arp=0.46, drums="downtempo", lead="lead", cutoff=(0.94, 1.04)),
                dict(name="nightcap", bars=12, prog="A", pad=0.46, rhodes=0.74, bass=0.72, drums="downtempo", drum_vel=1, cutoff=(0.88, 0.56)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 18. Coastline Fiber Breeze (Smooth Jazz)
        dict(
            slug="Coastline_Fiber_Breeze", title="Coastline Fiber Breeze", style="smooth_jazz",
            bpm=92, key="D", swing=0.18, bars_per_chord=1, bass_preset="walking_jazz",
            arp_cell="0 1 3 4 2 3 4 1", arp_stride=2,
            progs=dict(
                A=["DMaj9", "Bm9", "Em9", "A13"],
                B=["GMaj9", "F#m7", "Em9", "A9"],
                C=["Bm9", "GMaj9", "Em11", "A7sus4"],
                End=["Em9", "DMaj9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 2, 5, "F#5", 0.72), (0, 8, 4, "A5", 0.74), (0, 12, 4, "B5", 0.72),
                    (1, 0, 8, "C#6", 0.74), (1, 10, 6, "B5", 0.70),
                    (2, 0, 6, "A5", 0.72), (2, 8, 6, "F#5", 0.68),
                    (3, 0, 10, "E5", 0.66),
                    (4, 2, 5, "A5", 0.74), (4, 8, 4, "B5", 0.76), (4, 12, 4, "D6", 0.76),
                    (5, 0, 8, "C#6", 0.72), (5, 10, 6, "A5", 0.68),
                    (6, 0, 6, "B5", 0.70), (6, 8, 6, "F#5", 0.66),
                    (7, 0, 12, "D5", 0.64),
                ]),
                glass=("GlassPluck", notes_from_sym([
                    (0, 0, 10, "A5", 0.58), (1, 4, 10, "F#5", 0.56), (2, 0, 10, "E5", 0.58), (3, 4, 10, "C#5", 0.54),
                    (4, 0, 10, "B5", 0.60), (5, 4, 10, "A5", 0.58), (6, 0, 10, "F#5", 0.56), (7, 4, 12, "D5", 0.54),
                ])),
            ),
            sections=[
                dict(name="breeze_in", bars=8, prog="A", pad=0.42, rhodes=0.76, keys="glass", cutoff=(0.68, 0.88)),
                dict(name="coast_a", bars=16, prog="A", pad=0.48, rhodes=0.80, bass=0.90, drums="downtempo", cutoff=(0.88, 0.98)),
                dict(name="sunset_lead", bars=16, prog="A", pad=0.52, rhodes=0.76, bass=0.92, drums="downtempo", lead="lead", cutoff=(0.94, 1.04)),
                dict(name="harbor_b", bars=16, prog="B", pad=0.54, rhodes=0.80, bass=0.88, arp=0.44, drums="lofi_swing", drum_vel=1, keys="glass", cutoff=(0.90, 1.02)),
                dict(name="interlude", bars=8, prog="C", pad=0.58, rhodes=0.82, bass=0.80, keys="glass", cutoff=(0.82, 0.96)),
                dict(name="horizon_c", bars=16, prog="C", pad=0.52, rhodes=0.78, bass=0.92, arp=0.46, drums="downtempo", lead="lead", cutoff=(0.94, 1.04)),
                dict(name="fade_out", bars=12, prog="A", pad=0.46, rhodes=0.74, bass=0.70, drums="downtempo", drum_vel=1, cutoff=(0.86, 0.54)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 19. Rootkit Handshake (Hacker)
        dict(
            slug="Rootkit_Handshake", title="Rootkit Handshake", style="hacker",
            bpm=126, key="Cm", swing=0.02, bars_per_chord=2, bass_preset="hacker_drive",
            arp_cell="0 1 2 4 3 1 2 0", arp_stride=1,
            progs=dict(
                A=["Cm", "AbMaj7", "Fm9", "G7"],
                B=["Cm", "EbMaj7", "Fm9", "G7b13"],
                C=["AbMaj7", "Fm9", "Dm7b5", "G7"],
                End=["Cm9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 0, 3, "C5", 0.78), (0, 6, 3, "Eb5", 0.76), (0, 12, 4, "G5", 0.80),
                    (1, 2, 4, "F5", 0.76), (1, 8, 6, "Eb5", 0.74),
                    (2, 0, 3, "D5", 0.76), (2, 6, 3, "C5", 0.74), (2, 12, 4, "Bb4", 0.72),
                    (3, 0, 10, "G4", 0.74),
                    (4, 0, 3, "C5", 0.80), (4, 6, 3, "G5", 0.82), (4, 12, 4, "Ab5", 0.84),
                    (5, 2, 4, "G5", 0.78), (5, 8, 6, "F5", 0.76),
                    (6, 0, 4, "Eb5", 0.76), (6, 8, 4, "D5", 0.74),
                    (7, 0, 12, "C5", 0.78),
                ]),
                strings=notes_from_sym([
                    (0, 0, 30, "G5", 0.62), (2, 0, 30, "Ab5", 0.66), (4, 0, 30, "F5", 0.64), (6, 0, 30, "G5", 0.68),
                ]),
            ),
            sections=[
                dict(name="probe", bars=8, prog="A", drone=0.84, arp=0.72, drums="clock", cutoff=(0.36, 0.74), riser=4),
                dict(name="handshake_a", bars=16, prog="A", drone=0.76, bass=0.96, arp=0.92, drums="tension", cutoff=(0.74, 1.02), impact=True),
                dict(name="escalate_a", bars=24, prog="A,B,A", pad=0.68, bass=1.00, arp=1.02, drums="chase", lead="lead", cutoff=(0.98, 1.18), impact=True),
                dict(name="pivot_break", bars=8, prog="C", drone=0.88, pad=0.72, arp=0.58, strings="strings", cutoff=(0.44, 0.92), riser=4),
                dict(name="payload_c", bars=24, prog="C,B,A", pad=0.76, bass=1.00, arp=1.06, drums="chase", lead="lead", strings="strings", cutoff=(1.04, 1.24), impact=True, down=True),
                dict(name="exfil_hold", bars=16, prog="A", drone=0.74, bass=0.92, arp=0.88, drums="tension", cutoff=(0.92, 0.56)),
                dict(name="clean_exit", bars=8, prog="A", drone=0.80, arp=0.46, drums="clock", cutoff=(0.54, 0.28)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),

        # 20. Kernel Panic Sequence (Hacker)
        dict(
            slug="Kernel_Panic_Sequence", title="Kernel Panic Sequence", style="hacker",
            bpm=122, key="F#m", swing=0.02, bars_per_chord=2, bass_preset="hacker_drive",
            arp_cell="0 2 1 4 2 3 0 1", arp_stride=1,
            progs=dict(
                A=["F#m", "DMaj7", "Bm9", "C#7"],
                B=["F#m", "AMaj7", "Bm9", "C#7b13"],
                C=["DMaj7", "Bm9", "G#m7b5", "C#7"],
                End=["F#m9"],
            ),
            motifs=dict(
                lead=notes_from_sym([
                    (0, 0, 3, "F#5", 0.78), (0, 6, 3, "A5", 0.80), (0, 12, 4, "C#6", 0.82),
                    (1, 2, 4, "B5", 0.78), (1, 8, 6, "A5", 0.74),
                    (2, 0, 3, "G#5", 0.76), (2, 6, 3, "F#5", 0.74), (2, 12, 4, "E5", 0.72),
                    (3, 0, 10, "C#5", 0.74),
                    (4, 0, 3, "F#5", 0.80), (4, 6, 3, "B5", 0.82), (4, 12, 4, "C#6", 0.84),
                    (5, 2, 4, "D6", 0.82), (5, 8, 6, "C#6", 0.78),
                    (6, 0, 4, "B5", 0.76), (6, 8, 4, "G#5", 0.74),
                    (7, 0, 12, "F#5", 0.78),
                ]),
                strings=notes_from_sym([
                    (0, 0, 30, "C#6", 0.62), (2, 0, 30, "D6", 0.66), (4, 0, 30, "B5", 0.64), (6, 0, 30, "C#6", 0.68),
                ]),
            ),
            sections=[
                dict(name="boot_fault", bars=8, prog="A", drone=0.86, arp=0.70, drums="clock", cutoff=(0.34, 0.72), riser=4),
                dict(name="trace_a", bars=16, prog="A", drone=0.78, bass=0.96, arp=0.94, drums="tension", cutoff=(0.72, 1.00), impact=True),
                dict(name="overflow_a", bars=24, prog="A,B,A", pad=0.70, bass=1.00, arp=1.04, drums="chase", lead="lead", cutoff=(0.98, 1.18), impact=True),
                dict(name="halt_break", bars=8, prog="C", drone=0.90, pad=0.74, arp=0.56, strings="strings", cutoff=(0.42, 0.90), riser=4),
                dict(name="panic_c", bars=24, prog="C,B,A", pad=0.78, bass=1.00, arp=1.06, drums="chase", lead="lead", strings="strings", cutoff=(1.04, 1.24), impact=True, down=True),
                dict(name="recover", bars=16, prog="A", drone=0.76, bass=0.90, arp=0.86, drums="tension", cutoff=(0.90, 0.54)),
                dict(name="quiet_down", bars=8, prog="A", drone=0.82, arp=0.44, drums="clock", cutoff=(0.52, 0.26)),
                dict(name="resolve", bars=4, resolve=True),
            ],
        ),
    ]


# Catalog composer for scaling cleanly to 5-10+ hours of varied Csound .csd files
ADJS = [
    "Abyssal", "Nocturnal", "Quiet", "Velvet", "Submarine", "Orbital", "Distant",
    "Glass", "Midnight", "Silent", "Silver", "Deep", "Phantom", "Static",
    "Polar", "Twilight", "Amber", "Obsidian", "Pale", "Slow", "Cold", "Soft",
    "Hidden", "Signal", "Luminous", "Boreal", "Coastal", "Indigo", "Hollow", "Lucid",
]
NOUNS = [
    "Meridian", "Peering", "Backbone", "Horizon", "Keepalive", "Terminator",
    "Bathymetry", "Uplink", "Landing", "Trench", "Convergence", "Transit",
    "Handshake", "Beacon", "Route_Table", "Drift", "Switch", "Telemetry",
    "Repeater", "Anycast", "Fiber", "Circuit", "Gateway", "Spectrum",
    "Attenuation", "Loopback", "Overlay", "Vector", "Corridor", "Nocturne",
    "Carrier", "Relay", "Pulse", "Window", "Current", "Terminal", "Echo", "Wave",
]
PROG_TEMPLATES = [
    ("minor", [(0, "m9"), (8, "Maj9"), (3, "Maj9"), (10, "6/9")], [(5, "m9"), (0, "m9"), (8, "Maj9"), (7, "7sus4")], [(3, "Maj9"), (10, "add9"), (5, "m11"), (0, "m9")], [(0, "m9")]),
    ("minor", [(0, "m9"), (10, "add9"), (8, "Maj7"), (7, "7sus4")], [(5, "m9"), (0, "m9"), (1, "Maj9"), (7, "7")], [(8, "Maj9"), (3, "Maj9"), (5, "m9"), (7, "7sus4")], [(0, "m9")]),
    ("minor", [(0, "m11"), (8, "Maj9"), (5, "m9"), (7, "7b13")], [(5, "m9"), (3, "Maj9"), (2, "m7b5"), (7, "7")], [(8, "Maj7"), (10, "6/9"), (0, "m9"), (3, "Maj9")], [(5, "m11"), (0, "m9")]),
    ("dorian", [(0, "m9"), (5, "7"), (10, "Maj9"), (7, "m7")], [(8, "Maj9"), (10, "6/9"), (0, "m9"), (5, "add9")], [(2, "m7"), (5, "add9"), (10, "Maj9"), (0, "m9")], [(0, "m9")]),
    ("minor", [(0, "m9"), (3, "Maj9"), (10, "add9"), (5, "m9")], [(8, "Maj7"), (10, "6"), (0, "m9"), (3, "Maj7")], [(5, "m11"), (8, "Maj9"), (3, "Maj9"), (7, "7sus4")], [(0, "m9")]),
    ("phrygian", [(0, "mb2"), (0, "mb6"), (0, "5"), (7, "7sus4")], [(1, "Maj7"), (0, "m9"), (6, "tritone"), (7, "7")], [(5, "m9"), (1, "Maj9"), (0, "mb2"), (7, "7sus4")], [(0, "m9")]),
]


def compose_melody(rng: random.Random, tonic: int, mode: str, chord_syms: list[str], sparse: bool = False) -> list[tuple]:
    chords = voice_lead(chord_syms)
    rhythms = [
        [(0, 5.5), (6, 2.0), (8, 6.0)],
        [(0, 6.0), (8, 6.0)],
        [(2, 4.0), (6, 4.0), (10, 6.0)],
        [(0, 3.0), (3, 3.0), (6, 4.0), (12, 4.0)],
    ]
    r_a = [(0, 8.0)] if sparse else rng.choice(rhythms)
    r_b = [(0, 10.0), (12, 4.0)] if sparse else rng.choice(rhythms)
    targets = [1, 3, 5, 4, 5, 6, 3, 1] if rng.random() < 0.5 else [5, 3, 4, 2, 6, 5, 3, 1]

    out = []
    deg = targets[0]
    for b in range(8):
        slots = [(0, 12.0)] if b == 7 else (r_a if b % 2 == 0 else r_b)
        _, ch_notes = chords[(b // 2) % len(chords)]
        for si, (st, dur) in enumerate(slots):
            if si == 0:
                deg = targets[b]
            else:
                deg = max(1, min(8, deg + (1 if b in (4, 5) else (-1 if b == 6 else rng.choice([-1, 0, 1])))))
            midi = scale_midi(tonic, mode, deg)
            if si == 0 and ch_notes:
                cands = [n + sh for n in ch_notes for sh in (0, 12) if tonic - 3 <= n + sh <= tonic + 15]
                if cands:
                    midi = min(cands, key=lambda c: abs(c - midi))
            while midi > 77:
                midi -= 12
            while midi < 60:
                midi += 12
            vel = 0.72 if si == 0 else 0.66
            if b in (4, 5):
                vel += 0.06
            out.append((b, st, dur, midi, vel))
    return out


def catalog_specs(target_hours: float, seed: int, used_slugs: set[str]) -> list[dict]:
    rng = random.Random(seed)
    adjs = list(ADJS)
    nouns = list(NOUNS)
    rng.shuffle(adjs)
    rng.shuffle(nouns)

    # Style rotation keeps suspense as an occasional treat (~1 in 12 tracks), not overwhelming the shuffle
    styles = [
        "deep_house", "tech_noir", "synth_lofi", "acid_house", "downtempo",
        "deep_house", "synth_lofi", "acid_house", "downtempo", "tech_noir",
        "deep_house", "suspense",
    ]
    key_walk = [5, 2, 0, 9, 7, 4, 10, 3, 8, 1, 6, 11]

    specs = []
    accum_sec = 0.0
    target_sec = target_hours * 3600.0
    idx = 0

    while accum_sec < target_sec and idx < 220:
        style = styles[idx % len(styles)]
        extended = (idx % 5 == 4)
        root_pc = key_walk[(idx * 5 + rng.randint(0, 2)) % 12]
        if style == "suspense":
            mode, ra, rb, rc, rend = PROG_TEMPLATES[5]
        else:
            mode, ra, rb, rc, rend = PROG_TEMPLATES[(idx + rng.randint(0, 4)) % 5]

        def xpose(rels):
            return [PC_NAMES[(root_pc + s) % 12] + q for s, q in rels]

        pa, pb, pc_prog, pend = xpose(ra), xpose(rb), xpose(rc), xpose(rend)

        suffix = "_Suite" if extended else ""
        slug = None
        for tries in range(128):
            a = adjs[(idx + tries * 7) % len(adjs)]
            n = nouns[(idx + (idx // len(adjs)) * 5 + tries * 11) % len(nouns)]
            cand = f"{a}_{n}{suffix}"
            if cand not in used_slugs:
                used_slugs.add(cand)
                slug = cand
                break
        if not slug:
            slug = f"Nocturne_Route_{idx + 1:03d}{suffix}"
            used_slugs.add(slug)

        bpm_ranges = {
            "deep_house": (118, 124), "tech_noir": (105, 117), "synth_lofi": (80, 91),
            "acid_house": (120, 127), "downtempo": (88, 102), "suspense": (98, 118),
        }
        lo, hi = bpm_ranges[style]
        bpm = float(rng.randint(lo, hi))
        swing = {"deep_house": 0.11, "tech_noir": 0.04, "synth_lofi": 0.24, "acid_house": 0.08, "downtempo": 0.16, "suspense": 0.03}[style]
        bpc = 1 if (style == "synth_lofi" and rng.random() < 0.65) else 2

        tonic = 60 + root_pc
        if tonic > 67:
            tonic -= 12

        theme_a = compose_melody(rng, tonic, mode, pa)
        theme_b = compose_melody(rng, tonic, mode, pc_prog)
        bridge_rh = ("Rhodes", compose_melody(rng, tonic, mode, pb, sparse=True))
        glass_c = ("GlassPluck", compose_melody(rng, tonic, mode, pc_prog, sparse=True))
        h_str = [(0, 0, 28, tonic + 7, 0.66), (2, 0, 28, tonic + 8, 0.70), (4, 0, 28, tonic + 13, 0.64), (6, 0, 28, tonic + 12, 0.62)]

        cells = ["0 2 4 3 1 4 2 3", "0 2 1 4 2 3 1 2", "0 3 2 4 3 1 4 2", "0 1 2 4 3 2 1 3"]
        bass_map = {
            "deep_house": rng.choice(["bubbling", "offbeat_deep"]),
            "tech_noir": "moog_sustained",
            "synth_lofi": "mellow_sub",
            "acid_house": "rolling_acid",
            "downtempo": "warm_down",
            "suspense": rng.choice(["suspense_pulse", "deep_stealth"]),
        }

        if extended:
            bscale = 32 if style in ("deep_house", "acid_house", "tech_noir", "suspense") else 24
            secs = [
                dict(name="act1_intro", bars=16, prog="A", pad=0.74, drone=(0.85 if style == "suspense" else 0), arp=0.60, cutoff=(0.36, 0.88), riser=4),
                dict(name="act1_groove", bars=bscale, prog="A", drums=("tension" if style == "suspense" else "core"), bass=0.94, pad=0.84, arp=0.88, cutoff=(0.82, 1.00), impact=(style == "suspense")),
                dict(name="act1_theme", bars=bscale, prog="A", drums=("chase" if style == "suspense" else "full"), bass=1.00, pad=0.88, arp=0.94, lead="theme_a", cutoff=(0.96, 1.12), down=True),
                dict(name="act1_bridge", bars=16, prog="B", drums="core", bass=0.92, pad=0.94, rhodes=0.84, keys="bridge_rh", cutoff=(0.88, 1.08)),
                dict(name="act1_peak", bars=bscale, prog="B,A,A", drums=("chase" if style == "suspense" else "full"), bass=1.00, pad=0.94, arp=1.00, lead="theme_a", cutoff=(1.06, 1.16)),
                dict(name="act2_descent", bars=16, prog="C", drums="clock", drone=(0.95 if style == "suspense" else 0), bass=0.76, pad=0.92, arp=0.70, cutoff=(0.90, 0.48), impact=(style == "suspense")),
                dict(name="act2_ambient", bars=32, prog="C", pad=0.96, drone=(0.90 if style == "suspense" else 0), rhodes=(0 if style == "suspense" else 0.96), strings=("h_str" if style == "suspense" else ""), keys="glass_c", cutoff=(0.44, 0.96)),
                dict(name="act2_emerge", bars=16, prog="B", drums=("tension" if style == "suspense" else "build"), pad=0.98, arp=0.90, keys="bridge_rh", cutoff=(0.64, 1.40), riser=4),
                dict(name="act3_reentry", bars=bscale, prog="C,B,A", drums=("chase" if style == "suspense" else "full"), bass=1.00, pad=0.96, arp=1.02, lead="theme_b", cutoff=(1.08, 1.18), impact=(style == "suspense"), down=True),
                dict(name="act3_groove", bars=bscale, prog="A", drums="full", bass=1.00, pad=0.90, arp=0.96, rhodes=0.76, cutoff=(0.92, 1.10)),
                dict(name="act3_finale", bars=bscale, prog="B,A,A", drums=("chase" if style == "suspense" else "full"), bass=1.00, pad=0.98, arp=1.04, lead="theme_a", keys="bridge_rh", cutoff=(1.10, 1.18), down=True),
                dict(name="outro_strip", bars=16, prog="A", drums="strip", bass=0.78, pad=0.74, arp=0.60, cutoff=(0.88, 0.30)),
                dict(name="resolve", bars=6, resolve=True),
            ]
        elif style == "suspense":
            secs = [
                dict(name="cold_open", bars=12, prog="A", drone=0.95, drums="clock", arp=0.52, cutoff=(0.28, 0.68), riser=4),
                dict(name="coil_1", bars=16, prog="A", drone=0.85, drums="tension", bass=0.88, arp=0.86, keys="bridge_rh", cutoff=(0.58, 1.02), impact=True),
                dict(name="escalate_1", bars=24, prog="B,A,A", drone=0.76, drums="chase", bass=1.00, pad=0.72, arp=1.02, lead="theme_a", cutoff=(0.94, 1.20), impact=True),
                dict(name="void_drop", bars=16, prog="A", drone=1.00, strings="h_str", keys="bridge_rh", cutoff=(0.34, 0.72), impact=True),
                dict(name="tick_build", bars=16, prog="C", drone=0.90, drums="tension", bass=0.82, arp=0.84, strings="h_str", cutoff=(0.55, 1.38), riser=4),
                dict(name="breach_peak", bars=24, prog="B,C,A", drone=0.80, drums="chase", bass=1.00, pad=0.82, arp=1.06, lead="theme_b", strings="h_str", cutoff=(1.08, 1.26), impact=True, down=True),
                dict(name="aftermath", bars=24, prog="A", drone=0.85, drums="tension", bass=0.86, arp=0.82, keys="bridge_rh", cutoff=(0.92, 0.48)),
                dict(name="cooldown", bars=12, prog="A", drone=0.90, drums="clock", arp=0.44, strings="h_str", cutoff=(0.48, 0.26)),
                dict(name="resolve", bars=4, resolve=True),
            ]
        elif style == "synth_lofi":
            secs = [
                dict(name="intro", bars=8, prog="A", rhodes=0.88, pad=0.45, cutoff=(0.68, 0.88)),
                dict(name="groove_a", bars=12, prog="A", drums="full", bass=0.92, pad=0.68, rhodes=1.00, cutoff=(0.88, 0.96)),
                dict(name="theme_a", bars=16, prog="A", drums="full", bass=0.95, pad=0.72, rhodes=1.00, arp=0.52, lead="theme_a", cutoff=(0.94, 1.02)),
                dict(name="bridge_b", bars=16, prog="B", drums="core", bass=0.90, pad=0.78, rhodes=1.00, arp=0.56, cutoff=(0.92, 1.04)),
                dict(name="spotlight", bars=8, prog="C", pad=0.86, rhodes=1.04, keys="glass_c", cutoff=(0.80, 0.98)),
                dict(name="movement_c", bars=16, prog="C", drums="core", bass=0.92, pad=0.80, rhodes=1.00, arp=0.58, lead="theme_b", cutoff=(0.94, 1.04)),
                dict(name="return_a", bars=24, prog="A", drums="full", bass=0.95, pad=0.74, rhodes=1.00, arp=0.58, lead="theme_a", cutoff=(0.98, 0.86)),
                dict(name="outro", bars=4, prog="A", drums="strip", bass=0.75, pad=0.64, rhodes=0.88, cutoff=(0.82, 0.55)),
                dict(name="resolve", bars=4, resolve=True),
            ]
        elif style == "downtempo":
            secs = [
                dict(name="intro", bars=8, prog="A", pad=0.80, arp=0.76, cutoff=(0.54, 0.86)),
                dict(name="groove_a", bars=16, prog="A", drums="full", bass=0.92, pad=0.86, rhodes=0.90, arp=0.88, cutoff=(0.84, 0.96)),
                dict(name="theme_a", bars=16, prog="A", drums="full", bass=0.96, pad=0.90, rhodes=0.94, arp=0.92, lead="theme_a", cutoff=(0.90, 1.02)),
                dict(name="bridge_b", bars=16, prog="B", drums="core", bass=0.92, pad=0.94, rhodes=0.96, arp=0.95, cutoff=(0.88, 1.06)),
                dict(name="pocket", bars=8, prog="C", pad=0.98, rhodes=1.00, keys="glass_c", cutoff=(0.76, 0.98)),
                dict(name="movement_c", bars=16, prog="C", drums="core", bass=0.92, pad=0.92, rhodes=0.94, arp=0.92, lead="theme_b", cutoff=(0.94, 1.06)),
                dict(name="return_a", bars=24, prog="A,B,A", drums="full", bass=0.94, pad=0.90, rhodes=0.94, arp=0.90, lead="theme_a", cutoff=(0.98, 0.88)),
                dict(name="outro", bars=8, prog="A", drums="strip", bass=0.76, pad=0.74, rhodes=0.82, arp=0.65, cutoff=(0.84, 0.40)),
                dict(name="resolve", bars=4, resolve=True),
            ]
        else:
            # Deep House / Acid House / Tech-Noir (~5:00)
            secs = [
                dict(name="intro", bars=12, prog="A", pad=0.74, arp=0.62, cutoff=(0.40, 0.94), riser=2),
                dict(name="groove_a", bars=16, prog="A", drums="core", bass=0.96, pad=0.84, arp=0.90, cutoff=(0.86, 1.00)),
                dict(name="theme_a", bars=24, prog="A", drums="full", bass=1.00, pad=0.88, arp=0.94, lead="theme_a", cutoff=(0.95, 1.08), down=True),
                dict(name="breakdown", bars=16, prog="B", drums="build", pad=1.00, arp=0.86, keys="bridge_rh", cutoff=(0.64, 1.42), riser=4),
                dict(name="climax_1", bars=24, prog="B,A,A", drums="full", bass=1.00, pad=0.95, arp=1.00, lead="theme_a", cutoff=(1.08, 1.16), down=True),
                dict(name="movement_c", bars=24, prog="C", drums="core", bass=0.92, pad=0.92, rhodes=0.76, keys="glass_c", cutoff=(0.74, 1.18), riser=4),
                dict(name="climax_2", bars=24, prog="B,A,A", drums="full", bass=1.00, pad=0.96, arp=1.02, lead="theme_b", cutoff=(1.08, 1.18), down=True),
                dict(name="outro", bars=8, prog="A", drums="strip", bass=0.80, pad=0.72, arp=0.62, cutoff=(0.90, 0.34)),
                dict(name="resolve", bars=4, resolve=True),
            ]

        total_bars = sum(s["bars"] for s in secs) + 1
        est_sec = total_bars * (240.0 / bpm)
        accum_sec += est_sec

        specs.append(dict(
            slug=slug,
            title=slug.replace("_", " "),
            style=style,
            bpm=bpm,
            key=PC_NAMES[root_pc] + "m",
            swing=swing,
            bars_per_chord=bpc,
            bass_preset=bass_map[style],
            arp_cell=rng.choice(cells),
            arp_stride=1 if style in ("deep_house", "tech_noir", "suspense") else 2,
            arp_oct_up=(style in ("synth_lofi", "acid_house", "downtempo")),
            arp_glass=(style != "suspense" and rng.random() < 0.28),
            cfg=dict(
                drum_mode=rng.choice([1, 2]) if style == "deep_house" else STYLE_DEFAULTS[style]["drum_mode"],
            ),
            progs=dict(A=pa, B=pb, C=pc_prog, End=pend),
            motifs=dict(theme_a=theme_a, theme_b=theme_b, bridge_rh=bridge_rh, glass_c=glass_c, h_str=h_str),
            sections=secs,
        ))
        idx += 1

    return specs


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate standalone Csound (.csd) track files.")
    parser.add_argument("--signatures", action="store_true", help="Write the 10 curated signature .csd tracks into music/tracks/")
    parser.add_argument("--hours", type=float, default=0.0, help="Generate additional catalog .csd files to reach target total hours")
    parser.add_argument("--out", default=str(ROOT / "catalog_csd"), help="Output directory for generated catalog .csd files")
    parser.add_argument("--seed", type=int, default=20261214, help="Deterministic seed for catalog generation")
    args = parser.parse_args()

    sigs = signature_specs()
    used_slugs = {s["slug"] for s in sigs}
    sig_sec = 0.0

    if args.signatures:
        tracks_dir = ROOT / "tracks"
        for s in sigs:
            dur = emit_csd(s, tracks_dir / f"{s['slug']}.csd", lib_rel="../lib")
            sig_sec += dur
        print(f"Wrote {len(sigs)} signature Csound .csd files into {tracks_dir} ({sig_sec / 3600.0:.2f} hours).")

    if args.hours > 0:
        out_dir = Path(args.out)
        out_dir.mkdir(parents=True, exist_ok=True)
        # Include copies of signatures or only remaining hours? Only remaining hours if --signatures also used
        rem_hours = max(0.0, args.hours - (sig_sec / 3600.0))
        lib_rel = os.path.relpath(ROOT / "lib", out_dir)
        cat = catalog_specs(rem_hours, args.seed, used_slugs)
        cat_sec = 0.0
        for s in cat:
            cat_sec += emit_csd(s, out_dir / f"{s['slug']}.csd", lib_rel=lib_rel)
        print(f"Wrote {len(cat)} catalog Csound .csd files into {out_dir} ({cat_sec / 3600.0:.2f} hours).")

    return 0


import os

if __name__ == "__main__":
    raise SystemExit(main())
