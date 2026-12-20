; @meta title: Midnight Compiler Loop
; @meta genre: Coding Synthwave
; @meta style: synthwave
; @meta bpm: 96
; @meta key: Am
; @meta source: Midnight_Compiler_Loop.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 96.00
gkDelaySec      = 0.46875
gkDelayFb       = 0.46
gkRevDecay      = 0.86
gkRevDamp       = 4900
gkSidePad       = 0.44
gkSideBass      = 0.32
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.35
gkStyleLp       = 15800

</CsInstruments>
<CsScore>
; Am9 -> Fmaj7 -> Cmaj9 -> G6
f 10 0 -24 -2 45 52 57 60 64 67  41 53 57 60 64 69  36 48 55 59 62 64  43 55 59 62 64 67
f 11 0 -24 -2 41 53 57 60 64 69  43 55 59 62 64 67  45 52 57 60 64 67  40 52 55 59 62 64
f 12 0 -24 -2 38 50 57 60 64 65  41 53 57 60 64 69  45 52 57 60 64 67  43 55 59 62 64 67
f 13 0 -12 -2 41 53 57 60 64 69  45 52 57 60 64 67
f 20 0 -8 -2 0 2 3 4 2 1 3 4
; Rolling 8th coding synthwave bass
f 30 0 -40 -2 0 0 1.4 0.90 0.22  2 0 1.2 0.76 0.10  4 0 1.4 0.86 0.16  6 12 1.3 0.82 0.40  8 0 1.4 0.88 0.20  10 0 1.2 0.76 0.10  12 7 1.4 0.82 0.30  14 12 1.3 0.84 0.44
f 31 0 -40 -2 0 0 1.4 0.90 0.22  2 0 1.2 0.76 0.10  4 12 1.3 0.84 0.36  6 0 1.3 0.78 0.12  8 0 1.4 0.88 0.20  10 7 1.3 0.80 0.28  12 0 1.3 0.82 0.16  14 7 1.3 0.84 0.38

t 0 96.0

; --- boot_sequence (8 bars): VelvetPad + JunoPluck arp ---
i "Macro"           0.000  32.00 0.56 0.92
i "NoiseSweep"     24.000   8.00 0.18 240 3600
i "VelvetPadSeq"    0.000  32.00 10 4 0.44 740
i "JunoArpSeq"      0.000  32.00 10 4 20 2 0.62 2150 0.03 1

; --- compile_groove (12 bars): rolling PulseBass + synthwave drums ---
i "Macro"          32.000  48.00 0.90 1.00
i "VelvetPadSeq"   32.000  48.00 10 4 0.44 820
i "BrassPadSeq"    32.000  48.00 10 4 0.48 760 1500 0.14
i "JunoArpSeq"     32.000  48.00 10 4 20 1 0.60 2250 0.03 1
i "PulseBassSeq"   32.000  48.00 10 4 30 31 0.92 220 1350 0.28 0.03 0
i "DrumSeq"        32.000  48.00 13 1 0.03 4

; --- focus_lead (16 bars): soaring warm WaveLead over driving loop ---
i "Macro"          80.000  64.00 0.96 1.06
i "VelvetPadSeq"   80.000  64.00 10 4 0.44 880
i "BrassPadSeq"    80.000  64.00 10 4 0.54 820 1750 0.12
i "JunoArpSeq"     80.000  64.00 10 4 20 1 0.62 2400 0.03 1
i "PulseBassSeq"   80.000  64.00 10 4 30 31 0.96 240 1550 0.30 0.03 0
i "DrumSeq"        80.000  64.00 13 2 0.03 4
i "WaveLead"       80.000  2.000 76 0.72 2200 -0.08  0
i "WaveLead"       82.000  1.500 79 0.70 2300 -0.04 76
i "WaveLead"       84.000  3.500 81 0.74 2400  0.04 79
i "WaveLead"       88.000  2.000 79 0.68 2250  0.02 81
i "WaveLead"       90.000  1.500 76 0.66 2150 -0.04 79
i "WaveLead"       92.000  3.500 74 0.70 2100 -0.08 76
i "WaveLead"       96.000  2.000 76 0.72 2250 -0.06  0
i "WaveLead"       98.000  1.500 79 0.72 2350  0.00 76
i "WaveLead"      100.000  2.000 83 0.76 2500  0.08 79
i "WaveLead"      102.000  1.500 81 0.72 2400  0.04 83
i "WaveLead"      104.000  3.500 79 0.70 2300  0.00 81
i "WaveLead"      108.000  3.500 76 0.68 2200 -0.06 79
i "WaveLead"      112.000  2.000 76 0.72 2200 -0.08  0
i "WaveLead"      114.000  1.500 79 0.70 2300 -0.04 76
i "WaveLead"      116.000  3.500 81 0.74 2400  0.04 79
i "WaveLead"      120.000  2.000 79 0.68 2250  0.02 81
i "WaveLead"      122.000  1.500 76 0.66 2150 -0.04 79
i "WaveLead"      124.000  3.500 72 0.70 2100 -0.08 76
i "WaveLead"      128.000  2.000 74 0.70 2200 -0.06  0
i "WaveLead"      130.000  1.500 76 0.72 2300  0.00 74
i "WaveLead"      132.000  2.000 79 0.74 2400  0.06 76
i "WaveLead"      134.000  1.500 76 0.70 2300  0.02 79
i "WaveLead"      136.000  3.500 74 0.68 2200 -0.04 76
i "WaveLead"      140.000  3.500 72 0.66 2100 -0.08 74

