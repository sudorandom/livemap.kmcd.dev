; @meta title: Neon Terminal 3AM
; @meta genre: Nocturnal Lo-Fi
; @meta style: lofi_boy
; @meta bpm: 84
; @meta key: Cm
; @meta source: Neon_Terminal_3AM.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 84.00
gkDelaySec      = 0.5357
gkDelayFb       = 0.46
gkRevDecay      = 0.87
gkRevDamp       = 3400
gkSidePad       = 0.28
gkSideBass      = 0.20
gkTapeWow       = 1.18
gkTapeDust      = 0.00720
gkTapeFadeStart = 228.57
gkWarmthTilt    = -1.50
gkStyleLp       = 12200

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
f 10 0 -24 -2 36 48 55 58 62 63 44 55 56 58 60 63 41 53 55 58 60 63 43 55 55 60 62 65  ; Prog A
f 11 0 -24 -2 41 53 60 63 67 70 39 51 55 58 62 65 38 50 56 60 64 65 43 55 56 59 62 65  ; Prog B
f 12 0 -24 -2 44 56 63 67 70 72 46 46 55 60 62 65 36 48 55 58 62 63 39 51 55 58 62 65  ; Prog C
f 13 0 -12 -2 41 53 60 63 67 68 36 48 55 58 62 63  ; Prog End
f 20 0 -8 -2 0 1 3 2 4 3 1 0  ; Arp cell
f 30 0 -10 -2 0 0 9.5 0.86 0.15  10 0 5.5 0.78 0.10  ; Bass bar 1
f 31 0 -10 -2 0 0 6.5 0.85 0.10  10 7 5.5 0.74 0.20  ; Bass bar 2

t 0 84.0

