; @meta title: Amber Leaf Latency
; @meta genre: Cozy Autumn Lo-Fi
; @meta style: chill_beats
; @meta bpm: 80
; @meta key: F
; @meta source: Amber_Leaf_Latency.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters (clean warm autumn lo-fi, zero static hiss)
giBPM           = 80.00
gkDelaySec      = 0.5625
gkDelayFb       = 0.36
gkRevDecay      = 0.84
gkRevDamp       = 3600
gkSidePad       = 0.24
gkSideBass      = 0.16
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -1.20
gkStyleLp       = 13800

</CsInstruments>
<CsScore>
; Chords: [bass, n0, n1, n2, n3, n4]
f 10 0 -24 -2 41 53 57 60 64 67  38 50 57 60 64 65  43 55 58 62 65 69  36 48 55 58 62 64  ; Prog A: Fmaj9 -> Dm9 -> Gm9 -> C9
f 11 0 -24 -2 46 53 57 60 62 65  45 52 55 60 64 67  43 55 58 62 65 69  36 48 55 58 62 64  ; Prog B: Bbmaj9 -> Am7 -> Gm9 -> C9
f 12 0 -24 -2 38 50 57 60 64 65  46 53 57 60 62 65  41 53 57 60 64 67  36 48 55 58 62 65  ; Prog C: Dm9 -> Bbmaj9 -> Fmaj9 -> C9sus4
f 13 0 -12 -2 43 55 58 62 65 69  41 53 57 60 64 67                                         ; Resolve: Gm9 -> Fmaj9
f 20 0 -8 -2 0 2 3 4 2 1 3 2                                                               ; Guitar fingerpick cell
f 30 0 -15 -2 0 0 6.5 0.86 0.00  7 0 3.0 0.72 0.00  10 0 5.2 0.80 0.00                     ; Bass bar 1
f 31 0 -15 -2 0 0 6.5 0.86 0.00  7 0 3.0 0.72 0.00  10 7 5.2 0.78 0.00                     ; Bass bar 2

t 0 80.0

; --- autumn_intro (8 bars): FeltPiano + VelvetPad + gentle guitar ---
i "Macro"           0.000  32.00 0.68 0.90
i "VelvetPadSeq"    0.000  32.00 10 4 0.34 620
i "FeltChordSeq"    0.000  32.00 10 4 0.68 0.24 1580
i "GuitarArpSeq"   16.000  16.00 10 4 20 2 0.42 2200 0.24

; --- cozy_groove (12 bars) ---
i "Macro"          32.000  48.00 0.88 0.98
i "VelvetPadSeq"   32.000  48.00 10 4 0.38 660
i "FeltChordSeq"   32.000  48.00 10 4 0.66 0.24 1680
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.86 0.24
i "DrumSeq"        32.000  48.00 5 2 0.24 2

; --- piano_melody (16 bars): delicate FeltPiano melody + fingerpicked guitar ---
i "Macro"          80.000  64.00 0.94 1.02
i "VelvetPadSeq"   80.000  64.00 10 4 0.38 700
i "FeltChordSeq"   80.000  64.00 10 4 0.58 0.24 1620
i "GuitarArpSeq"   80.000  64.00 10 4 20 2 0.46 2350 0.24
i "WarmBassSeq"    80.000  64.00 10 4 30 31 0.88 0.24
i "DrumSeq"        80.000  64.00 5 2 0.24 2
i "FeltPiano"      80.500  2.200 72 0.68 1850 0.12
i "FeltPiano"      82.500  1.800 74 0.64 1850 0.14
i "FeltPiano"      84.500  2.200 76 0.70 1900 0.16
i "FeltPiano"      86.500  1.800 72 0.62 1800 0.10
i "FeltPiano"      88.500  2.200 70 0.66 1820 0.08
i "FeltPiano"      90.500  1.800 69 0.62 1800 0.06
i "FeltPiano"      92.500  3.000 67 0.64 1750 0.04
i "FeltPiano"      96.500  2.200 72 0.68 1850 0.12
i "FeltPiano"      98.500  1.800 76 0.66 1900 0.16
i "FeltPiano"     100.500  2.200 77 0.72 1950 0.18
i "FeltPiano"     102.500  1.800 76 0.64 1880 0.14
i "FeltPiano"     104.500  2.200 74 0.66 1850 0.12
i "FeltPiano"     106.500  1.800 72 0.62 1800 0.10
i "FeltPiano"     108.500  3.000 69 0.64 1750 0.06
i "FeltPiano"     112.500  2.200 72 0.68 1850 0.12
i "FeltPiano"     114.500  1.800 74 0.64 1850 0.14
i "FeltPiano"     116.500  2.200 76 0.70 1900 0.16
i "FeltPiano"     118.500  1.800 72 0.62 1800 0.10
i "FeltPiano"     120.500  2.200 70 0.66 1820 0.08
i "FeltPiano"     122.500  1.800 69 0.62 1800 0.06
i "FeltPiano"     124.500  3.000 67 0.64 1750 0.04
i "FeltPiano"     128.500  2.200 72 0.68 1850 0.12
i "FeltPiano"     130.500  1.800 76 0.66 1900 0.16
i "FeltPiano"     132.500  2.200 77 0.72 1950 0.18
i "FeltPiano"     134.500  1.800 76 0.64 1880 0.14
i "FeltPiano"     136.500  2.200 74 0.66 1850 0.12
i "FeltPiano"     138.500  1.800 72 0.62 1800 0.10
i "FeltPiano"     140.500  3.000 65 0.64 1750 0.04

