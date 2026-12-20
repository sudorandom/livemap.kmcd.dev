; @meta title: Window Seat Telemetry
; @meta genre: Lo-Fi Study Beats
; @meta style: lofi_girl
; @meta bpm: 82
; @meta key: Eb
; @meta source: Window_Seat_Telemetry.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 82.00
gkDelaySec      = 0.5488
gkDelayFb       = 0.40
gkRevDecay      = 0.82
gkRevDamp       = 3200
gkSidePad       = 0.24
gkSideBass      = 0.16
gkTapeWow       = 1.45
gkTapeDust      = 0.00950
gkTapeFadeStart = 234.15
gkWarmthTilt    = -1.90
gkStyleLp       = 11600

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
f 10 0 -24 -2 39 51 58 62 65 67 36 48 55 58 62 63 44 55 56 58 60 63 46 46 55 60 62 65  ; Prog A
f 11 0 -24 -2 44 56 63 67 70 72 43 55 58 62 62 65 41 53 55 56 60 63 46 46 55 56 60 62  ; Prog B
f 12 0 -24 -2 36 48 55 58 62 63 44 55 56 58 60 63 39 51 55 58 62 65 46 46 56 58 63 65  ; Prog C
f 13 0 -12 -2 44 56 63 67 70 72 39 51 55 58 62 65  ; Prog End
f 20 0 -8 -2 0 2 1 3 4 2 3 1  ; Arp cell
f 30 0 -15 -2 0 0 6.5 0.86 0.00  7 0 3.0 0.70 0.00  10 0 5.2 0.78 0.00  ; Bass bar 1
f 31 0 -15 -2 0 0 6.5 0.86 0.00  7 0 3.0 0.70 0.00  10 7 5.2 0.78 0.00  ; Bass bar 2

t 0 82.0

