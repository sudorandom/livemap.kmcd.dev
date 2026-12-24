; @meta title: Northern Road
; @meta genre: Pastoral Folk Ambient
; @meta style: ambient
; @meta bpm: 90
; @meta key: D
; @meta source: Northern_Road.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_ambient.inc"

; ----------------------------------------------------------------------------
; Track-level mix & spatial profile (276 beats @ 90 BPM = 184.0s / 3:04)
; 3/4 Pastoral Waltz feel: 3 beats per bar (2.0s/bar), 6 beats per chord (4.0s)
; ----------------------------------------------------------------------------
giBPM           = 90
gkDelaySec      = 0.500         ; dotted-eighth @ 90 BPM (R tap = 0.333s / 8th)
gkDelayFb       = 0.44
gkRevDecay      = 0.930
gkRevDamp       = 5400
gkShimmerFb     = 0.26
gkShimmerRatio  = 2.0
gkStyleLp       = 15000

; ----------------------------------------------------------------------------
; Harmonic tables (6-col format for ChordVoiceSeq & WaltzHarp: [bass, n0..n4])
; Key: D major / B minor (D E F# G A B C#)
; ----------------------------------------------------------------------------

; Main sunlit-yet-bittersweet progression: Bm9 -> Gmaj7 -> Dmaj9 -> Aadd9
giChordsMain ftgen 10, 0, -24, -2, \
    35, 54, 59, 61, 62, 69, \
    31, 55, 59, 62, 66, 71, \
    38, 57, 61, 62, 64, 66, \
    33, 52, 57, 59, 61, 64

; Bittersweet bridge progression: Gmaj7 -> A -> Bm -> F#m7
giChordsBridge ftgen 11, 0, -24, -2, \
    43, 55, 59, 62, 66, 69, \
    45, 57, 61, 64, 69, 73, \
    35, 54, 59, 62, 66, 71, \
    42, 54, 57, 61, 64, 69

; Expansive sunlit meadow lift: Dmaj9 -> Aadd9 -> Bm9 -> Gmaj7
giChordsSunlit ftgen 12, 0, -24, -2, \
    38, 54, 57, 61, 64, 69, \
    33, 52, 57, 59, 61, 69, \
    35, 54, 59, 61, 62, 69, \
    31, 55, 59, 62, 66, 71

; Serene resolution cadence: Gmaj7 -> Aadd9 -> Dmaj9 -> Dmaj9 (open glow)
giChordsOutro ftgen 13, 0, -24, -2, \
    31, 55, 59, 62, 66, 69, \
    33, 52, 57, 59, 61, 64, \
    38, 50, 57, 61, 64, 66, \
    38, 50, 57, 62, 64, 66

; ----------------------------------------------------------------------------
; PastoralFlute - Breathy Celtic whistle / wooden flute for lyrical folk melody
;   p4 = midi, p5 = vel, p6 = pan (-1..1), p7 = vibDepth (default 0.0085)
; ----------------------------------------------------------------------------
instr PastoralFlute
    iFreq    = cpsmidinn(p4)
    iVel     = p5
    iPan     = p6
    iVibDep  = (p7 > 0.0005 ? p7 : 0.0085)

    ; Expressive delayed vibrato
    iVibDel  = min(0.26, p3 * 0.32)
    iVibRamp = min(0.34, p3 * 0.38)
    iVibHold = max(0.02, p3 - iVibDel - iVibRamp)
    kVibEnv  linseg 0, iVibDel, 0, iVibRamp, iVibDep, iVibHold, iVibDep
    kVib     lfo kVibEnv, 5.15, 0
    kFreq    = iFreq * (1.0 + kVib)

    ; Silky sine + triangle woodwind body with gentle 2nd harmonic
    aSine    oscili 0.64, kFreq, giSine
    aTri     oscili 0.25, kFreq, giTri
    aHarm    oscili 0.11 * (0.45 + 0.55 * iVel), kFreq * 2.0, giSine
    aTone    = aSine + aTri + aHarm
    aTone    butterlp aTone, limit(iFreq * 3.6, 1200, 7200)

    ; Soft breath chiff at onset + airy whisper bed
    aNoise   rand 1.0
    aAir     butterbp aNoise, limit(iFreq * 2.0, 700, 6200), limit(iFreq * 0.80, 260, 2000)
    kChiff   linseg 0, 0.018, 0.20, 0.075, 0.042, max(0.03, p3 - 0.093), 0.032
    aBreath  = aAir * kChiff * 0.14

    ; Smooth legato-friendly breath envelope with gentle release tail
    iAtk     = min(0.095, p3 * 0.28)
    kEnv     transegr 0, iAtk, 1.5, 1.0, max(0.02, p3 - iAtk), -0.8, 0.82, 0.24, -2.5, 0

    aOut     = (aTone + aBreath) * kEnv * iVel * 0.30
    aL, aR   pan2 aOut, (iPan + 1.0) * 0.5

    gaDryL  += aL * 0.52
    gaDryR  += aR * 0.52
    gaDelL  += aL * 0.22
    gaDelR  += aR * 0.22
    gaRevL  += aL * 0.88
    gaRevR  += aR * 0.88
endin

; ----------------------------------------------------------------------------
; WaltzHarp - Rolling 3/4 pastoral harp arpeggiator (ModeChime + FMGlassBell)
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = pattern (0=8th roll, 1=sparse 3/4),
;   p8 = chimeProb (0..1 bell sparkle on bar peaks)
; ----------------------------------------------------------------------------
instr WaltzHarp
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 6)
    iVel     = p6
    iPat     = int(p7)
    iBellAmt = p8
    iNumCh   = int(ftlen(iTab) / 6)

    iTotalBeats = p3 / iBeatSec
    iStepBeats  = (iPat == 1 ? 1.0 : 0.5)
    iTotalSteps = int(iTotalBeats / iStepBeats + 0.05)

    iS = 0
    while (iS < iTotalSteps) do
        iBeatPos   = iS * iStepBeats
        iChIdx     = int(iBeatPos / iBpc) % iNumCh
        iBase      = iChIdx * 6
        iBarIdx    = int(iBeatPos / 3.0)
        iPosInBar  = iBeatPos - iBarIdx * 3.0

        ; Choose voice index (0..4) for graceful 3/4 rolling harp motion
        iV = 0
        iAcc = 0.80
        if (iPat == 1) then
            ; Sparse dreamy quarter-note waltz (beats 0, 1, 2)
            iStepBar = int(iPosInBar + 0.05)
            if (iStepBar == 0) then
                iV = 0
                iAcc = 1.00
            elseif (iStepBar == 1) then
                iV = 2
                iAcc = 0.78
            else
                iV = 4
                iAcc = 0.84
            endif
        else
            ; Rolling 6-eighth-note 3/4 harp arpeggio alternating bar A and bar B
            iStepBar = int(iPosInBar * 2.0 + 0.05)
            if (iBarIdx % 2 == 0) then
                if (iStepBar == 0) then
                    iV = 0
                    iAcc = 1.02
                elseif (iStepBar == 1) then
                    iV = 1
                    iAcc = 0.72
                elseif (iStepBar == 2) then
                    iV = 2
                    iAcc = 0.82
                elseif (iStepBar == 3) then
                    iV = 3
                    iAcc = 0.70
                elseif (iStepBar == 4) then
                    iV = 4
                    iAcc = 0.88
                else
                    iV = 2
                    iAcc = 0.68
                endif
            else
                if (iStepBar == 0) then
                    iV = 0
                    iAcc = 0.98
                elseif (iStepBar == 1) then
                    iV = 2
                    iAcc = 0.72
                elseif (iStepBar == 2) then
                    iV = 3
                    iAcc = 0.82
                elseif (iStepBar == 3) then
                    iV = 4
                    iAcc = 0.74
                elseif (iStepBar == 4) then
                    iV = 3
                    iAcc = 0.84
                else
                    iV = 1
                    iAcc = 0.66
                endif
            endif
        endif

        iMidi table iBase + 1 + iV, iTab
        if (iMidi > 0) then
            iWhen = iBeatPos * iBeatSec
            iPan  = -0.48 + 0.24 * iV
            iNv   = iVel * iAcc * (0.94 + rnd(0.10))
            ; Warm harp-like ModeChime strike (Q=68 for plucked resonance)
            schedule "ModeChime", iWhen, 1.9, iMidi, iNv, iPan, 68

            ; Occasional morning-dew FMGlassBell harmonic on bar peak
            if (iBellAmt > 0.01 && ((iPat == 0 && iStepBar == 4 && iBarIdx % 2 == 0) || (iPat == 1 && iStepBar == 2 && iBarIdx % 2 == 1))) then
                schedule "FMGlassBell", iWhen + 0.01, 2.8, iMidi + 12, iNv * iBellAmt, -iPan * 0.75, 2.0
            endif
        endif

        iS += 1
    od
    turnoff
