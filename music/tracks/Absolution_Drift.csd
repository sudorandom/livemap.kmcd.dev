; @meta title: Absolution Drift
; @meta genre: Chill Beats / Space Hop
; @meta style: chill_beats
; @meta bpm: 98
; @meta key: Dm
; @meta source: Absolution_Drift.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 98.00
gkDelaySec      = 0.4592
gkDelayFb       = 0.48
gkRevDecay      = 0.86
gkRevDamp       = 4200
gkSidePad       = 0.34
gkSideBass      = 0.24
gkTapeWow       = 0.42
gkTapeDust      = 0.00280
gkTapeFadeStart = 225.31
gkWarmthTilt    = -0.70
gkStyleLp       = 14800

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
f 10 0 -24 -2 38 50 57 60 64 65 43 55 57 58 62 65 46 46 57 60 62 65 45 45 55 57 62 64  ; Prog A
f 11 0 -24 -2 46 46 53 57 60 62 45 45 55 60 64 64 43 55 57 58 62 65 45 45 55 58 61 64  ; Prog B
f 12 0 -24 -2 41 53 60 64 67 69 38 50 57 60 64 65 43 55 57 58 62 65 36 48 55 58 62 64  ; Prog C
f 13 0 -12 -2 43 55 62 65 69 70 38 50 57 60 64 65  ; Prog End
f 20 0 -8 -2 0 1 3 4 2 3 1 4  ; Arp cell
f 30 0 -20 -2 0 0 4.2 0.88 0.12  6 7 2.4 0.74 0.18  10 0 3.8 0.82 0.10  14 10 1.8 0.72 0.22  ; Bass bar 1
f 31 0 -20 -2 0 0 4.2 0.88 0.12  6 12 2.2 0.76 0.22  10 7 3.6 0.80 0.14  14 5 1.8 0.74 0.18  ; Bass bar 2

t 0 98.0

