; @meta title: Glass Lullaby
; @meta genre: Ethereal Music-Box Ambient
; @meta style: ambient
; @meta bpm: 84
; @meta key: Am
; @meta source: Glass_Lullaby.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_ambient.inc"

; ----------------------------------------------------------------------------
; Track-level mix & spatial profile (272 beats @ 84 BPM = 194.3s / 3:14)
; ----------------------------------------------------------------------------
giBPM           = 84
gkDelaySec      = 0.536         ; dotted-eighth @ 84 BPM (R tap = 0.357s / 8th)
gkDelayFb       = 0.50
gkRevDecay      = 0.935
gkRevDamp       = 5600
gkShimmerFb     = 0.36
gkShimmerRatio  = 2.0
gkStyleLp       = 15400

; ----------------------------------------------------------------------------
; Harmonic tables (6-col format for ChordVoiceSeq: [bassMidi, n0..n4])
; Key: A minor | Progression: Am9 -> Fmaj7 -> Dm9 -> E7sus4 -> Am9 -> G6 -> Fmaj7 -> E7
; ----------------------------------------------------------------------------
giChordsMain ftgen 10, 0, -48, -2, \
    33, 57, 64, 67, 71, 72, \
    29, 53, 60, 64, 69, 72, \
    38, 50, 60, 65, 69, 76, \
    40, 52, 59, 62, 69, 76, \
    33, 57, 64, 67, 71, 72, \
    31, 55, 62, 64, 67, 71, \
    29, 53, 60, 64, 69, 72, \
    28, 52, 59, 62, 68, 76

; Open, luminous upper-register choir voicing for soaring climax swells
giChordsChoir ftgen 11, 0, -48, -2, \
    33, 60, 64, 69, 71, 76, \
    29, 60, 64, 65, 69, 76, \
    38, 60, 65, 69, 74, 76, \
    40, 59, 64, 69, 71, 76, \
    33, 60, 64, 69, 71, 76, \
    31, 62, 64, 67, 71, 76, \
    29, 60, 64, 69, 72, 76, \
    28, 59, 64, 68, 71, 76

; Fragile 3-voice translucent dyad/triad table for quiet breakdown
giChordsFragile ftgen 12, 0, -48, -2, \
    33, 64, 71, 72,  0,  0, \
    29, 60, 64, 69,  0,  0, \
    38, 65, 69, 76,  0,  0, \
    40, 64, 69, 71,  0,  0, \
    33, 64, 71, 72,  0,  0, \
    31, 62, 67, 71,  0,  0, \
    29, 60, 64, 69,  0,  0, \
    28, 64, 68, 71,  0,  0

; ----------------------------------------------------------------------------
; Recurring Music-Box Ostinato Table (8 chords x 8 eighth-note steps = 64)
; Intricate broken-chord pattern weaving minor-9th, major-7th & E7b9 colors
; ----------------------------------------------------------------------------
giBoxOstinato ftgen 20, 0, -64, -2, \
    69, 76, 83, 84, 76, 83, 81, 76, \
    65, 72, 76, 81, 72, 79, 76, 72, \
    62, 69, 76, 77, 69, 76, 74, 72, \
    64, 71, 76, 81, 71, 79, 76, 74, \
    69, 76, 83, 84, 76, 83, 81, 76, \
    67, 74, 76, 83, 74, 81, 79, 76, \
    65, 72, 76, 81, 72, 79, 76, 72, \
    64, 71, 76, 80, 71, 77, 76, 74

