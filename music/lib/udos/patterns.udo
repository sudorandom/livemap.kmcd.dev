; ============================================================================
; patterns.udo - Compact Hexadecimal & Euclidean Rhythm Helpers for Csound 7
;
; Adapted from Steven Yi's csound-live-code (hexbeat / euclid) for offline
; score-scheduled tracks in livemap.kmcd.dev.
; ============================================================================

; ----------------------------------------------------------------------------
; HexHit(Spat, iStep) -> 1 if step is active in hex pattern string, else 0
;   Each hex char encodes 4 sixteenth-note steps (MSB first):
;     "8" = 1000 (beat downbeat), "8888" = 4-on-the-floor, "0808" = backbeat,
;     "aaaa" = 8th notes, "ffff" = 16th notes, "9249" = dotted-8th syncopation
; ----------------------------------------------------------------------------
opcode HexHit, i, Si
    Spat, iStep xin
    iLen    strlen Spat
    if (iLen <= 0) then
        iRes = 0
    else
        iTotSteps = iLen * 4
        iIdx      = iStep % iTotSteps
        iCharIdx  = int(iIdx / 4)
        iBitIdx   = 3 - (iIdx % 4)
        iCh       strchar Spat, iCharIdx
        iNib      = 0
        if (iCh >= 48 && iCh <= 57) then
            iNib = iCh - 48
        elseif (iCh >= 97 && iCh <= 102) then
            iNib = iCh - 87
        elseif (iCh >= 65 && iCh <= 70) then
            iNib = iCh - 55
        endif
        iRes = ((iNib >> iBitIdx) & 1)
    endif
    xout iRes
endop

; ----------------------------------------------------------------------------
; EuclidHit(iHits, iSteps, iStep, iRot) -> 1 if Bjorklund Euclidean pulse hits
;   Uses Bresenham/floor distribution: exact Euclidean rhythm for any (k, n).
;   Examples: (3, 8) tresillo, (5, 8) cinquillo, (5, 16) bossa, (7, 16) poly
; ----------------------------------------------------------------------------
opcode EuclidHit, i, iiii
    iHits, iSteps, iStep, iRot xin
    if (iHits <= 0 || iSteps <= 0) then
        iRes = 0
    elseif (iHits >= iSteps) then
        iRes = 1
    else
        iPos  = (iStep + iRot) % iSteps
        if (iPos < 0) then
            iPos += iSteps
        endif
        iPrev = (iPos == 0 ? iSteps - 1 : iPos - 1)
        iCur  = int((iPos * iHits) / iSteps)
        iPrv  = int((iPrev * iHits) / iSteps)
        iRes  = (iPos == 0 ? 1 : (iCur != iPrv ? 1 : 0))
    endif
    xout iRes
endop

; ----------------------------------------------------------------------------
; SwingOffset(iStep, iSwing, iStepSec) -> timing offset in seconds for odd 16ths
; ----------------------------------------------------------------------------
opcode SwingOffset, i, iii
    iStep, iSwing, iStepSec xin
    iOff = (iStep % 2 == 1 ? iStepSec * iSwing : 0)
    xout iOff
endop