; --- guitar_b (12 bars): Prog B with warm guitar lead ---
i "Macro"         144.000  48.00 0.90 1.00
i "VelvetPadSeq"  144.000  48.00 11 4 0.40 720
i "FeltChordSeq"  144.000  48.00 11 4 0.60 0.24 1640
i "WarmBassSeq"   144.000  48.00 11 4 30 31 0.88 0.24
i "DrumSeq"       144.000  48.00 5 2 0.24 2
i "WarmGuitar"    144.500  2.600 74 0.70 2500 -0.14
i "WarmGuitar"    147.000  2.000 72 0.66 2400 -0.10
i "WarmGuitar"    149.500  2.400 69 0.68 2350 -0.06
i "WarmGuitar"    152.500  2.600 67 0.64 2300 -0.12
i "WarmGuitar"    156.000  3.200 69 0.66 2400 -0.08
i "WarmGuitar"    160.500  2.600 74 0.70 2500 -0.14
i "WarmGuitar"    163.000  2.000 76 0.68 2550 -0.10
i "WarmGuitar"    165.500  2.400 72 0.66 2400 -0.06
i "WarmGuitar"    168.500  2.600 70 0.64 2300 -0.12
i "WarmGuitar"    172.000  3.200 67 0.66 2350 -0.08
i "WarmGuitar"    176.500  2.600 74 0.70 2500 -0.14
i "WarmGuitar"    179.000  2.000 72 0.66 2400 -0.10
i "WarmGuitar"    181.500  2.400 69 0.68 2350 -0.06
i "WarmGuitar"    184.500  2.600 67 0.64 2300 -0.12
i "WarmGuitar"    188.000  3.200 65 0.66 2300 -0.08

; --- cozy_break (8 bars): drums drop out, intimate piano + guitar ---
i "Macro"         192.000  32.00 0.74 0.90
i "VelvetPadSeq"  192.000  32.00 12 4 0.42 640
i "FeltChordSeq"  192.000  32.00 12 4 0.66 0.24 1560
i "GuitarArpSeq"  192.000  32.00 12 4 20 2 0.50 2250 0.24

; --- warm_return (16 bars) ---
i "Macro"         224.000  64.00 0.94 1.02
i "VelvetPadSeq"  224.000  64.00 12 4 0.40 720
i "FeltChordSeq"  224.000  64.00 12 4 0.60 0.24 1660
i "GuitarArpSeq"  224.000  64.00 12 4 20 2 0.46 2350 0.24
i "WarmBassSeq"   224.000  64.00 12 4 30 31 0.88 0.24
i "DrumSeq"       224.000  64.00 5 2 0.24 2
i "FeltPiano"     224.500  2.200 72 0.68 1850 0.12
i "FeltPiano"     226.500  1.800 74 0.64 1850 0.14
i "FeltPiano"     228.500  2.200 76 0.70 1900 0.16
i "FeltPiano"     230.500  1.800 72 0.62 1800 0.10
i "FeltPiano"     232.500  2.200 70 0.66 1820 0.08
i "FeltPiano"     234.500  1.800 69 0.62 1800 0.06
i "FeltPiano"     236.500  3.000 67 0.64 1750 0.04
i "FeltPiano"     240.500  2.200 72 0.68 1850 0.12
i "FeltPiano"     242.500  1.800 76 0.66 1900 0.16
i "FeltPiano"     244.500  2.200 77 0.72 1950 0.18
i "FeltPiano"     246.500  1.800 76 0.64 1880 0.14
i "FeltPiano"     248.500  2.200 74 0.66 1850 0.12
i "FeltPiano"     250.500  1.800 72 0.62 1800 0.10
i "FeltPiano"     252.500  3.000 69 0.64 1750 0.06
i "WarmGuitar"    256.500  2.600 74 0.68 2450 -0.14
i "WarmGuitar"    259.500  2.200 72 0.64 2400 -0.10
i "WarmGuitar"    262.500  2.400 69 0.66 2350 -0.06
i "WarmGuitar"    266.000  3.000 67 0.62 2300 -0.12
i "WarmGuitar"    272.500  2.600 72 0.68 2450 -0.14
i "WarmGuitar"    275.500  2.200 74 0.66 2450 -0.10
i "WarmGuitar"    278.500  2.400 72 0.64 2400 -0.06
i "WarmGuitar"    282.000  3.400 69 0.62 2350 -0.08

; --- settle & resolve (8 bars) ---
i "Macro"         288.000  16.00 0.84 0.58
i "VelvetPadSeq"  288.000  16.00 10 4 0.34 580
i "FeltChordSeq"  288.000  16.00 10 4 0.56 0.24 1480
i "WarmBassSeq"   288.000  16.00 10 4 30 31 0.66 0.24
i "WarmResolveEnd" 304.000 16.00 13 620 1
e 324.00
</CsScore>
</CsoundSynthesizer>