; ----------------------------------------------------------------------------
; SubBassSeq - Schedules SubDrone roots from a 6-col chord table
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = startChord
; ----------------------------------------------------------------------------
instr SubBassSeq
    iBeatSec   = 60.0 / giBPM
    iTab       = p4
    iBpcSec    = (p5 > 0 ? p5 : 4) * iBeatSec
    iVel       = p6
    iStartCh   = int(p7)
    iNumCh     = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = iStartCh
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBpcSec <= p3 ? iBpcSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iRoot table iCh * 6, iTab
        if (iRoot > 0) then
            schedule "SubDrone", iT, max(1.0, iDur - 0.05), iRoot, iVel
        endif
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; MusicBoxSeq - Delicate mechanical music-box ostinato (FMGlassBell + ModeChime)
;   p4 = ostinatoTab (8 steps/chord), p5 = vel, p6 = mode (0=solo, 1=ornate, 2=fragile),
;   p7 = startChord (0..7), p8 = transposeSemis
; ----------------------------------------------------------------------------
instr MusicBoxSeq
    iBeatSec   = 60.0 / giBPM
    iStepSec   = 0.5 * iBeatSec          ; eighth-note grid
    iTab       = p4
    iVel       = p5
    iMode      = int(p6)
    iStartCh   = int(p7)
    iTransp    = p8
    iTabLen    = ftlen(iTab)

    iTotSteps  = int(p3 / iStepSec + 0.05)
    iK         = 0
    while (iK < iTotSteps) do
        iIdx     = (iStartCh * 8 + iK) % iTabLen
        iStepInB = iK % 8
        iMidi    table iIdx, iTab
        iMidi    = iMidi + iTransp

        ; In fragile mode (2), skip inner steps so the box breathes and hesitates
        iPlay = 1
        if (iMode == 2) then
            if (iStepInB == 1 || iStepInB == 4 || iStepInB == 5 || iStepInB == 7) then
                iPlay = 0
            endif
        endif

        if (iPlay > 0 && iMidi > 0) then
            ; Subtle clockwork micro-timing humanization
            iWhen = iK * iStepSec + rnd(0.010)
            ; Pitch-correlated stereo shimmer
            iPan  = limit((iMidi - 74) * 0.045, -0.52, 0.52)

            ; Expressive phrasing contour across the 8-step bar
            iAccent = 0.82
            if (iStepInB == 0) then
                iAccent = 1.00
            elseif (iStepInB == 3) then
                iAccent = 1.06
            elseif (iStepInB == 6) then
                iAccent = 0.90
            endif
            iNv = iVel * iAccent * (0.94 + rnd(0.10))

            if (iStepInB == 0 || iStepInB == 2 || iStepInB == 3 || iStepInB == 6) then
                ; Crystalline FM music-box bell + subtle resonant tine body
                schedule "FMGlassBell", iWhen, 1.8, iMidi, iNv * 0.78, iPan, 2.0
                schedule "ModeChime",   iWhen, 1.7, iMidi, iNv * 0.52, -iPan * 0.55, 138
            else
                ; Delicate inner resonance alternating modal tine and glassy harmonic
                schedule "ModeChime",   iWhen, 1.6, iMidi, iNv * 0.62, iPan, 124
                schedule "FMGlassBell", iWhen, 1.5, iMidi, iNv * 0.34, -iPan * 0.4, 3.0
            endif

            ; Ornate mode (1) adds sparkling 16th-note music-box grace twinkles
            if (iMode == 1 && (iStepInB == 3 || iStepInB == 6)) then
                iGraceWhen = iWhen + iStepSec * 0.5
                if (iGraceWhen < p3 - 0.05) then
                    schedule "FMGlassBell", iGraceWhen, 1.5, iMidi + 12, iNv * 0.26, -iPan * 0.75, 2.0
                endif
            endif
        endif

        iK += 1
    od
    turnoff
endin

</CsInstruments>
<CsScore>
t 0 84

; ============================================================================
; SECTION I: LONELY MUSIC-BOX INTRO (Beats 0-32 | 0:00-0:23)
; Solo music box echoing across a ruined hall; ghostly pad whispers enter late
; ============================================================================
i "Macro" 0 32 0.48 0.64

; Solo music-box ostinato (1 full 8-chord cycle)
i "MusicBoxSeq" 0 32 20 0.44 0 0 0

