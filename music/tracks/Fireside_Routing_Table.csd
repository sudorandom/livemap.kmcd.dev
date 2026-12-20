; @meta title: Fireside Routing Table
; @meta genre: Cozy Autumn Lo-Fi
; @meta style: chill_beats
; @meta bpm: 84
; @meta key: G
; @meta source: Fireside_Routing_Table.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 84.00
gkDelaySec      = 0.5357
gkDelayFb       = 0.38
gkRevDecay      = 0.84
gkRevDamp       = 3700
gkSidePad       = 0.24
gkSideBass      = 0.18
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -1.05
gkStyleLp       = 14200

</CsInstruments>
<CsScore>
; Gmaj9 -> Em9 -> Am9 -> D13
f 10 0 -24 -2 43 55 59 62 66 69  40 52 59 62 66 67  45 52 55 59 60 64  38 50 57 60 64 66
f 11 0 -24 -2 48 55 59 62 64 67  47 54 57 62 66 69  45 52 55 59 60 64  38 50 57 60 64 66
f 12 0 -24 -2 40 52 59 62 66 67  48 55 59 62 64 67  43 55 59 62 66 69  38 50 57 60 62 66
f 13 0 -12 -2 45 52 55 59 60 64  43 55 59 62 66 69
f 20 0 -8 -2 0 2 4 3 1 2 4 2
f 30 0 -15 -2 0 0 6.2 0.86 0.00  7 0 2.8 0.72 0.00  10 0 5.4 0.80 0.00
f 31 0 -15 -2 0 0 6.2 0.86 0.00  7 7 2.8 0.72 0.00  10 5 5.4 0.78 0.00

t 0 84.0

; --- hearth_intro (8 bars) ---
i "Macro"           0.000  32.00 0.68 0.90
i "VelvetPadSeq"    0.000  32.00 10 4 0.34 620
i "FeltChordSeq"    0.000  32.00 10 4 0.66 0.22 1620
i "GuitarArpSeq"   16.000  16.00 10 4 20 2 0.46 2350 0.22

; --- groove_a (12 bars) ---
i "Macro"          32.000  48.00 0.88 0.98
i "VelvetPadSeq"   32.000  48.00 10 4 0.38 680
i "FeltChordSeq"   32.000  48.00 10 4 0.62 0.22 1680
i "GuitarArpSeq"   32.000  48.00 10 4 20 2 0.46 2400 0.22
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.88 0.22
i "DrumSeq"        32.000  48.00 5 2 0.22 2

; --- call_and_response (16 bars): FeltPiano + WarmGuitar trade phrases ---
i "Macro"          80.000  64.00 0.94 1.02
i "VelvetPadSeq"   80.000  64.00 11 4 0.40 720
i "FeltChordSeq"   80.000  64.00 11 4 0.56 0.22 1620
i "WarmBassSeq"    80.000  64.00 11 4 30 31 0.90 0.22
i "DrumSeq"        80.000  64.00 5 2 0.22 2
i "FeltPiano"      80.500  2.000 74 0.68 1900 -0.14
i "FeltPiano"      82.500  1.800 76 0.66 1920 -0.10
i "FeltPiano"      84.500  2.400 78 0.70 1960 -0.06
i "FeltPiano"      87.000  2.800 74 0.64 1850 -0.12
i "WarmGuitar"     90.500  2.200 71 0.68 2450 0.16
i "WarmGuitar"     93.000  2.400 74 0.66 2500 0.18
i "WarmGuitar"     95.500  2.800 71 0.64 2400 0.14
i "FeltPiano"      98.500  2.000 76 0.70 1920 -0.12
i "FeltPiano"     100.500  1.800 79 0.72 1980 -0.06
i "FeltPiano"     102.500  2.400 78 0.68 1940 -0.08
i "FeltPiano"     105.000  2.800 74 0.64 1860 -0.12
i "WarmGuitar"    108.500  2.200 71 0.66 2450 0.16
i "WarmGuitar"    111.000  3.200 69 0.64 2350 0.12
i "FeltPiano"     114.500  2.000 74 0.68 1900 -0.14
i "FeltPiano"     116.500  1.800 76 0.66 1920 -0.10
i "FeltPiano"     118.500  2.400 78 0.70 1960 -0.06
i "FeltPiano"     121.000  2.800 74 0.64 1850 -0.12
i "WarmGuitar"    124.500  2.200 71 0.68 2450 0.16
i "WarmGuitar"    127.000  2.400 74 0.66 2500 0.18
i "WarmGuitar"    129.500  2.800 76 0.68 2550 0.14
i "FeltPiano"     132.500  2.200 74 0.66 1880 -0.10
i "FeltPiano"     135.000  2.200 71 0.64 1820 -0.12
i "FeltPiano"     138.000  3.800 67 0.64 1760 -0.10

; --- ember_break (8 bars) ---
i "Macro"         144.000  32.00 0.74 0.90
i "VelvetPadSeq"  144.000  32.00 12 4 0.42 640
i "FeltChordSeq"  144.000  32.00 12 4 0.64 0.22 1560
i "GuitarArpSeq"  144.000  32.00 12 4 20 2 0.50 2300 0.22

; --- groove_return (16 bars) ---
i "Macro"         176.000  64.00 0.94 1.02
i "VelvetPadSeq"  176.000  64.00 12 4 0.40 720
i "FeltChordSeq"  176.000  64.00 12 4 0.58 0.22 1660
i "GuitarArpSeq"  176.000  64.00 12 4 20 2 0.48 2400 0.22
i "WarmBassSeq"   176.000  64.00 12 4 30 31 0.90 0.22
i "DrumSeq"       176.000  64.00 5 2 0.22 2
i "FmBell"        176.000  2.400 79 0.40 0.24
i "FmBell"        184.000  2.400 78 0.38 -0.24
i "FmBell"        192.000  2.400 76 0.40 0.22
i "FmBell"        200.000  2.400 74 0.38 -0.22
i "FeltPiano"     208.500  2.200 74 0.68 1900 -0.10
i "FeltPiano"     211.000  2.000 76 0.66 1920 -0.06
i "FeltPiano"     213.500  2.600 78 0.70 1960 -0.02
i "FeltPiano"     216.500  2.400 74 0.64 1860 -0.08
i "FeltPiano"     220.000  3.400 71 0.64 1820 -0.10
i "FeltPiano"     224.500  2.200 76 0.70 1920 -0.06
i "FeltPiano"     227.000  2.000 74 0.66 1880 -0.08
i "FeltPiano"     229.500  2.600 71 0.64 1820 -0.10
i "FeltPiano"     232.500  3.800 67 0.64 1760 -0.10

; --- settle & resolve (8 bars) ---
i "Macro"         240.000  16.00 0.84 0.56
i "VelvetPadSeq"  240.000  16.00 10 4 0.34 580
i "FeltChordSeq"  240.000  16.00 10 4 0.56 0.22 1500
i "WarmResolveEnd" 256.000 16.00 13 620 1
e 276.00
</CsScore>
</CsoundSynthesizer>