; --- intro (8 bars) ---
i "Macro"           0.000  32.00 0.66 0.86
i "ChordPad"        0.000  32.00 10 4 0.27 580 0.20
i "RhodesComp"      0.000  32.00 10 4 0.53 0.26 0.48
; --- groove_a (12 bars) ---
i "Macro"          32.000  48.00 0.86 0.96
i "ChordPad"       32.000  48.00 10 4 0.35 580 0.20
i "RhodesComp"     32.000  48.00 10 4 0.56 0.26 0.48
i "BassSeq"        32.000  48.00 10 4 30 31 0.88 150 320 0.18 0.26
i "DrumSeq"        32.000  48.00 5 2 0.26 2
; --- theme_a (16 bars) ---
i "Macro"          80.000  64.00 0.92 1.00
i "ChordPad"       80.000  64.00 10 4 0.36 580 0.20
i "RhodesComp"     80.000  64.00 10 4 0.56 0.26 0.48
i "BassSeq"        80.000  64.00 10 4 30 31 0.90 150 320 0.18 0.26
i "ArpSeq"         80.000  64.00 10 4 20 2 0.44 340 0.24 0.26 0 0 0
i "DrumSeq"        80.000  64.00 5 2 0.26 2
i "SynthLead"      80.500  1.250 67 0.64 1340 -0.14
i "SynthLead"      82.000  1.250 70 0.66 1340 -0.14
i "SynthLead"      84.500  1.500 72 0.68 1340 -0.14
i "SynthLead"      86.500  1.500 70 0.62 1340 -0.14
i "SynthLead"      88.500  1.500 68 0.64 1340 -0.14
i "SynthLead"      90.500  1.500 67 0.60 1340 -0.14
i "SynthLead"      92.500  2.500 65 0.60 1340 -0.14
i "SynthLead"      96.500  1.250 70 0.68 1340 -0.14
i "SynthLead"      98.000  1.250 72 0.68 1340 -0.14
i "SynthLead"     100.500  1.500 74 0.70 1340 -0.14
i "SynthLead"     102.500  1.500 72 0.64 1340 -0.14
i "SynthLead"     104.500  1.500 70 0.66 1340 -0.14
i "SynthLead"     106.500  1.500 67 0.62 1340 -0.14
i "SynthLead"     108.500  2.500 63 0.58 1340 -0.14
i "SynthLead"     112.500  1.250 67 0.64 1340 -0.14
i "SynthLead"     114.000  1.250 70 0.66 1340 -0.14
i "SynthLead"     116.500  1.500 72 0.68 1340 -0.14
i "SynthLead"     118.500  1.500 70 0.62 1340 -0.14
i "SynthLead"     120.500  1.500 68 0.64 1340 -0.14
i "SynthLead"     122.500  1.500 67 0.60 1340 -0.14
i "SynthLead"     124.500  2.500 65 0.60 1340 -0.14
i "SynthLead"     128.500  1.250 70 0.68 1340 -0.14
i "SynthLead"     130.000  1.250 72 0.68 1340 -0.14
i "SynthLead"     132.500  1.500 74 0.70 1340 -0.14
i "SynthLead"     134.500  1.500 72 0.64 1340 -0.14
i "SynthLead"     136.500  1.500 70 0.66 1340 -0.14
i "SynthLead"     138.500  1.500 67 0.62 1340 -0.14
i "SynthLead"     140.500  2.500 63 0.58 1340 -0.14
; --- bridge_b (12 bars) ---
i "Macro"         144.000  48.00 0.88 0.98
i "ChordPad"      144.000  48.00 11 4 0.39 580 0.20
i "RhodesComp"    144.000  48.00 11 4 0.58 0.26 0.48
i "BassSeq"       144.000  48.00 11 4 30 31 0.86 150 320 0.18 0.26
i "ArpSeq"        144.000  48.00 11 4 20 2 0.48 340 0.24 0.26 0 0 0
i "DrumSeq"       144.000  48.00 5 2 0.26 2
; --- spotlight (8 bars) ---
i "Macro"         192.000  32.00 0.76 0.94
i "ChordPad"      192.000  32.00 12 4 0.42 580 0.20
i "RhodesComp"    192.000  32.00 12 4 0.59 0.26 0.48
i "GlassPluck"    192.000  3.700 70 0.56 0.18
i "GlassPluck"    197.000  3.700 67 0.54 0.18
i "GlassPluck"    200.000  3.700 65 0.56 0.18
i "GlassPluck"    205.000  3.700 62 0.52 0.18
i "GlassPluck"    208.000  3.700 72 0.58 0.18
i "GlassPluck"    213.000  3.700 70 0.56 0.18
i "GlassPluck"    216.000  3.700 67 0.54 0.18
i "GlassPluck"    221.000  4.200 63 0.52 0.18
; --- movement_c (16 bars) ---
i "Macro"         224.000  64.00 0.92 1.00
i "ChordPad"      224.000  64.00 12 4 0.37 580 0.20
i "RhodesComp"    224.000  64.00 12 4 0.56 0.26 0.48
i "BassSeq"       224.000  64.00 12 4 30 31 0.90 150 320 0.18 0.26
i "ArpSeq"        224.000  64.00 12 4 20 2 0.46 340 0.24 0.26 0 0 0
i "DrumSeq"       224.000  64.00 5 2 0.26 2
i "SynthLead"     224.500  1.250 67 0.64 1340 -0.14
i "SynthLead"     226.000  1.250 70 0.66 1340 -0.14
i "SynthLead"     228.500  1.500 72 0.68 1340 -0.14
i "SynthLead"     230.500  1.500 70 0.62 1340 -0.14
i "SynthLead"     232.500  1.500 68 0.64 1340 -0.14
i "SynthLead"     234.500  1.500 67 0.60 1340 -0.14
i "SynthLead"     236.500  2.500 65 0.60 1340 -0.14
i "SynthLead"     240.500  1.250 70 0.68 1340 -0.14
i "SynthLead"     242.000  1.250 72 0.68 1340 -0.14
i "SynthLead"     244.500  1.500 74 0.70 1340 -0.14
i "SynthLead"     246.500  1.500 72 0.64 1340 -0.14
i "SynthLead"     248.500  1.500 70 0.66 1340 -0.14
i "SynthLead"     250.500  1.500 67 0.62 1340 -0.14
i "SynthLead"     252.500  2.500 63 0.58 1340 -0.14
i "SynthLead"     256.500  1.250 67 0.64 1340 -0.14
i "SynthLead"     258.000  1.250 70 0.66 1340 -0.14
i "SynthLead"     260.500  1.500 72 0.68 1340 -0.14
i "SynthLead"     262.500  1.500 70 0.62 1340 -0.14
i "SynthLead"     264.500  1.500 68 0.64 1340 -0.14
i "SynthLead"     266.500  1.500 67 0.60 1340 -0.14
i "SynthLead"     268.500  2.500 65 0.60 1340 -0.14
i "SynthLead"     272.500  1.250 70 0.68 1340 -0.14
i "SynthLead"     274.000  1.250 72 0.68 1340 -0.14
i "SynthLead"     276.500  1.500 74 0.70 1340 -0.14
i "SynthLead"     278.500  1.500 72 0.64 1340 -0.14
i "SynthLead"     280.500  1.500 70 0.66 1340 -0.14
i "SynthLead"     282.500  1.500 67 0.62 1340 -0.14
i "SynthLead"     284.500  2.500 63 0.58 1340 -0.14
; --- outro (8 bars) ---
i "Macro"         288.000  32.00 0.84 0.54
i "ChordPad"      288.000  32.00 10 4 0.32 580 0.20
i "RhodesComp"    288.000  32.00 10 4 0.53 0.26 0.48
i "BassSeq"       288.000  32.00 10 4 30 31 0.66 150 320 0.18 0.26
i "DrumSeq"       288.000  32.00 5 2 0.26 2
; --- resolve (4 bars) ---
i "ResolveEnd"    320.000  16.00 13 580 0.20 0 2
e 340.00
</CsScore>
</CsoundSynthesizer>
