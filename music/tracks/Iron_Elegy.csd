; @meta title: Iron Elegy
; @meta genre: Orchestral Elegy / Anime Score
; @meta style: lofi
; @meta bpm: 88
; @meta key: Dm
; @meta source: Iron_Elegy.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_lofi.inc"

; ============================================================================
; Concert Hall Global Mix Profile (272 beats @ 88 BPM = 185.45s / 3:05)
; Sweeping 3/4 Russian minor orchestral elegy — clean concert hall acoustics,
; zero tape wow/dust, zero sidechain ducking.
; ============================================================================
giBPM           = 88
gkSideEns       = 0.0
gkSideBass      = 0.0
gkDelaySec      = 0.3409               ; 8th note @ 88 BPM (subtle hall ER only)
gkDelayFb       = 0.14
gkRevDecay      = 0.91
gkRevDamp       = 5200
gkTapeWow       = 0.0
gkTapeDust      = 0.0
gkTapeFadeStart = 9999.0
gkStyleLp       = 16000

; Rich woody grand piano harmonic wavetables (body + hammer-bright overtones)
giPianoBody ftgen 0, 0, 16384, 10, \
    1.00, 0.56, 0.32, 0.20, 0.12, 0.075, 0.045, 0.025, 0.014, 0.008

giPianoBright ftgen 0, 0, 16384, 10, \
    0.45, 0.72, 0.64, 0.48, 0.34, 0.24, 0.16, 0.11, 0.075, 0.050, 0.032, 0.020

; ============================================================================
; Orchestral Instruments
; ============================================================================

; ----------------------------------------------------------------------------
; ConcertPiano - Rich, woody acoustic grand piano
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = brightness (0.5..1.6)
; ----------------------------------------------------------------------------
instr ConcertPiano
    iMidi   = p4
    iFreq   = cpsmidinn(iMidi)
    iVel    = limit(p5, 0.02, 1.0)
    iPan    = p6
    iBright = (p7 > 0.1 ? p7 : 1.0)

    ; Register scaling: bass rings longer & warmer, treble decays quicker
    iReg    = limit((iMidi - 36.0) / 48.0, 0.0, 1.0)
    iDec    = (4.6 - 2.4 * iReg) * max(0.45, min(1.35, p3 * 0.55))
    iAtk    = 0.004 + (1.0 - iVel) * 0.006

    ; Three slightly detuned unison strings (authentic grand piano trichord)
    iDet1   = semitone(-0.011 + rnd(0.004))
    iDet2   = semitone( 0.013 - rnd(0.004))
    aStr1   oscili 0.44, iFreq,         giPianoBody
    aStr2   oscili 0.30, iFreq * iDet1, giPianoBody
    aStr3   oscili 0.30, iFreq * iDet2, giPianoBody

    ; Hammer-struck upper harmonics with slight string stiffness
    aHrm    oscili 0.34, iFreq * (1.0005 + 0.0008 * iReg), giPianoBright
    kHrmEnv expseg 0.001, iAtk, 1.0, max(0.18, iDec * 0.32), 0.025, max(0.15, p3), 0.004

    ; Tactile felt-hammer & wooden soundboard strike transient
    aNoise  pinker
    aHammer butterbp aNoise, 480 + 950 * iReg, 420
    kHamEnv expseg 0.001, 0.003, 1.0, 0.026, 0.001, max(0.05, p3), 0.0005
    aKnock  = aHammer * kHamEnv * (0.28 + 0.42 * iVel)

    ; Natural piano amplitude envelope (fast attack, two-stage acoustic decay)
    kAmpEnv expseg 0.001, iAtk, 1.0, max(0.25, iDec * 0.55), 0.32, max(0.25, iDec), 0.018
    kRel    linsegr 1.0, max(0.05, p3), 1.0, 0.48, 0.0

    ; Dynamic lowpass: hammer strike opens filter, decays into warm woody body
    iCutHi  = limit((950 + 3600 * iVel * iBright + 1400 * iReg) * i(gkMacro), 650, 7600)
    iCutLo  = limit(380 + 520 * iReg, 380, 1400)
    kCut    expseg iCutHi, max(0.12, iDec * 0.42), iCutLo, max(0.15, p3), iCutLo * 0.72

    aRaw    = (aStr1 + aStr2 + aStr3) * kAmpEnv + aHrm * kHrmEnv * (0.45 + 0.55 * iVel) + aKnock
    aFilt   butterlp aRaw, kCut
    ; Woody grand piano soundboard warmth (240 Hz low-mid bloom)
    aBody   pareq aFilt, 240, ampdb(2.8), 0.85, 0
    aOut    = aBody * kRel * iVel * 0.42

    ; Subtle pitch-based stereo image blended with explicit pan
    iStPan  = limit(iPan * 0.65 + (iReg - 0.5) * 0.45, -0.78, 0.78)
    aL, aR  pan2 aOut, (iStPan + 1.0) * 0.5

    ; Send low register warmly into bass bus, full body to dry + concert hall
    aLow    butterlp aOut, 210
    gaBassL += aLow * 0.24
    gaBassR += aLow * 0.24
    gaDryL  += aL * 0.72
    gaDryR  += aR * 0.72
    gaEnsL  += aL * 0.14
    gaEnsR  += aR * 0.14
    gaRevL  += aL * 0.62
    gaRevR  += aR * 0.62
endin