; --- signal_open (8 bars) ---
i "Macro"           0.000  32.00 0.54 0.84
i "ChordPad"        0.000  32.00 10 4 0.32 760 0.34
i "RhodesComp"      0.000  32.00 10 4 0.49 0.18 0.48
i "ArpSeq"          0.000  32.00 10 4 20 2 0.42 460 0.32 0.18 0 0 0
; --- drift_a (16 bars) ---
i "Macro"          32.000  64.00 0.86 0.98
i "ChordPad"       32.000  64.00 10 4 0.39 760 0.34
i "RhodesComp"     32.000  64.00 10 4 0.53 0.18 0.48
i "BassSeq"        32.000  64.00 10 4 30 31 0.92 175 520 0.26 0.18
i "DrumSeq"        32.000  64.00 5 2 0.18 2
; --- drift_lead (16 bars) ---
i "Macro"          96.000  64.00 0.94 1.06
i "ChordPad"       96.000  64.00 10 4 0.42 760 0.34
i "RhodesComp"     96.000  64.00 10 4 0.53 0.18 0.48
i "BassSeq"        96.000  64.00 10 4 30 31 0.95 175 520 0.26 0.18
i "ArpSeq"         96.000  64.00 10 4 20 2 0.60 460 0.32 0.18 0 0 0
i "DrumSeq"        96.000  64.00 5 2 0.18 2
i "SynthLead"      96.000  1.250 69 0.70 1640 -0.14
i "SynthLead"      97.500  1.000 72 0.68 1640 -0.14
i "SynthLead"      99.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     100.500  1.500 77 0.74 1640 -0.14
i "SynthLead"     102.500  1.500 76 0.68 1640 -0.14
i "SynthLead"     104.000  1.500 74 0.70 1640 -0.14
i "SynthLead"     106.000  1.500 72 0.66 1640 -0.14
i "SynthLead"     108.000  3.000 69 0.64 1640 -0.14
i "SynthLead"     112.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     113.500  1.000 76 0.70 1640 -0.14
i "SynthLead"     115.000  1.000 77 0.74 1640 -0.14
i "SynthLead"     116.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     118.500  1.500 77 0.68 1640 -0.14
i "SynthLead"     120.000  1.500 76 0.68 1640 -0.14
i "SynthLead"     122.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     124.000  3.000 74 0.66 1640 -0.14
i "SynthLead"     128.000  1.250 69 0.70 1640 -0.14
i "SynthLead"     129.500  1.000 72 0.68 1640 -0.14
i "SynthLead"     131.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     132.500  1.500 77 0.74 1640 -0.14
i "SynthLead"     134.500  1.500 76 0.68 1640 -0.14
i "SynthLead"     136.000  1.500 74 0.70 1640 -0.14
i "SynthLead"     138.000  1.500 72 0.66 1640 -0.14
i "SynthLead"     140.000  3.000 69 0.64 1640 -0.14
i "SynthLead"     144.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     145.500  1.000 76 0.70 1640 -0.14
i "SynthLead"     147.000  1.000 77 0.74 1640 -0.14
i "SynthLead"     148.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     150.500  1.500 77 0.68 1640 -0.14
i "SynthLead"     152.000  1.500 76 0.68 1640 -0.14
i "SynthLead"     154.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     156.000  3.000 74 0.66 1640 -0.14
; --- deck_b (16 bars) ---
i "Macro"         160.000  64.00 0.90 1.04
i "ChordPad"      160.000  64.00 11 4 0.43 760 0.34
i "RhodesComp"    160.000  64.00 11 4 0.56 0.18 0.48
i "BassSeq"       160.000  64.00 11 4 30 31 0.90 175 520 0.26 0.18
i "ArpSeq"        160.000  64.00 11 4 20 2 0.58 460 0.32 0.18 0 0 0
i "DrumSeq"       160.000  64.00 5 2 0.18 2
i "GlassPluck"    160.000  3.700 77 0.62 0.18
i "GlassPluck"    165.500  3.700 74 0.60 0.18
i "GlassPluck"    168.000  3.700 72 0.62 0.18
i "GlassPluck"    173.500  3.700 69 0.58 0.18
i "GlassPluck"    176.000  3.700 79 0.64 0.18
i "GlassPluck"    181.500  3.700 77 0.62 0.18
i "GlassPluck"    184.000  3.700 76 0.60 0.18
i "GlassPluck"    189.500  4.200 74 0.58 0.18
i "GlassPluck"    192.000  3.700 77 0.62 0.18
i "GlassPluck"    197.500  3.700 74 0.60 0.18
i "GlassPluck"    200.000  3.700 72 0.62 0.18
i "GlassPluck"    205.500  3.700 69 0.58 0.18
i "GlassPluck"    208.000  3.700 79 0.64 0.18
i "GlassPluck"    213.500  3.700 77 0.62 0.18
i "GlassPluck"    216.000  3.700 76 0.60 0.18
i "GlassPluck"    221.500  4.200 74 0.58 0.18
; --- nebula_break (8 bars) ---
i "Macro"         224.000  32.00 0.76 0.92
i "ChordPad"      224.000  32.00 12 4 0.48 760 0.34
i "RhodesComp"    224.000  32.00 12 4 0.58 0.18 0.48
i "GlassPluck"    224.000  3.700 77 0.62 0.18
i "GlassPluck"    229.500  3.700 74 0.60 0.18
i "GlassPluck"    232.000  3.700 72 0.62 0.18
i "GlassPluck"    237.500  3.700 69 0.58 0.18
i "GlassPluck"    240.000  3.700 79 0.64 0.18
i "GlassPluck"    245.500  3.700 77 0.62 0.18
i "GlassPluck"    248.000  3.700 76 0.60 0.18
i "GlassPluck"    253.500  4.200 74 0.58 0.18
; --- return_c (16 bars) ---
i "Macro"         256.000  64.00 0.94 1.08
i "ChordPad"      256.000  64.00 12 4 0.43 760 0.34
i "RhodesComp"    256.000  64.00 12 4 0.55 0.18 0.48
i "BassSeq"       256.000  64.00 12 4 30 31 0.94 175 520 0.26 0.18
i "ArpSeq"        256.000  64.00 12 4 20 2 0.62 460 0.32 0.18 0 0 0
i "DrumSeq"       256.000  64.00 5 2 0.18 2
i "SynthLead"     256.000  1.250 69 0.70 1640 -0.14
i "SynthLead"     257.500  1.000 72 0.68 1640 -0.14
i "SynthLead"     259.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     260.500  1.500 77 0.74 1640 -0.14
i "SynthLead"     262.500  1.500 76 0.68 1640 -0.14
i "SynthLead"     264.000  1.500 74 0.70 1640 -0.14
i "SynthLead"     266.000  1.500 72 0.66 1640 -0.14
i "SynthLead"     268.000  3.000 69 0.64 1640 -0.14
i "SynthLead"     272.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     273.500  1.000 76 0.70 1640 -0.14
i "SynthLead"     275.000  1.000 77 0.74 1640 -0.14
i "SynthLead"     276.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     278.500  1.500 77 0.68 1640 -0.14
i "SynthLead"     280.000  1.500 76 0.68 1640 -0.14
i "SynthLead"     282.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     284.000  3.000 74 0.66 1640 -0.14
i "SynthLead"     288.000  1.250 69 0.70 1640 -0.14
i "SynthLead"     289.500  1.000 72 0.68 1640 -0.14
i "SynthLead"     291.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     292.500  1.500 77 0.74 1640 -0.14
i "SynthLead"     294.500  1.500 76 0.68 1640 -0.14
i "SynthLead"     296.000  1.500 74 0.70 1640 -0.14
i "SynthLead"     298.000  1.500 72 0.66 1640 -0.14
i "SynthLead"     300.000  3.000 69 0.64 1640 -0.14
i "SynthLead"     304.000  1.000 74 0.72 1640 -0.14
i "SynthLead"     305.500  1.000 76 0.70 1640 -0.14
i "SynthLead"     307.000  1.000 77 0.74 1640 -0.14
i "SynthLead"     308.500  1.500 79 0.74 1640 -0.14
i "SynthLead"     310.500  1.500 77 0.68 1640 -0.14
i "SynthLead"     312.000  1.500 76 0.68 1640 -0.14
i "SynthLead"     314.000  1.500 72 0.64 1640 -0.14
i "SynthLead"     316.000  3.000 74 0.66 1640 -0.14
; --- fade_out (12 bars) ---
i "Macro"         320.000  48.00 0.88 0.52
i "ChordPad"      320.000  48.00 10 4 0.35 760 0.34
i "RhodesComp"    320.000  48.00 10 4 0.50 0.18 0.48
i "BassSeq"       320.000  48.00 10 4 30 31 0.70 175 520 0.26 0.18
i "DrumSeq"       320.000  48.00 5 2 0.18 2
; --- resolve (4 bars) ---
i "ResolveEnd"    368.000  16.00 13 760 0.34 0 2
e 388.00
</CsScore>
</CsoundSynthesizer>
