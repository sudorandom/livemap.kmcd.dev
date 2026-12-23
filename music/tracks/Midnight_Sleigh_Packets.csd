; @meta title: Midnight Sleigh Packets
; @meta genre: Holiday Chill Beats
; @meta style: chill_beats
; @meta bpm: 86
; @meta key: C
; @meta source: Midnight_Sleigh_Packets.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 86.00
gkDelaySec      = 0.5233
gkDelayFb       = 0.36
gkRevDecay      = 0.85
gkRevDamp       = 4400
gkSidePad       = 0.25
gkSideBass      = 0.18
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.90
gkStyleLp       = 15200

</CsInstruments>
<CsScore>
; Cmaj9 -> Am9 -> Fmaj9 -> G13
f 10 0 -24 -2 48 55 59 62 64 67  45 52 55 59 60 64  41 53 57 60 64 67  43 53 57 59 62 64
; Fmaj9 -> Em7 -> Dm9 -> G13
f 11 0 -24 -2 41 53 57 60 64 67  40 52 55 59 62 67  38 50 53 57 60 64  43 53 57 59 62 64
; Am9 -> Fmaj9 -> Cmaj9 -> G9sus4
f 12 0 -24 -2 45 52 55 59 60 64  41 53 57 60 64 67  48 55 59 62 64 67  43 53 55 60 62 67
; Resolve: Dm9 -> Cmaj9
f 13 0 -12 -2 38 50 53 57 60 64  48 55 59 62 64 67
f 20 0 -8 -2 0 1 3 4 2 4 3 1
f 30 0 -15 -2 0 0 6.2 0.86 0.00  7 0 2.8 0.72 0.00  10 0 5.4 0.80 0.00
f 31 0 -15 -2 0 0 6.2 0.86 0.00  7 7 2.8 0.72 0.00  10 5 5.4 0.78 0.00

t 0 86.0

; --- festive_intro (8 bars) ---
i "Macro"           0.000  32.00 0.68 0.90
i "VelvetPadSeq"    0.000  32.00 10 4 0.34 640
i "FeltChordSeq"    0.000  32.00 10 4 0.64 0.22 1700
i "FmBell"          0.000  2.200 79 0.36 -0.20
i "FmBell"          8.000  2.200 84 0.36 0.20
i "FmBell"         16.000  2.400 81 0.38 -0.18
i "FmBell"         24.000  2.400 79 0.34 0.18
i "GuitarArpSeq"   16.000  16.00 10 4 20 2 0.48 2500 0.22

; --- sleigh_groove_a (12 bars) ---
i "Macro"          32.000  48.00 0.88 0.98
i "VelvetPadSeq"   32.000  48.00 10 4 0.38 720
i "FeltChordSeq"   32.000  48.00 10 4 0.60 0.22 1760
i "GuitarArpSeq"   32.000  48.00 10 4 20 2 0.48 2550 0.22
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.88 0.22
i "DrumSeq"        32.000  48.00 5 2 0.22 2
i "FmBell"         32.000  2.000 84 0.34 0.22
i "FmBell"         40.000  2.000 83 0.34 -0.22
i "FmBell"         48.000  2.000 81 0.36 0.20
i "FmBell"         56.000  2.200 79 0.34 -0.20
i "FmBell"         64.000  2.000 84 0.36 0.22
i "FmBell"         72.000  2.200 86 0.34 -0.22

