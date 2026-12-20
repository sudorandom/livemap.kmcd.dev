; @meta title: Orbital Station Bump
; @meta genre: Chill Beats / Space Hop
; @meta style: chill_beats
; @meta bpm: 94
; @meta key: Fm
; @meta source: Orbital_Station_Bump.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 94.00
gkDelaySec      = 0.4787
gkDelayFb       = 0.48
gkRevDecay      = 0.86
gkRevDamp       = 4200
gkSidePad       = 0.34
gkSideBass      = 0.24
gkTapeWow       = 0.42
gkTapeDust      = 0.00280
gkTapeFadeStart = 234.89
gkWarmthTilt    = -0.70
gkStyleLp       = 14800

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
f 10 0 -24 -2 41 53 60 63 67 68 46 46 56 60 61 65 37 49 56 60 63 65 36 48 55 58 60 65  ; Prog A
f 11 0 -24 -2 37 49 56 60 63 65 36 48 55 55 58 63 46 46 56 60 61 65 36 48 55 58 61 64  ; Prog B
f 12 0 -24 -2 44 56 63 67 70 72 41 53 55 56 60 63 37 49 56 60 63 65 39 51 55 58 60 65  ; Prog C
f 13 0 -12 -2 46 46 53 56 60 61 41 53 55 56 60 63  ; Prog End
f 20 0 -8 -2 0 2 3 4 2 1 3 4  ; Arp cell
f 30 0 -20 -2 0 0 4.2 0.88 0.12  6 7 2.4 0.74 0.18  10 0 3.8 0.82 0.10  14 10 1.8 0.72 0.22  ; Bass bar 1
f 31 0 -20 -2 0 0 4.2 0.88 0.12  6 12 2.2 0.76 0.22  10 7 3.6 0.80 0.14  14 5 1.8 0.74 0.18  ; Bass bar 2

t 0 94.0