endin

</CsInstruments>
<CsScore>
t 0 90

; ============================================================================
; SECTION I: MORNING MEADOW (Beats 0-48 | 16 bars of 3/4 | 0:00-0:32)
; Slow sunlit WaveSeqPad bloom, warm SubDrone roots, sparse harp awakening
; ============================================================================
i "Macro" 0 48 0.50 0.78

; Slow breathing chord bed: Bm9 -> Gmaj7 -> Dmaj9 -> Aadd9 (12 beats each)
i "ChordVoiceSeq" 0 48 "WaveSeqPad" 10 12 0.48 1080

; Warm bass foundation
i "SubDrone"  0 12 35 0.66      ; B1
i "SubDrone" 12 12 31 0.70      ; G1
i "SubDrone" 24 12 38 0.74      ; D2
i "SubDrone" 36 12 33 0.72      ; A1

; Sparse dreamy quarter-note harp enters on Gmaj7 (bar 5)
i "WaltzHarp" 12 36 10 12 0.28 1 0.45

; Delicate morning-dew glass chimes
i "FMGlassBell"  0.0 3.2 78 0.24 -0.45 2.0    ; F#5
i "FMGlassBell" 12.0 3.4 74 0.26  0.48 2.0    ; D5
i "FMGlassBell" 24.0 3.6 81 0.26 -0.35 2.0    ; A5
i "FMGlassBell" 36.0 3.6 76 0.24  0.40 2.0    ; E5