; --- holiday_conversation (16 bars): FeltPiano + WarmGuitar + Bell sparkles ---
i "Macro"          80.000  64.00 0.94 1.02
i "VelvetPadSeq"   80.000  64.00 11 4 0.40 760
i "FeltChordSeq"   80.000  64.00 11 4 0.56 0.22 1680
i "WarmBassSeq"    80.000  64.00 11 4 30 31 0.90 0.22
i "DrumSeq"        80.000  64.00 5 2 0.22 2
i "FeltPiano"      80.500  1.800 76 0.68 1960 -0.14
i "FeltPiano"      82.500  1.800 79 0.70 2000 -0.08
i "FeltPiano"      84.500  2.200 81 0.72 2040 -0.04
i "FeltPiano"      87.000  2.600 79 0.66 1960 -0.10
i "WarmGuitar"     90.500  2.000 74 0.68 2500 0.16
i "WarmGuitar"     93.000  2.200 76 0.66 2550 0.18
i "WarmGuitar"     95.500  2.600 72 0.64 2450 0.14
i "FmBell"         96.000  2.400 84 0.38 0.24
i "FeltPiano"      98.500  1.800 77 0.70 1980 -0.12
i "FeltPiano"     100.500  1.800 79 0.70 2020 -0.06
i "FeltPiano"     102.500  2.400 83 0.72 2060 -0.04
i "FeltPiano"     105.000  2.600 79 0.66 1960 -0.10
i "WarmGuitar"    108.500  2.000 76 0.68 2520 0.16
i "WarmGuitar"    111.000  3.000 74 0.64 2420 0.12
i "FmBell"        112.000  2.400 88 0.36 -0.24
i "FeltPiano"     114.500  2.000 76 0.68 1960 -0.12
i "FeltPiano"     116.500  1.800 79 0.70 2000 -0.08
i "FeltPiano"     118.500  2.400 81 0.72 2040 -0.04
i "FeltPiano"     121.000  2.600 79 0.66 1940 -0.10
i "WarmGuitar"    124.500  2.200 76 0.68 2550 0.16
i "WarmGuitar"    127.000  2.400 79 0.68 2600 0.18
i "WarmGuitar"    129.500  2.600 76 0.66 2500 0.14
i "FeltPiano"     132.500  2.000 74 0.66 1900 -0.10
i "FeltPiano"     135.000  2.200 72 0.64 1860 -0.12
i "FeltPiano"     138.000  3.800 72 0.64 1800 -0.10

; --- starlight_break (8 bars) ---
i "Macro"         144.000  32.00 0.74 0.90
i "VelvetPadSeq"  144.000  32.00 12 4 0.42 660
i "FeltChordSeq"  144.000  32.00 12 4 0.64 0.22 1600
i "GuitarArpSeq"  144.000  32.00 12 4 20 2 0.50 2400 0.22
i "FmBell"        144.000  2.600 84 0.36 0.22
i "FmBell"        152.000  2.600 81 0.36 -0.22
i "FmBell"        160.000  2.600 79 0.38 0.20
i "FmBell"        168.000  2.600 83 0.34 -0.20

; --- festive_return (16 bars) ---
i "Macro"         176.000  64.00 0.94 1.02
i "VelvetPadSeq"  176.000  64.00 12 4 0.40 760
i "FeltChordSeq"  176.000  64.00 12 4 0.58 0.22 1740
i "GuitarArpSeq"  176.000  64.00 12 4 20 2 0.48 2500 0.22
i "WarmBassSeq"   176.000  64.00 12 4 30 31 0.90 0.22
i "DrumSeq"       176.000  64.00 5 2 0.22 2
i "FmBell"        176.000  2.400 88 0.40 0.24
i "FmBell"        184.000  2.400 84 0.38 -0.24
i "FmBell"        192.000  2.400 81 0.40 0.22
i "FmBell"        200.000  2.400 79 0.38 -0.22
i "FeltPiano"     208.500  2.000 76 0.68 1960 -0.10
i "FeltPiano"     211.000  2.000 79 0.68 2000 -0.06
i "FeltPiano"     213.500  2.600 84 0.72 2060 -0.02
i "FeltPiano"     216.500  2.400 81 0.66 1940 -0.08
i "FeltPiano"     220.000  3.200 79 0.64 1900 -0.10
i "FeltPiano"     224.500  2.200 76 0.68 1960 -0.06
i "FeltPiano"     227.000  2.000 74 0.66 1900 -0.08
i "FeltPiano"     229.500  2.600 72 0.64 1860 -0.10
i "FeltPiano"     232.500  3.800 72 0.64 1800 -0.10

; --- settle & resolve (8 bars) ---
i "Macro"         240.000  16.00 0.84 0.56
i "VelvetPadSeq"  240.000  16.00 10 4 0.34 600
i "FeltChordSeq"  240.000  16.00 10 4 0.56 0.22 1540
i "FmBell"        248.000  3.000 84 0.30 -0.16
i "WarmResolveEnd" 256.000 16.00 13 640 1
e 276.00
</CsScore>
</CsoundSynthesizer>
