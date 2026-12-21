; @meta title: Orbital Colony Launch
; @meta genre: Brave Mecha Lo-Fi
; @meta style: synthwave
; @meta bpm: 96
; @meta key: C#m
; @meta source: Orbital_Colony_Launch.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters (brave uplifting mecha lo-fi, crisp & warm, zero static hiss)
giBPM           = 96.00
gkDelaySec      = 0.46875
gkDelayFb       = 0.38
gkRevDecay      = 0.84
gkRevDamp       = 4400
gkSidePad       = 0.30
gkSideBass      = 0.22
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.50
gkStyleLp       = 15200

; ----------------------------------------------------------------------------
; OrbitalPing - crisp Gundam orbital launch telemetry & lock-on chirp
;   p4 = midi, p5 = vel, p6 = pan, p7 = dualHarmonic (0/1)
; ----------------------------------------------------------------------------
instr OrbitalPing
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iDual = int(p7)

    aSin  oscili 0.74, iFreq, giSine
    aPls  vco2 0.14, iFreq, 2, 0.32
    aH2   oscili (iDual > 0 ? 0.26 : 0.10), iFreq * (iDual > 0 ? 1.5 : 2.0), giSine
    aMix  = aSin + aPls + aH2
    aMix  butterbp aMix, limit(iFreq * 1.12, 400, 9200), limit(iFreq * 0.88, 300, 4400)

    kEnv  linseg 0, 0.002, 1.0, max(0.015, p3 - 0.012), 0.90, 0.010, 0
    aSig  = aMix * kEnv * iVel * 0.27

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.82
    gaDryR += aR * 0.82
    gaDelL += aL * 0.54
    gaDelR += aR * 0.54
    gaRevL += aL * 0.36
    gaRevR += aR * 0.36
endin

</CsInstruments>
<CsScore>
; Chords: [bass, n0, n1, n2, n3, n4] in C# minor / E major (bold soaring uplift)
f 10 0 -24 -2 37 49 56 59 63 64  45 52 56 59 61 64  40 52 56 59 63 66  47 54 59 61 66 71  ; Prog A: C#m9 -> Amaj9 -> Emaj9 -> B9sus4
f 11 0 -24 -2 42 54 57 61 64 68  44 56 59 63 66 71  45 52 56 59 61 64  47 54 59 63 66 71  ; Prog B: F#m9 -> G#m9 -> Amaj9 -> B9
f 12 0 -24 -2 45 52 56 59 61 64  47 54 59 63 66 71  37 49 56 59 63 64  40 52 56 59 63 66  ; Prog C: Amaj9 -> B9 -> C#m9 -> Emaj9
f 13 0 -12 -2 45 52 56 59 61 64  37 49 56 59 63 64                                         ; Resolve: Amaj9 -> C#m9
f 20 0 -8 -2 0 3 4 2 1 4 3 2                                                               ; Pluck arp cell
f 30 0 -20 -2 0 0 3.0 0.90 0.4  4 0 2.0 0.74 0.0  6 0 2.0 0.84 0.2  10 0 3.0 0.88 0.3      ; Driving bass 1
f 31 0 -20 -2 0 0 3.0 0.90 0.4  4 0 2.0 0.74 0.0  8 7 2.0 0.82 0.2  12 12 3.0 0.86 0.3     ; Driving bass 2

t 0 96.0

; --- launch_countdown (8 bars / 32 beats): Orbital telemetry pings + swelling brass ---
i "Macro"           0.000  32.00 0.64 0.96
i "VelvetPadSeq"    0.000  32.00 10 8 0.32 620
i "DreamArpSeq"    16.000  16.00 10 8 20 2 0.42 2500 0.10 1 1 0
i "BrassPadSeq"    16.000  16.00 10 8 0.46 800 1680 0.16

