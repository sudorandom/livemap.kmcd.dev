; @meta title: Abyssal Drift
; @meta genre: Deep Space / Underwater Ambient
; @meta style: ambient
; @meta bpm: 74
; @meta key: F#m
; @meta source: Abyssal_Drift.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_ambient.inc"

; ----------------------------------------------------------------------------
; Track-level mix & spatial profile (238 beats @ 74 BPM = 193.0s / 3:13)
; ----------------------------------------------------------------------------
giBPM           = 74
gkDelaySec      = 0.608         ; dotted-eighth @ 74 BPM (R tap = 0.405s / 8th)
gkDelayFb       = 0.56
gkRevDecay      = 0.955
gkRevDamp       = 5800
gkShimmerFb     = 0.38
gkShimmerRatio  = 2.0
gkStyleLp       = 15200

; ----------------------------------------------------------------------------
; Harmonic tables (6-col format for ChordVoiceSeq: [bassMidi, n0..n4])
; Key: F# minor (F# G# A B C# D E)
; ----------------------------------------------------------------------------

; Abyssal main progression: F#m9 -> Dmaj7#11 -> Bm9 -> C#m7(add11)
giChordsAbyss ftgen 10, 0, -24, -2, \
    30, 54, 61, 64, 68, 69, \
    38, 50, 57, 61, 66, 68, \
    35, 54, 59, 61, 62, 69, \
    37, 52, 56, 61, 66, 71

; Warm harmonic swell: Dmaj9 -> Amaj7(add9) -> Eadd9(sus4) -> F#m11
giChordsSwell ftgen 11, 0, -24, -2, \
    38, 54, 57, 61, 64, 69, \
    33, 52, 57, 61, 68, 71, \
    40, 52, 59, 64, 66, 68, \
    30, 54, 59, 61, 64, 69

; Luminous resolution cadence: Dmaj9 -> F#m9 (open fifths + 9th)
giChordsResolve ftgen 12, 0, -12, -2, \
    38, 50, 57, 61, 64, 66, \
    30, 54, 61, 66, 68, 73

</CsInstruments>
<CsScore>
t 0 74

; ============================================================================
; SECTION I: ABYSSAL EMERGENCE (Beats 0-48 | 0:00-0:39)
; Deep breathing sub foundation, slow WaveSeqPad bloom, isolated sonar pings
; ============================================================================
i "Macro" 0 48 0.44 0.72

; Breathing SubDrone foundation
i "SubDrone"  0 16 30 0.76      ; F#1
i "SubDrone" 16 16 38 0.80      ; D2
i "SubDrone" 32 16 30 0.84      ; F#1

; Gradual WaveSeqPad voicings emerging from the deep
;   WaveSeqPad: p4=midi, p5=vel, p6=pan, p7=baseCut
i "WaveSeqPad"  6 14 54 0.50 -0.45  780
i "WaveSeqPad"  8 12 61 0.46  0.42  840
i "WaveSeqPad" 10 10 68 0.40 -0.15  900

i "WaveSeqPad" 18 14 50 0.54 -0.52  860
i "WaveSeqPad" 20 12 57 0.50  0.38  920
i "WaveSeqPad" 21 11 66 0.46 -0.20  980
i "WaveSeqPad" 23  9 68 0.40  0.55 1040

i "WaveSeqPad" 32 16 54 0.58 -0.58  980
i "WaveSeqPad" 33 15 61 0.54  0.52 1060
i "WaveSeqPad" 34 14 64 0.50 -0.22 1100
i "WaveSeqPad" 36 12 69 0.46  0.28 1150

; Isolated underwater sonar pings awakening the shimmer hall
;   ModeChime:   p4=midi, p5=vel, p6=pan, p7=decayQ
;   FMGlassBell: p4=midi, p5=vel, p6=pan, p7=modRatio
i "ModeChime"    4.0 3.0 73 0.42 -0.55 120
i "FMGlassBell" 13.5 3.2 78 0.36  0.62 2.0
i "ModeChime"   24.0 3.0 69 0.44 -0.40 130
i "FMGlassBell" 31.0 3.4 76 0.38  0.48 3.5
i "ModeChime"   41.5 3.0 80 0.38 -0.64 115
i "FMGlassBell" 45.0 3.6 73 0.42  0.35 2.0

