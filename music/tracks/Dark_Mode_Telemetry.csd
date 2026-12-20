; @meta title: Dark Mode Telemetry
; @meta genre: Coding Synthwave
; @meta style: chillwave
; @meta bpm: 92
; @meta key: Cm
; @meta source: Dark_Mode_Telemetry.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

giBPM           = 92.00
gkDelaySec      = 0.4891
gkDelayFb       = 0.46
gkRevDecay      = 0.87
gkRevDamp       = 4600
gkSidePad       = 0.42
gkSideBass      = 0.30
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.45
gkStyleLp       = 15400

</CsInstruments>
<CsScore>
; Cm9 -> Abmaj7 -> Ebmaj9 -> Bb6
f 10 0 -24 -2 36 48 55 58 62 63  44 51 55 58 60 63  39 51 55 58 62 65  46 53 58 60 62 65
f 11 0 -24 -2 41 53 56 60 63 67  44 51 55 58 60 63  39 51 55 58 62 65  43 55 58 62 65 67
f 12 0 -24 -2 44 51 55 58 60 63  46 53 58 60 62 65  36 48 55 58 62 63  43 55 58 62 65 67
f 13 0 -12 -2 44 51 55 58 60 63  36 48 55 58 62 63
f 20 0 -8 -2 0 1 3 4 2 3 1 4
f 30 0 -30 -2 0 0 2.6 0.90 0.22  4 0 1.8 0.80 0.14  6 12 1.6 0.82 0.36  8 0 2.4 0.88 0.18  12 7 1.8 0.82 0.28  14 12 1.6 0.84 0.40
f 31 0 -30 -2 0 0 2.6 0.90 0.22  4 7 1.8 0.80 0.22  6 0 1.6 0.78 0.12  8 0 2.4 0.88 0.18  12 0 1.8 0.80 0.14  14 7 1.6 0.84 0.36

t 0 92.0

; --- dark_intro (8 bars) ---
i "Macro"           0.000  32.00 0.54 0.90
i "NoiseSweep"     24.000   8.00 0.18 220 3400
i "VelvetPadSeq"    0.000  32.00 10 4 0.46 720
i "JunoArpSeq"      0.000  32.00 10 4 20 2 0.60 2050 0.04 1

; --- steady_pulse (12 bars) ---
i "Macro"          32.000  48.00 0.88 0.98
i "VelvetPadSeq"   32.000  48.00 10 4 0.44 780
i "BrassPadSeq"    32.000  48.00 10 4 0.46 720 1400 0.16
i "JunoArpSeq"     32.000  48.00 10 4 20 1 0.58 2200 0.04 1
i "PulseBassSeq"   32.000  48.00 10 4 30 31 0.92 200 1250 0.28 0.04 0
i "DrumSeq"        32.000  48.00 12 1 0.04 4

; --- nocturnal_lead (16 bars) ---
i "Macro"          80.000  64.00 0.94 1.04
i "VelvetPadSeq"   80.000  64.00 10 4 0.44 840
i "BrassPadSeq"    80.000  64.00 10 4 0.52 780 1650 0.14
i "JunoArpSeq"     80.000  64.00 10 4 20 1 0.60 2350 0.04 1
i "PulseBassSeq"   80.000  64.00 10 4 30 31 0.94 220 1450 0.30 0.04 0
i "DrumSeq"        80.000  64.00 12 2 0.04 4
i "WaveLead"       80.000  2.200 75 0.72 2150 -0.08  0
i "WaveLead"       82.500  1.500 79 0.70 2250 -0.02 75
i "WaveLead"       84.000  3.600 77 0.72 2200  0.04 79
i "WaveLead"       88.000  2.200 75 0.68 2150  0.00 77
i "WaveLead"       90.500  1.500 74 0.66 2100 -0.04 75
i "WaveLead"       92.000  3.600 72 0.70 2050 -0.08 74
i "WaveLead"       96.000  2.200 75 0.72 2200 -0.06  0
i "WaveLead"       98.500  1.500 79 0.72 2300  0.02 75
i "WaveLead"      100.000  2.200 82 0.76 2450  0.08 79
i "WaveLead"      102.500  1.500 79 0.72 2300  0.04 82
i "WaveLead"      104.000  3.600 77 0.70 2250  0.00 79
i "WaveLead"      108.000  3.600 74 0.68 2100 -0.06 77
i "WaveLead"      112.000  2.200 75 0.72 2150 -0.08  0
i "WaveLead"      114.500  1.500 79 0.70 2250 -0.02 75
i "WaveLead"      116.000  3.600 77 0.72 2200  0.04 79
i "WaveLead"      120.000  2.200 75 0.68 2150  0.00 77
i "WaveLead"      122.500  1.500 74 0.66 2100 -0.04 75
i "WaveLead"      124.000  3.600 72 0.70 2050 -0.08 74
i "WaveLead"      128.000  2.200 74 0.70 2150 -0.04  0
i "WaveLead"      130.500  1.500 75 0.72 2250  0.02 74
i "WaveLead"      132.000  2.200 79 0.74 2350  0.06 75
i "WaveLead"      134.500  1.500 77 0.70 2250  0.02 79
i "WaveLead"      136.000  3.600 75 0.68 2150 -0.04 77
i "WaveLead"      140.000  3.600 72 0.66 2050 -0.08 75