; ----------------------------------------------------------------------------
; WeepingViolin - Deeply expressive solo violin with body formants,
;                 bow-rosin texture, slow portamento & 5.5 Hz vibrato
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = prevMidi (0=none)
; ----------------------------------------------------------------------------
instr WeepingViolin
    iFreq   = cpsmidinn(p4)
    iVel    = limit(p5, 0.05, 1.0)
    iPan    = p6
    iPrev   = (p7 > 20 ? cpsmidinn(p7) : iFreq)

    ; Expressive Russian string portamento when slurring from previous note
    iGlide  = (p7 > 20 && p7 != p4 ? 0.085 : 0.005)
    kBaseF  expseg iPrev, iGlide, iFreq, max(0.05, p3), iFreq

    ; Heartfelt 5.5 Hz vibrato blooming in gracefully after the bow settles
    kVibDel linseg 0.0, min(0.24, p3 * 0.30), 0.0, min(0.32, p3 * 0.35), 1.0, max(0.05, p3), 1.0
    kVibRat lfo 0.22, 0.7, 0
    kVib    oscili 0.0135 * kVibDel * (0.78 + 0.30 * iVel), 5.48 + kVibRat, giSine
    kPitch  = kBaseF * (1.0 + kVib)

    ; Expressive bow-pressure envelope with tender swell & smooth release
    iAtk    = min(0.14, p3 * 0.24)
    iSwell  = min(0.35, p3 * 0.38)
    kBow    linsegr 0.0, iAtk, 0.84, iSwell, 1.0, max(0.05, p3 - iAtk - iSwell), 0.88, 0.34, 0.0

    ; Bowed sawtooth core + subtle warm harmonic reinforcement
    aSaw    vco2 0.72, kPitch, 0
    aTri    vco2 0.22, kPitch, 12

    ; Subtle bow-rosin hair noise gripping the string
    aNoise  pinker
    aRosin  butterbp aNoise, 3100, 1800
    aRosin  = aRosin * (0.045 + 0.035 * kBow) * kBow

    aStr    = (aSaw + aTri) * kBow + aRosin

    ; Violin acoustic body resonances: 280 Hz (A0 air), 520 Hz (B1 wood), 2400 Hz (bridge)
    aRes1   reson aStr, 280,  68, 1
    aRes2   reson aStr, 520, 115, 1
    aRes3   reson aStr, 2400, 520, 1

    aBody   = aStr * 0.42 + aRes1 * 0.28 + aRes2 * 0.36 + aRes3 * 0.24
    ; Dynamic bow brightness (gentle swell with bow pressure)
    kCut    = limit((1900 + 2800 * iVel * kBow) * gkMacro, 900, 6200)
    aBody   butterlp aBody, kCut
    aBody   butterhp aBody, 185

    aOut    = tanh(aBody * 1.15) * iVel * 0.45

    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL  += aL * 0.76
    gaDryR  += aR * 0.76
    gaDelL  += aL * 0.14
    gaDelR  += aR * 0.14
    gaRevL  += aL * 0.86
    gaRevR  += aR * 0.86
endin

; ----------------------------------------------------------------------------
; CelloLine - Rich, aching solo cello counter-melody
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = prevMidi (0=none)
; ----------------------------------------------------------------------------
instr CelloLine
    iFreq   = cpsmidinn(p4)
    iVel    = limit(p5, 0.05, 1.0)
    iPan    = p6
    iPrev   = (p7 > 20 ? cpsmidinn(p7) : iFreq)

    iGlide  = (p7 > 20 && p7 != p4 ? 0.105 : 0.005)
    kBaseF  expseg iPrev, iGlide, iFreq, max(0.05, p3), iFreq

    ; Warm 5.0 Hz cello vibrato with natural delayed bloom
    kVibDel linseg 0.0, min(0.28, p3 * 0.32), 0.0, min(0.34, p3 * 0.34), 1.0, max(0.05, p3), 1.0
    kVib    oscili 0.0115 * kVibDel, 5.05, giSine
    kPitch  = kBaseF * (1.0 + kVib)

    iAtk    = min(0.18, p3 * 0.26)
    iSw     = min(0.40, p3 * 0.36)
    kBow    linsegr 0.0, iAtk, 0.86, iSw, 1.0, max(0.05, p3 - iAtk - iSw), 0.90, 0.42, 0.0

    aSaw    vco2 0.70, kPitch, 0
    aSub    oscili 0.26, kPitch, giSine
    aNoise  pinker
    aRosin  butterbp aNoise, 1650, 950
    aStr    = (aSaw + aSub) * kBow + aRosin * 0.032 * kBow

    ; Cello wooden body resonances: 130 Hz (A0), 260 Hz (B1), 860 Hz, 1850 Hz
    aRes1   reson aStr, 130,  38, 1
    aRes2   reson aStr, 260,  72, 1
    aRes3   reson aStr, 860, 220, 1
    aRes4   reson aStr, 1850, 420, 1

    aBody   = aStr * 0.44 + aRes1 * 0.26 + aRes2 * 0.34 + aRes3 * 0.22 + aRes4 * 0.14
    kCut    = limit((1100 + 1700 * iVel * kBow) * gkMacro, 550, 3800)
    aBody   butterlp aBody, kCut
    aBody   butterhp aBody, 60

    aOut    = tanh(aBody * 1.12) * iVel * 0.46

    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    aLow    butterlp aOut, 180
    gaBassL += aLow * 0.42
    gaBassR += aLow * 0.42
    gaDryL  += aL * 0.66
    gaDryR  += aR * 0.66
    gaEnsL  += aL * 0.22
    gaEnsR  += aR * 0.22
    gaRevL  += aL * 0.76
    gaRevR  += aR * 0.76
endin

