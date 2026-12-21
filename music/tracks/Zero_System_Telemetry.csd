; @meta title: Zero System Telemetry
; @meta genre: Gundam Lo-Fi Homage
; @meta style: chill_beats
; @meta bpm: 92
; @meta key: Bm
; @meta source: Zero_System_Telemetry.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; Track mix & global parameters (brave 90s mecha lo-fi homage, clean warmth, zero static hiss)
giBPM           = 92.00
gkDelaySec      = 0.4891
gkDelayFb       = 0.40
gkRevDecay      = 0.85
gkRevDamp       = 4200
gkSidePad       = 0.28
gkSideBass      = 0.20
gkTapeWow       = 0.00
gkTapeDust      = 0.00000
gkTapeFadeStart = 9999.0
gkWarmthTilt    = -0.60
gkStyleLp       = 14800

; ----------------------------------------------------------------------------
; ZeroBeep - crisp Gundam cockpit telemetry / ZERO System radar lock-on chirp
;   p4 = midi, p5 = vel, p6 = pan, p7 = toneMode (0=pure telemetry, 1=dual lock-on)
; ----------------------------------------------------------------------------
instr ZeroBeep
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iMode = int(p7)

    aSin  oscili 0.72, iFreq, giSine
    aPls  vco2 0.16, iFreq, 2, 0.35
    aHarm oscili (iMode > 0 ? 0.28 : 0.10), iFreq * (iMode > 0 ? 1.5 : 2.0), giSine
    aMix  = aSin + aPls + aHarm
    aMix  butterbp aMix, limit(iFreq * 1.15, 400, 9000), limit(iFreq * 0.9, 300, 4500)

    kEnv  linseg 0, 0.002, 1.0, max(0.015, p3 - 0.012), 0.92, 0.010, 0
    aSig  = aMix * kEnv * iVel * 0.28

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.82
    gaDryR += aR * 0.82
    gaDelL += aL * 0.55
    gaDelR += aR * 0.55
    gaRevL += aL * 0.36
    gaRevR += aR * 0.36
endin

</CsInstruments>
<CsScore>
; Chords: [bass, n0, n1, n2, n3, n4] in B minor / D major (heroic anime lift)
f 10 0 -24 -2 35 47 54 57 61 62  43 55 59 62 66 69  38 50 57 61 62 66  45 52 57 59 64 69  ; Prog A: Bm9 -> Gmaj9 -> Dmaj9 -> A9sus4
f 11 0 -24 -2 40 52 55 59 62 66  42 54 57 61 64 69  43 55 59 62 66 69  45 52 57 61 64 69  ; Prog B: Em9 -> F#m9 -> Gmaj9 -> A9
f 12 0 -24 -2 43 55 59 62 66 69  45 52 57 61 64 69  35 47 54 57 61 62  38 50 57 61 62 66  ; Prog C: Gmaj9 -> A9 -> Bm9 -> Dmaj9
f 13 0 -12 -2 43 55 59 62 66 69  35 47 54 57 61 62                                         ; Resolve: Gmaj9 -> Bm9
f 20 0 -8 -2 0 2 4 3 1 4 2 3                                                               ; Arpeggio cell
f 30 0 -20 -2 0 0 3.0 0.90 0.4  4 0 2.0 0.72 0.0  6 0 2.0 0.82 0.2  10 0 3.0 0.86 0.3      ; Brave driving bass 1
f 31 0 -20 -2 0 0 3.0 0.90 0.4  4 0 2.0 0.72 0.0  8 7 2.0 0.80 0.2  12 12 3.0 0.84 0.3     ; Brave driving bass 2

t 0 92.0

; --- zero_system_intro (8 bars / 32 beats): Iconic cockpit radar beeping + horizon brass ---
i "Macro"           0.000  32.00 0.62 0.95
i "VelvetPadSeq"    0.000  32.00 10 8 0.32 580
i "FeltChordSeq"   16.000  16.00 10 8 0.56 0.14 1750