; Faint, ghostly ruined-city choir breaths emerging in the second half
;   WaveSeqPad: p4=midi, p5=vel, p6=pan, p7=baseCut
i "WaveSeqPad" 16 12 76 0.28 -0.45  900     ; E5 whisper over Am9 -> G6
i "WaveSeqPad" 20 12 71 0.28  0.48  920     ; B4 halo over G6 -> Fmaj7
i "WaveSeqPad" 24  8 69 0.30 -0.25  950     ; A4 over Fmaj7 -> E7
i "WaveSeqPad" 28  4 68 0.34  0.30 1000     ; G#4 poignant leading tone on E7

; Barely-there SubDrone breath hinting at the weight beneath
i "SubDrone"   16  8 33 0.42                ; A1 whisper
i "SubDrone"   28  4 28 0.48                ; E1 whisper

; ============================================================================
; SECTION II: ETHEREAL PAD EMERGENCE (Beats 32-64 | 0:23-0:46)
; Warm WaveSeqPad choir bed + deep SubDrone roots join the steady music box
; ============================================================================
i "Macro" 32 32 0.64 0.84

; Steady music-box ostinato
i "MusicBoxSeq" 32 32 20 0.42 0 0 0

; Warm WaveSeqPad progression (4 beats/chord = 32 beats)
;   ChordVoiceSeq: p4="Instr", p5=tab, p6=beatsPerChord, p7=vel, p8=toneHz
i "ChordVoiceSeq" 32 32 "WaveSeqPad" 10 4 0.56 1080

; Deep breathing SubDrone roots across all 8 chords
i "SubBassSeq"    32 32 10 4 0.78 0

; Tender answering bell sighs at phrase cadences
;   FMGlassBell: p4=midi, p5=vel, p6=pan, p7=modRatio
;   ModeChime:   p4=midi, p5=vel, p6=pan, p7=decayQ
i "FMGlassBell" 44.0 3.4 81 0.42  0.38 2.0  ; A5 on E7sus4
i "FMGlassBell" 46.5 3.2 76 0.36 -0.32 2.0  ; E5
i "ModeChime"   56.0 3.0 81 0.42  0.45 140  ; A5 on Fmaj7
i "FMGlassBell" 60.0 3.6 80 0.44 -0.28 2.0  ; G#5 on E7
i "FMGlassBell" 62.5 3.2 76 0.38  0.35 3.0  ; E5

; ============================================================================
; SECTION III: LUMINOUS CHOIR & SHIMMER SWELL (Beats 64-128 | 0:46-1:31)
; Expanding choir harmonies, ornate music-box sparkles, first upper melody
; ============================================================================
i "Macro"  64 48 0.84 1.06
i "Macro" 112 16 1.06 0.78

; Ornate music-box ostinato (2 full cycles = 64 beats)
i "MusicBoxSeq"   64 64 20 0.40 1 0 0

; Lush main WaveSeqPad bed
i "ChordVoiceSeq" 64 64 "WaveSeqPad" 10 4 0.68 1520

; Deep SubDrone foundation
i "SubBassSeq"    64 64 10 4 0.90 0

; High ethereal soprano choir pedal tones swimming in shimmer reverb (64-96)
i "WaveSeqPad"  64  8 76 0.40 -0.58 1750    ; E5 (Am9 -> Fmaj7)
i "WaveSeqPad"  72  8 77 0.40  0.55 1800    ; F5 -> E5 tension (Dm9 -> E7sus4)
i "WaveSeqPad"  76  4 76 0.40  0.42 1850    ; E5
i "WaveSeqPad"  80  8 83 0.38 -0.48 1950    ; B5 (Am9 -> G6)
i "WaveSeqPad"  88  4 81 0.40  0.50 1900    ; A5 (Fmaj7)
i "WaveSeqPad"  92  4 80 0.44 -0.35 1950    ; G#5 (E7)

