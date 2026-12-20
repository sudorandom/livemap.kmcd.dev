; @meta title: Copper Tea Packets
; @meta genre: Cozy Autumn Lo-Fi
; @meta style: chill_beats
; @meta bpm: 76
; @meta key: Eb
; @meta source: Copper_Tea_Packets.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 76.00
gkDelaySec      = 0.5921
gkDelayFb       = 0.34
gkRevDecay      = 0.85
gkRevDamp       = 3500
gkSidePad       = 0.22
gkSideBass      = 0.15
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -1.30
gkStyleLp       = 13400

</CsInstruments>
<CsScore>
; Eb major 9th / C minor 9th / F minor 9th / Bb13
f 10 0 -24 -2 39 51 55 58 62 65  36 48 55 58 62 63  41 53 56 60 63 67  46 53 56 60 62 67
f 11 0 -24 -2 44 51 55 58 60 63  43 50 53 58 62 65  41 53 56 60 63 67  46 53 56 60 62 65
f 12 0 -24 -2 36 48 55 58 62 63  44 51 55 58 60 63  39 51 55 58 62 65  46 53 56 60 62 67
f 13 0 -12 -2 41 53 56 60 63 67  39 51 55 58 62 65
f 20 0 -8 -2 0 1 2 4 3 2 1 3
f 30 0 -15 -2 0 0 6.8 0.84 0.00  8 0 2.8 0.70 0.00  11 0 4.5 0.78 0.00
f 31 0 -15 -2 0 0 6.8 0.84 0.00  8 5 2.8 0.70 0.00  11 7 4.5 0.76 0.00

t 0 76.0

; --- tea_intro (8 bars): fingerpicked warm guitar + soft velvet bed ---
i "Macro"           0.000  32.00 0.66 0.88
i "VelvetPadSeq"    0.000  32.00 10 4 0.34 580
i "GuitarArpSeq"    0.000  32.00 10 4 20 2 0.56 2250 0.26
i "FeltChordSeq"   16.000  16.00 10 4 0.58 0.26 1500

; --- afternoon_groove (12 bars) ---
i "Macro"          32.000  48.00 0.86 0.96
i "VelvetPadSeq"   32.000  48.00 10 4 0.38 640
i "GuitarArpSeq"   32.000  48.00 10 4 20 2 0.52 2300 0.26
i "FeltChordSeq"   32.000  48.00 10 4 0.62 0.26 1580
i "WarmBassSeq"    32.000  48.00 10 4 30 31 0.86 0.26
i "DrumSeq"        32.000  48.00 5 2 0.26 2

; --- guitar_song (16 bars): warm nylon guitar top-line melody ---
i "Macro"          80.000  64.00 0.92 1.00
i "VelvetPadSeq"   80.000  64.00 11 4 0.40 680
i "FeltChordSeq"   80.000  64.00 11 4 0.62 0.26 1620
i "WarmBassSeq"    80.000  64.00 11 4 30 31 0.88 0.26
i "DrumSeq"        80.000  64.00 5 2 0.26 2
i "WarmGuitar"     80.500  2.400 72 0.72 2500 0.14
i "WarmGuitar"     83.000  2.000 70 0.66 2400 0.10
i "WarmGuitar"     85.500  2.600 67 0.68 2350 0.06
i "WarmGuitar"     88.500  2.200 70 0.66 2400 0.12
i "WarmGuitar"     91.000  3.400 72 0.70 2500 0.16
i "WarmGuitar"     96.500  2.400 74 0.72 2550 0.14
i "WarmGuitar"     99.000  2.000 72 0.66 2450 0.10
i "WarmGuitar"    101.500  2.600 70 0.68 2400 0.06
i "WarmGuitar"    104.500  2.200 67 0.64 2300 0.10
i "WarmGuitar"    107.000  3.400 65 0.66 2250 0.04
i "WarmGuitar"    112.500  2.400 72 0.72 2500 0.14
i "WarmGuitar"    115.000  2.000 70 0.66 2400 0.10
i "WarmGuitar"    117.500  2.600 67 0.68 2350 0.06
i "WarmGuitar"    120.500  2.200 70 0.66 2400 0.12
i "WarmGuitar"    123.000  3.400 72 0.70 2500 0.16
i "WarmGuitar"    128.500  2.400 75 0.72 2600 0.16
i "WarmGuitar"    131.000  2.000 74 0.68 2500 0.12
i "WarmGuitar"    133.500  2.600 72 0.66 2450 0.08
i "WarmGuitar"    136.500  2.200 70 0.64 2350 0.06
i "WarmGuitar"    139.000  3.600 67 0.66 2300 0.04

; --- quiet_porch (8 bars) ---
i "Macro"         144.000  32.00 0.72 0.88
i "VelvetPadSeq"  144.000  32.00 12 4 0.42 620
i "GuitarArpSeq"  144.000  32.00 12 4 20 2 0.54 2200 0.26
i "FeltChordSeq"  144.000  32.00 12 4 0.60 0.26 1520

; --- evening_return (16 bars): FeltPiano melody over full cozy groove ---
i "Macro"         176.000  64.00 0.90 1.00
i "VelvetPadSeq"  176.000  64.00 12 4 0.40 700
i "GuitarArpSeq"  176.000  64.00 12 4 20 2 0.48 2300 0.26
i "FeltChordSeq"  176.000  64.00 12 4 0.56 0.26 1600
i "WarmBassSeq"   176.000  64.00 12 4 30 31 0.88 0.26
i "DrumSeq"       176.000  64.00 5 2 0.26 2
i "FeltPiano"     176.500  2.400 70 0.68 1820 -0.10
i "FeltPiano"     179.000  2.000 72 0.66 1850 -0.06
i "FeltPiano"     181.500  2.600 74 0.70 1900 -0.02
i "FeltPiano"     184.500  2.200 72 0.64 1850 -0.06
i "FeltPiano"     187.000  3.400 70 0.66 1800 -0.10
i "FeltPiano"     192.500  2.400 75 0.70 1920 0.08
i "FeltPiano"     195.000  2.000 74 0.66 1880 0.04
i "FeltPiano"     197.500  2.600 72 0.68 1850 0.00
i "FeltPiano"     200.500  2.200 70 0.64 1800 -0.06
i "FeltPiano"     203.000  3.400 67 0.66 1750 -0.10
i "FeltPiano"     208.500  2.400 70 0.68 1820 -0.10
i "FeltPiano"     211.000  2.000 72 0.66 1850 -0.06
i "FeltPiano"     213.500  2.600 74 0.70 1900 -0.02
i "FeltPiano"     216.500  2.200 72 0.64 1850 -0.06
i "FeltPiano"     219.000  3.400 70 0.66 1800 -0.10
i "FeltPiano"     224.500  2.400 74 0.70 1900 0.06
i "FeltPiano"     227.000  2.000 72 0.66 1850 0.02
i "FeltPiano"     229.500  2.600 70 0.64 1800 -0.04
i "FeltPiano"     232.500  3.800 67 0.64 1750 -0.08

; --- settle & resolve (8 bars) ---
i "Macro"         240.000  16.00 0.82 0.56
i "VelvetPadSeq"  240.000  16.00 10 4 0.34 560
i "GuitarArpSeq"  240.000  16.00 10 4 20 2 0.44 2100 0.26
i "WarmResolveEnd" 256.000 16.00 13 580 1
e 276.00
</CsScore>
</CsoundSynthesizer>