; --- starlight_bridge (12 bars): Prog B with FmBell + WarmGuitar ---
i "Macro"         144.000  48.00 0.74 0.94
i "NoiseSweep"    184.000   8.00 0.18 240 3600
i "VelvetPadSeq"  144.000  48.00 11 4 0.48 740
i "JunoArpSeq"    144.000  48.00 11 4 20 2 0.56 1950 0.04 1
i "FmBell"        144.000  2.800 79 0.44 0.24
i "FmBell"        152.000  2.800 77 0.42 -0.24
i "FmBell"        160.000  2.800 75 0.44 0.20
i "FmBell"        168.000  2.800 74 0.42 -0.20
i "WarmGuitar"    176.500  2.600 72 0.60 2300 -0.14
i "WarmGuitar"    180.500  2.600 75 0.62 2400  0.14
i "WarmGuitar"    184.500  2.800 79 0.64 2500 -0.10
i "WarmGuitar"    188.500  3.200 77 0.62 2400  0.10

; --- midnight_drive (16 bars): Prog C full synthwave ---
i "Macro"         192.000  64.00 0.94 1.04
i "VelvetPadSeq"  192.000  64.00 12 4 0.46 860
i "BrassPadSeq"   192.000  64.00 12 4 0.54 800 1700 0.12
i "JunoArpSeq"    192.000  64.00 12 4 20 1 0.62 2400 0.04 1
i "PulseBassSeq"  192.000  64.00 12 4 30 31 0.94 220 1450 0.30 0.04 0
i "DrumSeq"       192.000  64.00 12 2 0.04 4
i "WaveLead"      192.000  2.200 79 0.72 2250 -0.06  0
i "WaveLead"      194.500  1.500 82 0.74 2400  0.02 79
i "WaveLead"      196.000  3.600 84 0.76 2500  0.08 82
i "WaveLead"      200.000  2.200 82 0.70 2350  0.04 84
i "WaveLead"      202.500  1.500 79 0.68 2250  0.00 82
i "WaveLead"      204.000  3.600 77 0.70 2200 -0.06 79
i "WaveLead"      208.000  2.200 75 0.72 2200 -0.06  0
i "WaveLead"      210.500  1.500 77 0.72 2300  0.00 75
i "WaveLead"      212.000  3.600 79 0.74 2400  0.06 77
i "WaveLead"      216.000  2.200 77 0.70 2250  0.02 79
i "WaveLead"      218.500  1.500 75 0.68 2150 -0.04 77
i "WaveLead"      220.000  3.600 74 0.68 2100 -0.08 75
i "WaveLead"      224.000  2.200 79 0.72 2250 -0.06  0
i "WaveLead"      226.500  1.500 82 0.74 2400  0.02 79
i "WaveLead"      228.000  3.600 84 0.76 2500  0.08 82
i "WaveLead"      232.000  2.200 82 0.70 2350  0.04 84
i "WaveLead"      234.500  1.500 79 0.68 2250  0.00 82
i "WaveLead"      236.000  3.600 75 0.70 2150 -0.06 79
i "WaveLead"      240.000  2.600 77 0.70 2250  0.00  0
i "WaveLead"      243.000  2.600 75 0.68 2150 -0.04 77
i "WaveLead"      246.000  2.600 74 0.66 2100 -0.08 75
i "WaveLead"      249.000  5.000 72 0.66 2000 -0.06 74

; --- settle & resolve (12 bars) ---
i "Macro"         256.000  32.00 0.86 0.56
i "VelvetPadSeq"  256.000  32.00 10 4 0.42 680
i "JunoArpSeq"    256.000  32.00 10 4 20 2 0.50 1850 0.04 0
i "PulseBassSeq"  256.000  32.00 10 4 30 31 0.72 180 850 0.24 0.04 0
i "WarmResolveEnd" 288.000 16.00 13 660 0
e 308.00
</CsScore>
</CsoundSynthesizer>
