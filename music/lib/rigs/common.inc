; ============================================================================
; common.inc - Shared Core, Global Busses & Pattern Sequencers for Modular Rigs
;
; Included by music/lib/rigs/rig_*.inc. Existing tracks using studio.inc +
; sequencer.inc remain completely unaffected.
; ============================================================================

sr     = 44100
ksmps  = 32
nchnls = 2
0dbfs  = 1.0

#include "../udos/patterns.udo"

; Shared standard tables
giSine ftgen 101, 0, 16384, 10, 1
giCos  ftgen 102, 0, 16384, 9,  1, 1, 90
giTri  ftgen 103, 0, 16384, 7,  0, 4096, 1, 8192, -1, 4096, 0

; Global stereo busses (cleared each k-cycle by each rig's MasterFX)
gaDryL  init 0
gaDryR  init 0
gaEnsL  init 0
gaEnsR  init 0
gaBassL init 0
gaBassR init 0
gaDelL  init 0
gaDelR  init 0
gaRevL  init 0
gaRevR  init 0

; Shared control globals (overridden per rig or per track)
giBPM           init 110
gkSidechain     init 0
gkMacro         init 1.0
gkSideEns       init 0.30
gkSideBass      init 0.25
gkDelaySec      init 0.409
gkDelayFb       init 0.40
gkRevDecay      init 0.86
gkRevDamp       init 5200
gkStyleLp       init 16500

; ----------------------------------------------------------------------------
; Macro - Smooth section-level filter/energy automation
;   p4 = start multiplier, p5 = end multiplier
; ----------------------------------------------------------------------------
instr Macro
    gkMacro line p4, p3, p5
endin

; ----------------------------------------------------------------------------
; HexSeq - Schedule any drum/percussion instrument using a hex step pattern
;   p4 = "InstrName" (string), p5 = "hexPattern" (e.g. "8888", "0808", "aaaa"),
;   p6 = vel (0..1), p7 = swing (0..0.25), p8 = tuneOrMidi, p9 = pan (-1..1)
; ----------------------------------------------------------------------------
instr HexSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    SInstr   strget p4
    SPat     strget p5
    iVel     = p6
    iSwing   = p7
    iPitch   = p8
    iPan     = p9

    iSteps = int(p3 / iStepSec + 0.05)
    iS     = 0
    while (iS < iSteps) do
        iHit HexHit SPat, iS
        if (iHit > 0) then
            iSw   SwingOffset iS, iSwing, iStepSec
            iWhen = iS * iStepSec + iSw
            iNv   = iVel * (0.90 + (iS % 4 == 0 ? 0.12 : 0) + rnd(0.06))
            schedule SInstr, iWhen, 0.5, iPitch, iNv, iPan
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; EuclidSeq - Schedule any instrument using a Euclidean (hits, steps, rot) grid
;   p4 = "InstrName", p5 = hits, p6 = steps, p7 = rot, p8 = stride16 (1 or 2),
;   p9 = vel, p10 = swing, p11 = pitchOrMidi, p12 = pan (-1..1)
; ----------------------------------------------------------------------------
instr EuclidSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    SInstr   strget p4
    iHits    = int(p5)
    iSteps   = int(p6)
    iRot     = int(p7)
    iStride  = (p8 >= 1 ? int(p8) : 1)
    iVel     = p9
    iSwing   = p10
    iPitch   = p11
    iPan     = p12

    iTot = int(p3 / (iStepSec * iStride) + 0.05)
    iK   = 0
    while (iK < iTot) do
        iHit EuclidHit iHits, iSteps, iK, iRot
        if (iHit > 0) then
            iGridStep = iK * iStride
            iSw       SwingOffset iGridStep, iSwing, iStepSec
            iWhen     = iGridStep * iStepSec + iSw
            iDur      = iStride * iStepSec * 1.15
            iNv       = iVel * (0.88 + (iK % iSteps == 0 ? 0.14 : 0) + rnd(0.06))
            schedule SInstr, iWhen, iDur, iPitch, iNv, iPan
        endif
        iK += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; ChordVoiceSeq - Play any polyphonic pad/keys instrument across a 6-col chord tab
;   Chord table rows: [bassMidi, n0, n1, n2, n3, n4]
;   p4 = "InstrName", p5 = chordTab, p6 = beatsPerChord, p7 = vel, p8 = toneHz
; ----------------------------------------------------------------------------
instr ChordVoiceSeq
    iBeatSec = 60.0 / giBPM
    SInstr   strget p4
    iTab     = p5
    iBpcSec  = (p6 > 0 ? p6 : 8) * iBeatSec
    iVel     = p7
    iTone    = p8
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBpcSec <= p3 ? iBpcSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6
        iV    = 0
        while (iV < 5) do
            iMidi table iBase + 1 + iV, iTab
            if (iMidi > 0) then
                iPan = -0.68 + 1.36 * (iV / 4.0)
                schedule SInstr, iT + iV * 0.012, max(0.2, iDur - 0.04), iMidi, iVel, iPan, iTone
            endif
            iV += 1
        od
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin
