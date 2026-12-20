; @meta title: Coral Thermocline
; @meta genre: Ambient / Underwater Electronica
; @meta style: ambient
; @meta bpm: 88
; @meta key: Eb
; @meta source: Coral_Thermocline.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters
giBPM           = 88.00
gkDelaySec      = 0.5114
gkDelayFb       = 0.56
gkRevDecay      = 0.93
gkRevDamp       = 3400
gkSidePad       = 0.14
gkSideBass      = 0.10
gkTapeWow       = 0.05
gkTapeDust      = 0.00000
gkTapeFadeStart = 218.18
gkWarmthTilt    = -0.32
gkStyleLp       = 12500

</CsInstruments>
<CsScore>
; Function tables (chords, arpeggiator cell, bass grooves)
; Prog A: Ebmaj9 -> Cm11 -> Abmaj9 -> Bb6/9
f 10 0 -24 -2 39 51 58 62 65 67  36 48 55 58 62 63  44 51 55 58 60 63  46 53 58 60 62 65
; Prog B: Cm9 -> Abmaj9 -> Fm11 -> Bb9sus4
f 11 0 -24 -2 36 48 55 58 62 63  44 51 55 58 60 67  41 53 58 60 63 67  46 53 56 58 60 63
; Prog C: Abmaj9 -> Gm11 -> Fm9 -> Ebmaj9
f 12 0 -24 -2 44 51 55 58 60 67  43 50 55 58 60 65  41 53 56 60 63 67  39 51 58 62 65 67
; Prog End: Ebmaj9
f 13 0 -6 -2 39 51 58 62 65 67
; Rolling wave arp cell
f 20 0 -16 -2 0 1 2 4 3 2 1 3 0 2 3 4 3 2 4 2
; Floating underwater bass (legato root/fifth/octave swells)
f 30 0 -30 -2 0 0 3.5 0.78 0.12  6 7 2.0 0.56 0.22  8 0 3.0 0.70 0.10  11 12 2.0 0.52 0.30  13 7 1.5 0.46 0.18  15 0 1.2 0.40 0.10
f 31 0 -30 -2 0 0 3.5 0.80 0.14  6 12 2.2 0.58 0.28  8 7 2.8 0.68 0.15  10 5 2.0 0.50 0.20  12 0 2.5 0.64 0.12  14 7 2.0 0.52 0.24

t 0 88.0

; --- surface_drift (8 bars, beatless shimmer) ---
i "Macro"           0.000  32.00 0.35 0.78
i "NoiseSweep"     24.000   8.00 0.14 180 2400
i "ChordPad"        0.000  32.00 10 8 0.56 680 0.68
i "ArpSeq"          0.000  32.00 10 8 20 1 0.42 620 0.52 0.04 0 0 1
i "GlassPluck"      0.000  4.000 74 0.46 -0.34
i "GlassPluck"      3.000  3.500 79 0.42  0.32
i "GlassPluck"      6.000  4.000 75 0.40 -0.22
i "GlassPluck"      8.000  4.000 72 0.46  0.28
i "GlassPluck"     11.000  3.500 75 0.42 -0.36
i "GlassPluck"     14.000  4.000 79 0.38  0.24
i "GlassPluck"     16.000  4.000 75 0.48 -0.30
i "GlassPluck"     19.000  3.500 82 0.44  0.34
i "GlassPluck"     22.000  4.000 79 0.40 -0.18
i "GlassPluck"     24.000  4.000 77 0.48  0.30
i "GlassPluck"     27.000  3.500 74 0.44 -0.32
i "GlassPluck"     30.000  3.500 70 0.42  0.20

