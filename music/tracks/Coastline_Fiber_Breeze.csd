; @meta title: Coastline Fiber Breeze
; @meta genre: Smooth Jazz / Fusion
; @meta style: smooth_jazz
; @meta bpm: 92
; @meta key: D
; @meta source: Coastline_Fiber_Breeze.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 92.00
gkDelaySec      = 0.4891
gkDelayFb       = 0.38
gkRevDecay      = 0.84
gkRevDamp       = 4800
gkSidePad       = 0.18
gkSideBass      = 0.12
gkTapeWow       = 0.18
gkTapeDust      = 0.00120
gkTapeFadeStart = 240.00
gkWarmthTilt    = -0.35
gkStyleLp       = 15800

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
f 10 0 -24 -2 38 50 57 61 64 66 35 47 54 57 61 62 40 52 55 59 62 66 45 45 55 59 61 66  ; Prog A
f 11 0 -24 -2 43 55 62 66 69 71 42 54 57 61 61 64 40 52 55 59 62 66 45 45 55 59 61 64  ; Prog B
f 12 0 -24 -2 35 47 54 57 61 62 43 55 57 59 62 66 40 52 57 59 62 66 45 45 55 57 62 64  ; Prog C
f 13 0 -12 -2 40 52 59 62 66 67 38 50 57 61 64 66  ; Prog End
f 20 0 -8 -2 0 1 3 4 2 3 4 1  ; Arp cell
f 30 0 -20 -2 0 0 3.4 0.84 0.08  4 4 3.2 0.76 0.10  8 7 3.4 0.80 0.12  12 11 3.2 0.74 0.15  ; Bass bar 1
f 31 0 -20 -2 0 0 3.4 0.84 0.08  4 7 3.2 0.78 0.10  8 9 3.4 0.80 0.12  12 5 3.2 0.76 0.14  ; Bass bar 2

t 0 92.0