; ----------------------------------------------------------------------------
; StringEnsemble - Lush, swelling orchestral string section (Solina + Hall)
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = baseCut (default 2400)
; ----------------------------------------------------------------------------
instr StringEnsemble
    iFreq   = cpsmidinn(p4)
    iVel    = limit(p5, 0.03, 1.0)
    iPan    = p6
    iCut    = (p7 > 250 ? p7 : 2400)

    ; Slow, lush orchestral bow swell
    iAtk    = min(0.65, p3 * 0.38)
    iRel    = 0.72
    kEnv    linsegr 0.0, iAtk, 1.0, max(0.08, p3 - iAtk), 0.92, iRel, 0.0

    ; Three detuned bowed saws with independent organic pitch drift
    kD1     randi 0.0032, 0.85
    kD2     randi 0.0036, 1.12
    kD3     randi 0.0028, 0.67
    kVib    oscili 0.0045, 5.2, giSine

    a1      vco2 0.36, iFreq * (1.0 + kD1 + kVib), 0
    a2      vco2 0.34, iFreq * semitone(-0.07) * (1.0 + kD2), 0
    a3      vco2 0.34, iFreq * semitone( 0.08) * (1.0 + kD3), 0
    aRaw    = a1 + a2 + a3

    ; Warm orchestral string formant shaping
    aF1     reson aRaw, 270,  95, 1
    aF2     reson aRaw, 680, 210, 1
    aF3     reson aRaw, 2200, 620, 1
    aShaped = aRaw * 0.48 + aF1 * 0.24 + aF2 * 0.22 + aF3 * 0.14

    kCut    = limit(iCut * (0.55 + 0.45 * kEnv) * gkMacro, 450, 5800)
    aSig    butterlp aShaped, kCut
    aSig    butterhp aSig, 95

    aOut    = aSig * kEnv * iVel * 0.30

    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    ; Rich stereo ensemble width + deep concert hall reverb
    gaEnsL  += aL * 0.84
    gaEnsR  += aR * 0.84
    gaDryL  += aL * 0.20
    gaDryR  += aR * 0.20
    gaRevL  += aL * 0.78
    gaRevR  += aR * 0.78
endin

; ----------------------------------------------------------------------------
; TimpaniHit - Dramatic orchestral kettle drum strike / roll hit
;   p4 = midi (e.g. 38=D2, 43=G2, 45=A2), p5 = vel, p6 = pan
; ----------------------------------------------------------------------------
instr TimpaniHit
    iFreq   = cpsmidinn(p4)
    iVel    = limit(p5, 0.03, 1.0)
    iPan    = p6

    ; Pitch drop from mallet impact tension
    kPitch  expseg iFreq * 1.12, 0.055, iFreq, max(0.2, p3), iFreq * 0.992

    ; Kettle drum modal overtones (1.0, 1.50, 1.98, 2.44)
    kE1     expseg 0.001, 0.008, 1.0, max(0.45, p3 * 0.85), 0.008
    kE2     expseg 0.001, 0.006, 0.55, 0.55, 0.004, max(0.1, p3), 0.001
    kE3     expseg 0.001, 0.005, 0.30, 0.28, 0.002, max(0.1, p3), 0.001
    kE4     expseg 0.001, 0.004, 0.16, 0.16, 0.001, max(0.1, p3), 0.001

    aM1     oscili kE1, kPitch,        giSine
    aM2     oscili kE2, kPitch * 1.50, giSine
    aM3     oscili kE3, kPitch * 1.98, giSine
    aM4     oscili kE4, kPitch * 2.44, giSine

    ; Soft felt timpani mallet impact
    aN      pinker
    aThump  butterbp aN, 140 + 180 * iVel, 140
    kTE     expseg 0.001, 0.005, 1.0, 0.045, 0.001, max(0.05, p3), 0.0005

    aSig    = (aM1 + aM2 + aM3 + aM4 + aThump * kTE * 0.55)
    aSig    butterlp aSig, 620 + 680 * iVel
    kRel    linsegr 1.0, max(0.1, p3), 1.0, 0.45, 0.0
    aOut    = tanh(aSig * 1.15) * kRel * iVel * 0.52

    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    gaBassL += aOut * 0.65
    gaBassR += aOut * 0.65
    gaDryL  += aL * 0.40
    gaDryR  += aR * 0.40
    gaRevL  += aL * 0.72
    gaRevR  += aR * 0.72
endin

; ============================================================================
; Orchestral Pattern & Phrase Sequencers (3/4 Russian Minor Romance)
; ============================================================================