; First distant flute motif preview over Dmaj9 -> Aadd9 (beats 24-48)
i "PastoralFlute" 24.0 2.0 78 0.44 -0.10 0.008   ; F#5
i "PastoralFlute" 26.0 1.0 76 0.40 -0.10 0.008   ; E5
i "PastoralFlute" 27.0 3.0 74 0.46 -0.10 0.009   ; D5
i "PastoralFlute" 30.0 1.5 76 0.42 -0.10 0.008   ; E5
i "PastoralFlute" 31.5 0.5 78 0.40 -0.10 0.007   ; F#5
i "PastoralFlute" 32.0 4.0 81 0.48 -0.08 0.009   ; A5
i "PastoralFlute" 36.0 3.0 76 0.44 -0.08 0.009   ; E5
i "PastoralFlute" 39.0 3.0 73 0.38 -0.08 0.008   ; C#5
i "PastoralFlute" 42.0 3.5 74 0.36 -0.08 0.008   ; D5

; ============================================================================
; SECTION II: THE ROAD NORTH - MAIN WALTZ THEME (Beats 48-96 | 0:32-1:04)
; Flowing 3/4 rolling harp arpeggios, warm pastoral pads, lyrical flute theme
; ============================================================================
i "Macro" 48 48 0.78 0.96

