; @meta title: Solstice Cable Landing
; @meta genre: Winter Nocturne Lo-Fi
; @meta style: lofi_boy
; @meta bpm: 74
; @meta key: Eb
; @meta source: Solstice_Cable_Landing.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 74.00
gkDelaySec      = 0.6081
gkDelayFb       = 0.42
gkRevDecay      = 0.89
gkRevDamp       = 3900
gkSidePad       = 0.20
gkSideBass      = 0.16
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -1.10
gkStyleLp       = 13800

</CsInstruments>
<CsScore>
; Ebmaj9 -> Cm9 -> Abmaj9 -> Bb13
f 10 0 -24 -2 39 51 55 58 62 65  36 48 55 58 62 63  44 51 55 58 60 63  46 53 56 60 62 67
; Abmaj9 -> Gm7 -> Fm9 -> Bb13
f 11 0 -24 -2 44 51 55 58 60 63  43 50 53 58 62 65  41 48 51 55 56 60  46 53 56 60 62 67
; Cm9 -> Abmaj9 -> Ebmaj9 -> Bb9sus4
f 12 0 -24 -2 36 48 55 58 62 63  44 51 55 58 60 63  39 51 55 58 62 65  46 51 56 60 63 65
; Resolve: Fm9 -> Ebmaj9
f 13 0 -12 -2 41 48 51 55 56 60  39 51 55 58 62 65
f 20 0 -8 -2 0 2 3 4 1 2 4 3
f 30 0 -15 -2 0 0 6.2 0.82 0.00  7 0 2.8 0.68 0.00  10 0 5.4 0.76 0.00
f 31 0 -15 -2 0 0 6.2 0.82 0.00  7 7 2.8 0.68 0.00  10 5 5.4 0.74 0.00

t 0 74.0

; --- solstice_intro (8 bars) ---
i "Macro"           0.000  32.00 0.64 0.86
i "VelvetPadSeq"    0.000  32.00 10 4 0.36 600
i "FeltChordSeq"    0.000  32.00 10 4 0.62 0.18 1560
i "FmBell"          4.000  3.000 79 0.34 -0.22
i "FmBell"         12.000  3.000 77 0.32 0.22
i "FmBell"         20.000  3.000 75 0.34 -0.18
i "FmBell"         28.000  3.200 74 0.30 0.18
i "GuitarArpSeq"   16.000  16.00 10 4 20 2 0.42 2250 0.18

; --- nocturnal_snow_a (12 bars) ---
i "Macro"          32.000  48.00 0.84 0.94
i "VelvetPadSeq"   32.000  48.00 10 4 0.40 660
i "FeltChordSeq"   32.000  48.00 10 4 0.58 0.18 1620
i "GuitarArpSeq"   32.000  48.00 10 4 20 2 0.44 2320 0.18
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.84 0.18
i "DrumSeq"        32.000  48.00 5 2 0.18 2
i "FmBell"         40.000  2.800 82 0.34 0.24
i "FmBell"         56.000  2.800 79 0.32 -0.24
i "FmBell"         72.000  2.800 77 0.34 0.20

