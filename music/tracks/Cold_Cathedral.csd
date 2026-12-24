; @meta title: Cold Cathedral
; @meta genre: Dark Gothic Ambient
; @meta style: ambient
; @meta bpm: 72
; @meta key: Em
; @meta source: Cold_Cathedral.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_ambient.inc"

; ----------------------------------------------------------------------------
; Track-level mix & spatial profile (228 beats @ 72 BPM = 190.0s / 3:10)
; Dark gothic cathedral: damped hall + dark fifth-shimmer (1.5x)
; ----------------------------------------------------------------------------
giBPM           = 72
gkDelaySec      = 0.625         ; dotted-eighth @ 72 BPM (R tap = 0.417s / 8th)
gkDelayFb       = 0.50
gkRevDecay      = 0.94
gkRevDamp       = 2600
gkShimmerFb     = 0.16
gkShimmerRatio  = 1.5
gkStyleLp       = 9800

; ----------------------------------------------------------------------------
; Harmonic tables (6-col format for ChordVoiceSeq: [bassMidi, n0..n4])
; Key: E Phrygian / E minor (E F G A B C D, with Bb tritone & D# leading tone)
; ----------------------------------------------------------------------------

; Cathedral nave progression: Em -> Fmaj7#11 -> Em(b5) -> B7b9
giChordsCathedral ftgen 10, 0, -24, -2, \
    28, 52, 59, 64, 67, 71, \
    29, 53, 57, 60, 64, 71, \
    28, 52, 58, 64, 67, 70, \
    35, 51, 57, 60, 66, 71

; Catacomb descent progression: Cmaj7 -> Am(add9) -> Fmaj7#11 -> B7b9
giChordsCrypt ftgen 11, 0, -24, -2, \
    36, 52, 55, 59, 60, 67, \
    33, 52, 57, 60, 64, 71, \
    29, 53, 57, 60, 64, 71, \
    35, 51, 57, 60, 66, 71

; Phrygian tonic cadence: Fmaj7#11 -> Em (pure gothic open fifth + minor 3rd)
giChordsResolve ftgen 12, 0, -12, -2, \
    29, 53, 57, 60, 64, 71, \
    28, 52, 59, 64, 67, 71

</CsInstruments>
<CsScore>
t 0 72

; ============================================================================
; SECTION I: TORCHLIT NAVE (Beats 0-48 | 0:00-0:40)
; Ominous E1/F1 sub pedals, dark organ-like WaveSeqPad swells, distant tolls
; ============================================================================
i "Macro" 0 48 0.38 0.64

; Ominous SubDrone pedals on E1 / F1
i "SubDrone"  0 16 28 0.78      ; E1
i "SubDrone" 16 16 29 0.80      ; F1
i "SubDrone" 32 16 28 0.82      ; E1

; Dark low-filtered WaveSeqPad cathedral organ swells
;   WaveSeqPad: p4=midi, p5=vel, p6=pan, p7=baseCut
; Em open gothic fifths
i "WaveSeqPad"  4 14 52 0.48 -0.48  540      ; E3
i "WaveSeqPad"  6 12 59 0.44  0.46  580      ; B3
i "WaveSeqPad"  9  9 67 0.36 -0.14  640      ; G4

; Fmaj7#11 Phrygian shadow
i "WaveSeqPad" 17 15 53 0.50 -0.52  580      ; F3
i "WaveSeqPad" 19 13 60 0.46  0.42  620      ; C4
i "WaveSeqPad" 21 11 64 0.42 -0.20  660      ; E4
i "WaveSeqPad" 23  9 71 0.36  0.54  700      ; B4

; Em(b5) tritone tension returning into E1 pedal
i "WaveSeqPad" 32 16 52 0.52 -0.55  620      ; E3
i "WaveSeqPad" 34 14 58 0.46  0.50  660      ; Bb3
i "WaveSeqPad" 36 12 64 0.44 -0.18  700      ; E4
i "WaveSeqPad" 38 10 67 0.38  0.30  740      ; G4

; Slow dungeon bell tolls & sparse Phrygian/tritone echoes
;   ModeChime:   p4=midi, p5=vel, p6=pan, p7=decayQ
;   FMGlassBell: p4=midi, p5=vel, p6=pan, p7=modRatio
i "ModeChime"    2.0 3.6 64 0.46 -0.52 170   ; E4 iron toll
i "FMGlassBell" 11.0 3.4 76 0.32  0.58 1.5   ; E5 hollow fifth echo
i "ModeChime"   18.5 3.8 65 0.44 -0.38 180   ; F4 Phrygian toll
i "FMGlassBell" 26.5 3.6 71 0.34  0.45 2.76  ; B4 tubular bell
i "ModeChime"   34.0 3.8 70 0.42 -0.60 165   ; Bb4 tritone toll
i "FMGlassBell" 42.0 3.8 77 0.32  0.36 1.414 ; F5 eerie tritone bell
i "ModeChime"   45.5 3.6 64 0.40 -0.22 175   ; E4

; ============================================================================
; SECTION II: NAVE OF SHADOWS (Beats 48-112 | 0:40-1:33)
; Full gothic progression (Em -> Fmaj7#11 -> Em(b5) -> B7b9) + sparse tolls
; ============================================================================
i "Macro" 48 64 0.64 0.88

; ChordVoiceSeq: p4="Instr", p5=tab, p6=beatsPerChord, p7=vel, p8=toneHz
i "ChordVoiceSeq" 48 64 "WaveSeqPad" 10 16 0.64 840

; Deep SubDrone foundation
i "SubDrone" 48 16 28 0.86      ; E1
i "SubDrone" 64 16 29 0.88      ; F1
i "SubDrone" 80 16 28 0.86      ; E1
i "SubDrone" 96 16 35 0.88      ; B1

; Very sparse Euclidean dungeon bell echoes (quarter-note grid, floating)
;   EuclidSeq: p4="Instr", p5=hits, p6=steps, p7=rot, p8=stride16, p9=vel, p10=swing, p11=midi, p12=pan
i "EuclidSeq" 52 56 "ModeChime"   2 11 0 4 0.36 0.00 64 -0.58   ; E4 distant toll
i "EuclidSeq" 68 44 "FMGlassBell" 2 13 3 4 0.28 0.00 71  0.60   ; B4 cavern chime

; Haunting Phrygian & tritone bell phrases
; Over Em (48-64)
i "ModeChime"   48.0 4.0 52 0.48  0.00 190   ; E3 deep cathedral bell
i "FMGlassBell" 53.5 3.6 76 0.34 -0.35 2.0   ; E5
i "FMGlassBell" 58.0 3.8 77 0.36  0.42 1.5   ; F5 Phrygian half-step
i "ModeChime"   61.5 3.4 76 0.38 -0.25 155   ; E5

; Over Fmaj7#11 (64-80)
i "ModeChime"   64.0 4.2 53 0.48 -0.15 195   ; F3 deep bell
i "FMGlassBell" 69.0 3.8 71 0.36  0.48 2.76  ; B4 (#11 tritone over F)
i "ModeChime"   74.5 3.6 69 0.40 -0.45 160   ; A4
i "FMGlassBell" 78.0 3.4 72 0.34  0.30 1.5   ; C5

; Over Em(b5) (80-96)
i "ModeChime"   80.0 4.2 52 0.48  0.12 190   ; E3 deep bell
i "FMGlassBell" 84.5 3.8 70 0.38 -0.50 1.414 ; Bb4 tritone echo
i "ModeChime"   89.5 3.6 67 0.40  0.52 165   ; G4
i "FMGlassBell" 93.5 3.6 76 0.34 -0.28 2.76  ; E5

; Over B7b9 (96-112)
i "ModeChime"   96.0 4.2 59 0.48 -0.10 185   ; B3 bell
i "FMGlassBell" 100.5 3.8 75 0.36  0.44 2.0  ; D#5 harmonic minor tension
i "ModeChime"   105.0 3.6 72 0.40 -0.42 160  ; C5 (b9)
i "FMGlassBell" 109.0 3.8 71 0.36  0.22 1.5  ; B4

; ============================================================================
; SECTION III: THE DESCENT / CATACOMB ORGAN (Beats 112-168 | 1:33-2:20)
; Brooding swell (Cmaj7 -> Am(add9) -> Fmaj7#11 -> B7b9) + upper organ pipes
; ============================================================================
i "Macro" 112 36 0.88 1.06
i "Macro" 148 20 1.06 0.80

; Main cathedral organ bed (14 beats per chord x 4 = 56 beats)
i "ChordVoiceSeq" 112 56 "WaveSeqPad" 11 14 0.68 1020

; High mournful WaveSeqPad organ pedal tones
i "WaveSeqPad" 114 24 71 0.28 -0.64 1100     ; B4
i "WaveSeqPad" 130 22 76 0.26  0.64 1160     ; E5
i "WaveSeqPad" 148 18 75 0.26 -0.42 1080     ; D#5

; Deep SubDrone foundation
i "SubDrone" 112 14 36 0.90     ; C2
i "SubDrone" 126 14 33 0.90     ; A1
i "SubDrone" 140 14 29 0.92     ; F1
i "SubDrone" 154 14 35 0.90     ; B1

; Sparse catacomb chimes
i "EuclidSeq" 116 48 "FMGlassBell" 3 13 1 4 0.30 0.00 76 -0.62  ; E5
i "EuclidSeq" 122 42 "ModeChime"   2  9 2 4 0.36 0.00 67  0.54  ; G4

; Solemn melodic dungeon bell arc
; Over Cmaj7 (112-126)
i "ModeChime"   112.0 4.4 60 0.46 -0.20 190  ; C4
i "FMGlassBell" 117.5 4.0 79 0.34  0.40 2.0  ; G5
i "ModeChime"   122.0 3.6 71 0.38 -0.48 165  ; B4
; Over Am(add9) (126-140)
i "ModeChime"   126.0 4.4 57 0.48  0.18 195  ; A3
i "FMGlassBell" 131.0 4.0 76 0.36 -0.32 1.5  ; E5
i "ModeChime"   136.0 3.6 72 0.38  0.46 165  ; C5
; Over Fmaj7#11 (140-154)
i "ModeChime"   140.0 4.6 53 0.50 -0.12 200  ; F3 deep doom toll
i "FMGlassBell" 144.5 4.0 77 0.36  0.52 1.414 ; F5
i "FMGlassBell" 149.0 3.8 76 0.34 -0.36 2.76 ; E5
i "ModeChime"   151.5 3.6 71 0.38  0.28 170  ; B4
; Over B7b9 (154-168)
i "ModeChime"   154.0 4.6 59 0.48  0.10 195  ; B3
i "FMGlassBell" 158.5 4.0 75 0.36 -0.46 2.0  ; D#5
i "ModeChime"   163.0 3.6 72 0.36  0.42 160  ; C5
i "FMGlassBell" 166.0 3.6 66 0.32 -0.22 1.5  ; F#4

; ============================================================================
; SECTION IV: REQUIEM OF DROPPED PACKETS (Beats 168-192 | 2:20-2:40)
; Organ thins to hollow dyads & tritone echoes over E1 -> F1 sub pedals
; ============================================================================
i "Macro" 168 24 0.80 0.50

i "SubDrone" 168 12 28 0.74     ; E1
i "SubDrone" 180 12 29 0.72     ; F1

; Sparse 3-voice WaveSeqPad shadows
i "WaveSeqPad" 168 12 52 0.46 -0.54 740      ; E3
i "WaveSeqPad" 169 11 58 0.42  0.48 760      ; Bb3
i "WaveSeqPad" 171  9 64 0.38 -0.10 780      ; E4

i "WaveSeqPad" 180 12 53 0.46 -0.46 700      ; F3
i "WaveSeqPad" 181 11 60 0.42  0.50 720      ; C4
i "WaveSeqPad" 182 10 71 0.36  0.12 760      ; B4

; Wide-spaced tritone & Phrygian echoes
i "FMGlassBell" 171.5 4.0 70 0.34 -0.58 1.414 ; Bb4
i "ModeChime"   177.0 3.8 64 0.38  0.56 175   ; E4
i "FMGlassBell" 184.0 4.0 77 0.32 -0.38 1.5   ; F5
i "ModeChime"   189.0 3.6 71 0.34  0.44 170   ; B4

; ============================================================================
; SECTION V: TONIC EM RESOLUTION & CAVERN DECAY (Beats 192-228 | 2:40-3:10)
; Fmaj7#11 -> Em resolution decaying naturally into fifth-shimmer silence
; ============================================================================
i "Macro" 192 20 0.50 0.34

i "ChordVoiceSeq" 192 16 "WaveSeqPad" 12 8 0.54 660

i "SubDrone" 192  8 29 0.66     ; F1
i "SubDrone" 200  8 28 0.64     ; E1

; Final solitary cathedral tolls on Em
i "ModeChime"   195.5 4.0 65 0.34 -0.42 175   ; F4
i "ModeChime"   200.0 4.4 52 0.42  0.00 195   ; E3 tonic bell
i "FMGlassBell" 203.0 4.2 71 0.28  0.34 2.0   ; B4
i "FMGlassBell" 206.0 4.6 76 0.24 -0.24 1.5   ; E5 final fading echo

; Empty beats 208-220 (12 beats = ~10.0s) for natural transegr + delay + shimmer decay
e 220
</CsScore>
</CsoundSynthesizer>