; --- dock_intro (8 bars) ---
i "Macro"           0.000  32.00 0.56 0.86
i "ChordPad"        0.000  32.00 10 4 0.30 760 0.34
i "RhodesComp"      0.000  32.00 10 4 0.50 0.22 0.48
i "GlassPluck"      0.000  3.700 80 0.62 0.18
i "GlassPluck"      5.000  3.700 77 0.60 0.18
i "GlassPluck"      8.000  3.700 75 0.64 0.18
i "GlassPluck"     13.000  3.700 72 0.58 0.18
i "GlassPluck"     16.000  3.700 82 0.64 0.18
i "GlassPluck"     21.000  3.700 80 0.62 0.18
i "GlassPluck"     24.000  3.700 77 0.62 0.18
i "GlassPluck"     29.000  4.200 75 0.58 0.18
; --- bump_a (16 bars) ---
i "Macro"          32.000  64.00 0.86 0.98
i "ChordPad"       32.000  64.00 10 4 0.37 760 0.34
i "RhodesComp"     32.000  64.00 10 4 0.55 0.22 0.48
i "BassSeq"        32.000  64.00 10 4 30 31 0.92 175 520 0.26 0.22
i "DrumSeq"        32.000  64.00 5 2 0.22 2
; --- bump_theme (16 bars) ---
i "Macro"          96.000  64.00 0.94 1.06
i "ChordPad"       96.000  64.00 10 4 0.40 760 0.34
i "RhodesComp"     96.000  64.00 10 4 0.53 0.22 0.48
i "BassSeq"        96.000  64.00 10 4 30 31 0.94 175 520 0.26 0.22
i "ArpSeq"         96.000  64.00 10 4 20 2 0.56 460 0.32 0.22 0 0 0
i "DrumSeq"        96.000  64.00 5 2 0.22 2
i "SynthLead"      96.500  1.000 72 0.70 1640 -0.14
i "SynthLead"      98.000  1.000 75 0.68 1640 -0.14
i "SynthLead"      99.000  1.000 77 0.72 1640 -0.14
i "SynthLead"     100.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     102.500  1.500 77 0.66 1640 -0.14
i "SynthLead"     104.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     105.500  1.000 72 0.64 1640 -0.14
i "SynthLead"     107.000  1.000 70 0.64 1640 -0.14
i "SynthLead"     108.500  2.500 72 0.66 1640 -0.14
i "SynthLead"     112.500  1.000 77 0.72 1640 -0.14
i "SynthLead"     114.000  1.000 79 0.74 1640 -0.14
i "SynthLead"     115.000  1.000 80 0.76 1640 -0.14
i "SynthLead"     116.500  1.500 79 0.70 1640 -0.14
i "SynthLead"     118.500  1.500 75 0.66 1640 -0.14
i "SynthLead"     120.000  1.500 77 0.70 1640 -0.14
i "SynthLead"     122.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     124.000  2.500 68 0.62 1640 -0.14
i "SynthLead"     128.500  1.000 72 0.70 1640 -0.14
i "SynthLead"     130.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     131.000  1.000 77 0.72 1640 -0.14
i "SynthLead"     132.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     134.500  1.500 77 0.66 1640 -0.14
i "SynthLead"     136.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     137.500  1.000 72 0.64 1640 -0.14
i "SynthLead"     139.000  1.000 70 0.64 1640 -0.14
i "SynthLead"     140.500  2.500 72 0.66 1640 -0.14
i "SynthLead"     144.500  1.000 77 0.72 1640 -0.14
i "SynthLead"     146.000  1.000 79 0.74 1640 -0.14
i "SynthLead"     147.000  1.000 80 0.76 1640 -0.14
i "SynthLead"     148.500  1.500 79 0.70 1640 -0.14
i "SynthLead"     150.500  1.500 75 0.66 1640 -0.14
i "SynthLead"     152.000  1.500 77 0.70 1640 -0.14
i "SynthLead"     154.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     156.000  2.500 68 0.62 1640 -0.14
; --- transmit_b (16 bars) ---
i "Macro"         160.000  64.00 0.90 1.04
i "ChordPad"      160.000  64.00 11 4 0.43 760 0.34
i "RhodesComp"    160.000  64.00 11 4 0.56 0.22 0.48
i "BassSeq"       160.000  64.00 11 4 30 31 0.90 175 520 0.26 0.22
i "ArpSeq"        160.000  64.00 11 4 20 2 0.62 460 0.32 0.22 0 0 0
i "DrumSeq"       160.000  64.00 5 2 0.22 2
i "GlassPluck"    160.000  3.700 80 0.62 0.18
i "GlassPluck"    165.000  3.700 77 0.60 0.18
i "GlassPluck"    168.000  3.700 75 0.64 0.18
i "GlassPluck"    173.000  3.700 72 0.58 0.18
i "GlassPluck"    176.000  3.700 82 0.64 0.18
i "GlassPluck"    181.000  3.700 80 0.62 0.18
i "GlassPluck"    184.000  3.700 77 0.62 0.18
i "GlassPluck"    189.000  4.200 75 0.58 0.18
i "GlassPluck"    192.000  3.700 80 0.62 0.18
i "GlassPluck"    197.000  3.700 77 0.60 0.18
i "GlassPluck"    200.000  3.700 75 0.64 0.18
i "GlassPluck"    205.000  3.700 72 0.58 0.18
i "GlassPluck"    208.000  3.700 82 0.64 0.18
i "GlassPluck"    213.000  3.700 80 0.62 0.18
i "GlassPluck"    216.000  3.700 77 0.62 0.18
i "GlassPluck"    221.000  4.200 75 0.58 0.18
; --- zero_g_break (8 bars) ---
i "Macro"         224.000  32.00 0.74 0.94
i "ChordPad"      224.000  32.00 12 4 0.46 760 0.34
i "RhodesComp"    224.000  32.00 12 4 0.58 0.22 0.48
i "GlassPluck"    224.000  3.700 80 0.62 0.18
i "GlassPluck"    229.000  3.700 77 0.60 0.18
i "GlassPluck"    232.000  3.700 75 0.64 0.18
i "GlassPluck"    237.000  3.700 72 0.58 0.18
i "GlassPluck"    240.000  3.700 82 0.64 0.18
i "GlassPluck"    245.000  3.700 80 0.62 0.18
i "GlassPluck"    248.000  3.700 77 0.62 0.18
i "GlassPluck"    253.000  4.200 75 0.58 0.18
; --- orbit_c (16 bars) ---
i "Macro"         256.000  64.00 0.94 1.06
i "ChordPad"      256.000  64.00 12 4 0.42 760 0.34
i "RhodesComp"    256.000  64.00 12 4 0.55 0.22 0.48
i "BassSeq"       256.000  64.00 12 4 30 31 0.94 175 520 0.26 0.22
i "ArpSeq"        256.000  64.00 12 4 20 2 0.58 460 0.32 0.22 0 0 0
i "DrumSeq"       256.000  64.00 5 2 0.22 2
i "SynthLead"     256.500  1.000 72 0.70 1640 -0.14
i "SynthLead"     258.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     259.000  1.000 77 0.72 1640 -0.14
i "SynthLead"     260.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     262.500  1.500 77 0.66 1640 -0.14
i "SynthLead"     264.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     265.500  1.000 72 0.64 1640 -0.14
i "SynthLead"     267.000  1.000 70 0.64 1640 -0.14
i "SynthLead"     268.500  2.500 72 0.66 1640 -0.14
i "SynthLead"     272.500  1.000 77 0.72 1640 -0.14
i "SynthLead"     274.000  1.000 79 0.74 1640 -0.14
i "SynthLead"     275.000  1.000 80 0.76 1640 -0.14
i "SynthLead"     276.500  1.500 79 0.70 1640 -0.14
i "SynthLead"     278.500  1.500 75 0.66 1640 -0.14
i "SynthLead"     280.000  1.500 77 0.70 1640 -0.14
i "SynthLead"     282.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     284.000  2.500 68 0.62 1640 -0.14
i "SynthLead"     288.500  1.000 72 0.70 1640 -0.14
i "SynthLead"     290.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     291.000  1.000 77 0.72 1640 -0.14
i "SynthLead"     292.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     294.500  1.500 77 0.66 1640 -0.14
i "SynthLead"     296.000  1.000 75 0.68 1640 -0.14
i "SynthLead"     297.500  1.000 72 0.64 1640 -0.14
i "SynthLead"     299.000  1.000 70 0.64 1640 -0.14
i "SynthLead"     300.500  2.500 72 0.66 1640 -0.14
i "SynthLead"     304.500  1.000 77 0.72 1640 -0.14
i "SynthLead"     306.000  1.000 79 0.74 1640 -0.14
i "SynthLead"     307.000  1.000 80 0.76 1640 -0.14
i "SynthLead"     308.500  1.500 79 0.70 1640 -0.14
i "SynthLead"     310.500  1.500 75 0.66 1640 -0.14
i "SynthLead"     312.000  1.500 77 0.70 1640 -0.14
i "SynthLead"     314.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     316.000  2.500 68 0.62 1640 -0.14
; --- outro (12 bars) ---
i "Macro"         320.000  48.00 0.88 0.54
i "ChordPad"      320.000  48.00 10 4 0.36 760 0.34
i "RhodesComp"    320.000  48.00 10 4 0.50 0.22 0.48
i "BassSeq"       320.000  48.00 10 4 30 31 0.72 175 520 0.26 0.22
i "DrumSeq"       320.000  48.00 5 2 0.22 2
; --- resolve (4 bars) ---
i "ResolveEnd"    368.000  16.00 13 760 0.34 0 2
e 388.00
</CsScore>
</CsoundSynthesizer>