; Main progression twice: Bm9 -> Gmaj7 -> Dmaj9 -> Aadd9 (6 beats per chord)
i "ChordVoiceSeq" 48 48 "WaveSeqPad" 10 6 0.56 1360

; Warm SubDrone roots (6 beats per chord)
i "SubDrone" 48 6 35 0.76       ; B1
i "SubDrone" 54 6 31 0.78       ; G1
i "SubDrone" 60 6 38 0.80       ; D2
i "SubDrone" 66 6 33 0.76       ; A1
i "SubDrone" 72 6 35 0.78       ; B1
i "SubDrone" 78 6 31 0.80       ; G1
i "SubDrone" 84 6 38 0.82       ; D2
i "SubDrone" 90 6 33 0.78       ; A1

; Flowing 8th-note 3/4 rolling harp arpeggio
i "WaltzHarp" 48 48 10 6 0.34 0 0.55

; --- PastoralFlute Theme A1 (Beats 48-72) ---
; Over Bm9 (48-54)
i "PastoralFlute" 48.0 1.5 78 0.62 -0.06 0.008   ; F#5
i "PastoralFlute" 49.5 0.5 81 0.58 -0.06 0.006   ; A5
i "PastoralFlute" 50.0 1.0 83 0.66 -0.06 0.008   ; B5
i "PastoralFlute" 51.0 2.0 81 0.62 -0.06 0.009   ; A5
i "PastoralFlute" 53.0 1.0 78 0.56 -0.06 0.008   ; F#5
; Over Gmaj7 (54-60)
i "PastoralFlute" 54.0 1.5 74 0.58 -0.06 0.008   ; D5
i "PastoralFlute" 55.5 0.5 76 0.54 -0.06 0.006   ; E5
i "PastoralFlute" 56.0 1.0 78 0.62 -0.06 0.008   ; F#5
i "PastoralFlute" 57.0 2.0 76 0.58 -0.06 0.009   ; E5
i "PastoralFlute" 59.0 1.0 74 0.54 -0.06 0.008   ; D5
; Over Dmaj9 (60-66)
i "PastoralFlute" 60.0 2.0 78 0.64 -0.06 0.009   ; F#5
i "PastoralFlute" 62.0 1.0 76 0.58 -0.06 0.008   ; E5
i "PastoralFlute" 63.0 1.5 74 0.60 -0.06 0.009   ; D5
i "PastoralFlute" 64.5 0.5 76 0.56 -0.06 0.006   ; E5
i "PastoralFlute" 65.0 1.0 78 0.62 -0.06 0.008   ; F#5
; Over Aadd9 (66-72)
i "PastoralFlute" 66.0 3.0 76 0.60 -0.06 0.010   ; E5
i "PastoralFlute" 69.0 1.5 73 0.54 -0.06 0.008   ; C#5
i "PastoralFlute" 70.5 0.5 74 0.56 -0.06 0.006   ; D5
i "PastoralFlute" 71.0 1.0 76 0.60 -0.06 0.008   ; E5

; --- PastoralFlute Theme A2 (Beats 72-96) ---
; Over Bm9 (72-78)
i "PastoralFlute" 72.0 1.5 78 0.64 -0.04 0.008   ; F#5
i "PastoralFlute" 73.5 0.5 81 0.60 -0.04 0.006   ; A5
i "PastoralFlute" 74.0 1.0 83 0.68 -0.04 0.008   ; B5
i "PastoralFlute" 75.0 1.5 86 0.72 -0.04 0.010   ; D6
i "PastoralFlute" 76.5 0.5 85 0.64 -0.04 0.007   ; C#6
i "PastoralFlute" 77.0 1.0 83 0.62 -0.04 0.008   ; B5
; Over Gmaj7 (78-84)
i "PastoralFlute" 78.0 2.0 81 0.66 -0.04 0.010   ; A5
i "PastoralFlute" 80.0 1.0 78 0.60 -0.04 0.008   ; F#5
i "PastoralFlute" 81.0 2.0 74 0.58 -0.04 0.009   ; D5
i "PastoralFlute" 83.0 1.0 76 0.56 -0.04 0.008   ; E5
; Over Dmaj9 (84-90)
i "PastoralFlute" 84.0 1.5 78 0.64 -0.04 0.009   ; F#5
i "PastoralFlute" 85.5 0.5 79 0.60 -0.04 0.007   ; G5
i "PastoralFlute" 86.0 1.0 78 0.62 -0.04 0.008   ; F#5
i "PastoralFlute" 87.0 2.0 76 0.58 -0.04 0.009   ; E5
i "PastoralFlute" 89.0 1.0 74 0.56 -0.04 0.008   ; D5
; Over Aadd9 (90-96)
i "PastoralFlute" 90.0 3.0 76 0.58 -0.04 0.010   ; E5
i "PastoralFlute" 93.0 2.5 69 0.48 -0.04 0.008   ; A4

; ============================================================================
; SECTION III: BITTERSWEET RECOLLECTION - BRIDGE (Beats 96-144 | 1:04-1:36)
; Gmaj7 -> A -> Bm -> F#m7 twice; intimate cello-register bass & wistful flute
; ============================================================================
i "Macro"  96 24 0.96 1.05
i "Macro" 120 24 1.05 0.94

; Bridge chord progression twice
i "ChordVoiceSeq" 96 48 "WaveSeqPad" 11 6 0.58 1480

; Warmer mid-low SubDrone roots
i "SubDrone"  96 6 43 0.74      ; G2
i "SubDrone" 102 6 45 0.74      ; A2
i "SubDrone" 108 6 35 0.80      ; B1
i "SubDrone" 114 6 42 0.76      ; F#2
i "SubDrone" 120 6 43 0.76      ; G2
i "SubDrone" 126 6 45 0.76      ; A2
i "SubDrone" 132 6 35 0.82      ; B1
i "SubDrone" 138 6 42 0.78      ; F#2

; Rolling harp over bridge harmony
i "WaltzHarp" 96 48 11 6 0.32 0 0.60

; --- PastoralFlute Bridge B1 (Beats 96-120) ---
; Over Gmaj7 (96-102)
i "PastoralFlute"  96.0 2.0 79 0.60  0.08 0.009  ; G5
i "PastoralFlute"  98.0 1.0 78 0.58  0.08 0.008  ; F#5
i "PastoralFlute"  99.0 2.0 74 0.56  0.08 0.009  ; D5
i "PastoralFlute" 101.0 1.0 71 0.52  0.08 0.008  ; B4
; Over A (102-108)
i "PastoralFlute" 102.0 1.5 73 0.58  0.08 0.008  ; C#5
i "PastoralFlute" 103.5 0.5 74 0.56  0.08 0.006  ; D5
i "PastoralFlute" 104.0 1.0 76 0.62  0.08 0.008  ; E5
i "PastoralFlute" 105.0 3.0 81 0.66  0.08 0.010  ; A5
; Over Bm (108-114)
i "PastoralFlute" 108.0 2.0 78 0.64  0.08 0.009  ; F#5
i "PastoralFlute" 110.0 1.0 76 0.58  0.08 0.008  ; E5
i "PastoralFlute" 111.0 2.0 74 0.58  0.08 0.009  ; D5
i "PastoralFlute" 113.0 1.0 73 0.54  0.08 0.008  ; C#5
; Over F#m7 (114-120)
i "PastoralFlute" 114.0 3.0 73 0.56  0.08 0.010  ; C#5
i "PastoralFlute" 117.0 2.0 69 0.50  0.08 0.008  ; A4
i "PastoralFlute" 119.0 1.0 71 0.54  0.08 0.007  ; B4

