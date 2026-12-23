; @meta title: Snowfall over Ashburn
; @meta genre: Cozy Winter Lo-Fi
; @meta style: lofi_girl
; @meta bpm: 78
; @meta key: F
; @meta source: Snowfall_over_Ashburn.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 78.00
gkDelaySec      = 0.5769
gkDelayFb       = 0.40
gkRevDecay      = 0.87
gkRevDamp       = 4200
gkSidePad       = 0.22
gkSideBass      = 0.16
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.95
gkStyleLp       = 14800

</CsInstruments>
<CsScore>
; Fmaj9 -> Dm9 -> Bbmaj9 -> C13
f 10 0 -24 -2 41 53 57 60 64 67  38 50 57 60 64 65  46 53 57 60 62 65  48 55 58 62 64 69
; Bbmaj9 -> Am7 -> Gm9 -> C13
f 11 0 -24 -2 46 53 57 60 62 65  45 52 55 60 64 67  43 50 53 57 58 62  48 55 58 62 64 69
; Dm9 -> Bbmaj9 -> Fmaj9 -> C9sus4
f 12 0 -24 -2 38 50 57 60 64 65  46 53 57 60 62 65  41 53 57 60 64 67  48 53 58 62 65 67
; Resolve: Gm9 -> Fmaj9
f 13 0 -12 -2 43 50 53 57 58 62  41 53 57 60 64 67
f 20 0 -8 -2 0 2 4 3 1 3 4 2
f 30 0 -15 -2 0 0 6.2 0.84 0.00  7 0 2.8 0.70 0.00  10 0 5.4 0.78 0.00
f 31 0 -15 -2 0 0 6.2 0.84 0.00  7 7 2.8 0.70 0.00  10 5 5.4 0.76 0.00

t 0 78.0

; --- winter_intro (8 bars): hushed felt chords + delicate frost bells ---
i "Macro"           0.000  32.00 0.66 0.88
i "VelvetPadSeq"    0.000  32.00 10 4 0.34 640
i "FeltChordSeq"    0.000  32.00 10 4 0.64 0.20 1660
i "FmBell"          4.000  2.600 81 0.34 -0.22
i "FmBell"         12.000  2.600 79 0.32 0.22
i "FmBell"         20.000  2.800 77 0.34 -0.18
i "FmBell"         28.000  3.000 76 0.32 0.18
i "GuitarArpSeq"   16.000  16.00 10 4 20 2 0.44 2400 0.20

; --- snow_groove_a (12 bars) ---
i "Macro"          32.000  48.00 0.86 0.96
i "VelvetPadSeq"   32.000  48.00 10 4 0.38 700
i "FeltChordSeq"   32.000  48.00 10 4 0.60 0.20 1720
i "GuitarArpSeq"   32.000  48.00 10 4 20 2 0.46 2450 0.20
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.86 0.20
i "DrumSeq"        32.000  48.00 5 2 0.20 2
i "FmBell"         36.000  2.400 84 0.34 0.24
i "FmBell"         52.000  2.400 81 0.32 -0.24
i "FmBell"         68.000  2.600 79 0.34 0.20

; --- winter_melody (16 bars): FeltPiano + FmBell sleigh-chime phrasing ---
i "Macro"          80.000  64.00 0.92 1.00
i "VelvetPadSeq"   80.000  64.00 11 4 0.40 740
i "FeltChordSeq"   80.000  64.00 11 4 0.56 0.20 1640
i "WarmBassSeq"    80.000  64.00 11 4 30 31 0.88 0.20
i "DrumSeq"        80.000  64.00 5 2 0.20 2
i "FeltPiano"      80.500  2.000 72 0.68 1920 -0.14
i "FeltPiano"      82.500  1.800 74 0.66 1940 -0.10
i "FeltPiano"      84.500  2.400 77 0.70 1980 -0.06
i "FeltPiano"      87.000  2.800 76 0.64 1880 -0.10
i "FmBell"         88.000  2.400 84 0.38 0.24
i "FeltPiano"      90.500  2.200 74 0.68 1920 -0.12
i "FeltPiano"      93.000  2.400 72 0.66 1880 -0.14
i "FeltPiano"      95.500  2.800 69 0.64 1820 -0.12
i "WarmGuitar"     98.500  2.200 77 0.66 2500 0.16
i "WarmGuitar"    101.000  2.000 79 0.68 2550 0.18
i "WarmGuitar"    103.500  2.600 81 0.70 2600 0.14
i "FmBell"        104.000  2.600 86 0.36 -0.22
i "WarmGuitar"    106.500  2.800 77 0.64 2450 0.16
i "FeltPiano"     110.500  2.200 76 0.68 1920 -0.10
i "FeltPiano"     113.000  2.400 74 0.66 1880 -0.12
i "FeltPiano"     115.500  2.800 72 0.66 1860 -0.10
i "FeltPiano"     118.500  2.000 74 0.68 1920 -0.08
i "FeltPiano"     120.500  2.200 77 0.70 1980 -0.04
i "FmBell"        120.000  2.600 81 0.38 0.22
i "FeltPiano"     123.000  2.400 79 0.68 2000 -0.06
i "FeltPiano"     126.000  2.800 77 0.66 1940 -0.08
i "WarmGuitar"    129.500  2.200 74 0.66 2450 0.14
i "WarmGuitar"    132.000  2.400 72 0.64 2400 0.16
i "FeltPiano"     135.000  2.200 69 0.64 1820 -0.12
i "FeltPiano"     138.000  4.000 65 0.64 1760 -0.10

; --- frost_break (8 bars): floating chimes over warm pad ---
i "Macro"         144.000  32.00 0.72 0.88
i "VelvetPadSeq"  144.000  32.00 12 4 0.42 660
i "FeltChordSeq"  144.000  32.00 12 4 0.62 0.20 1580
i "GuitarArpSeq"  144.000  32.00 12 4 20 2 0.48 2350 0.20
i "FmBell"        148.000  2.800 81 0.36 -0.24
i "FmBell"        156.000  2.800 84 0.38 0.24
i "FmBell"        164.000  2.800 79 0.36 -0.20
i "FmBell"        172.000  2.800 77 0.34 0.20

; --- snowfall_return (16 bars) ---
i "Macro"         176.000  64.00 0.92 1.00
i "VelvetPadSeq"  176.000  64.00 12 4 0.40 740
i "FeltChordSeq"  176.000  64.00 12 4 0.58 0.20 1700
i "GuitarArpSeq"  176.000  64.00 12 4 20 2 0.46 2450 0.20
i "WarmBassSeq"   176.000  64.00 12 4 30 31 0.88 0.20
i "DrumSeq"       176.000  64.00 5 2 0.20 2
i "FmBell"        176.000  2.600 84 0.40 0.24
i "FmBell"        184.000  2.600 81 0.38 -0.24
i "FmBell"        192.000  2.600 79 0.40 0.22
i "FmBell"        200.000  2.600 77 0.38 -0.22
i "FeltPiano"     208.500  2.200 77 0.68 1940 -0.10
i "FeltPiano"     211.000  2.000 79 0.66 1960 -0.06
i "FeltPiano"     213.500  2.600 81 0.70 2020 -0.04
i "FeltPiano"     216.500  2.400 77 0.64 1900 -0.08
i "FeltPiano"     220.000  3.200 74 0.64 1860 -0.10
i "FeltPiano"     224.500  2.200 76 0.68 1920 -0.06
i "FeltPiano"     227.000  2.000 74 0.66 1880 -0.08
i "FeltPiano"     229.500  2.600 72 0.64 1840 -0.10
i "FeltPiano"     232.500  3.800 69 0.64 1780 -0.10

; --- settle & resolve (8 bars) ---
i "Macro"         240.000  16.00 0.82 0.54
i "VelvetPadSeq"  240.000  16.00 10 4 0.34 580
i "FeltChordSeq"  240.000  16.00 10 4 0.54 0.20 1500
i "FmBell"        244.000  3.000 81 0.30 0.16
i "WarmResolveEnd" 256.000 16.00 13 620 1
e 276.00
</CsScore>
</CsoundSynthesizer>