; --- breeze_in (8 bars) ---
i "Macro"           0.000  32.00 0.68 0.88
i "ChordPad"        0.000  32.00 10 4 0.30 820 0.42
i "RhodesComp"      0.000  32.00 10 4 0.56 0.18 0.48
i "GlassPluck"      0.000  3.700 81 0.58 0.18
i "GlassPluck"      5.000  3.700 78 0.56 0.18
i "GlassPluck"      8.000  3.700 76 0.58 0.18
i "GlassPluck"     13.000  3.700 73 0.54 0.18
i "GlassPluck"     16.000  3.700 83 0.60 0.18
i "GlassPluck"     21.000  3.700 81 0.58 0.18
i "GlassPluck"     24.000  3.700 78 0.56 0.18
i "GlassPluck"     29.000  4.200 74 0.54 0.18
; --- coast_a (16 bars) ---
i "Macro"          32.000  64.00 0.88 0.98
i "ChordPad"       32.000  64.00 10 4 0.35 820 0.42
i "RhodesComp"     32.000  64.00 10 4 0.59 0.18 0.48
i "BassSeq"        32.000  64.00 10 4 30 31 0.90 190 620 0.20 0.18
i "DrumSeq"        32.000  64.00 6 2 0.18 3
; --- sunset_lead (16 bars) ---
i "Macro"          96.000  64.00 0.94 1.04
i "ChordPad"       96.000  64.00 10 4 0.37 820 0.42
i "RhodesComp"     96.000  64.00 10 4 0.56 0.18 0.48
i "BassSeq"        96.000  64.00 10 4 30 31 0.92 190 620 0.20 0.18
i "DrumSeq"        96.000  64.00 6 2 0.18 3
i "SynthLead"      96.500  1.250 78 0.72 1780 -0.14
i "SynthLead"      98.000  1.000 81 0.74 1780 -0.14
i "SynthLead"      99.000  1.000 83 0.72 1780 -0.14
i "SynthLead"     100.000  2.000 85 0.74 1780 -0.14
i "SynthLead"     102.500  1.500 83 0.70 1780 -0.14
i "SynthLead"     104.000  1.500 81 0.72 1780 -0.14
i "SynthLead"     106.000  1.500 78 0.68 1780 -0.14
i "SynthLead"     108.000  2.500 76 0.66 1780 -0.14
i "SynthLead"     112.500  1.250 81 0.74 1780 -0.14
i "SynthLead"     114.000  1.000 83 0.76 1780 -0.14
i "SynthLead"     115.000  1.000 86 0.76 1780 -0.14
i "SynthLead"     116.000  2.000 85 0.72 1780 -0.14
i "SynthLead"     118.500  1.500 81 0.68 1780 -0.14
i "SynthLead"     120.000  1.500 83 0.70 1780 -0.14
i "SynthLead"     122.000  1.500 78 0.66 1780 -0.14
i "SynthLead"     124.000  3.000 74 0.64 1780 -0.14
i "SynthLead"     128.500  1.250 78 0.72 1780 -0.14
i "SynthLead"     130.000  1.000 81 0.74 1780 -0.14
i "SynthLead"     131.000  1.000 83 0.72 1780 -0.14
i "SynthLead"     132.000  2.000 85 0.74 1780 -0.14
i "SynthLead"     134.500  1.500 83 0.70 1780 -0.14
i "SynthLead"     136.000  1.500 81 0.72 1780 -0.14
i "SynthLead"     138.000  1.500 78 0.68 1780 -0.14
i "SynthLead"     140.000  2.500 76 0.66 1780 -0.14
i "SynthLead"     144.500  1.250 81 0.74 1780 -0.14
i "SynthLead"     146.000  1.000 83 0.76 1780 -0.14
i "SynthLead"     147.000  1.000 86 0.76 1780 -0.14
i "SynthLead"     148.000  2.000 85 0.72 1780 -0.14
i "SynthLead"     150.500  1.500 81 0.68 1780 -0.14
i "SynthLead"     152.000  1.500 83 0.70 1780 -0.14
i "SynthLead"     154.000  1.500 78 0.66 1780 -0.14
i "SynthLead"     156.000  3.000 74 0.64 1780 -0.14
; --- harbor_b (16 bars) ---
i "Macro"         160.000  64.00 0.90 1.02
i "ChordPad"      160.000  64.00 11 4 0.39 820 0.42
i "RhodesComp"    160.000  64.00 11 4 0.59 0.18 0.48
i "BassSeq"       160.000  64.00 11 4 30 31 0.88 190 620 0.20 0.18
i "ArpSeq"        160.000  64.00 11 4 20 2 0.44 480 0.22 0.18 0 0 0
i "DrumSeq"       160.000  64.00 6 2 0.18 3
i "GlassPluck"    160.000  3.700 81 0.58 0.18
i "GlassPluck"    165.000  3.700 78 0.56 0.18
i "GlassPluck"    168.000  3.700 76 0.58 0.18
i "GlassPluck"    173.000  3.700 73 0.54 0.18
i "GlassPluck"    176.000  3.700 83 0.60 0.18
i "GlassPluck"    181.000  3.700 81 0.58 0.18
i "GlassPluck"    184.000  3.700 78 0.56 0.18
i "GlassPluck"    189.000  4.200 74 0.54 0.18
i "GlassPluck"    192.000  3.700 81 0.58 0.18
i "GlassPluck"    197.000  3.700 78 0.56 0.18
i "GlassPluck"    200.000  3.700 76 0.58 0.18
i "GlassPluck"    205.000  3.700 73 0.54 0.18
i "GlassPluck"    208.000  3.700 83 0.60 0.18
i "GlassPluck"    213.000  3.700 81 0.58 0.18
i "GlassPluck"    216.000  3.700 78 0.56 0.18
i "GlassPluck"    221.000  4.200 74 0.54 0.18
; --- interlude (8 bars) ---
i "Macro"         224.000  32.00 0.82 0.96
i "ChordPad"      224.000  32.00 12 4 0.42 820 0.42
i "RhodesComp"    224.000  32.00 12 4 0.61 0.18 0.48
i "BassSeq"       224.000  32.00 12 4 30 31 0.80 190 620 0.20 0.18
i "GlassPluck"    224.000  3.700 81 0.58 0.18
i "GlassPluck"    229.000  3.700 78 0.56 0.18
i "GlassPluck"    232.000  3.700 76 0.58 0.18
i "GlassPluck"    237.000  3.700 73 0.54 0.18
i "GlassPluck"    240.000  3.700 83 0.60 0.18
i "GlassPluck"    245.000  3.700 81 0.58 0.18
i "GlassPluck"    248.000  3.700 78 0.56 0.18
i "GlassPluck"    253.000  4.200 74 0.54 0.18
; --- horizon_c (16 bars) ---
i "Macro"         256.000  64.00 0.94 1.04
i "ChordPad"      256.000  64.00 12 4 0.37 820 0.42
i "RhodesComp"    256.000  64.00 12 4 0.58 0.18 0.48
i "BassSeq"       256.000  64.00 12 4 30 31 0.92 190 620 0.20 0.18
i "ArpSeq"        256.000  64.00 12 4 20 2 0.46 480 0.22 0.18 0 0 0
i "DrumSeq"       256.000  64.00 6 2 0.18 3
i "SynthLead"     256.500  1.250 78 0.72 1780 -0.14
i "SynthLead"     258.000  1.000 81 0.74 1780 -0.14
i "SynthLead"     259.000  1.000 83 0.72 1780 -0.14
i "SynthLead"     260.000  2.000 85 0.74 1780 -0.14
i "SynthLead"     262.500  1.500 83 0.70 1780 -0.14
i "SynthLead"     264.000  1.500 81 0.72 1780 -0.14
i "SynthLead"     266.000  1.500 78 0.68 1780 -0.14
i "SynthLead"     268.000  2.500 76 0.66 1780 -0.14
i "SynthLead"     272.500  1.250 81 0.74 1780 -0.14
i "SynthLead"     274.000  1.000 83 0.76 1780 -0.14
i "SynthLead"     275.000  1.000 86 0.76 1780 -0.14
i "SynthLead"     276.000  2.000 85 0.72 1780 -0.14
i "SynthLead"     278.500  1.500 81 0.68 1780 -0.14
i "SynthLead"     280.000  1.500 83 0.70 1780 -0.14
i "SynthLead"     282.000  1.500 78 0.66 1780 -0.14
i "SynthLead"     284.000  3.000 74 0.64 1780 -0.14
i "SynthLead"     288.500  1.250 78 0.72 1780 -0.14
i "SynthLead"     290.000  1.000 81 0.74 1780 -0.14
i "SynthLead"     291.000  1.000 83 0.72 1780 -0.14
i "SynthLead"     292.000  2.000 85 0.74 1780 -0.14
i "SynthLead"     294.500  1.500 83 0.70 1780 -0.14
i "SynthLead"     296.000  1.500 81 0.72 1780 -0.14
i "SynthLead"     298.000  1.500 78 0.68 1780 -0.14
i "SynthLead"     300.000  2.500 76 0.66 1780 -0.14
i "SynthLead"     304.500  1.250 81 0.74 1780 -0.14
i "SynthLead"     306.000  1.000 83 0.76 1780 -0.14
i "SynthLead"     307.000  1.000 86 0.76 1780 -0.14
i "SynthLead"     308.000  2.000 85 0.72 1780 -0.14
i "SynthLead"     310.500  1.500 81 0.68 1780 -0.14
i "SynthLead"     312.000  1.500 83 0.70 1780 -0.14
i "SynthLead"     314.000  1.500 78 0.66 1780 -0.14
i "SynthLead"     316.000  3.000 74 0.64 1780 -0.14
; --- fade_out (12 bars) ---
i "Macro"         320.000  48.00 0.86 0.54
i "ChordPad"      320.000  48.00 10 4 0.33 820 0.42
i "RhodesComp"    320.000  48.00 10 4 0.55 0.18 0.48
i "BassSeq"       320.000  48.00 10 4 30 31 0.70 190 620 0.20 0.18
i "DrumSeq"       320.000  48.00 6 2 0.18 3
; --- resolve (4 bars) ---
i "ResolveEnd"    368.000  16.00 13 820 0.42 0 3
e 388.00
</CsScore>
</CsoundSynthesizer>