; --- PastoralFlute Bridge B2 (Beats 120-144) ---
; Over Gmaj7 (120-126)
i "PastoralFlute" 120.0 1.5 74 0.60  0.06 0.008  ; D5
i "PastoralFlute" 121.5 0.5 78 0.58  0.06 0.007  ; F#5
i "PastoralFlute" 122.0 1.0 79 0.64  0.06 0.008  ; G5
i "PastoralFlute" 123.0 2.0 81 0.66  0.06 0.010  ; A5
i "PastoralFlute" 125.0 1.0 79 0.60  0.06 0.008  ; G5
; Over A (126-132)
i "PastoralFlute" 126.0 1.5 76 0.62  0.06 0.008  ; E5
i "PastoralFlute" 127.5 0.5 78 0.60  0.06 0.007  ; F#5
i "PastoralFlute" 128.0 1.0 81 0.66  0.06 0.008  ; A5
i "PastoralFlute" 129.0 2.0 85 0.68  0.06 0.010  ; C#6
i "PastoralFlute" 131.0 1.0 83 0.64  0.06 0.008  ; B5
; Over Bm (132-138)
i "PastoralFlute" 132.0 2.0 83 0.66  0.06 0.010  ; B5
i "PastoralFlute" 134.0 1.0 81 0.62  0.06 0.008  ; A5
i "PastoralFlute" 135.0 2.0 78 0.60  0.06 0.009  ; F#5
i "PastoralFlute" 137.0 1.0 76 0.56  0.06 0.008  ; E5
; Over F#m7 (138-144)
i "PastoralFlute" 138.0 3.0 78 0.60  0.06 0.010  ; F#5
i "PastoralFlute" 141.0 2.0 76 0.56  0.06 0.009  ; E5
i "PastoralFlute" 143.0 1.0 74 0.58  0.06 0.007  ; D5

; ============================================================================
; SECTION IV: SUNLIT HORIZON - EXPANSIVE CLIMAX (Beats 144-216 | 1:36-2:24)
; Radiant Dmaj9 -> Aadd9 -> Bm9 -> Gmaj7 lift, then nostalgic return of Theme A
; ============================================================================
i "Macro" 144 48 0.94 1.14
i "Macro" 192 24 1.14 0.88

; Radiant tonic-first progression (beats 144-192) + return of main theme (192-216)
i "ChordVoiceSeq" 144 48 "WaveSeqPad" 12 6 0.62 1720
i "ChordVoiceSeq" 192 24 "WaveSeqPad" 10 6 0.58 1520

; High ethereal string-meadow harmonic pedal tones
i "WaveSeqPad" 146 22 74 0.24 -0.62 1850        ; D5
i "WaveSeqPad" 168 24 78 0.24  0.62 1950        ; F#5
i "WaveSeqPad" 192 24 76 0.22 -0.45 1700        ; E5

; Full warm SubDrone roots
i "SubDrone" 144 6 38 0.84      ; D2
i "SubDrone" 150 6 33 0.82      ; A1
i "SubDrone" 156 6 35 0.84      ; B1
i "SubDrone" 162 6 31 0.84      ; G1
i "SubDrone" 168 6 38 0.86      ; D2
i "SubDrone" 174 6 33 0.84      ; A1
i "SubDrone" 180 6 35 0.84      ; B1
i "SubDrone" 186 6 31 0.82      ; G1
i "SubDrone" 192 6 35 0.80      ; B1
i "SubDrone" 198 6 31 0.80      ; G1
i "SubDrone" 204 6 38 0.82      ; D2
i "SubDrone" 210 6 33 0.78      ; A1

; Lush rolling harp + brighter morning-dew bell harmonics
i "WaltzHarp" 144 48 12 6 0.36 0 0.68
i "WaltzHarp" 192 24 10 6 0.34 0 0.58