; ----------------------------------------------------------------------------
; WaltzPianoSeq - Rolling 3/4 Russian romance grand piano arpeggios
;   Chord table rows (6 cols): [bassMidi, n0, n1, n2, n3, n4]
;   p4 = chordTab, p5 = beatsPerBar (3), p6 = vel, p7 = bright,
;   p8 = mode (0=tender 6-eighth roll, 1=delicate high lullaby, 2=grand climax octaves, 3=outro thinning)
; ----------------------------------------------------------------------------
instr WaltzPianoSeq
    iBeatSec = 60.0 / giBPM
    iEighth  = 0.5 * iBeatSec
    iTab     = p4
    iBpb     = (p5 > 0 ? p5 : 3)
    iBarSec  = iBpb * iBeatSec
    iVel     = p6
    iBright  = (p7 > 0.1 ? p7 : 1.0)
    iMode    = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBarSec <= p3 ? iBarSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6

        iBass table iBase + 0, iTab
        iN0   table iBase + 1, iTab
        iN1   table iBase + 2, iTab
        iN2   table iBase + 3, iTab
        iN3   table iBase + 4, iTab
        iN4   table iBase + 5, iTab
        iTop  = (iN4 > 0 ? iN4 : iN3)

        iSteps = int(iDur / iEighth + 0.05)
        iS = 0
        while (iS < iSteps) do
            iSlot = iS % 6
            iMidi = iBass
            iAcc  = 0.82
            iPan  = -0.20

            ; Classic 3/4 rolling Russian romance arpeggio: Bass - 5th - Oct - 3rd - Oct - 5th
            if (iSlot == 0) then
                iMidi = iBass
                iAcc  = 1.00
                iPan  = -0.34
            elseif (iSlot == 1) then
                iMidi = iN0
                iAcc  = 0.74
                iPan  = -0.16
            elseif (iSlot == 2) then
                iMidi = iN1
                iAcc  = 0.80
                iPan  = 0.02
            elseif (iSlot == 3) then
                iMidi = iN2
                iAcc  = 0.88
                iPan  = 0.16
            elseif (iSlot == 4) then
                iMidi = iTop
                iAcc  = 0.82
                iPan  = 0.28
            else
                iMidi = iN1
                iAcc  = 0.70
                iPan  = 0.04
            endif

            iPlay = 1
            if (iMode == 1 && (iSlot == 1 || iSlot == 5)) then
                iPlay = 0
            endif
            if (iMode == 3 && iSlot == 5) then
                iPlay = 0
            endif

            if (iPlay == 1 && iMidi > 0) then
                iShift   = (iMode == 1 && iSlot > 0 ? 12 : 0)
                iHum     = rnd(0.010)
                iWhen    = iT + iS * iEighth + iHum
                if (iWhen < p3 - 0.02) then
                    iNoteDur = (iSlot == 0 ? iBarSec * 0.98 : iBeatSec * 1.45)
                    iNoteDur = min(iNoteDur, p3 - iWhen + 0.45)
                    iFade    = (iMode == 3 ? (1.0 - 0.35 * (iT / max(1.0, p3))) : 1.0)
                    iNv      = iVel * iAcc * iFade * (0.94 + rnd(0.10))
                    schedule "ConcertPiano", iWhen, iNoteDur, iMidi + iShift, iNv, iPan, iBright

                    ; Climax mode: add deep resonant grand piano bass octave + inner chord weight
                    if (iMode == 2 && iSlot == 0 && iBass > 34) then
                        schedule "ConcertPiano", iWhen + 0.005, iBarSec * 1.02, iBass - 12, iNv * 0.68, -0.44, iBright * 0.85
                    endif
                    if (iMode == 2 && iSlot == 3 && iN3 > 0) then
                        schedule "ConcertPiano", iWhen + 0.006, iBeatSec * 1.35, iN3, iNv * 0.72, 0.24, iBright * 1.05
                    endif
                endif
            endif
            iS += 1
        od

        iT   += iBarSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; StringSwellSeq - Lush orchestral StringEnsemble pad following chord tables
;   p4 = chordTab, p5 = beatsPerBar (3), p6 = vel, p7 = baseCut, p8 = octShift
; ----------------------------------------------------------------------------
instr StringSwellSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBarSec  = (p5 > 0 ? p5 : 3) * iBeatSec
    iVel     = p6
    iCut     = (p7 > 250 ? p7 : 2200)
    iOct     = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBarSec <= p3 ? iBarSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6

        ; Contrabass / low cello root support + 4 upper orchestral string voices
        iBass table iBase + 0, iTab
        if (iBass > 0) then
            schedule "StringEnsemble", iT, max(0.35, iDur - 0.02), iBass, iVel * 0.86, -0.48, iCut * 0.75
        endif

        iV = 0
        while (iV < 4) do
            iMidi table iBase + 1 + iV, iTab
            if (iMidi > 0) then
                iPan  = -0.66 + 1.32 * (iV / 3.0)
                iStag = iV * 0.022
                schedule "StringEnsemble", iT + iStag, max(0.35, iDur - 0.03), iMidi + iOct, iVel * 0.90, iPan, iCut
            endif
            iV += 1
        od

        iT   += iBarSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BowedMelodySeq - Expressive phrase sequencer for WeepingViolin / CelloLine / ConcertPiano
;   Table rows (5 cols): [beatPos, midi, durBeats, vel, prevMidi]
;   p4 = "InstrName", p5 = melTab, p6 = loopBeats, p7 = velScale, p8 = pan, p9 = octShift
; ----------------------------------------------------------------------------
instr BowedMelodySeq
    iBeatSec = 60.0 / giBPM
    SInstr   strget p4
    iTab     = p5
    iLoopSec = p6 * iBeatSec
    iVelS    = p7
    iPan     = p8
    iOct     = int(p9)
    iN       = int(ftlen(iTab) / 5)

    iT = 0
    while (iT < p3 - 0.02) do
        iK = 0
        while (iK < iN) do
            iBeat table iK * 5 + 0, iTab
            iMidi table iK * 5 + 1, iTab
            iDurB table iK * 5 + 2, iTab
            iVel  table iK * 5 + 3, iTab
            iPrev table iK * 5 + 4, iTab

            iWhen = iT + iBeat * iBeatSec + rnd(0.008)
            if (iWhen < p3 - 0.02 && iMidi > 0) then
                iDur  = min(iDurB * iBeatSec * 1.04, p3 - iWhen + 0.30)
                iNv   = iVel * iVelS * (0.95 + rnd(0.08))
                iPrSh = (iPrev > 20 ? iPrev + iOct : iPrev)
                schedule SInstr, iWhen, max(0.18, iDur), iMidi + iOct, iNv, iPan, iPrSh
            endif
            iK += 1
        od
        iT += iLoopSec
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; TimpaniRoll - Dramatic orchestral timpani crescendo roll into climax/cadence
;   p4 = midi, p5 = startVel, p6 = endVel, p7 = pan
; ----------------------------------------------------------------------------
instr TimpaniRoll
    iMidi = p4
    iV0   = p5
    iV1   = p6
    iPan  = p7
    iStep = 0.088    ; ~11 strokes/sec orchestral timpani roll

    iT = 0
    iK = 0
    while (iT < p3 - 0.03) do
        iU   = limit(iT / max(0.1, p3), 0.0, 1.0)
        iVel = iV0 + (iV1 - iV0) * (iU * iU)
        iAlt = (iK % 2 == 0 ? 1.0 : 0.88)
        schedule "TimpaniHit", iT + rnd(0.006), 0.55, iMidi, iVel * iAlt, iPan + (iK % 2 == 0 ? -0.04 : 0.04)
        iT += iStep
        iK += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; TimpaniClimaxSeq - Subtle dramatic orchestral timpani downbeat punctuation