; --- aurora_melody (16 bars) ---
i "Macro"          80.000  64.00 0.90 0.98
i "VelvetPadSeq"   80.000  64.00 11 4 0.42 700
i "FeltChordSeq"   80.000  64.00 11 4 0.54 0.18 1580
i "WarmBassSeq"    80.000  64.00 11 4 30 31 0.86 0.18
i "DrumSeq"        80.000  64.00 5 2 0.18 2
i "FeltPiano"      80.500  2.200 70 0.66 1840 -0.14
i "FeltPiano"      83.000  2.000 72 0.66 1860 -0.10
i "FeltPiano"      85.500  2.600 75 0.70 1920 -0.06
i "FeltPiano"      88.500  2.800 74 0.64 1840 -0.10
i "FmBell"         88.000  2.800 82 0.36 0.22
i "WarmGuitar"     92.000  2.200 72 0.66 2380 0.16
i "WarmGuitar"     94.500  2.400 70 0.64 2340 0.18
i "WarmGuitar"     97.500  2.800 67 0.62 2280 0.14
i "FeltPiano"     101.000  2.200 75 0.68 1900 -0.12
i "FeltPiano"     103.500  2.200 77 0.70 1940 -0.06
i "FeltPiano"     106.000  2.600 79 0.72 1980 -0.04
i "FmBell"        106.000  2.800 84 0.36 -0.22
i "FeltPiano"     109.000  2.800 75 0.64 1880 -0.10
i "WarmGuitar"    112.500  2.400 74 0.66 2400 0.14
i "WarmGuitar"    115.500  2.800 70 0.64 2320 0.16
i "FeltPiano"     119.000  2.200 72 0.66 1860 -0.12
i "FeltPiano"     121.500  2.400 75 0.68 1920 -0.08
i "FmBell"        122.000  2.800 79 0.36 0.22
i "FeltPiano"     124.500  2.600 77 0.68 1940 -0.06
i "FeltPiano"     127.500  2.800 75 0.64 1880 -0.08
i "FeltPiano"     131.000  2.400 74 0.64 1840 -0.10
i "FeltPiano"     134.000  2.400 70 0.62 1780 -0.12
i "FeltPiano"     137.000  4.200 67 0.62 1740 -0.10

; --- midnight_hush (8 bars) ---
i "Macro"         144.000  32.00 0.70 0.86
i "VelvetPadSeq"  144.000  32.00 12 4 0.44 620
i "FeltChordSeq"  144.000  32.00 12 4 0.60 0.18 1520
i "GuitarArpSeq"  144.000  32.00 12 4 20 2 0.46 2260 0.18
i "FmBell"        148.000  3.000 79 0.36 -0.24
i "FmBell"        156.000  3.000 82 0.36 0.24
i "FmBell"        164.000  3.000 77 0.34 -0.20
i "FmBell"        172.000  3.000 75 0.34 0.20

; --- winter_return (16 bars) ---
i "Macro"         176.000  64.00 0.90 0.98
i "VelvetPadSeq"  176.000  64.00 12 4 0.42 700
i "FeltChordSeq"  176.000  64.00 12 4 0.56 0.18 1640
i "GuitarArpSeq"  176.000  64.00 12 4 20 2 0.44 2340 0.18
i "WarmBassSeq"   176.000  64.00 12 4 30 31 0.86 0.18
i "DrumSeq"       176.000  64.00 5 2 0.18 2
i "FmBell"        176.000  2.800 82 0.38 0.24
i "FmBell"        184.000  2.800 79 0.36 -0.24
i "FmBell"        192.000  2.800 77 0.38 0.22
i "FmBell"        200.000  2.800 75 0.36 -0.22
i "FeltPiano"     208.500  2.200 75 0.68 1900 -0.10
i "FeltPiano"     211.000  2.000 77 0.66 1940 -0.06
i "FeltPiano"     213.500  2.600 79 0.70 1980 -0.04
i "FeltPiano"     216.500  2.400 75 0.64 1880 -0.08
i "FeltPiano"     220.000  3.400 72 0.64 1840 -0.10
i "FeltPiano"     224.500  2.200 74 0.66 1860 -0.06
i "FeltPiano"     227.000  2.200 72 0.64 1820 -0.08
i "FeltPiano"     229.500  2.600 70 0.64 1780 -0.10
i "FeltPiano"     232.500  4.000 67 0.62 1740 -0.10

; --- settle & resolve (8 bars) ---
i "Macro"         240.000  16.00 0.80 0.52
i "VelvetPadSeq"  240.000  16.00 10 4 0.34 560
i "FeltChordSeq"  240.000  16.00 10 4 0.52 0.18 1460
i "FmBell"        244.000  3.200 79 0.30 0.16
i "WarmResolveEnd" 256.000 16.00 13 580 1
e 276.00
</CsScore>
</CsoundSynthesizer>