; --- PastoralFlute Soaring Theme C1 (Beats 144-168) ---
; Over Dmaj9 (144-150)
i "PastoralFlute" 144.0 2.0 81 0.68 -0.02 0.010  ; A5
i "PastoralFlute" 146.0 1.0 83 0.66 -0.02 0.008  ; B5
i "PastoralFlute" 147.0 2.0 86 0.74 -0.02 0.010  ; D6
i "PastoralFlute" 149.0 1.0 85 0.68 -0.02 0.008  ; C#6
; Over Aadd9 (150-156)
i "PastoralFlute" 150.0 2.0 81 0.68 -0.02 0.010  ; A5
i "PastoralFlute" 152.0 1.0 78 0.64 -0.02 0.008  ; F#5
i "PastoralFlute" 153.0 3.0 76 0.64 -0.02 0.010  ; E5
; Over Bm9 (156-162)
i "PastoralFlute" 156.0 1.5 78 0.66 -0.02 0.008  ; F#5
i "PastoralFlute" 157.5 0.5 81 0.64 -0.02 0.007  ; A5
i "PastoralFlute" 158.0 1.0 83 0.70 -0.02 0.008  ; B5
i "PastoralFlute" 159.0 2.0 81 0.66 -0.02 0.010  ; A5
i "PastoralFlute" 161.0 1.0 78 0.62 -0.02 0.008  ; F#5
; Over Gmaj7 (162-168)
i "PastoralFlute" 162.0 2.0 74 0.62 -0.02 0.009  ; D5
i "PastoralFlute" 164.0 1.0 76 0.60 -0.02 0.008  ; E5
i "PastoralFlute" 165.0 2.0 78 0.64 -0.02 0.009  ; F#5
i "PastoralFlute" 167.0 1.0 81 0.66 -0.02 0.008  ; A5

; --- PastoralFlute Soaring Theme C2 (Beats 168-192) ---
; Over Dmaj9 (168-174)
i "PastoralFlute" 168.0 1.5 86 0.74  0.02 0.010  ; D6
i "PastoralFlute" 169.5 0.5 88 0.70  0.02 0.008  ; E6
i "PastoralFlute" 170.0 1.0 86 0.72  0.02 0.009  ; D6
i "PastoralFlute" 171.0 2.0 85 0.70  0.02 0.010  ; C#6
i "PastoralFlute" 173.0 1.0 81 0.66  0.02 0.008  ; A5
; Over Aadd9 (174-180)
i "PastoralFlute" 174.0 2.0 83 0.68  0.02 0.010  ; B5
i "PastoralFlute" 176.0 1.0 81 0.64  0.02 0.008  ; A5
i "PastoralFlute" 177.0 3.0 76 0.62  0.02 0.010  ; E5
; Over Bm9 (180-186)
i "PastoralFlute" 180.0 2.0 78 0.64  0.02 0.009  ; F#5
i "PastoralFlute" 182.0 1.0 76 0.60  0.02 0.008  ; E5
i "PastoralFlute" 183.0 2.0 74 0.60  0.02 0.009  ; D5
i "PastoralFlute" 185.0 1.0 73 0.56  0.02 0.008  ; C#5
; Over Gmaj7 (186-192)
i "PastoralFlute" 186.0 3.0 74 0.60  0.02 0.009  ; D5
i "PastoralFlute" 189.0 2.0 76 0.58  0.02 0.009  ; E5
i "PastoralFlute" 191.0 1.0 78 0.60  0.02 0.008  ; F#5