; --- coral_pulse (16 bars, gentle pulse & Rhodes chords) ---
i "Macro"          32.000  64.00 0.72 0.92
i "ChordPad"       32.000  64.00 10 8 0.62 720 0.68
i "RhodesComp"     32.000  64.00 10 8 0.52 0.04 0.60
i "BassSeq"        32.000  64.00 10 8 30 31 0.72 150 760 0.28 0.04
i "ArpSeq"         32.000  64.00 10 8 20 1 0.58 660 0.50 0.04 0 0 0
i "DrumSeq"        32.000  64.00 8 1 0.04 0
; High water-droplet cascades
i "GlassPluck"     48.000  3.000 79 0.52 -0.36
i "GlassPluck"     49.500  3.000 82 0.48  0.34
i "GlassPluck"     51.000  3.500 86 0.44 -0.24
i "GlassPluck"     56.000  3.000 84 0.50  0.30
i "GlassPluck"     58.000  3.500 82 0.46 -0.28
i "GlassPluck"     60.000  4.000 77 0.44  0.22
i "GlassPluck"     80.000  3.000 79 0.54 -0.34
i "GlassPluck"     81.500  3.000 82 0.50  0.32
i "GlassPluck"     83.000  3.500 84 0.46 -0.20
i "GlassPluck"     88.000  3.000 82 0.50  0.28
i "GlassPluck"     90.000  3.500 79 0.48 -0.30
i "GlassPluck"     92.000  4.000 74 0.46  0.18

; --- trench_melody (16 bars, plaintive floating lead) ---
i "Macro"          96.000  64.00 0.84 1.02
i "NoiseSweep"     96.000   8.00 0.14 2200 220
i "ChordPad"       96.000  32.00 11 8 0.66 760 0.68
i "RhodesComp"     96.000  32.00 11 8 0.50 0.04 0.60
i "BassSeq"        96.000  32.00 11 8 30 31 0.78 160 820 0.30 0.04
i "ArpSeq"         96.000  32.00 11 8 20 1 0.62 680 0.48 0.04 0 0 0
i "ChordPad"      128.000  32.00 10 8 0.66 760 0.68
i "RhodesComp"    128.000  32.00 10 8 0.50 0.04 0.60
i "BassSeq"       128.000  32.00 10 8 30 31 0.78 160 820 0.30 0.04
i "ArpSeq"        128.000  32.00 10 8 20 1 0.62 680 0.48 0.04 0 0 0
i "DrumSeq"        96.000  64.00 8 1 0.04 0
; Lead phrase 1 (over Prog B)
i "SynthLead"      96.000  2.750 75 0.64 1180 -0.10
i "SynthLead"      99.000  1.000 74 0.58 1180 -0.10
i "SynthLead"     100.000  2.000 72 0.62 1180 -0.10
i "SynthLead"     102.000  1.750 70 0.56 1180 -0.10
i "SynthLead"     104.000  3.000 67 0.60 1180 -0.10
i "SynthLead"     107.500  0.500 70 0.54 1180 -0.10
i "SynthLead"     108.000  3.500 72 0.64 1180 -0.10
i "SynthLead"     112.000  2.500 77 0.66 1220 -0.10
i "SynthLead"     114.500  1.500 75 0.62 1220 -0.10
i "SynthLead"     116.000  2.000 72 0.60 1180 -0.10
i "SynthLead"     118.000  1.750 70 0.56 1180 -0.10
i "SynthLead"     120.000  2.500 72 0.62 1180 -0.10
i "SynthLead"     122.500  1.500 70 0.58 1180 -0.10
i "SynthLead"     124.000  3.500 65 0.54 1140 -0.10
; Lead phrase 2 (over Prog A)
i "SynthLead"     128.000  2.500 67 0.62 1180 -0.10
i "SynthLead"     130.500  1.500 70 0.60 1180 -0.10
i "SynthLead"     132.000  3.500 74 0.66 1220 -0.10
i "SynthLead"     136.000  2.000 75 0.64 1220 -0.10
i "SynthLead"     138.000  1.500 74 0.60 1180 -0.10
i "SynthLead"     139.500  0.500 72 0.56 1180 -0.10
i "SynthLead"     140.000  3.500 70 0.60 1180 -0.10
i "SynthLead"     144.000  2.500 79 0.68 1260 -0.10
i "SynthLead"     146.500  1.500 77 0.62 1220 -0.10
i "SynthLead"     148.000  2.000 75 0.60 1180 -0.10
i "SynthLead"     150.000  1.750 72 0.58 1180 -0.10
i "SynthLead"     152.000  2.500 74 0.62 1180 -0.10
i "SynthLead"     154.500  1.500 72 0.58 1180 -0.10
i "SynthLead"     156.000  3.500 70 0.54 1140 -0.10