; Haunting upper melodic theme (Cycle 2: Beats 96-128)
; Phrase A: Am9 -> Fmaj7 -> Dm9 -> E7sus4
i "FMGlassBell"  96.0 3.4 81 0.50 -0.20 2.0 ; A5
i "ModeChime"    96.0 2.8 81 0.38  0.25 145
i "FMGlassBell"  98.5 2.4 83 0.46  0.22 2.0 ; B5
i "FMGlassBell"  99.5 3.6 84 0.52 -0.15 2.0 ; C6 (over Fmaj7)
i "FMGlassBell" 102.0 3.0 81 0.44  0.30 2.0 ; A5
i "FMGlassBell" 104.0 3.6 77 0.48 -0.35 2.0 ; F5 (over Dm9)
i "ModeChime"   104.0 3.0 77 0.38  0.35 140
i "FMGlassBell" 106.5 2.8 79 0.44  0.28 2.0 ; G5
i "FMGlassBell" 108.0 4.0 76 0.50 -0.18 2.0 ; E5 (over E7sus4)
i "WaveSeqPad"  108.0 4.0 81 0.40  0.40 2000 ; A5 choir halo

; Phrase B: Am9 -> G6 -> Fmaj7 -> E7
i "FMGlassBell" 112.0 3.4 81 0.50  0.18 2.0 ; A5
i "ModeChime"   112.0 2.8 81 0.38 -0.22 145
i "FMGlassBell" 114.5 2.6 83 0.46 -0.25 2.0 ; B5
i "FMGlassBell" 116.0 3.6 86 0.52  0.22 2.0 ; D6 (over G6)
i "FMGlassBell" 118.5 3.0 83 0.44 -0.30 2.0 ; B5
i "FMGlassBell" 120.0 3.6 84 0.50  0.15 2.0 ; C6 (over Fmaj7)
i "FMGlassBell" 122.0 3.0 81 0.44 -0.20 2.0 ; A5
i "FMGlassBell" 124.0 4.2 80 0.48  0.28 2.0 ; G#5 (over E7)
i "ModeChime"   124.0 3.4 80 0.36 -0.28 150
i "FMGlassBell" 126.5 3.6 76 0.38  0.00 2.0 ; E5 gentle descent

; ============================================================================
; SECTION IV: QUIET FRAGILE BREAKDOWN (Beats 128-160 | 1:31-1:54)
; Sub drops out; sparse hesitating music box & glassy upper dyads in space
; ============================================================================
i "Macro" 128 16 0.78 0.50
i "Macro" 144 16 0.50 0.90

; Fragile half-density music box (mode 2)
i "MusicBoxSeq"   128 32 20 0.36 2 0 0

; Translucent 3-voice upper choir dyads (no low weight)
i "ChordVoiceSeq" 128 32 "WaveSeqPad" 12 4 0.38 1250

; SubDrone stays silent 128-144, then gently returns 144-160 to build tension
i "SubBassSeq"    144 16 10 4 0.72 4

; Aching solitary bell line climbing out of the stillness (144-160)
i "FMGlassBell" 146.0 3.6 76 0.40 -0.35 2.0 ; E5
i "FMGlassBell" 150.0 3.6 79 0.44  0.32 2.0 ; G5
i "FMGlassBell" 152.0 3.8 81 0.46 -0.22 2.0 ; A5 (over Fmaj7)
i "FMGlassBell" 154.5 3.2 83 0.46  0.28 2.0 ; B5
i "FMGlassBell" 156.0 4.2 84 0.50 -0.15 2.0 ; C6 (over E7)
i "FMGlassBell" 158.0 3.4 83 0.46  0.22 2.0 ; B5
i "FMGlassBell" 159.0 3.4 80 0.48 -0.20 2.0 ; G#5 leading straight into climax

; ============================================================================
; SECTION V: TRAGIC SOARING CLIMAX (Beats 160-224 | 1:54-2:40)
; Huge ethereal choir swells, full SubDrone, clockwork box & soaring lead line
; ============================================================================
i "Macro" 160 40 0.90 1.18
i "Macro" 200 24 1.18 0.76