;   p4 = chordTab, p5 = beatsPerBar (3), p6 = vel
; ----------------------------------------------------------------------------
instr TimpaniClimaxSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBarSec  = (p5 > 0 ? p5 : 3) * iBeatSec
    iVel     = p6
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iCh   = iIdx % iNumCh
        iRoot table iCh * 6, iTab
        ; Accent structural bars (1, 3, 5, 7) with deep resonant timpani swells
        if (iIdx % 2 == 0) then
            schedule "TimpaniHit", iT, iBarSec * 1.15, iRoot, iVel, -0.18
        endif
        ; Add soft anticipatory pickup before bar 5 and bar 1
        if ((iIdx % 4 == 3) && (iT + iBarSec * 0.66 < p3)) then
            schedule "TimpaniHit", iT + iBarSec * 0.66, iBeatSec * 0.9, iRoot, iVel * 0.52, -0.14
        endif
        iT   += iBarSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; FinalResolve - Fragile solo ConcertPiano + sustained Dm string whisper
;                decaying cleanly into the concert hall (tail < -38 dB)
; ----------------------------------------------------------------------------
instr FinalResolve
    iBeatSec = 60.0 / giBPM

    ; Solitary warm cello D2 sigh
    schedule "CelloLine", 0.00, iBeatSec * 6.0, 38, 0.38, -0.22, 40

    ; Final sustained Dm orchestral string whisper
    schedule "StringEnsemble", 0.00, iBeatSec * 5.8, 50, 0.22, -0.58, 1450
    schedule "StringEnsemble", 0.04, iBeatSec * 5.8, 57, 0.21, -0.18, 1450
    schedule "StringEnsemble", 0.08, iBeatSec * 5.8, 62, 0.22,  0.18, 1450
    schedule "StringEnsemble", 0.12, iBeatSec * 5.8, 65, 0.20,  0.58, 1450

    ; Tender hand-rolled ConcertPiano Dm(add9) chord
    schedule "ConcertPiano", 0.00, iBeatSec * 6.8, 38, 0.42, -0.38, 0.85
    schedule "ConcertPiano", 0.10, iBeatSec * 6.6, 45, 0.36, -0.22, 0.88
    schedule "ConcertPiano", 0.20, iBeatSec * 6.4, 50, 0.38, -0.06, 0.92
    schedule "ConcertPiano", 0.31, iBeatSec * 6.2, 53, 0.36,  0.10, 0.96
    schedule "ConcertPiano", 0.43, iBeatSec * 6.0, 57, 0.38,  0.24, 1.00
    schedule "ConcertPiano", 0.56, iBeatSec * 5.8, 62, 0.34,  0.34, 1.05
    schedule "ConcertPiano", 0.72, iBeatSec * 5.6, 64, 0.28,  0.40, 1.08

    ; Final fragile piano sigh: A5 -> F5 -> D5
    schedule "ConcertPiano", iBeatSec * 2.5, iBeatSec * 2.2, 81, 0.26,  0.16, 1.15
    schedule "ConcertPiano", iBeatSec * 3.8, iBeatSec * 2.4, 77, 0.23, -0.08, 1.08
    schedule "ConcertPiano", iBeatSec * 5.0, iBeatSec * 4.2, 74, 0.28,  0.00, 1.00

    turnoff
endin

; ============================================================================
; Musical Tables — Key of D Minor, 3/4 Russian Minor Romance (88 BPM)
; ============================================================================

; Progression A — Aching Russian Harmonic Minor (8 bars = 24 beats):
; Dm -> Gm -> A7 -> Dm -> Bb -> Gm -> E7 -> A7
; Columns: [bassMidi, n0, n1, n2, n3, n4]
giChA ftgen 1, 0, -48, -2, \
    38, 45, 50, 53, 57, 62, \
    43, 50, 55, 58, 62, 67, \
    45, 52, 57, 61, 64, 67, \
    38, 45, 50, 53, 57, 62, \
    46, 53, 58, 62, 65, 69, \
    43, 50, 55, 58, 62, 67, \
    40, 47, 52, 56, 59, 62, \
    45, 52, 57, 61, 64, 67

; Progression B — Heroic / Tragic Lift (8 bars = 24 beats):
; Bb -> C -> F -> Dm -> Gm -> A7 -> Dm -> A7
giChB ftgen 2, 0, -48, -2, \
    46, 53, 58, 62, 65, 69, \
    48, 55, 60, 64, 67, 72, \
    41, 48, 53, 57, 60, 65, \
    38, 45, 50, 53, 57, 62, \
    43, 50, 55, 58, 62, 67, \
    45, 52, 57, 61, 64, 67, \
    38, 45, 50, 53, 57, 62, \
    45, 52, 57, 61, 64, 67

; Progression C — 4-bar Cathartic Release (12 beats):
; Bb -> Gm -> E7 -> A7
giChRel ftgen 3, 0, -24, -2, \
    46, 53, 58, 62, 65, 69, \
    43, 50, 55, 58, 62, 67, \
    40, 47, 52, 56, 59, 62, \
    45, 52, 57, 61, 64, 67