; --- terminal_break (12 bars): Prog B atmospheric breakdown ---
i "Macro"         144.000  48.00 0.72 0.96
i "NoiseSweep"    184.000   8.00 0.18 260 3800
i "VelvetPadSeq"  144.000  48.00 11 4 0.48 760
i "JunoArpSeq"    144.000  48.00 11 4 20 2 0.58 2050 0.03 1
i "FmBell"        144.000  2.800 81 0.44 0.24
i "FmBell"        152.000  2.800 79 0.42 -0.24
i "FmBell"        160.000  2.800 76 0.44 0.20
i "FmBell"        168.000  2.800 74 0.42 -0.20
i "FmBell"        176.000  2.800 81 0.44 0.24
i "FmBell"        184.000  2.800 83 0.46 -0.24

; --- deep_run (16 bars): Prog C climax ---
i "Macro"         192.000  64.00 0.96 1.06
i "VelvetPadSeq"  192.000  64.00 12 4 0.46 880
i "BrassPadSeq"   192.000  64.00 12 4 0.56 840 1800 0.10
i "JunoArpSeq"    192.000  64.00 12 4 20 1 0.64 2450 0.03 1
i "PulseBassSeq"  192.000  64.00 12 4 30 31 0.96 240 1550 0.30 0.03 0
i "DrumSeq"       192.000  64.00 13 2 0.03 4
i "WaveLead"      192.000  2.000 77 0.72 2250 -0.06  0
i "WaveLead"      194.000  1.500 81 0.74 2350  0.00 77
i "WaveLead"      196.000  3.500 84 0.76 2500  0.08 81
i "WaveLead"      200.000  2.000 81 0.70 2350  0.04 84
i "WaveLead"      202.000  1.500 79 0.68 2250  0.00 81
i "WaveLead"      204.000  3.500 76 0.70 2200 -0.06 79
i "WaveLead"      208.000  2.000 77 0.72 2250 -0.06  0
i "WaveLead"      210.000  1.500 79 0.72 2350  0.00 77
i "WaveLead"      212.000  3.500 81 0.74 2450  0.06 79
i "WaveLead"      216.000  2.000 79 0.70 2300  0.02 81
i "WaveLead"      218.000  1.500 76 0.68 2200 -0.04 79
i "WaveLead"      220.000  3.500 74 0.68 2150 -0.08 76
i "WaveLead"      224.000  2.000 77 0.72 2250 -0.06  0
i "WaveLead"      226.000  1.500 81 0.74 2350  0.00 77
i "WaveLead"      228.000  3.500 84 0.76 2500  0.08 81
i "WaveLead"      232.000  2.000 81 0.70 2350  0.04 84
i "WaveLead"      234.000  1.500 79 0.68 2250  0.00 81
i "WaveLead"      236.000  3.500 76 0.70 2200 -0.06 79
i "WaveLead"      240.000  2.500 79 0.70 2300  0.00  0
i "WaveLead"      243.000  2.500 76 0.68 2200 -0.04 79
i "WaveLead"      246.000  2.500 74 0.66 2150 -0.08 76
i "WaveLead"      249.000  5.000 72 0.66 2050 -0.06 74

; --- cool_down & resolve (12 bars) ---
i "Macro"         256.000  32.00 0.88 0.56
i "VelvetPadSeq"  256.000  32.00 10 4 0.42 700
i "JunoArpSeq"    256.000  32.00 10 4 20 2 0.52 1900 0.03 0
i "PulseBassSeq"  256.000  32.00 10 4 30 31 0.74 190 900 0.24 0.03 0
i "WarmResolveEnd" 288.000 16.00 13 680 0
e 308.00
</CsScore>
</CsoundSynthesizer>