; Bar 1-2: Crisp ZERO System radar ping pattern (B5=83, F#6=90, E6=88, D6=86)
i "ZeroBeep"        0.000   0.09  83 0.68 -0.25 0
i "ZeroBeep"        0.500   0.09  83 0.58  0.25 0
i "ZeroBeep"        1.000   0.09  90 0.74 -0.15 0
i "ZeroBeep"        1.500   0.09  83 0.55  0.15 0
i "ZeroBeep"        2.000   0.09  83 0.68 -0.25 0
i "ZeroBeep"        2.500   0.09  88 0.72  0.25 0
i "ZeroBeep"        3.000   0.09  90 0.76 -0.10 1
i "ZeroBeep"        3.500   0.09  83 0.58  0.10 0

i "ZeroBeep"        4.000   0.09  83 0.70 -0.25 0
i "ZeroBeep"        4.500   0.09  83 0.60  0.25 0
i "ZeroBeep"        5.000   0.09  90 0.76 -0.15 0
i "ZeroBeep"        5.500   0.09  88 0.66  0.15 0
i "ZeroBeep"        6.000   0.09  86 0.72 -0.20 0
i "ZeroBeep"        6.500   0.09  88 0.74  0.20 0
i "ZeroBeep"        7.000   0.18  90 0.82  0.00 1

; Bar 3-4: Faster double-time telemetry lock-on sequence
i "ZeroBeep"        8.000   0.08  83 0.72 -0.30 0
i "ZeroBeep"        8.250   0.08  83 0.54  0.30 0
i "ZeroBeep"        8.500   0.08  90 0.78 -0.20 0
i "ZeroBeep"        9.000   0.08  83 0.68  0.20 0
i "ZeroBeep"        9.500   0.08  88 0.74 -0.15 0
i "ZeroBeep"       10.000   0.08  83 0.72  0.15 0
i "ZeroBeep"       10.250   0.08  86 0.64 -0.25 0
i "ZeroBeep"       10.500   0.08  90 0.80  0.25 1
i "ZeroBeep"       11.000   0.08  88 0.70 -0.10 0
i "ZeroBeep"       11.500   0.08  86 0.66  0.10 0

i "ZeroBeep"       12.000   0.08  83 0.74 -0.25 0
i "ZeroBeep"       12.500   0.08  86 0.70  0.25 0
i "ZeroBeep"       13.000   0.08  88 0.76 -0.15 0
i "ZeroBeep"       13.500   0.08  90 0.82  0.15 1
i "ZeroBeep"       14.000   0.08  95 0.84 -0.10 1
i "ZeroBeep"       14.250   0.08  95 0.72  0.10 1
i "ZeroBeep"       14.500   0.22  95 0.88  0.00 1

; Bar 5-8: Telemetry chimes over warm chords + heroic brass entry
i "BrassPadSeq"    16.000  16.00 10 8 0.44 760 1550 0.18
i "ZeroBeep"       16.000   0.09  83 0.64 -0.35 0
i "ZeroBeep"       17.000   0.09  90 0.68  0.35 0
i "ZeroBeep"       18.000   0.09  88 0.66 -0.25 0
i "ZeroBeep"       19.000   0.14  90 0.72  0.25 1
i "ZeroBeep"       24.000   0.09  83 0.66 -0.35 0
i "ZeroBeep"       25.000   0.09  90 0.70  0.35 0
i "ZeroBeep"       26.000   0.09  88 0.68 -0.25 0
i "ZeroBeep"       27.000   0.08  90 0.74  0.15 1
i "ZeroBeep"       27.500   0.08  95 0.80 -0.15 1
i "ZeroBeep"       28.000   0.24  95 0.84  0.00 1
i "SubImpact"      31.500   2.00  35 0.68

; --- brave_lofi_verse (16 bars / 64 beats): Heroic groove drops in ---
i "Macro"          32.000  64.00 0.88 1.00
i "VelvetPadSeq"   32.000  64.00 10 8 0.34 700
i "FeltChordSeq"   32.000  64.00 10 8 0.62 0.14 1850
i "BrassPadSeq"    32.000  64.00 10 8 0.46 820 1750 0.14
i "PulseBassSeq"   32.000  64.00 10 8 30 31 0.84 220 1250 0.24 0.14 1
i "DrumSeq"        32.000  64.00 5 2 0.14 2
i "DreamArpSeq"    64.000  32.00 10 8 20 2 0.44 2600 0.14 1 1 0

; Subtle telemetry accents on bar downbeats
i "ZeroBeep"       48.000   0.08  90 0.46 -0.45 0
i "ZeroBeep"       48.500   0.08  95 0.50  0.45 1
i "ZeroBeep"       80.000   0.08  90 0.46 -0.45 0
i "ZeroBeep"       80.500   0.08  95 0.50  0.45 1

; --- heroic_chorus_1 (16 bars / 64 beats): Soaring WaveLead melody + full brass ---
i "Macro"          96.000  64.00 0.96 1.08
i "VelvetPadSeq"   96.000  64.00 10 8 0.36 780
i "FeltChordSeq"   96.000  64.00 10 8 0.56 0.14 1920
i "BrassPadSeq"    96.000  64.00 10 8 0.58 920 2100 0.11
i "PulseBassSeq"   96.000  64.00 10 8 30 31 0.90 250 1420 0.26 0.14 1
i "DreamArpSeq"    96.000  64.00 10 8 20 2 0.46 2800 0.14 1 0 0
i "DrumSeq"        96.000  64.00 5 2 0.14 2

; Soaring brave melody (B4=71, D5=74, E5=76, F#5=78, A5=81, B5=83)
i "WaveLead"       96.000   2.50  78 0.78 2800  0.10 74
i "WaveLead"       98.500   1.50  81 0.76 2900  0.14 78
i "WaveLead"      100.000   3.00  83 0.84 3100  0.18 81
i "WaveLead"      103.000   1.00  81 0.70 2800  0.12 83
i "WaveLead"      104.000   2.50  78 0.78 2850  0.08 81
i "WaveLead"      106.500   1.50  76 0.72 2650  0.04 78
i "WaveLead"      108.000   3.50  74 0.80 2750  0.00 76

i "WaveLead"      112.000   2.00  74 0.76 2700  0.08 71
i "WaveLead"      114.000   2.00  76 0.78 2850  0.12 74
i "WaveLead"      116.000   2.50  78 0.84 3050  0.16 76
i "WaveLead"      118.500   1.50  81 0.80 3000  0.18 78
i "WaveLead"      120.000   2.50  76 0.76 2750  0.10 81
i "WaveLead"      122.500   1.50  74 0.72 2600  0.06 76
i "WaveLead"      124.000   3.50  73 0.78 2700  0.00 74

; Second half climbs higher with brave octave push
i "WaveLead"      128.000   2.50  78 0.80 2900  0.10 73
i "WaveLead"      130.500   1.50  81 0.80 3000  0.14 78
i "WaveLead"      132.000   2.50  83 0.86 3200  0.18 81
i "WaveLead"      134.500   1.50  86 0.88 3350  0.20 83
i "WaveLead"      136.000   2.50  85 0.84 3200  0.14 86
i "WaveLead"      138.500   1.50  83 0.80 3050  0.10 85
i "WaveLead"      140.000   3.50  81 0.84 3100  0.04 83

i "WaveLead"      144.000   2.00  78 0.78 2850  0.08 81
i "WaveLead"      146.000   2.00  81 0.82 3000  0.12 78
i "WaveLead"      148.000   2.50  83 0.88 3250  0.16 81
i "WaveLead"      150.500   1.50  81 0.80 3000  0.12 83
i "WaveLead"      152.000   2.50  78 0.80 2900  0.08 81
i "WaveLead"      154.500   1.50  76 0.74 2750  0.04 78
i "WaveLead"      156.000   3.50  78 0.82 2900  0.00 76

; --- zero_bridge (12 bars / 48 beats): Prog B, drums pull back, cockpit telemetry returns ---
i "Macro"         160.000  48.00 0.74 0.94
i "VelvetPadSeq"  160.000  48.00 11 8 0.38 660
i "FeltChordSeq"  160.000  48.00 11 8 0.66 0.14 1760
i "DreamArpSeq"   160.000  48.00 11 8 20 2 0.48 2500 0.14 1 1 0
i "WarmBassSeq"   176.000  32.00 11 8 30 31 0.78 0.14

; Mid-track ZERO System telemetry ping motif
i "ZeroBeep"      160.000   0.09  83 0.62 -0.30 0
i "ZeroBeep"      160.500   0.09  83 0.52  0.30 0
i "ZeroBeep"      161.000   0.09  90 0.68 -0.20 0
i "ZeroBeep"      162.000   0.09  88 0.64  0.20 0
i "ZeroBeep"      163.000   0.16  90 0.70  0.00 1

i "ZeroBeep"      176.000   0.08  83 0.64 -0.30 0
i "ZeroBeep"      176.500   0.08  88 0.68  0.30 0
i "ZeroBeep"      177.000   0.08  90 0.72 -0.20 0
i "ZeroBeep"      177.500   0.08  95 0.76  0.20 1
i "ZeroBeep"      178.000   0.20  95 0.78  0.00 1

; Re-entry lock-on countdown into final chorus
i "BrassPadSeq"   192.000  16.00 11 8 0.54 880 1950 0.14
i "ZeroBeep"      204.000   0.08  83 0.70 -0.25 0
i "ZeroBeep"      205.000   0.08  86 0.72  0.25 0
i "ZeroBeep"      206.000   0.08  90 0.78 -0.15 1
i "ZeroBeep"      206.500   0.08  95 0.82  0.15 1
i "ZeroBeep"      207.000   0.20  95 0.86  0.00 1
i "SubImpact"     207.500   2.00  35 0.72

; --- final_heroic_chorus (16 bars / 64 beats): Prog C lift + full triumphant lead ---
i "Macro"         208.000  64.00 0.98 1.10
i "VelvetPadSeq"  208.000  64.00 12 8 0.38 820
i "FeltChordSeq"  208.000  64.00 12 8 0.56 0.14 1950
i "BrassPadSeq"   208.000  64.00 12 8 0.62 960 2250 0.10
i "PulseBassSeq"  208.000  64.00 12 8 30 31 0.92 260 1480 0.26 0.14 1
i "DreamArpSeq"   208.000  64.00 12 8 20 2 0.48 2950 0.14 1 0 0
i "DrumSeq"       208.000  64.00 5 2 0.14 2

i "WaveLead"      208.000   2.50  83 0.84 3150  0.12 78
i "WaveLead"      210.500   1.50  86 0.86 3300  0.16 83
i "WaveLead"      212.000   3.00  85 0.84 3200  0.14 86
i "WaveLead"      215.000   1.00  81 0.76 2950  0.10 85
i "WaveLead"      216.000   2.50  83 0.86 3200  0.12 81
i "WaveLead"      218.500   1.50  78 0.78 2900  0.06 83
i "WaveLead"      220.000   3.50  74 0.82 2850  0.00 78

i "WaveLead"      224.000   2.00  78 0.80 2950  0.10 74
i "WaveLead"      226.000   2.00  81 0.84 3100  0.14 78
i "WaveLead"      228.000   2.50  83 0.88 3300  0.18 81
i "WaveLead"      230.500   1.50  86 0.90 3400  0.20 83
i "WaveLead"      232.000   2.50  85 0.84 3200  0.14 86
i "WaveLead"      234.500   1.50  83 0.82 3100  0.10 85
i "WaveLead"      236.000   3.50  81 0.84 3050  0.04 83

i "WaveLead"      240.000   2.50  83 0.86 3200  0.12 81
i "WaveLead"      242.500   1.50  81 0.80 3000  0.10 83
i "WaveLead"      244.000   2.50  78 0.82 2950  0.08 81
i "WaveLead"      246.500   1.50  76 0.76 2800  0.04 78
i "WaveLead"      248.000   2.50  78 0.84 3050  0.10 76
i "WaveLead"      250.500   1.50  81 0.82 3050  0.14 78
i "WaveLead"      252.000   4.00  83 0.88 3250  0.00 81

i "WaveLead"      256.000   2.00  81 0.80 2950  0.10 83
i "WaveLead"      258.000   2.00  78 0.78 2850  0.06 81
i "WaveLead"      260.000   2.50  76 0.76 2750  0.04 78
i "WaveLead"      262.500   1.50  74 0.74 2650  0.02 76
i "WaveLead"      264.000   6.00  71 0.80 2600  0.00 74

; --- telemetry_outro (8 bars / 32 beats): Clean wind-down with final radar pings ---
i "Macro"         272.000  32.00 0.72 0.38
i "VelvetPadSeq"  272.000  28.00 13 14 0.30 560
i "FeltChordSeq"  272.000  24.00 13 12 0.52 0.14 1520
i "ZeroBeep"      272.000   0.09  83 0.52 -0.25 0
i "ZeroBeep"      273.000   0.09  90 0.56  0.25 0
i "ZeroBeep"      274.000   0.14  88 0.50  0.00 0
i "ZeroBeep"      288.000   0.09  83 0.42 -0.20 0
i "ZeroBeep"      289.000   0.18  90 0.46  0.20 1
i "ResolveEnd"    296.000  12.00 13 620 0.25 1 2

i "MasterFX"        0.000 314.00
e
</CsScore>
</CsoundSynthesizer>