; Relentless ornate music-box ostinato underneath
i "MusicBoxSeq"   160 64 20 0.42 1 0 0

; Dual WaveSeqPad choir layers: warm mid bed + luminous high choir voicing
i "ChordVoiceSeq" 160 64 "WaveSeqPad" 10 4 0.64 1750
i "ChordVoiceSeq" 160 64 "WaveSeqPad" 11 4 0.50 2250

; Deep, resonant SubDrone foundation
i "SubBassSeq"    160 64 10 4 1.00 0

; Soaring choir soprano counter-line (Cycle 1: 160-192)
i "WaveSeqPad" 160 8 84 0.42 -0.45 2300     ; C6
i "WaveSeqPad" 168 4 86 0.42  0.48 2350     ; D6 (Dm9)
i "WaveSeqPad" 172 4 83 0.42 -0.42 2300     ; B5 (E7sus4)
i "WaveSeqPad" 176 8 84 0.44  0.45 2400     ; C6 (Am9 -> G6)
i "WaveSeqPad" 184 4 81 0.44 -0.48 2300     ; A5 (Fmaj7)
i "WaveSeqPad" 188 4 80 0.48  0.42 2350     ; G#5 (E7)

; Tragic soaring upper melody — Cycle 1 (160-192)
; Am9 -> Fmaj7 -> Dm9 -> E7sus4
i "FMGlassBell" 160.0 4.0 81 0.56 -0.12 2.0 ; A5
i "ModeChime"   160.0 3.2 81 0.44  0.18 150
i "FMGlassBell" 162.0 3.0 84 0.54  0.20 2.0 ; C6
i "FMGlassBell" 164.0 4.0 88 0.60 -0.18 2.0 ; E6 (soaring over Fmaj7)
i "ModeChime"   164.0 3.4 88 0.42  0.22 155
i "FMGlassBell" 166.5 3.0 86 0.52  0.25 2.0 ; D6
i "FMGlassBell" 168.0 4.0 84 0.56 -0.22 2.0 ; C6 (over Dm9)
i "ModeChime"   168.0 3.2 84 0.42  0.26 150
i "FMGlassBell" 170.5 3.0 81 0.48  0.20 2.0 ; A5
i "FMGlassBell" 172.0 4.2 83 0.56 -0.15 2.0 ; B5 (over E7sus4)
i "FMGlassBell" 174.5 3.2 81 0.48  0.24 2.0 ; A5

; Am9 -> G6 -> Fmaj7 -> E7
i "FMGlassBell" 176.0 4.0 84 0.56  0.15 2.0 ; C6
i "ModeChime"   176.0 3.2 84 0.44 -0.20 150
i "FMGlassBell" 178.5 3.0 83 0.52 -0.22 2.0 ; B5
i "FMGlassBell" 180.0 4.0 86 0.60  0.18 2.0 ; D6 (over G6)
i "ModeChime"   180.0 3.4 86 0.42 -0.24 155
i "FMGlassBell" 182.5 3.0 83 0.52 -0.18 2.0 ; B5
i "FMGlassBell" 184.0 4.2 88 0.60  0.12 2.0 ; E6 (over Fmaj7)
i "FMGlassBell" 186.5 3.2 84 0.52 -0.22 2.0 ; C6
i "FMGlassBell" 188.0 4.4 83 0.56  0.20 2.0 ; B5 (over E7)
i "FMGlassBell" 190.0 3.6 80 0.52 -0.16 2.0 ; G#5

; Emotional Apex — Cycle 2 (192-224): Choir & melody reach highest cry, then descend
i "WaveSeqPad" 192 8 88 0.42 -0.50 2500     ; E6 luminous high choir peak
i "WaveSeqPad" 200 8 86 0.38  0.50 2400     ; D6
i "WaveSeqPad" 208 8 84 0.34 -0.45 2150     ; C6
i "WaveSeqPad" 216 8 80 0.30  0.42 1900     ; G#5