; ----------------------------------------------------------------------------
; Intro / Outro Fragile Piano Right-Hand Lullaby Motif (24 beats over giChA)
; Rows: [beatPos, midi, durBeats, vel, brightOrPrev]
; ----------------------------------------------------------------------------
giMelPianoIntro ftgen 10, 0, -75, -2, \
     0.0, 69, 2.0, 0.62, 1.05, \
     2.0, 70, 1.0, 0.54, 1.05, \
     3.0, 67, 2.0, 0.60, 1.02, \
     5.0, 65, 1.0, 0.52, 1.00, \
     6.0, 64, 2.0, 0.60, 1.02, \
     8.0, 61, 1.0, 0.52, 0.98, \
     9.0, 62, 2.5, 0.64, 1.04, \
    12.0, 74, 2.0, 0.68, 1.12, \
    14.0, 72, 1.0, 0.58, 1.08, \
    15.0, 70, 2.0, 0.62, 1.05, \
    17.0, 69, 1.0, 0.56, 1.02, \
    18.0, 68, 2.0, 0.64, 1.06, \
    20.0, 71, 1.0, 0.58, 1.08, \
    21.0, 69, 2.2, 0.60, 1.02, \
    23.5, 64, 0.5, 0.46, 0.96

; ----------------------------------------------------------------------------
; Violin Theme A — Heartbreaking Russian Minor Elegy (24 beats over giChA)
; Rows: [beatPos, midi, durBeats, vel, prevMidi]
; ----------------------------------------------------------------------------
giVlnA ftgen 11, 0, -105, -2, \
     0.0, 69, 2.0, 0.84,  0, \
     2.0, 70, 0.5, 0.74, 69, \
     2.5, 69, 0.5, 0.72, 70, \
     3.0, 67, 2.0, 0.82, 69, \
     5.0, 70, 1.0, 0.78, 67, \
     6.0, 73, 1.5, 0.88, 70, \
     7.5, 76, 0.5, 0.82, 73, \
     8.0, 74, 1.0, 0.80, 76, \
     9.0, 69, 2.0, 0.84, 74, \
    11.0, 65, 1.0, 0.74, 69, \
    12.0, 74, 2.0, 0.92, 65, \
    14.0, 72, 1.0, 0.80, 74, \
    15.0, 70, 1.5, 0.84, 72, \
    16.5, 69, 0.5, 0.74, 70, \
    17.0, 67, 1.0, 0.76, 69, \
    18.0, 68, 2.0, 0.88, 67, \
    20.0, 71, 1.0, 0.84, 68, \
    21.0, 73, 1.5, 0.90, 71, \
    22.5, 76, 0.5, 0.84, 73, \
    23.0, 74, 0.5, 0.76, 76, \
    23.5, 73, 0.5, 0.72, 74

; ----------------------------------------------------------------------------
; Violin Theme B — Heroic / Tragic Lift (24 beats over giChB)
; ----------------------------------------------------------------------------
giVlnB ftgen 12, 0, -110, -2, \
     0.0, 74, 2.0, 0.90, 73, \
     2.0, 77, 1.0, 0.86, 74, \
     3.0, 76, 1.5, 0.88, 77, \
     4.5, 74, 0.5, 0.78, 76, \
     5.0, 72, 1.0, 0.82, 74, \
     6.0, 81, 2.0, 0.96, 72, \
     8.0, 79, 1.0, 0.86, 81, \
     9.0, 77, 1.5, 0.90, 79, \
    10.5, 76, 0.5, 0.80, 77, \
    11.0, 74, 1.0, 0.84, 76, \
    12.0, 79, 2.0, 0.92, 74, \
    14.0, 77, 1.0, 0.84, 79, \
    15.0, 76, 1.5, 0.90, 77, \
    16.5, 73, 0.5, 0.80, 76, \
    17.0, 69, 1.0, 0.78, 73, \
    18.0, 74, 2.0, 0.88, 69, \
    20.0, 72, 1.0, 0.78, 74, \
    21.0, 73, 1.5, 0.86, 72, \
    22.5, 74, 0.5, 0.80, 73, \
    23.0, 76, 0.5, 0.84, 74, \
    23.5, 79, 0.5, 0.82, 76, \
    23.8, 77, 0.2, 0.65, 79

; ----------------------------------------------------------------------------
; Violin Climax A — Soaring High Peak (24 beats over giChA, octave passion)
; ----------------------------------------------------------------------------
giVlnClimaxA ftgen 13, 0, -105, -2, \
     0.0, 81, 2.0, 0.96, 77, \
     2.0, 82, 0.5, 0.88, 81, \
     2.5, 81, 0.5, 0.86, 82, \
     3.0, 79, 2.0, 0.92, 81, \
     5.0, 82, 1.0, 0.90, 79, \
     6.0, 85, 1.5, 0.98, 82, \
     7.5, 88, 0.5, 0.94, 85, \
     8.0, 86, 1.0, 0.92, 88, \
     9.0, 81, 2.0, 0.94, 86, \
    11.0, 77, 1.0, 0.84, 81, \
    12.0, 86, 2.0, 1.00, 77, \
    14.0, 84, 1.0, 0.90, 86, \
    15.0, 82, 1.5, 0.92, 84, \
    16.5, 81, 0.5, 0.84, 82, \
    17.0, 79, 1.0, 0.86, 81, \
    18.0, 80, 2.0, 0.96, 79, \
    20.0, 83, 1.0, 0.94, 80, \
    21.0, 85, 1.5, 0.98, 83, \
    22.5, 88, 0.5, 0.96, 85, \
    23.0, 86, 0.5, 0.88, 88, \
    23.5, 85, 0.5, 0.86, 86

; ----------------------------------------------------------------------------
; Violin Cathartic Release (12 beats over giChRel: Bb -> Gm -> E7 -> A7)
; ----------------------------------------------------------------------------
giVlnRel ftgen 14, 0, -45, -2, \
     0.0, 86, 2.0, 0.92, 85, \
     2.0, 81, 1.0, 0.82, 86, \
     3.0, 79, 2.0, 0.84, 81, \
     5.0, 74, 1.0, 0.76, 79, \
     6.0, 76, 2.0, 0.82, 74, \
     8.0, 71, 1.0, 0.74, 76, \
     9.0, 73, 1.5, 0.78, 71, \
    10.5, 69, 1.0, 0.68, 73, \
    11.5, 64, 0.5, 0.58, 69