; ============================================================================
; SECTION II: SHIMMERING BELL CONSTELLATION (Beats 48-112 | 0:39-1:31)
; Full WaveSeqPad progression + sparse polyrhythmic Euclidean bell clouds
; ============================================================================
i "Macro" 48 64 0.72 0.96

; ChordVoiceSeq: p4="Instr", p5=tab, p6=beatsPerChord, p7=vel, p8=toneHz
i "ChordVoiceSeq" 48 64 "WaveSeqPad" 10 16 0.68 1300

; SubDrone anchors
i "SubDrone" 48 16 30 0.88      ; F#1
i "SubDrone" 64 16 38 0.90      ; D2
i "SubDrone" 80 16 35 0.88      ; B1
i "SubDrone" 96 16 37 0.90      ; C#2

; Sparse Euclidean constellations (stride16=4 => quarter-note grid, floating)
;   EuclidSeq: p4="Instr", p5=hits, p6=steps, p7=rot, p8=stride16, p9=vel, p10=swing, p11=midi, p12=pan
i "EuclidSeq" 52 56 "FMGlassBell" 3 11 0 4 0.40 0.00 73 -0.56   ; C#5
i "EuclidSeq" 64 48 "ModeChime"   2  9 2 4 0.44 0.00 69  0.58   ; A4
i "EuclidSeq" 80 32 "FMGlassBell" 3 13 5 4 0.34 0.00 78  0.30   ; F#5

; Melodic bell phrases drifting over the chords
; Over F#m9 (48-64)
i "FMGlassBell"  50.0 3.2 80 0.42  0.42 2.0   ; G#5
i "FMGlassBell"  55.5 3.6 78 0.44 -0.28 3.5   ; F#5
i "ModeChime"    61.0 2.8 76 0.42  0.65 125   ; E5
; Over Dmaj7#11 (64-80)
i "FMGlassBell"  66.5 3.8 73 0.44 -0.35 2.0   ; C#5
i "ModeChime"    72.0 3.0 80 0.38  0.50 135   ; G#5
i "FMGlassBell"  77.5 3.4 78 0.42 -0.60 3.5   ; F#5
; Over Bm9 (80-96)
i "FMGlassBell"  83.0 3.8 74 0.42  0.38 2.0   ; D5
i "ModeChime"    88.5 3.0 73 0.42 -0.48 115   ; C#5
i "FMGlassBell"  93.0 3.4 71 0.40  0.62 3.0   ; B4
; Over C#m7(add11) (96-112)
i "ModeChime"    99.0 3.2 76 0.44 -0.32 130   ; E5
i "FMGlassBell" 104.5 3.6 78 0.42  0.44 2.0   ; F#5
i "FMGlassBell" 109.0 3.8 80 0.44 -0.20 2.0   ; G#5

; ============================================================================
; SECTION III: WARM HARMONIC SWELL (Beats 112-176 | 1:31-2:23)
; Luminous major-tinged lift (Dmaj9 -> Amaj7 -> Eadd9 -> F#m11)
; ============================================================================
i "Macro" 112 40 0.96 1.15
i "Macro" 152 24 1.15 0.94

; Main WaveSeqPad harmonic bed
i "ChordVoiceSeq" 112 64 "WaveSeqPad" 11 16 0.74 1780

; High ethereal WaveSeqPad harmonic pedal tones swimming into Solina + Shimmer
i "WaveSeqPad" 114 28 73 0.34 -0.65 1900       ; C#5
i "WaveSeqPad" 128 30 76 0.32  0.65 2100       ; E5
i "WaveSeqPad" 146 28 78 0.34 -0.40 2000       ; F#5

; Deep SubDrone warmth
i "SubDrone" 112 16 38 0.96     ; D2
i "SubDrone" 128 16 33 0.96     ; A1
i "SubDrone" 144 16 40 0.94     ; E2
i "SubDrone" 160 16 30 0.96     ; F#1

; Expanded Euclidean constellation (still sparse and weightless)
i "EuclidSeq" 116 56 "FMGlassBell" 4 15 1 4 0.38 0.00 76 -0.62  ; E5
i "EuclidSeq" 120 52 "ModeChime"   3 11 3 4 0.44 0.00 73  0.46  ; C#5
i "EuclidSeq" 128 40 "FMGlassBell" 2  7 0 4 0.30 0.00 81  0.70  ; A5

; Singing melodic bell arc over the swell
; Over Dmaj9 (112-128)
i "FMGlassBell" 114.0 4.0 81 0.42 -0.25 2.0    ; A5
i "FMGlassBell" 119.5 3.6 80 0.38  0.35 2.0    ; G#5
i "ModeChime"   124.0 3.2 78 0.44 -0.45 140    ; F#5
; Over Amaj7(add9) (128-144)
i "FMGlassBell" 130.5 4.2 83 0.40  0.52 2.0    ; B5
i "FMGlassBell" 136.0 3.8 81 0.44 -0.30 3.5    ; A5
i "ModeChime"   141.0 3.2 76 0.42  0.40 135    ; E5
; Over Eadd9(sus4) (144-160)
i "FMGlassBell" 147.0 4.0 80 0.44 -0.50 2.0    ; G#5
i "ModeChime"   152.5 3.2 78 0.42  0.55 145    ; F#5
i "FMGlassBell" 157.0 3.6 76 0.40 -0.22 3.0    ; E5
; Over F#m11 (160-176)
i "FMGlassBell" 162.5 4.2 78 0.44  0.30 2.0    ; F#5
i "ModeChime"   168.0 3.4 73 0.42 -0.52 130    ; C#5
i "FMGlassBell" 173.0 3.8 71 0.36  0.42 2.0    ; B4

; ============================================================================
; SECTION IV: SPARSE DRIFT (Beats 176-200 | 2:23-2:42)
; Euclidean patterns dissolve; open dyads and wide-spaced echoes
; ============================================================================
i "Macro" 176 24 0.94 0.56

i "SubDrone" 176 12 35 0.72     ; B1
i "SubDrone" 188 12 37 0.68     ; C#2

; Sparse 3-voice WaveSeqPad drift
i "WaveSeqPad" 176 12 54 0.50 -0.55 1100       ; F#3
i "WaveSeqPad" 177 11 62 0.46  0.48 1150       ; D4
i "WaveSeqPad" 179  9 69 0.40 -0.10 1200       ; A4

i "WaveSeqPad" 188 12 52 0.48 -0.45 1020       ; E3
i "WaveSeqPad" 189 11 61 0.46  0.50 1060       ; C#4
i "WaveSeqPad" 190 10 68 0.40  0.08 1100       ; G#4

; Distant floating bells
i "FMGlassBell" 179.0 3.8 74 0.38 -0.58 2.0    ; D5
i "ModeChime"   185.5 3.4 73 0.38  0.60 140    ; C#5
i "FMGlassBell" 192.0 4.0 76 0.34 -0.35 3.5    ; E5
i "ModeChime"   197.5 3.2 80 0.32  0.45 135    ; G#5

; ============================================================================
; SECTION V: LUMINOUS RESOLUTION & SHIMMER DECAY (Beats 200-238 | 2:42-3:13)
; Dmaj9 -> F#m9 resolution decaying organically into the shimmer hall
; ============================================================================
i "Macro" 200 32 0.56 0.38

i "ChordVoiceSeq" 200 20 "WaveSeqPad" 12 10 0.56 1000

i "SubDrone" 200 10 38 0.70     ; D2
i "SubDrone" 210 12 30 0.66     ; F#1

; Final luminous harmonic chimes
i "FMGlassBell" 204.0 4.0 78 0.36 -0.40 2.0    ; F#5
i "ModeChime"   212.0 3.6 73 0.34  0.42 145    ; C#5
i "FMGlassBell" 217.5 4.4 81 0.28 -0.18 2.0    ; A5
i "FMGlassBell" 220.0 4.8 78 0.26  0.22 2.0    ; F#5

; Empty beats 222-238 (~13s) for natural transegr + delay + shimmer hall decay
e 238
</CsScore>
</CsoundSynthesizer>