; --- Return of Main Theme A1 (Beats 192-216, nostalgic & tender) ---
; Over Bm9 (192-198)
i "PastoralFlute" 192.0 1.5 78 0.62 -0.05 0.009  ; F#5
i "PastoralFlute" 193.5 0.5 81 0.58 -0.05 0.006  ; A5
i "PastoralFlute" 194.0 1.0 83 0.64 -0.05 0.008  ; B5
i "PastoralFlute" 195.0 2.0 81 0.60 -0.05 0.009  ; A5
i "PastoralFlute" 197.0 1.0 78 0.56 -0.05 0.008  ; F#5
; Over Gmaj7 (198-204)
i "PastoralFlute" 198.0 1.5 74 0.56 -0.05 0.008  ; D5
i "PastoralFlute" 199.5 0.5 76 0.54 -0.05 0.006  ; E5
i "PastoralFlute" 200.0 1.0 78 0.60 -0.05 0.008  ; F#5
i "PastoralFlute" 201.0 2.0 76 0.56 -0.05 0.009  ; E5
i "PastoralFlute" 203.0 1.0 74 0.52 -0.05 0.008  ; D5
; Over Dmaj9 (204-210)
i "PastoralFlute" 204.0 2.0 78 0.60 -0.05 0.009  ; F#5
i "PastoralFlute" 206.0 1.0 76 0.56 -0.05 0.008  ; E5
i "PastoralFlute" 207.0 3.0 74 0.58 -0.05 0.010  ; D5
; Over Aadd9 (210-216)
i "PastoralFlute" 210.0 3.0 76 0.54 -0.05 0.009  ; E5
i "PastoralFlute" 213.0 2.5 73 0.48 -0.05 0.008  ; C#5

; ============================================================================
; SECTION V: TEN YEARS LATER - SERENE RESOLUTION (Beats 216-288 | 2:24-3:12)
; Gmaj7 -> Aadd9 -> Dmaj9 resolution dissolving cleanly into shimmer silence
; ============================================================================
i "Macro" 216 54 0.88 0.40

; Slow serene cadence (12 beats each, ending on sustained Dmaj9)
i "ChordVoiceSeq" 216 42 "WaveSeqPad" 13 12 0.46 1120

; Gentle SubDrone resolution to D2
i "SubDrone" 216 12 31 0.66     ; G1
i "SubDrone" 228 12 33 0.62     ; A1
i "SubDrone" 240 18 38 0.64     ; D2

; Sparse dreamy quarter-note waltz harp winding down
i "WaltzHarp" 216 36 13 12 0.26 1 0.48

; Final whispered farewell flute phrase (beats 222-252)
i "PastoralFlute" 222.0 2.0 74 0.46  0.00 0.008  ; D5
i "PastoralFlute" 224.0 1.0 76 0.44  0.00 0.008  ; E5
i "PastoralFlute" 225.0 3.0 78 0.48  0.00 0.009  ; F#5
i "PastoralFlute" 228.0 3.0 76 0.44  0.00 0.009  ; E5
i "PastoralFlute" 231.0 3.0 73 0.40  0.00 0.008  ; C#5
i "PastoralFlute" 234.0 3.0 74 0.42  0.00 0.009  ; D5
i "PastoralFlute" 237.0 3.0 76 0.40  0.00 0.008  ; E5
i "PastoralFlute" 240.0 4.5 78 0.44  0.00 0.010  ; F#5 (serene 3rd of Dmaj9)
i "PastoralFlute" 244.5 1.5 76 0.36  0.00 0.008  ; E5  (9th)
i "PastoralFlute" 246.0 6.0 74 0.38  0.00 0.009  ; D5  (home)

; Final sunlit Dmaj9 harmonic dewdrops
i "ModeChime"   252.0 3.0 62 0.28 -0.35 120      ; D4
i "FMGlassBell" 253.5 3.6 69 0.24  0.32 2.0      ; A4
i "ModeChime"   255.0 3.2 76 0.24 -0.22 130      ; E5
i "FMGlassBell" 256.5 4.0 78 0.26  0.28 2.0      ; F#5
i "FMGlassBell" 259.5 4.6 86 0.20  0.00 2.0      ; D6

; Empty beats 264-276 (~8s) for natural transegr + delay + shimmer hall decay to silence
e 276
</CsScore>
</CsoundSynthesizer>