; ----------------------------------------------------------------------------
; Cello Counter-Melody A — Rich Aching Russian Cello Line (24 beats over giChA)
; ----------------------------------------------------------------------------
giCelloA ftgen 20, 0, -75, -2, \
     0.0, 50, 2.0, 0.82,  0, \
     2.0, 53, 1.0, 0.76, 50, \
     3.0, 55, 2.0, 0.84, 53, \
     5.0, 58, 1.0, 0.80, 55, \
     6.0, 57, 2.0, 0.86, 58, \
     8.0, 55, 1.0, 0.76, 57, \
     9.0, 53, 2.0, 0.84, 55, \
    11.0, 50, 1.0, 0.74, 53, \
    12.0, 58, 2.0, 0.88, 50, \
    14.0, 57, 1.0, 0.80, 58, \
    15.0, 55, 2.0, 0.84, 57, \
    17.0, 53, 1.0, 0.76, 55, \
    18.0, 52, 2.0, 0.86, 53, \
    20.0, 56, 1.0, 0.82, 52, \
    21.0, 57, 2.5, 0.88, 56

; ----------------------------------------------------------------------------
; Cello Counter-Melody B — Sweeping Lift Counter-Line (24 beats over giChB)
; ----------------------------------------------------------------------------
giCelloB ftgen 21, 0, -75, -2, \
     0.0, 58, 2.0, 0.86, 57, \
     2.0, 62, 1.0, 0.82, 58, \
     3.0, 60, 2.0, 0.86, 62, \
     5.0, 55, 1.0, 0.78, 60, \
     6.0, 57, 2.0, 0.88, 55, \
     8.0, 60, 1.0, 0.82, 57, \
     9.0, 62, 2.0, 0.88, 60, \
    11.0, 57, 1.0, 0.78, 62, \
    12.0, 55, 2.0, 0.86, 57, \
    14.0, 58, 1.0, 0.82, 55, \
    15.0, 61, 2.0, 0.90, 58, \
    17.0, 57, 1.0, 0.80, 61, \
    18.0, 53, 2.0, 0.84, 57, \
    20.0, 50, 1.0, 0.76, 53, \
    21.0, 52, 2.5, 0.84, 50

; ----------------------------------------------------------------------------
; Solitary Interlude Cello Solo — Intimate Sigh (24 beats over giChA)
; ----------------------------------------------------------------------------
giCelloSolo ftgen 22, 0, -80, -2, \
     0.0, 57, 2.5, 0.80,  0, \
     2.5, 58, 0.5, 0.72, 57, \
     3.0, 55, 2.0, 0.78, 58, \
     5.0, 53, 1.0, 0.70, 55, \
     6.0, 52, 2.0, 0.80, 53, \
     8.0, 49, 1.0, 0.72, 52, \
     9.0, 50, 2.5, 0.82, 49, \
    12.0, 62, 2.0, 0.86, 50, \
    14.0, 60, 1.0, 0.78, 62, \
    15.0, 58, 2.0, 0.82, 60, \
    17.0, 55, 1.0, 0.74, 58, \
    18.0, 56, 2.0, 0.84, 55, \
    20.0, 59, 1.0, 0.80, 56, \
    21.0, 61, 1.5, 0.86, 59, \
    22.5, 57, 1.0, 0.74, 61, \
    23.5, 52, 0.5, 0.66, 57

; ----------------------------------------------------------------------------
; Cello Cathartic Release (12 beats over giChRel)
; ----------------------------------------------------------------------------
giCelloRel ftgen 23, 0, -40, -2, \
     0.0, 58, 2.0, 0.84, 57, \
     2.0, 53, 1.0, 0.76, 58, \
     3.0, 55, 2.0, 0.80, 53, \
     5.0, 50, 1.0, 0.72, 55, \
     6.0, 52, 2.0, 0.78, 50, \
     8.0, 47, 1.0, 0.70, 52, \
     9.0, 49, 2.0, 0.74, 47, \
    11.0, 45, 1.0, 0.64, 49

</CsInstruments>
<CsScore>
t 0 88

; ============================================================================
; MACRO ORCHESTRAL DYNAMICS (272 beats @ 88 BPM = 185.45s / 3:05)
; ============================================================================
i "Macro"   0   24   0.74  0.86   ; Intro: fragile solo grand piano
i "Macro"  24   48   0.86  1.04   ; Verse A: weeping violin + cello enter
i "Macro"  72   48   1.04  1.16   ; Swell B: full orchestral string bloom
i "Macro" 120   24   0.76  0.82   ; Quiet Interlude: delicate piano + solo cello
i "Macro" 144   24   0.82  1.12   ; Interlude duet crescendo into climax
i "Macro" 168   48   1.14  1.28   ; Emotional Climax: full sweeping orchestral peak
i "Macro" 216   12   1.22  0.88   ; Cathartic release & exhale
i "Macro" 228   24   0.86  0.66   ; Outro: fragile solo piano + farewell sigh
i "Macro" 252   20   0.66  0.54   ; Final Dm resolution & clean concert hall decay

; ============================================================================
; SECTION 1: FRAGILE SOLO PIANO INTRO (Bars 1-8, Beats 0-24)
; ============================================================================
i "WaltzPianoSeq"    0   24   1   3   0.48   0.92   0
i "BowedMelodySeq"   0   24  "ConcertPiano"  10  24   0.68   0.12   0