; --- midnight_in (8 bars) ---
i "Macro"           0.000  32.00 0.56 0.84
i "ChordPad"        0.000  32.00 10 4 0.32 540 0.16
i "RhodesComp"      0.000  32.00 10 4 0.49 0.20 0.48
i "GlassPluck"      0.000  3.200 79 0.62 0.18
i "GlassPluck"      2.000  3.200 75 0.58 0.18
i "GlassPluck"      4.000  3.200 77 0.60 0.18
i "GlassPluck"      6.000  3.200 72 0.56 0.18
i "GlassPluck"      8.000  3.200 75 0.60 0.18
i "GlassPluck"     10.000  3.200 70 0.56 0.18
i "GlassPluck"     12.000  4.200 74 0.58 0.18
i "GlassPluck"     16.000  3.200 80 0.64 0.18
i "GlassPluck"     18.000  3.200 79 0.60 0.18
i "GlassPluck"     20.000  3.200 77 0.60 0.18
i "GlassPluck"     22.000  3.200 75 0.58 0.18
i "GlassPluck"     24.000  3.200 74 0.58 0.18
i "GlassPluck"     26.000  3.200 72 0.56 0.18
i "GlassPluck"     28.000  4.200 67 0.54 0.18
; --- nocturne_a (12 bars) ---
i "Macro"          32.000  48.00 0.84 0.96
i "ChordPad"       32.000  48.00 10 4 0.39 540 0.16
i "RhodesComp"     32.000  48.00 10 4 0.53 0.20 0.48
i "BassSeq"        32.000  48.00 10 4 30 31 0.92 148 390 0.22 0.20
i "DrumSeq"        32.000  48.00 6 2 0.20 3
; --- terminal_lead (16 bars) ---
i "Macro"          80.000  64.00 0.90 1.02
i "ChordPad"       80.000  64.00 10 4 0.40 540 0.16
i "RhodesComp"     80.000  64.00 10 4 0.53 0.20 0.48
i "BassSeq"        80.000  64.00 10 4 30 31 0.94 148 390 0.22 0.20
i "ArpSeq"         80.000  64.00 10 4 20 2 0.52 310 0.30 0.20 0 0 0
i "DrumSeq"        80.000  64.00 6 2 0.20 3
i "SynthLead"      81.000  1.500 67 0.64 1380 -0.14
i "SynthLead"      83.000  1.000 70 0.62 1380 -0.14
i "SynthLead"      84.000  2.000 72 0.68 1380 -0.14
i "SynthLead"      86.500  1.500 70 0.62 1380 -0.14
i "SynthLead"      88.000  2.000 68 0.66 1380 -0.14
i "SynthLead"      90.500  1.500 67 0.62 1380 -0.14
i "SynthLead"      92.500  2.500 65 0.60 1380 -0.14
i "SynthLead"      97.000  1.500 72 0.68 1380 -0.14
i "SynthLead"      99.000  1.000 74 0.66 1380 -0.14
i "SynthLead"     100.000  2.000 75 0.70 1380 -0.14
i "SynthLead"     102.500  1.500 74 0.64 1380 -0.14
i "SynthLead"     104.000  2.000 72 0.66 1380 -0.14
i "SynthLead"     106.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     108.500  2.500 67 0.60 1380 -0.14
i "SynthLead"     113.000  1.500 67 0.64 1380 -0.14
i "SynthLead"     115.000  1.000 70 0.62 1380 -0.14
i "SynthLead"     116.000  2.000 72 0.68 1380 -0.14
i "SynthLead"     118.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     120.000  2.000 68 0.66 1380 -0.14
i "SynthLead"     122.500  1.500 67 0.62 1380 -0.14
i "SynthLead"     124.500  2.500 65 0.60 1380 -0.14
i "SynthLead"     129.000  1.500 72 0.68 1380 -0.14
i "SynthLead"     131.000  1.000 74 0.66 1380 -0.14
i "SynthLead"     132.000  2.000 75 0.70 1380 -0.14
i "SynthLead"     134.500  1.500 74 0.64 1380 -0.14
i "SynthLead"     136.000  2.000 72 0.66 1380 -0.14
i "SynthLead"     138.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     140.500  2.500 67 0.60 1380 -0.14
; --- drift_b (12 bars) ---
i "Macro"         144.000  48.00 0.86 0.98
i "ChordPad"      144.000  48.00 11 4 0.43 540 0.16
i "RhodesComp"    144.000  48.00 11 4 0.55 0.20 0.48
i "BassSeq"       144.000  48.00 11 4 30 31 0.90 148 390 0.22 0.20
i "ArpSeq"        144.000  48.00 11 4 20 2 0.56 310 0.30 0.20 0 0 0
i "DrumSeq"       144.000  48.00 6 2 0.20 3
i "GlassPluck"    144.000  3.200 79 0.62 0.18
i "GlassPluck"    146.000  3.200 75 0.58 0.18
i "GlassPluck"    148.000  3.200 77 0.60 0.18
i "GlassPluck"    150.000  3.200 72 0.56 0.18
i "GlassPluck"    152.000  3.200 75 0.60 0.18
i "GlassPluck"    154.000  3.200 70 0.56 0.18
i "GlassPluck"    156.000  4.200 74 0.58 0.18
i "GlassPluck"    160.000  3.200 80 0.64 0.18
i "GlassPluck"    162.000  3.200 79 0.60 0.18
i "GlassPluck"    164.000  3.200 77 0.60 0.18
i "GlassPluck"    166.000  3.200 75 0.58 0.18
i "GlassPluck"    168.000  3.200 74 0.58 0.18
i "GlassPluck"    170.000  3.200 72 0.56 0.18
i "GlassPluck"    172.000  4.200 67 0.54 0.18
i "GlassPluck"    176.000  3.200 79 0.62 0.18
i "GlassPluck"    178.000  3.200 75 0.58 0.18
i "GlassPluck"    180.000  3.200 77 0.60 0.18
i "GlassPluck"    182.000  3.200 72 0.56 0.18
i "GlassPluck"    184.000  3.200 75 0.60 0.18
i "GlassPluck"    186.000  3.200 70 0.56 0.18
i "GlassPluck"    188.000  4.200 74 0.58 0.18
; --- static_break (8 bars) ---
i "Macro"         192.000  32.00 0.72 0.90
i "ChordPad"      192.000  32.00 12 4 0.46 540 0.16
i "RhodesComp"    192.000  32.00 12 4 0.56 0.20 0.48
i "GlassPluck"    192.000  3.200 79 0.62 0.18
i "GlassPluck"    194.000  3.200 75 0.58 0.18
i "GlassPluck"    196.000  3.200 77 0.60 0.18
i "GlassPluck"    198.000  3.200 72 0.56 0.18
i "GlassPluck"    200.000  3.200 75 0.60 0.18
i "GlassPluck"    202.000  3.200 70 0.56 0.18
i "GlassPluck"    204.000  4.200 74 0.58 0.18
i "GlassPluck"    208.000  3.200 80 0.64 0.18
i "GlassPluck"    210.000  3.200 79 0.60 0.18
i "GlassPluck"    212.000  3.200 77 0.60 0.18
i "GlassPluck"    214.000  3.200 75 0.58 0.18
i "GlassPluck"    216.000  3.200 74 0.58 0.18
i "GlassPluck"    218.000  3.200 72 0.56 0.18
i "GlassPluck"    220.000  4.200 67 0.54 0.18
; --- night_c (16 bars) ---
i "Macro"         224.000  64.00 0.90 1.02
i "ChordPad"      224.000  64.00 12 4 0.42 540 0.16
i "RhodesComp"    224.000  64.00 12 4 0.53 0.20 0.48
i "BassSeq"       224.000  64.00 12 4 30 31 0.94 148 390 0.22 0.20
i "ArpSeq"        224.000  64.00 12 4 20 2 0.54 310 0.30 0.20 0 0 0
i "DrumSeq"       224.000  64.00 6 2 0.20 3
i "SynthLead"     225.000  1.500 67 0.64 1380 -0.14
i "SynthLead"     227.000  1.000 70 0.62 1380 -0.14
i "SynthLead"     228.000  2.000 72 0.68 1380 -0.14
i "SynthLead"     230.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     232.000  2.000 68 0.66 1380 -0.14
i "SynthLead"     234.500  1.500 67 0.62 1380 -0.14
i "SynthLead"     236.500  2.500 65 0.60 1380 -0.14
i "SynthLead"     241.000  1.500 72 0.68 1380 -0.14
i "SynthLead"     243.000  1.000 74 0.66 1380 -0.14
i "SynthLead"     244.000  2.000 75 0.70 1380 -0.14
i "SynthLead"     246.500  1.500 74 0.64 1380 -0.14
i "SynthLead"     248.000  2.000 72 0.66 1380 -0.14
i "SynthLead"     250.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     252.500  2.500 67 0.60 1380 -0.14
i "SynthLead"     257.000  1.500 67 0.64 1380 -0.14
i "SynthLead"     259.000  1.000 70 0.62 1380 -0.14
i "SynthLead"     260.000  2.000 72 0.68 1380 -0.14
i "SynthLead"     262.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     264.000  2.000 68 0.66 1380 -0.14
i "SynthLead"     266.500  1.500 67 0.62 1380 -0.14
i "SynthLead"     268.500  2.500 65 0.60 1380 -0.14
i "SynthLead"     273.000  1.500 72 0.68 1380 -0.14
i "SynthLead"     275.000  1.000 74 0.66 1380 -0.14
i "SynthLead"     276.000  2.000 75 0.70 1380 -0.14
i "SynthLead"     278.500  1.500 74 0.64 1380 -0.14
i "SynthLead"     280.000  2.000 72 0.66 1380 -0.14
i "SynthLead"     282.500  1.500 70 0.62 1380 -0.14
i "SynthLead"     284.500  2.500 67 0.60 1380 -0.14
; --- cool_down (8 bars) ---
i "Macro"         288.000  32.00 0.82 0.50
i "ChordPad"      288.000  32.00 10 4 0.35 540 0.16
i "RhodesComp"    288.000  32.00 10 4 0.50 0.20 0.48
i "BassSeq"       288.000  32.00 10 4 30 31 0.70 148 390 0.22 0.20
i "DrumSeq"       288.000  32.00 6 2 0.20 3
; --- resolve (4 bars) ---
i "ResolveEnd"    320.000  16.00 13 540 0.16 0 3
e 340.00
</CsScore>
</CsoundSynthesizer>