; --- bioluminescence (16 bars, weightless Rhodes & glass interlude) ---
i "Macro"         160.000  64.00 0.54 1.05
i "NoiseSweep"    212.000  12.00 0.16 200 2800
i "ChordPad"      160.000  64.00 12 8 0.70 740 0.72
i "ArpSeq"        160.000  64.00 12 8 20 1 0.52 640 0.56 0.04 0 0 1
; First 8 bars of Rhodes + GlassPluck
i "Rhodes"        160.000  3.000 72 0.62 0.64  0.14
i "Rhodes"        163.000  2.000 75 0.58 0.64  0.14
i "Rhodes"        165.000  3.000 79 0.64 0.64  0.14
i "GlassPluck"    164.000  3.500 82 0.48 -0.34
i "Rhodes"        168.000  3.000 77 0.62 0.64  0.14
i "Rhodes"        171.000  2.000 74 0.56 0.64  0.14
i "Rhodes"        173.000  3.000 70 0.58 0.64  0.14
i "GlassPluck"    172.000  3.500 82 0.46  0.34
i "Rhodes"        176.000  3.000 75 0.60 0.64  0.14
i "Rhodes"        179.000  2.000 72 0.56 0.64  0.14
i "Rhodes"        181.000  3.000 68 0.58 0.64  0.14
i "GlassPluck"    180.000  3.500 79 0.48 -0.30
i "Rhodes"        184.000  3.000 74 0.62 0.64  0.14
i "Rhodes"        187.000  2.000 70 0.56 0.64  0.14
i "Rhodes"        189.000  3.000 67 0.58 0.64  0.14
i "GlassPluck"    188.000  3.500 79 0.46  0.30
; Second 8 bars lifting upward
i "Rhodes"        192.000  2.500 75 0.64 0.64  0.14
i "Rhodes"        194.500  2.000 79 0.66 0.64  0.14
i "Rhodes"        196.500  3.500 82 0.68 0.64  0.14
i "GlassPluck"    196.000  3.500 86 0.50 -0.36
i "Rhodes"        200.000  2.500 79 0.64 0.64  0.14
i "Rhodes"        202.500  2.000 77 0.60 0.64  0.14
i "Rhodes"        204.500  3.500 74 0.62 0.64  0.14
i "GlassPluck"    204.000  3.500 82 0.48  0.36
i "Rhodes"        208.000  2.500 77 0.66 0.64  0.14
i "Rhodes"        210.500  2.000 75 0.62 0.64  0.14
i "Rhodes"        212.500  3.500 72 0.64 0.64  0.14
i "GlassPluck"    212.000  3.500 79 0.50 -0.32
i "Rhodes"        216.000  3.000 74 0.66 0.64  0.14
i "Rhodes"        219.000  2.000 75 0.64 0.64  0.14
i "Rhodes"        221.000  3.000 79 0.68 0.64  0.14
i "GlassPluck"    220.000  4.000 82 0.52  0.32