; Apex melody
i "FMGlassBell" 192.0 4.4 88 0.60 -0.10 2.0 ; E6
i "ModeChime"   192.0 3.6 88 0.44  0.16 160
i "FMGlassBell" 194.5 3.2 86 0.54  0.22 2.0 ; D6
i "FMGlassBell" 196.0 4.4 88 0.60 -0.18 2.0 ; E6 (Fmaj7)
i "FMGlassBell" 198.0 3.6 91 0.54  0.20 2.0 ; G6 crystalline zenith
i "FMGlassBell" 200.0 4.4 89 0.56 -0.20 2.0 ; F6 (Dm9)
i "ModeChime"   200.0 3.4 89 0.38  0.24 155
i "FMGlassBell" 202.0 3.6 88 0.54  0.18 2.0 ; E6
i "FMGlassBell" 204.0 4.4 86 0.54 -0.16 2.0 ; D6 (E7sus4)
i "FMGlassBell" 206.0 3.8 83 0.48  0.22 2.0 ; B5

; Poignant descent back to earth (208-224)
i "FMGlassBell" 208.0 4.0 84 0.50 -0.18 2.0 ; C6 (Am9)
i "FMGlassBell" 210.5 3.4 81 0.46  0.20 2.0 ; A5
i "FMGlassBell" 212.0 4.0 83 0.46 -0.22 2.0 ; B5 (G6)
i "FMGlassBell" 214.5 3.4 79 0.44  0.24 2.0 ; G5
i "FMGlassBell" 216.0 4.2 81 0.46 -0.15 2.0 ; A5 (Fmaj7)
i "FMGlassBell" 218.5 3.6 76 0.40  0.18 2.0 ; E5
i "FMGlassBell" 220.0 4.4 80 0.44 -0.20 2.0 ; G#5 (E7)
i "FMGlassBell" 222.5 3.8 76 0.38  0.15 2.0 ; E5

; ============================================================================
; SECTION VI: SOLO MUSIC-BOX WIND-DOWN & SHIMMER DECAY (Beats 224-272 | 2:40-3:14)
; Choir & sub dissolve away; lonely music box winds down into the shimmer hall
; ============================================================================
i "Macro" 224 38 0.76 0.34

; Final fading SubDrone + whisper pad on Am9 -> Fmaj7 only (224-232)
i "SubDrone"   224 6 33 0.56                ; A1 fading out
i "WaveSeqPad" 224 8 64 0.36 -0.45 1050     ; E4 dissolving
i "WaveSeqPad" 224 8 71 0.32  0.42 1080     ; B4 dissolving
i "WaveSeqPad" 225 7 72 0.28  0.05 1100     ; C5 dissolving

; Solo music box returns (224-240 full delicate, 240-248 fragile half-density)
i "MusicBoxSeq" 224 16 20 0.40 0 0 0
i "MusicBoxSeq" 240  8 20 0.34 2 4 0

; Hand-placed ritardando final music-box notes resolving to open Am9 halo
i "FMGlassBell" 248.0 3.6 69 0.38 -0.24 2.0 ; A4
i "ModeChime"   248.0 3.0 69 0.28  0.20 135
i "FMGlassBell" 249.2 3.6 76 0.34  0.18 2.0 ; E5
i "FMGlassBell" 250.6 3.8 83 0.32 -0.20 2.0 ; B5
i "ModeChime"   250.6 3.2 83 0.24  0.22 140
i "FMGlassBell" 252.2 4.4 84 0.30  0.12 2.0 ; C6
i "FMGlassBell" 254.2 5.2 81 0.26  0.00 2.0 ; A5 final solitary chime

; Empty beats 255-272 (~12s) for natural transegr + delay + shimmer hall decay
e 272
</CsScore>
</CsoundSynthesizer>