; ============================================================================
; SECTION 2: VERSE A — WEEPING VIOLIN & CELLO (Bars 9-24, Beats 24-72)
; ============================================================================
; Bars 9-16 (Prog A: Dm -> Gm -> A7 -> Dm -> Bb -> Gm -> E7 -> A7)
i "WaltzPianoSeq"   24   24   1   3   0.46   0.96   0
i "BowedMelodySeq"  24   24  "WeepingViolin" 11  24   0.78   0.10   0
i "BowedMelodySeq"  24   24  "CelloLine"     20  24   0.68  -0.24   0

; Bars 17-24 (Prog B: Bb -> C -> F -> Dm -> Gm -> A7 -> Dm -> A7)
i "WaltzPianoSeq"   48   24   2   3   0.48   1.00   0
i "StringSwellSeq"  48   24   2   3   0.26  1950   0
i "BowedMelodySeq"  48   24  "WeepingViolin" 12  24   0.84   0.12   0
i "BowedMelodySeq"  48   24  "CelloLine"     21  24   0.72  -0.26   0

; ============================================================================
; SECTION 3: SWELL B — FULL ORCHESTRAL BLOOM (Bars 25-40, Beats 72-120)
; ============================================================================
; Bars 25-32 (Prog A, full string section blooms underneath)
i "WaltzPianoSeq"   72   24   1   3   0.50   1.05   0
i "StringSwellSeq"  72   24   1   3   0.38  2450   0
i "BowedMelodySeq"  72   24  "WeepingViolin" 11  24   0.88   0.08   0
i "BowedMelodySeq"  72   24  "CelloLine"     20  24   0.78  -0.26   0

; Bars 33-40 (Prog B, sweeping Russian minor counter-melodies + subtle timpani)
i "WaltzPianoSeq"   96   24   2   3   0.52   1.08   0
i "StringSwellSeq"  96   24   2   3   0.42  2650   0
i "BowedMelodySeq"  96   24  "WeepingViolin" 12  24   0.92   0.10   0
i "BowedMelodySeq"  96   24  "CelloLine"     21  24   0.80  -0.26   0
i "TimpaniClimaxSeq" 96  21   2   3   0.44

; ============================================================================
; SECTION 4: QUIET INTERLUDE — DELICATE PIANO & SOLITARY CELLO (Bars 41-56, Beats 120-168)
; ============================================================================
; Bars 41-48: Stripped back to delicate high piano + solitary cello sigh
i "WaltzPianoSeq"  120   24   1   3   0.40   1.12   1
i "BowedMelodySeq" 120   24  "CelloLine"     22  24   0.74  -0.16   0

; Bars 49-56: Whispered violin rejoins over swelling strings -> timpani roll into climax
i "WaltzPianoSeq"  144   24   1   3   0.46   1.02   0
i "StringSwellSeq" 144   24   1   3   0.32  2100   0
i "BowedMelodySeq" 144   24  "WeepingViolin" 11  24   0.72   0.14   0
i "BowedMelodySeq" 144   24  "CelloLine"     20  24   0.68  -0.24   0
i "TimpaniRoll"    162    6  45  0.14  0.66  -0.16

; ============================================================================
; SECTION 5: EMOTIONAL CLIMAX — SWEEPING ORCHESTRAL PEAK (Bars 57-76, Beats 168-228)
; ============================================================================
; Bars 57-64 (Prog A): High soaring WeepingViolin + lush StringEnsemble + grand piano octaves
i "WaltzPianoSeq"  168   24   1   3   0.56   1.14   2
i "StringSwellSeq" 168   24   1   3   0.48  2950   0
i "BowedMelodySeq" 168   24  "WeepingViolin" 13  24   0.94   0.06   0
i "BowedMelodySeq" 168   24  "CelloLine"     20  24   0.86  -0.26   0
i "TimpaniClimaxSeq" 168 24   1   3   0.64

; Bars 65-72 (Prog B): Peak tragic/heroic lift + dramatic timpani swell
i "WaltzPianoSeq"  192   24   2   3   0.58   1.16   2
i "StringSwellSeq" 192   24   2   3   0.50  3100   0
i "BowedMelodySeq" 192   24  "WeepingViolin" 12  24   0.96   0.08  12
i "BowedMelodySeq" 192   24  "CelloLine"     21  24   0.88  -0.26   0
i "TimpaniClimaxSeq" 192 18   2   3   0.66
i "TimpaniRoll"    210    6  45  0.22  0.70  -0.16

; Bars 73-76 (Prog C: Bb -> Gm -> E7 -> A7): Cathartic release & orchestral exhale
i "WaltzPianoSeq"  216   12   3   3   0.50   1.04   0
i "StringSwellSeq" 216   12   3   3   0.38  2350   0
i "BowedMelodySeq" 216   12  "WeepingViolin" 14  12   0.82   0.10   0
i "BowedMelodySeq" 216   12  "CelloLine"     23  12   0.74  -0.24   0
i "TimpaniHit"     216    4  46  0.58  -0.18

; ============================================================================
; SECTION 6: OUTRO & CLEAN CONCERT HALL RESOLUTION (Bars 77-90, Beats 228-272)
; ============================================================================
; Bars 77-84: Fragile solo piano returns + tender final violin & cello sigh
i "WaltzPianoSeq"  228   24   1   3   0.44   0.92   3
i "BowedMelodySeq" 228   24  "ConcertPiano"  10  24   0.62   0.10   0
i "BowedMelodySeq" 228   12  "CelloLine"     20  24   0.52  -0.22   0
i "StringSwellSeq" 228   12   1   3   0.22  1650   0

; Beat 252: Final hand-rolled Dm(add9) piano + sustained Dm string whisper
i "FinalResolve"   252    1

e 268
</CsScore>
</CsoundSynthesizer>