; --- abyssal_swell (16 bars, full layered reprise) ---
i "Macro"         224.000  64.00 0.96 1.08
i "NoiseSweep"    224.000   8.00 0.15 2800 200
i "ChordPad"      224.000  32.00 11 8 0.70 820 0.70
i "RhodesComp"    224.000  32.00 11 8 0.54 0.04 0.60
i "BassSeq"       224.000  32.00 11 8 30 31 0.82 170 880 0.30 0.04
i "ArpSeq"        224.000  32.00 11 8 20 1 0.68 720 0.48 0.04 0 0 0
i "ChordPad"      256.000  32.00 10 8 0.70 820 0.70
i "RhodesComp"    256.000  32.00 10 8 0.54 0.04 0.60
i "BassSeq"       256.000  32.00 10 8 30 31 0.82 170 880 0.30 0.04
i "ArpSeq"        256.000  32.00 10 8 20 1 0.68 720 0.48 0.04 0 0 0
i "DrumSeq"       224.000  64.00 1 0 0.04 0
; Reprise lead with luminous climb in second half
i "SynthLead"     224.000  2.750 75 0.66 1240 -0.10
i "SynthLead"     227.000  1.000 74 0.60 1240 -0.10
i "SynthLead"     228.000  2.000 72 0.64 1240 -0.10
i "SynthLead"     230.000  1.750 70 0.58 1240 -0.10
i "SynthLead"     232.000  3.000 67 0.62 1200 -0.10
i "SynthLead"     235.500  0.500 70 0.56 1200 -0.10
i "SynthLead"     236.000  3.500 72 0.66 1240 -0.10
i "GlassPluck"    238.000  3.000 82 0.48  0.34
i "SynthLead"     240.000  2.500 77 0.68 1280 -0.10
i "SynthLead"     242.500  1.500 75 0.64 1260 -0.10
i "SynthLead"     244.000  2.000 72 0.62 1220 -0.10
i "SynthLead"     246.000  1.750 70 0.58 1220 -0.10
i "SynthLead"     248.000  2.500 72 0.64 1220 -0.10
i "SynthLead"     250.500  1.500 70 0.60 1200 -0.10
i "SynthLead"     252.000  3.500 75 0.66 1260 -0.10
i "GlassPluck"    254.000  3.000 79 0.48 -0.34
; Luminous peak over Prog A
i "SynthLead"     256.000  2.500 79 0.70 1320 -0.10
i "SynthLead"     258.500  1.500 82 0.72 1360 -0.10
i "SynthLead"     260.000  3.500 79 0.68 1320 -0.10
i "SynthLead"     264.000  2.000 77 0.66 1280 -0.10
i "SynthLead"     266.000  1.500 75 0.64 1260 -0.10
i "SynthLead"     267.500  0.500 74 0.60 1240 -0.10
i "SynthLead"     268.000  3.500 72 0.64 1240 -0.10
i "GlassPluck"    270.000  3.000 84 0.50  0.34
i "SynthLead"     272.000  2.500 79 0.68 1300 -0.10
i "SynthLead"     274.500  1.500 77 0.64 1260 -0.10
i "SynthLead"     276.000  2.000 75 0.62 1240 -0.10
i "SynthLead"     278.000  1.750 72 0.60 1220 -0.10
i "SynthLead"     280.000  2.500 74 0.62 1220 -0.10
i "SynthLead"     282.500  1.500 72 0.58 1180 -0.10
i "SynthLead"     284.000  3.500 70 0.54 1140 -0.10

; --- submerged_outro (8 bars, beatless drift out) ---
i "Macro"         288.000  32.00 0.80 0.30
i "ChordPad"      288.000  32.00 10 8 0.56 680 0.70
i "ArpSeq"        288.000  32.00 10 8 20 1 0.44 580 0.56 0.04 0 0 1
i "GlassPluck"    288.000  4.000 79 0.48 -0.32
i "GlassPluck"    292.000  4.000 74 0.44  0.30
i "GlassPluck"    296.000  4.000 75 0.44 -0.28
i "GlassPluck"    300.000  4.000 72 0.42  0.26
i "GlassPluck"    304.000  4.000 75 0.42 -0.24
i "GlassPluck"    308.000  4.000 79 0.40  0.22
i "GlassPluck"    312.000  4.000 74 0.38 -0.18
i "GlassPluck"    316.000  4.000 70 0.34  0.14

; --- resolve (4 bars) ---
i "ResolveEnd"    320.000  16.00 13 680 0.62 0 0
e 342.00
</CsScore>
</CsoundSynthesizer>