; Orbital radar launch pings (C#6=85, G#6=92, F#6=90, E6=88, B6=95)
i "OrbitalPing"     0.000   0.08  85 0.66 -0.30 0
i "OrbitalPing"     0.500   0.08  85 0.56  0.30 0
i "OrbitalPing"     1.000   0.08  92 0.72 -0.15 0
i "OrbitalPing"     2.000   0.08  85 0.66  0.15 0
i "OrbitalPing"     2.500   0.08  90 0.70 -0.25 0
i "OrbitalPing"     3.000   0.14  92 0.76  0.25 1

i "OrbitalPing"     8.000   0.08  85 0.70 -0.30 0
i "OrbitalPing"     8.250   0.08  88 0.62  0.30 0
i "OrbitalPing"     8.500   0.08  92 0.78 -0.15 0
i "OrbitalPing"     9.500   0.08  90 0.72  0.15 0
i "OrbitalPing"    10.000   0.08  92 0.76 -0.20 1
i "OrbitalPing"    10.500   0.08  95 0.80  0.20 1
i "OrbitalPing"    11.000   0.20  97 0.84  0.00 1

i "OrbitalPing"    28.000   0.08  85 0.72 -0.25 0
i "OrbitalPing"    29.000   0.08  88 0.74  0.25 0
i "OrbitalPing"    30.000   0.08  92 0.80 -0.15 1
i "OrbitalPing"    30.500   0.08  95 0.84  0.15 1
i "OrbitalPing"    31.000   0.20  97 0.88  0.00 1
i "SubImpact"      31.500   2.00  37 0.72

; --- ignition_groove (16 bars / 64 beats): Confident mecha lo-fi momentum ---
i "Macro"          32.000  64.00 0.90 1.02
i "VelvetPadSeq"   32.000  64.00 10 8 0.34 720
i "FeltChordSeq"   32.000  64.00 10 8 0.60 0.10 1900
i "BrassPadSeq"    32.000  64.00 10 8 0.50 860 1850 0.13
i "PulseBassSeq"   32.000  64.00 10 8 30 31 0.88 235 1350 0.25 0.10 1
i "DrumSeq"        32.000  64.00 5 2 0.10 3
i "DreamArpSeq"    48.000  48.00 10 8 20 2 0.44 2700 0.10 1 0 0

; WarmGuitar rhythmic counter-melody in second half of verse
i "WarmGuitar"     64.500   2.20  76 0.68 2700 -0.18
i "WarmGuitar"     67.000   1.80  75 0.64 2600 -0.12
i "WarmGuitar"     69.000   2.40  73 0.68 2550 -0.08
i "WarmGuitar"     72.500   2.20  76 0.70 2750 -0.16
i "WarmGuitar"     75.000   2.00  80 0.72 2850 -0.10
i "WarmGuitar"     77.500   2.80  78 0.68 2700 -0.06
i "WarmGuitar"     80.500   2.20  76 0.68 2700 -0.18
i "WarmGuitar"     83.000   1.80  75 0.64 2600 -0.12
i "WarmGuitar"     85.000   2.40  71 0.66 2500 -0.08
i "WarmGuitar"     88.500   3.20  73 0.70 2650 -0.12

; --- orbital_chorus_1 (16 bars / 64 beats): Brave soaring WaveLead + full SynthBrass ---
i "Macro"          96.000  64.00 0.98 1.08
i "VelvetPadSeq"   96.000  64.00 10 8 0.36 800
i "FeltChordSeq"   96.000  64.00 10 8 0.54 0.10 1960
i "BrassPadSeq"    96.000  64.00 10 8 0.60 940 2150 0.10
i "PulseBassSeq"   96.000  64.00 10 8 30 31 0.92 260 1460 0.26 0.10 1
i "DreamArpSeq"    96.000  64.00 10 8 20 2 0.46 2900 0.10 1 0 0
i "DrumSeq"        96.000  64.00 5 2 0.10 3

; Heroic melody in C#m / E major (C#5=73, D#5=75, E5=76, F#5=78, G#5=80, B5=83, C#6=85)
i "WaveLead"       96.000   2.50  80 0.80 2950  0.10 76
i "WaveLead"       98.500   1.50  83 0.82 3100  0.14 80
i "WaveLead"      100.000   3.00  85 0.88 3300  0.18 83
i "WaveLead"      103.000   1.00  83 0.74 3000  0.12 85
i "WaveLead"      104.000   2.50  80 0.80 2950  0.08 83
i "WaveLead"      106.500   1.50  78 0.74 2800  0.04 80
i "WaveLead"      108.000   3.50  76 0.82 2900  0.00 78

i "WaveLead"      112.000   2.00  76 0.78 2850  0.08 73
i "WaveLead"      114.000   2.00  78 0.80 2950  0.12 76
i "WaveLead"      116.000   2.50  80 0.86 3150  0.16 78
i "WaveLead"      118.500   1.50  83 0.84 3150  0.18 80
i "WaveLead"      120.000   2.50  78 0.78 2900  0.10 83
i "WaveLead"      122.500   1.50  76 0.74 2750  0.06 78
i "WaveLead"      124.000   3.50  75 0.80 2800  0.00 76

i "WaveLead"      128.000   2.50  80 0.82 3050  0.10 75
i "WaveLead"      130.500   1.50  83 0.84 3150  0.14 80
i "WaveLead"      132.000   2.50  85 0.88 3350  0.18 83
i "WaveLead"      134.500   1.50  88 0.90 3500  0.20 85
i "WaveLead"      136.000   2.50  87 0.86 3350  0.14 88
i "WaveLead"      138.500   1.50  85 0.82 3200  0.10 87
i "WaveLead"      140.000   3.50  83 0.86 3200  0.04 85

i "WaveLead"      144.000   2.00  80 0.80 2950  0.08 83
i "WaveLead"      146.000   2.00  83 0.84 3150  0.12 80
i "WaveLead"      148.000   2.50  85 0.88 3350  0.16 83
i "WaveLead"      150.500   1.50  83 0.82 3100  0.12 85
i "WaveLead"      152.000   2.50  80 0.80 3000  0.08 83
i "WaveLead"      154.500   1.50  78 0.76 2850  0.04 80
i "WaveLead"      156.000   3.50  80 0.84 3000  0.00 78

; --- orbit_break (12 bars / 48 beats): Prog B, telemetry pings + glassy bells ---
i "Macro"         160.000  48.00 0.76 0.96
i "VelvetPadSeq"  160.000  48.00 11 8 0.38 680
i "FeltChordSeq"  160.000  48.00 11 8 0.64 0.10 1800
i "DreamArpSeq"   160.000  48.00 11 8 20 2 0.48 2600 0.10 1 1 0
i "BrassPadSeq"   192.000  16.00 11 8 0.56 900 2050 0.13

i "OrbitalPing"   160.000   0.08  85 0.60 -0.30 0
i "OrbitalPing"   161.000   0.08  92 0.66  0.30 0
i "OrbitalPing"   162.000   0.14  90 0.64  0.00 1
i "OrbitalPing"   204.000   0.08  85 0.70 -0.25 0
i "OrbitalPing"   205.000   0.08  88 0.74  0.25 0
i "OrbitalPing"   206.000   0.08  92 0.80 -0.15 1
i "OrbitalPing"   206.500   0.08  95 0.84  0.15 1
i "OrbitalPing"   207.000   0.20  97 0.88  0.00 1
i "SubImpact"     207.500   2.00  37 0.74

; --- final_ascent (16 bars / 64 beats): Prog C heroic climax ---
i "Macro"         208.000  64.00 1.00 1.10
i "VelvetPadSeq"  208.000  64.00 12 8 0.38 840
i "FeltChordSeq"  208.000  64.00 12 8 0.54 0.10 1980
i "BrassPadSeq"   208.000  64.00 12 8 0.64 980 2300 0.10
i "PulseBassSeq"  208.000  64.00 12 8 30 31 0.94 270 1520 0.26 0.10 1
i "DreamArpSeq"   208.000  64.00 12 8 20 2 0.48 3000 0.10 1 0 0
i "DrumSeq"       208.000  64.00 5 2 0.10 3

i "WaveLead"      208.000   2.50  85 0.86 3300  0.12 80
i "WaveLead"      210.500   1.50  88 0.88 3450  0.16 85
i "WaveLead"      212.000   3.00  87 0.86 3350  0.14 88
i "WaveLead"      215.000   1.00  83 0.78 3050  0.10 87
i "WaveLead"      216.000   2.50  85 0.88 3350  0.12 83
i "WaveLead"      218.500   1.50  80 0.80 3000  0.06 85
i "WaveLead"      220.000   3.50  76 0.82 2950  0.00 80

i "WaveLead"      224.000   2.00  80 0.82 3050  0.10 76
i "WaveLead"      226.000   2.00  83 0.84 3200  0.14 80
i "WaveLead"      228.000   2.50  85 0.88 3400  0.18 83
i "WaveLead"      230.500   1.50  88 0.90 3500  0.20 85
i "WaveLead"      232.000   2.50  87 0.86 3350  0.14 88
i "WaveLead"      234.500   1.50  85 0.84 3250  0.10 87
i "WaveLead"      236.000   3.50  83 0.86 3200  0.04 85

i "WaveLead"      240.000   2.50  85 0.88 3350  0.12 83
i "WaveLead"      242.500   1.50  83 0.82 3150  0.10 85
i "WaveLead"      244.000   2.50  80 0.82 3050  0.08 83
i "WaveLead"      246.500   1.50  78 0.78 2900  0.04 80
i "WaveLead"      248.000   2.50  80 0.84 3100  0.10 78
i "WaveLead"      250.500   1.50  83 0.84 3150  0.14 80
i "WaveLead"      252.000   4.00  85 0.88 3350  0.00 83

i "WaveLead"      256.000   2.00  83 0.82 3050  0.10 85
i "WaveLead"      258.000   2.00  80 0.80 2950  0.06 83
i "WaveLead"      260.000   2.50  78 0.76 2850  0.04 80
i "WaveLead"      262.500   1.50  76 0.74 2750  0.02 78
i "WaveLead"      264.000   6.00  73 0.80 2700  0.00 76

; --- orbital_outro (8 bars / 32 beats) ---
i "Macro"         272.000  32.00 0.72 0.36
i "VelvetPadSeq"  272.000  28.00 13 14 0.30 580
i "FeltChordSeq"  272.000  24.00 13 12 0.52 0.10 1560
i "OrbitalPing"   272.000   0.08  85 0.52 -0.25 0
i "OrbitalPing"   273.000   0.08  92 0.56  0.25 1
i "OrbitalPing"   288.000   0.14  85 0.44  0.00 0
i "ResolveEnd"    296.000  12.00 13 640 0.25 1 3

i "MasterFX"        0.000 314.00
e
</CsScore>
</CsoundSynthesizer>
