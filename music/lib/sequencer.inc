; ============================================================================
; livemap.kmcd.dev — Csound 7 Pattern & Section Sequencer Library
;
; Included alongside lib/studio.inc by standalone .csd track files.
; Note: inside Csound orchestra `schedule`, p2/p3 are in SECONDS, while
; score p2/p3 are in BEATS (scaled by `t 0 <bpm>`). All sequencers convert
; beats -> seconds via giBPM so timing is sample-accurate at every tempo.
;
; Chord tables use 6 values per chord: [bassMidi, n0, n1, n2, n3, n4]
; ============================================================================

opcode SwingSec, i, iii
    iStep, iSwing, iStepSec xin
    iOff = (iStep % 2 == 1 ? iStepSec * iSwing : 0)
    xout iOff
endop

; ----------------------------------------------------------------------------
; ChordPad — plays chord table p4 over p3 seconds (score duration in beats)
;   p4 = chordTable, p5 = beatsPerChord, p6 = vel, p7 = baseCut, p8 = formant
; ----------------------------------------------------------------------------
instr ChordPad
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpcSec  = (p5 > 0 ? p5 : 8) * iBeatSec
    iVel     = p6
    iCut     = p7
    iForm    = p8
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
                iPan = -0.75 + 1.5 * (iV / 4.0)
                schedule "ChoralPad", iT, max(0.2, iDur - 0.03), iMidi, iVel, iCut, iForm, iPan
            endif
            iV += 1
        od
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; DroneBed — brooding dark analog drone rooted on chord table p4
;   p4 = chordTable, p5 = vel
; ----------------------------------------------------------------------------
instr DroneBed
    iTab  = p4
    iVel  = p5
    iRoot table 0, iTab
    schedule "TensionDrone", 0, max(0.5, p3 - 0.04), iRoot, iVel
    turnoff
endin

; ----------------------------------------------------------------------------
; RhodesComp — rolled humanized electric piano chord comping
;   p4 = chordTable, p5 = beatsPerChord, p6 = vel, p7 = swing, p8 = tineBright
; ----------------------------------------------------------------------------
instr RhodesComp
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iVel     = p6
    iSwing   = p7
    iBright  = (p8 > 0 ? p8 : 0.48)
    iNumCh   = int(ftlen(iTab) / 6)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh    = int((iBar * 4) / iBpc) % iNumCh
        iBase  = iCh * 6
        iStart = iBar * iBarSec

        if (iBpc >= 8 && (iBar % 2 == 1)) then
            iM2 table iBase + 3, iTab
            iM4 table iBase + 5, iTab
            iSw SwingSec 8, iSwing, iStepSec
            schedule "Rhodes", iStart + 8 * iStepSec + iSw, 6.0 * iStepSec, iM2 + 12, iVel * 0.56, iBright, 0.22
            schedule "Rhodes", iStart + 8 * iStepSec + iSw + 0.022, 6.0 * iStepSec, iM4 + 12, iVel * 0.50, iBright, 0.30
        else
            iDur = (iBpc >= 8 ? 22.0 : 9.2) * iStepSec
            iV = 0
            while (iV < 5) do
                iMidi table iBase + 1 + iV, iTab
                if (iMidi > 0) then
                    iRoll = iV * (0.017 + rnd(0.006))
                    iNv   = iVel * (0.90 + rnd(0.14))
                    iPan  = -0.18 + 0.09 * iV
                    schedule "Rhodes", iStart + iRoll, iDur, iMidi, iNv, iBright, iPan
                endif
                iV += 1
            od
            if (iBpc <= 4 && (iBar % 2 == 1)) then
                iSw SwingSec 10, iSwing, iStepSec
                iV = 0
                while (iV < 5) do
                    iMidi table iBase + 1 + iV, iTab
                    if (iMidi > 0) then
                        iRoll = iV * 0.015
                        iPan  = -0.14 + 0.07 * iV
                        schedule "Rhodes", iStart + 10 * iStepSec + iSw + iRoll, 5.6 * iStepSec, iMidi, iVel * 0.68, iBright, iPan
                    endif
                    iV += 1
                od
            endif
        endif
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; ArpSeq — 16th or 8th arpeggiator / ostinato sequencer
;   p4 = chordTab, p5 = beatsPerChord, p6 = cellTab, p7 = stride16 (1 or 2),
;   p8 = vel, p9 = baseCut, p10 = res, p11 = swing, p12 = octUp (0/1),
;   p13 = useGlass (0/1), p14 = thinMode (0/1)
; ----------------------------------------------------------------------------
instr ArpSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iCellTab = p6
    iStride  = (p7 >= 1 ? int(p7) : 1)
    iVel     = p8
    iCut     = p9
    iRes     = p10
    iSwing   = p11
    iOctUp   = p12
    iGlass   = p13
    iThin    = p14

    iNumCh   = int(ftlen(iChTab) / 6)
    iCellLen = ftlen(iCellTab)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iBase = iCh * 6
        iS    = 0
        while (iS < 16) do
            iSkip = 0
            if (iThin > 0 && iStride == 1 && (iS % 2 == 1)) then
                iSkip = 1
            endif
            if ((iS == 7 || iS == 15) && (iBar % 2 == 0) && iStride == 1 && iGlass == 0) then
                iSkip = 1
            endif
            if (iSkip == 0) then
                iCIdx table int(iS / iStride) % iCellLen, iCellTab
                iMidi table iBase + 1 + (int(iCIdx) % 5), iChTab
                if (iOctUp > 0) then
                    iMidi += 12
                endif
                iAcc = 0.05
                if ((iBar % 2 == 1) && (iS == 6 || iS == 14)) then
                    iMidi += 12
                    iAcc = 0.55
                endif
                if (iS == 0 || iS == 3 || iS == 6 || iS == 9 || iS == 12) then
                    iAcc = max(iAcc, 0.35)
                endif
                iSw   SwingSec iS, iSwing, iStepSec
                iWhen = iBar * iBarSec + iS * iStepSec + iSw
                iDur  = iStride * iStepSec * 0.85
                iNv   = (0.54 + (iS % 4 == 0 ? 0.20 : 0) + rnd(0.08)) * iVel
                iPan  = 0.38 * sin(iS * 0.8 + iBar * 0.45)

                if (iGlass > 0) then
                    schedule "GlassPluck", iWhen, iDur + 0.65, iMidi, iNv, iPan
                else
                    schedule "AnalogArp", iWhen, iDur, iMidi, iNv, iCut, iRes, iAcc, iPan
                endif
            endif
            iS += iStride
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BassSeq — bassline sequencer using 5-value step tuples [step16, semi, dur16, vel, acc]
;   p4 = chordTab, p5 = beatsPerChord, p6 = patTab1, p7 = patTab2,
;   p8 = velScale, p9 = baseCut, p10 = envAmt, p11 = res, p12 = swing
; ----------------------------------------------------------------------------
instr BassSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iChTab  = p4
    iBpc    = (p5 > 0 ? p5 : 8)
    iPat1   = p6
    iPat2   = (p7 > 0 ? p7 : p6)
    iVelS   = p8
    iCut    = p9
    iEnvAmt = p10
    iRes    = p11
    iSwing  = p12

    iNumCh = int(ftlen(iChTab) / 6)
    iBars  = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iRoot table iCh * 6, iChTab
        iPat  = (iBar % 2 == 0 ? iPat1 : iPat2)
        iN    = int(ftlen(iPat) / 5)

        iK = 0
        while (iK < iN) do
            iStep table iK * 5 + 0, iPat
            iSemi table iK * 5 + 1, iPat
            iDur  table iK * 5 + 2, iPat
            iVel  table iK * 5 + 3, iPat
            iAcc  table iK * 5 + 4, iPat

            iMidi = iRoot + iSemi
            if (iRoot <= 34 && iSemi == 0 && (iStep == 4 || iStep == 12)) then
                iMidi += 12
            endif
            iSw   SwingSec int(iStep), iSwing, iStepSec
            iWhen = iBar * iBarSec + iStep * iStepSec + iSw
            schedule "Bass", iWhen, iDur * iStepSec, iMidi, iVel * iVelS, iCut, iEnvAmt, iRes, iAcc
            iK += 1
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; DrumSeq — multi-style groove sequencer with fills and builds
;   p4 = grooveMode:
;        1 = house_909, 2 = house_break, 3 = noir_4x4, 4 = noir_sync,
;        5 = lofi_swing, 6 = downtempo, 7 = clock, 8 = build,
;        9 = tension, 10 = chase
;   p5 = intensity (0 = strip, 1 = core, 2 = full)
;   p6 = swing, p7 = kitStyle (0=house, 1=noir/suspense, 2=lofi, 3=downtempo)
; ----------------------------------------------------------------------------
instr DrumSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iMode  = int(p4)
    iInt   = int(p5)
    iSwing = p6
    iKit   = int(p7)

    iKStart = 152
    iKEnd   = 47
    iKDec   = 0.27
    iKClick = 0.30
    iKLp    = 6500
    iSBody  = 190
    iSBp    = 2250
    iSNDec  = 0.14
    iSLp    = 8200
    iHTone  = 8200
    iJit    = 0.0

    if (iKit == 1) then
        iKStart = 128
        iKEnd   = 42
        iKDec   = 0.34
        iKClick = 0.22
        iKLp    = 3800
        iSBody  = 176
        iSBp    = 2100
        iSNDec  = 0.11
        iSLp    = 6800
        iHTone  = 7600
    elseif (iKit == 2) then
        iKStart = 118
        iKEnd   = 48
        iKDec   = 0.26
        iKClick = 0.14
        iKLp    = 2200
        iSBody  = 186
        iSBp    = 1650
        iSNDec  = 0.14
        iSLp    = 4200
        iHTone  = 5600
        iJit    = 0.008
    elseif (iKit == 3) then
        iKStart = 122
        iKEnd   = 45
        iKDec   = 0.30
        iKClick = 0.18
        iKLp    = 2800
        iSBody  = 180
        iSBp    = 1850
        iSNDec  = 0.135
        iSLp    = 4800
        iHTone  = 6400
        iJit    = 0.005
    elseif (iKit == 4) then
        ; 80s LinnDrum / Synthwave kit
        iKStart = 138
        iKEnd   = 47
        iKDec   = 0.26
        iKClick = 0.24
        iKLp    = 4400
        iSBody  = 194
        iSBp    = 2250
        iSNDec  = 0.24
        iSLp    = 6800
        iHTone  = 7400
        iJit    = 0.003
    endif

    iBars = int(p3 / iBarSec + 0.05)
    iBar  = 0
    while (iBar < iBars) do
        iBStart = iBar * iBarSec
        iScale  = 1.0
        if (iInt == 0) then
            iScale = max(0.45, 0.88 - 0.05 * iBar)
        endif

        if (iMode == 7) then
            schedule "Rim", iBStart + 1.0 * iBeatSec, 0.12, 0.36 * iScale, 1020, 0.22
            schedule "Rim", iBStart + 3.0 * iBeatSec, 0.12, 0.30 * iScale, 940, -0.22
        elseif (iMode == 8) then
            iRem = iBars - iBar
            if (iRem > 4) then
                schedule "Rim", iBStart + 1.0 * iBeatSec, 0.12, 0.32, 980, 0.20
                schedule "Rim", iBStart + 3.0 * iBeatSec, 0.12, 0.28, 920, -0.20
            else
                iDiv = (iRem == 1 ? 2 : 4)
                iS = 0
                while (iS < 16) do
                    iProg = ((4 - iRem) * 16 + iS) / 64.0
                    schedule "Clap", iBStart + iS * iStepSec, 0.28, (0.28 + 0.42 * iProg) * 0.65, 0.09, 0
                    iS += iDiv
                od
            endif
        elseif (iMode == 9) then
            schedule "Kick", iBStart, 0.55, 0.78, iKStart, iKEnd, iKDec, iKClick, iKLp
            if (iBar % 2 == 1) then
                schedule "Kick", iBStart + 10 * iStepSec, 0.55, 0.52, iKStart, iKEnd, iKDec, iKClick, iKLp
            endif
            schedule "Rim", iBStart + 4 * iStepSec, 0.12, 0.44, 1120, 0.24
            schedule "Rim", iBStart + 12 * iStepSec, 0.12, 0.48, 960, -0.24
            if (iBar % 2 == 1) then
                schedule "Rim", iBStart + 14 * iStepSec, 0.12, 0.36, 1280, 0.32
            endif
            iS = 0
            while (iS < 16) do
                if (iS % 2 == 0 || (iS == 15 && iBar % 2 == 1)) then
                    iHv = (iS % 4 == 2 ? 0.34 : 0.18)
                    schedule "Hat", iBStart + iS * iStepSec, 0.10, iHv, 0.020, 7400, (iS % 4 == 0 ? 0.16 : -0.16)
                endif
                iS += 1
            od
        elseif (iMode == 10) then
            iS = 0
            while (iS < 16) do
                iT = iBStart + iS * iStepSec
                if (iS == 0 || iS == 4 || iS == 8 || iS == 12) then
                    schedule "Kick", iT, 0.55, 0.92, iKStart, iKEnd, iKDec, iKClick, iKLp
                elseif (iS == 14 && iBar % 2 == 1) then
                    schedule "Kick", iT, 0.55, 0.62, iKStart, iKEnd, iKDec, iKClick, iKLp
                endif
                if (iS == 4 || iS == 12) then
                    schedule "Snare", iT, 0.40, 0.70, iSBody, iSBp, iSNDec, iSLp, 0
                endif
                if (iS == 7 || iS == 11) then
                    schedule "Rim", iT, 0.12, 0.46, 980, (iS == 7 ? 0.28 : -0.28)
                endif
                iHv = (iS % 4 == 2 ? 0.56 : 0.24)
                iHd = (iS % 4 == 2 ? 0.085 : 0.022)
                schedule "Hat", iT, iHd * 4.0 + 0.04, iHv, iHd, 8200, (iS % 2 == 0 ? 0.15 : -0.15)
                iS += 1
            od
        elseif (iMode == 14) then
            ; Acoustic cross-stick + crisp acoustic snare driving groove
            ;   iInt == 1: CrossStick backbeat on 2 & 4 (tight verse/pre-chorus pocket)
            ;   iInt == 2: AcousticSnare on 2 & 4 (full chorus payoff) + acoustic fills
            if (iBar == 0 && iInt == 2) then
                schedule "Crash", iBStart, 3.2, 0.38 * iScale, 1.7, 0.18
            endif
            iS = 0
            while (iS < 16) do
                iSw SwingSec iS, iSwing, iStepSec
                iT  = iBStart + iS * iStepSec + iSw + (iJit > 0 ? rnd(iJit) - iJit * 0.5 : 0)
                if (iT < 0) then
                    iT = 0
                endif

                ; Punchy kick placement
                iKv = 0
                if (iS % 4 == 0) then
                    iKv = (iInt == 2 ? 0.90 : 0.84)
                elseif (iS == 14 && iBar % 2 == 1) then
                    iKv = (iInt == 2 ? 0.58 : 0.48)
                endif
                if (iKv > 0) then
                    schedule "Kick", iT, 0.55, iKv * iScale, iKStart, iKEnd, iKDec, iKClick, iKLp
                endif

                ; Backbeat: consistent high-tuned AcousticSnare across verses and choruses
                if (iInt >= 1 && (iS == 4 || iS == 12)) then
                    iSnVel = (iInt == 2 ? 0.84 : 0.74) * iScale
                    schedule "AcousticSnare", iT, 0.42, iSnVel, 248, 0.84, 0.115, 0.0
                elseif (iInt == 2 && iS == 15 && iBar % 4 == 3) then
                    ; Subtle ghost snare pickup into next phrase
                    schedule "AcousticSnare", iT, 0.32, 0.36 * iScale, 254, 0.72, 0.085, -0.04
                endif

                ; Crisp hats and subtle shaker
                iHv = (iS % 4 == 2 ? 0.44 : (iS % 2 == 0 ? 0.24 : 0.14)) * iScale
                iHd = (iS % 4 == 2 ? 0.072 : 0.022)
                schedule "Hat", iT, iHd * 4.0 + 0.04, iHv, iHd, iHTone + 200, (iS % 2 == 0 ? 0.16 : -0.16)
                if (iS % 2 == 0 && iInt == 2) then
                    schedule "Shaker", iT, 0.09, 0.20 * iScale, 0.030, -0.22
                endif

                iS += 1
            od

            ; Tight acoustic snare + tom turnaround fills on section boundaries
            if (iInt >= 1 && ((iBar == iBars - 1 && iBars >= 4) || (iInt == 2 && iBar % 8 == 7))) then
                schedule "AcousticSnare", iBStart + 12 * iStepSec, 0.36, 0.70 * iScale, 250, 0.80, 0.105, -0.05
                schedule "AcousticSnare", iBStart + 13 * iStepSec, 0.32, 0.56 * iScale, 254, 0.76, 0.095,  0.04
                schedule "LinnTom",       iBStart + 14 * iStepSec, 0.38, 0.60 * iScale, 185, 102,  0.14
                schedule "AcousticSnare", iBStart + 15 * iStepSec, 0.40, 0.80 * iScale, 245, 0.88, 0.120,  0.00
            endif
        elseif (iMode == 11 || iMode == 12 || iMode == 13) then
            ; Synthwave Radio grooves:
            ;   11 = synthwave_4x4 (driving 4-on-floor + gated snare + shaker + tom fills)
            ;   12 = chillwave_80s (HOME / Hotel Pools half-pushed beat + gated snare + silky shaker)
            ;   13 = outrun_drive  (energetic 80s cruise + double-kick pickups + 16th hats + 6-tom fills)
            if (iBar == 0 && iInt == 2) then
                schedule "Crash", iBStart, 3.2, 0.42 * iScale, 1.8, 0.18
            endif
            iS = 0
            while (iS < 16) do
                iSw SwingSec iS, iSwing, iStepSec
                iT  = iBStart + iS * iStepSec + iSw + (iJit > 0 ? rnd(iJit) - iJit * 0.5 : 0)
                if (iT < 0) then
                    iT = 0
                endif

                ; Kick placement
                iKv = 0
                if (iMode == 11) then
                    if (iS % 4 == 0) then
                        iKv = 0.90
                    elseif (iS == 14 && iBar % 4 == 3 && iInt == 2) then
                        iKv = 0.52
                    endif
                elseif (iMode == 12) then
                    if (iS == 0) then
                        iKv = 0.90
                    elseif (iS == 6 && iBar % 2 == 0) then
                        iKv = 0.54
                    elseif (iS == 10) then
                        iKv = 0.84
                    elseif (iS == 14 && iBar % 4 == 3) then
                        iKv = 0.48
                    endif
                elseif (iMode == 13) then
                    if (iS % 4 == 0) then
                        iKv = 0.92
                    elseif (iS == 14 && iBar % 2 == 1) then
                        iKv = 0.60
                    endif
                endif
                if (iKv > 0) then
                    schedule "Kick", iT, 0.55, iKv * iScale, iKStart, iKEnd, iKDec, iKClick, iKLp
                endif

                ; Gated 80s snare on beats 2 and 4
                if (iInt > 0 && (iS == 4 || iS == 12)) then
                    iGateT = (iMode == 12 ? 0.26 : 0.22)
                    schedule "GatedSnare", iT, 0.55, 0.74 * iScale, iSBody, iGateT, iSLp, 0
                    if (iInt == 2 && iS == 12 && (iMode == 12 || iMode == 13)) then
                        schedule "Clap", iT + 0.004, 0.45, 0.36 * iScale, 0.14, 0.06
                    endif
                endif

                ; Silky 16th shakers and retro LinnDrum hats
                if (iMode == 12) then
                    if (iS % 2 == 0) then
                        iShV = (iS % 4 == 2 ? 0.48 : 0.28) * iScale
                        schedule "Shaker", iT, 0.12, iShV, 0.042, (iS % 4 == 0 ? 0.22 : -0.22)
                    elseif (iInt == 2) then
                        schedule "Shaker", iT, 0.10, 0.18 * iScale, 0.032, (iS % 4 == 1 ? -0.18 : 0.18)
                    endif
                    if (iS == 14 && iInt >= 1) then
                        schedule "Hat", iT, 0.32, 0.34 * iScale, 0.095, iHTone, 0.16
                    endif
                elseif (iMode == 11) then
                    if (iS % 4 == 2) then
                        schedule "Hat", iT, 0.34, (iInt == 2 ? 0.52 : 0.38) * iScale, 0.095, iHTone, 0.18
                    elseif (iS % 2 == 0) then
                        schedule "Shaker", iT, 0.10, 0.30 * iScale, 0.036, -0.20
                    elseif (iInt == 2) then
                        schedule "Shaker", iT, 0.09, 0.20 * iScale, 0.028, 0.20
                    endif
                elseif (iMode == 13) then
                    iHv = (iS % 4 == 2 ? 0.54 : (iS % 2 == 0 ? 0.30 : 0.18)) * iScale
                    iHd = (iS % 4 == 2 ? 0.088 : 0.026)
                    schedule "Hat", iT, iHd * 4.0 + 0.05, iHv, iHd, iHTone + 400, (iS % 2 == 0 ? 0.18 : -0.18)
                    if (iS % 2 == 0 && iInt == 2) then
                        schedule "Shaker", iT, 0.10, 0.26 * iScale, 0.034, -0.24
                    endif
                endif

                iS += 1
            od

            ; Iconic 80s descending Simmons / LinnDrum tom fills on 8-bar / section turnarounds
            if (iInt >= 1 && ((iBar == iBars - 1 && iBars >= 4) || (iInt == 2 && iBar % 8 == 7))) then
                if (iMode == 13) then
                    schedule "LinnTom", iBStart + 10 * iStepSec, 0.42, 0.56 * iScale, 255, 148, -0.45
                    schedule "LinnTom", iBStart + 11 * iStepSec, 0.42, 0.58 * iScale, 225, 128, -0.22
                    schedule "LinnTom", iBStart + 12 * iStepSec, 0.42, 0.62 * iScale, 195, 110,  0.00
                    schedule "LinnTom", iBStart + 13 * iStepSec, 0.42, 0.62 * iScale, 165,  94,  0.22
                    schedule "LinnTom", iBStart + 14 * iStepSec, 0.46, 0.66 * iScale, 136,  76,  0.42
                    schedule "LinnTom", iBStart + 15 * iStepSec, 0.46, 0.64 * iScale, 116,  66,  0.50
                else
                    schedule "LinnTom", iBStart + 12 * iStepSec, 0.44, 0.56 * iScale, 220, 122, -0.36
                    schedule "LinnTom", iBStart + 13 * iStepSec, 0.44, 0.58 * iScale, 182, 102, -0.10
                    schedule "LinnTom", iBStart + 14 * iStepSec, 0.46, 0.62 * iScale, 148,  82,  0.18
                    schedule "LinnTom", iBStart + 15 * iStepSec, 0.48, 0.64 * iScale, 122,  68,  0.40
                endif
            endif
        else
            iS = 0
            while (iS < 16) do
                iSw SwingSec iS, iSwing, iStepSec
                iT  = iBStart + iS * iStepSec + iSw + (iJit > 0 ? rnd(iJit) - iJit * 0.5 : 0)
                if (iT < 0) then
                    iT = 0
                endif

                iKv = 0
                if (iMode == 1 || iMode == 3) then
                    if (iS % 4 == 0) then
                        iKv = 0.92
                    endif
                elseif (iMode == 2 || iMode == 4 || iMode == 6) then
                    if (iS == 0) then
                        iKv = 0.88
                    elseif (iS == 6) then
                        iKv = 0.56
                    elseif (iS == 10) then
                        iKv = 0.82
                    endif
                elseif (iMode == 5) then
                    if (iS == 0) then
                        iKv = 0.88
                    elseif (iS == 7 && iBar % 2 == 0) then
                        iKv = 0.52
                    elseif (iS == 10) then
                        iKv = 0.82
                    elseif (iS == 15 && iBar % 4 == 3) then
                        iKv = 0.54
                    endif
                endif
                if (iKv > 0) then
                    schedule "Kick", iT, 0.55, iKv * iScale, iKStart, iKEnd, iKDec, iKClick, iKLp
                endif

                if (iInt > 0 && (iS == 4 || iS == 12)) then
                    if (iMode == 1) then
                        if (iInt == 2) then
                            schedule "Clap", iT, 0.50, 0.66 * iScale, 0.14, (iS == 4 ? -0.06 : 0.06)
                        endif
                    else
                        schedule "Snare", iT, 0.42, 0.66 * iScale, iSBody, iSBp, iSNDec, iSLp, 0
                        if (iMode == 2 && iInt == 2 && iS == 12) then
                            schedule "Clap", iT, 0.45, 0.54 * iScale, 0.13, 0.08
                        endif
                    endif
                endif

                if (iMode == 1 || iMode == 2) then
                    if (iS % 4 == 2) then
                        iHv = (iInt == 2 ? 0.64 : 0.48) * iScale
                        schedule "Hat", iT, 0.45, iHv, 0.125, iHTone, 0.16
                    elseif (iInt == 2 && iS % 2 == 1) then
                        schedule "Hat", iT, 0.14, 0.28 * iScale, 0.030, iHTone + 600, -0.18
                    endif
                elseif (iMode == 5) then
                    if (iS % 2 == 0 || (iS == 15 && iBar % 2 == 1)) then
                        iHv = (iS % 4 == 0 ? 0.40 : 0.26) * iScale
                        schedule "Hat", iT, 0.18, iHv, 0.038, iHTone, 0.12
                    endif
                else
                    if (iS % 4 == 2) then
                        schedule "Hat", iT, 0.30, 0.48 * iScale, 0.068, iHTone, 0.14
                    elseif (iInt == 2 && iS % 2 == 0) then
                        schedule "Hat", iT, 0.14, 0.24 * iScale, 0.028, iHTone + 400, -0.14
                    endif
                endif

                if (iInt == 2 && (iS == 7 || iS == 14) && iBar % 2 == 1 && iMode != 5) then
                    schedule "Rim", iT, 0.12, 0.42 * iScale, 860, (iS == 7 ? 0.24 : -0.24)
                endif

                iS += 1
            od
        endif

        if ((iInt == 2 || iInt == 0 || iMode == 10) && iBar == iBars - 1 && iBars >= 4 && iMode != 7 && iMode != 8 && iMode < 11) then
            schedule "Tom", iBStart + 12 * iStepSec, 0.40, 0.54 * iScale, 155, 88, -0.24
            schedule "Tom", iBStart + 14 * iStepSec, 0.40, 0.58 * iScale, 124, 72, 0.24
        endif

        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BrassPadSeq — lush Juno-106 / OB-Xa poly-synth chord sequencer
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = baseCut, p8 = envAmt, p9 = atkSec
; ----------------------------------------------------------------------------
instr BrassPadSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpcSec  = (p5 > 0 ? p5 : 8) * iBeatSec
    iVel     = p6
    iCut     = (p7 > 100 ? p7 : 760)
    iEnv     = (p8 > 0 ? p8 : 1750)
    iAtk     = (p9 > 0.005 ? p9 : 0.12)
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
                iPan  = -0.70 + 1.40 * (iV / 4.0)
                iRoll = iV * 0.012
                schedule "SynthBrass", iT + iRoll, max(0.25, iDur - 0.04), iMidi, iVel, iCut, iEnv, iAtk, iPan
            endif
            iV += 1
        od
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; PulseBassSeq — driving 8th / 16th synthwave bass sequencer with chord glide
;   p4 = chordTab, p5 = beatsPerChord, p6 = patTab1, p7 = patTab2,
;   p8 = velScale, p9 = baseCut, p10 = envAmt, p11 = res, p12 = swing, p13 = glideOn (0/1)
; ----------------------------------------------------------------------------
instr PulseBassSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iChTab  = p4
    iBpc    = (p5 > 0 ? p5 : 8)
    iPat1   = p6
    iPat2   = (p7 > 0 ? p7 : p6)
    iVelS   = p8
    iCut    = p9
    iEnvAmt = p10
    iRes    = p11
    iSwing  = p12
    iGlide  = int(p13)

    iNumCh   = int(ftlen(iChTab) / 6)
    iBars    = int(p3 / iBarSec + 0.05)
    iPrevM   = 0

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iRoot table iCh * 6, iChTab
        iPat  = (iBar % 2 == 0 ? iPat1 : iPat2)
        iN    = int(ftlen(iPat) / 5)

        iK = 0
        while (iK < iN) do
            iStep table iK * 5 + 0, iPat
            iSemi table iK * 5 + 1, iPat
            iDur  table iK * 5 + 2, iPat
            iVel  table iK * 5 + 3, iPat
            iAcc  table iK * 5 + 4, iPat

            iMidi = iRoot + iSemi
            iFrom = (iGlide > 0 && iK == 0 && iPrevM > 0 && iPrevM != iMidi ? iPrevM : 0)
            iSw   SwingSec int(iStep), iSwing, iStepSec
            iWhen = iBar * iBarSec + iStep * iStepSec + iSw
            schedule "PulseBass", iWhen, iDur * iStepSec, iMidi, iVel * iVelS, iCut, iEnvAmt, iRes, iAcc, iFrom
            iPrevM = iMidi
            iK += 1
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; DreamArpSeq — nostalgic chillwave / synthwave arpeggiator (DreamPluck or FmBell)
;   p4 = chordTab, p5 = beatsPerChord, p6 = cellTab, p7 = stride16 (1 or 2),
;   p8 = vel, p9 = cutHz, p10 = swing, p11 = octUp (0/1), p12 = useBell (0/1), p13 = thinMode (0/1)
; ----------------------------------------------------------------------------
instr DreamArpSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iCellTab = p6
    iStride  = (p7 >= 1 ? int(p7) : 2)
    iVel     = p8
    iCut     = (p9 > 150 ? p9 : 2400)
    iSwing   = p10
    iOctUp   = int(p11)
    iBell    = int(p12)
    iThin    = int(p13)

    iNumCh   = int(ftlen(iChTab) / 6)
    iCellLen = ftlen(iCellTab)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iBase = iCh * 6
        iS    = 0
        while (iS < 16) do
            iSkip = 0
            if (iThin > 0 && (iS % 4 == 2 || iS % 2 == 1)) then
                iSkip = 1
            endif
            if (iSkip == 0) then
                iCIdx table int(iS / iStride) % iCellLen, iCellTab
                iMidi table iBase + 1 + (int(iCIdx) % 5), iChTab
                if (iOctUp > 0) then
                    iMidi += 12
                endif
                if (iBar % 2 == 1 && (iS == 6 || iS == 14)) then
                    iMidi += 12
                endif
                iSw   SwingSec iS, iSwing, iStepSec
                iWhen = iBar * iBarSec + iS * iStepSec + iSw
                iDur  = iStride * iStepSec * 1.45
                iNv   = (0.58 + (iS % 4 == 0 ? 0.18 : 0) + rnd(0.08)) * iVel
                iPan  = 0.44 * sin(iS * 0.65 + iBar * 0.5)
                if (iBell > 0) then
                    schedule "FmBell", iWhen, iDur + 0.9, iMidi, iNv, iPan
                else
                    schedule "DreamPluck", iWhen, iDur + 0.35, iMidi, iNv, iCut, iPan
                endif
            endif
            iS += iStride
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; ResolveEnd — clean musical tonic resolution decaying naturally into hall reverb
;   p4 = endChordTab, p5 = padCut, p6 = padFormant, p7 = useGlass (0/1), p8 = kitStyle
; ----------------------------------------------------------------------------
instr ResolveEnd
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec

    iTab   = p4
    iCut   = p5
    iForm  = p6
    iGlass = p7
    iKit   = int(p8)
    iNumCh = int(ftlen(iTab) / 6)

    iKLp = (iKit == 2 ? 2200 : 4800)
    schedule "Kick", 0, 0.6, 0.72, 138, 46, 0.28, 0.20, iKLp

    if (iNumCh >= 2) then
        iR0 table 0, iTab
        iR1 table 6, iTab
        schedule "Bass", 0, iBarSec * 0.95, iR0, 0.64, 165, 360, 0.20, 0
        schedule "Bass", iBarSec, iBarSec * 1.9, iR1, 0.62, 165, 360, 0.20, 0
        iV = 0
        while (iV < 5) do
            iM0 table 1 + iV, iTab
            iM1 table 7 + iV, iTab
            if (iM0 > 0) then
                schedule "Rhodes", iV * 0.028, iBarSec * 1.1, iM0, 0.58, 0.46, -0.18 + 0.09 * iV
            endif
            if (iM1 > 0) then
                schedule "Rhodes", iBarSec + iV * 0.036, iBarSec * 2.4, iM1, 0.56, 0.46, -0.20 + 0.09 * iV
                schedule "ChoralPad", iBarSec, iBarSec * 2.0, iM1, 0.54, iCut, iForm, -0.75 + 1.5 * (iV / 4.0)
            endif
            iV += 1
        od
    else
        iR0 table 0, iTab
        schedule "Bass", 0, iBarSec * 1.9, iR0, 0.68, 175, 520, 0.26, 0.1
        iV = 0
        while (iV < 5) do
            iM table 1 + iV, iTab
            if (iM > 0) then
                schedule "ChoralPad", 0, iBarSec * 2.1, iM, 0.60, iCut, iForm, -0.75 + 1.5 * (iV / 4.0)
                schedule "Rhodes", iV * 0.034, iBarSec * 2.4, iM, 0.54, 0.50, -0.20 + 0.09 * iV
            endif
            iV += 1
        od
        iTop table 5, iTab
        iMid table 3, iTab
        if (iGlass > 0) then
            schedule "GlassPluck", 0.0, 1.4, iTop + 12, 0.48, -0.24
            schedule "GlassPluck", 3 * iStepSec, 1.6, iMid + 12, 0.40, 0.24
        else
            schedule "AnalogArp", 0.0, 2 * iStepSec, iTop + 12, 0.48, 420, 0.35, 0.2, -0.24
            schedule "AnalogArp", 3 * iStepSec, 2.4 * iStepSec, iMid + 12, 0.40, 380, 0.32, 0.1, 0.24
        endif
    endif
    turnoff
endin

; ----------------------------------------------------------------------------
; FeltChordSeq - cozy autumn upright felt-piano chord comping with human roll
;   p4 = chordTable, p5 = beatsPerChord, p6 = vel, p7 = swing, p8 = warmthHz
; ----------------------------------------------------------------------------
instr FeltChordSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iVel     = p6
    iSwing   = p7
    iWarm    = (p8 > 300 ? p8 : 1650)
    iNumCh   = int(ftlen(iTab) / 6)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh    = int((iBar * 4) / iBpc) % iNumCh
        iBase  = iCh * 6
        iStart = iBar * iBarSec
        iDur   = (iBpc >= 8 ? 24.0 : 12.0) * iStepSec

        iV = 0
        while (iV < 5) do
            iMidi table iBase + 1 + iV, iTab
            if (iMidi > 0) then
                iRoll = iV * (0.022 + rnd(0.008))
                iNv   = iVel * (0.88 + rnd(0.14))
                iPan  = -0.22 + 0.11 * iV
                schedule "FeltPiano", iStart + iRoll, iDur, iMidi, iNv, iWarm, iPan
            endif
            iV += 1
        od

        ; Gentle syncopated upper-voicing answer on odd bars
        if (iBar % 2 == 1) then
            iSw SwingSec 10, iSwing, iStepSec
            iM2 table iBase + 3, iTab
            iM4 table iBase + 5, iTab
            if (iM2 > 0) then
                schedule "FeltPiano", iStart + 10 * iStepSec + iSw, 5.5 * iStepSec, iM2, iVel * 0.62, iWarm, 0.12
            endif
            if (iM4 > 0) then
                schedule "FeltPiano", iStart + 10 * iStepSec + iSw + 0.024, 5.5 * iStepSec, iM4, iVel * 0.56, iWarm, 0.24
            endif
        endif
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; GuitarArpSeq - fingerpicked clean warm jazz guitar pattern
;   p4 = chordTab, p5 = beatsPerChord, p6 = cellTab, p7 = stride16, p8 = vel, p9 = toneHz, p10 = swing
; ----------------------------------------------------------------------------
instr GuitarArpSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iCellTab = p6
    iStride  = (p7 >= 1 ? int(p7) : 2)
    iVel     = p8
    iTone    = (p9 > 400 ? p9 : 2300)
    iSwing   = p10
    iNumCh   = int(ftlen(iChTab) / 6)
    iCellLen = ftlen(iCellTab)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iBase = iCh * 6
        iS    = 0
        while (iS < 16) do
            iSlot = int(iS / iStride) % iCellLen
            iVIdx table iSlot, iCellTab
            iMidi table iBase + 1 + (iVIdx % 5), iChTab
            if (iMidi > 0) then
                iSw   SwingSec iS, iSwing, iStepSec
                iWhen = iBar * iBarSec + iS * iStepSec + iSw + rnd(0.008)
                iDur  = iStride * iStepSec * 2.2
                iNv   = (0.64 + (iS % 4 == 0 ? 0.16 : 0) + rnd(0.08)) * iVel
                iPan  = -0.28 + 0.56 * ((iS % 4) / 3.0)
                schedule "WarmGuitar", iWhen, iDur, iMidi, iNv, iTone, iPan
            endif
            iS += iStride
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; VelvetPadSeq - lush nocturnal VelvetPad chord bed
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = baseCut
; ----------------------------------------------------------------------------
instr VelvetPadSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpcSec  = (p5 > 0 ? p5 : 4) * iBeatSec
    iVel     = p6
    iCut     = (p7 > 150 ? p7 : 760)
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
                iPan = -0.72 + 1.44 * (iV / 4.0)
                schedule "VelvetPad", iT, max(0.25, iDur - 0.03), iMidi, iVel, iCut, iPan
            endif
            iV += 1
        od
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; JunoArpSeq - hypnotic Roland Juno-60 coding-synthwave pluck arpeggiator
;   p4 = chordTab, p5 = beatsPerChord, p6 = cellTab, p7 = stride16, p8 = vel, p9 = cutHz, p10 = swing, p11 = octUp
; ----------------------------------------------------------------------------
instr JunoArpSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iCellTab = p6
    iStride  = (p7 >= 1 ? int(p7) : 1)
    iVel     = p8
    iCut     = (p9 > 200 ? p9 : 2100)
    iSwing   = p10
    iOctUp   = p11
    iNumCh   = int(ftlen(iChTab) / 6)
    iCellLen = ftlen(iCellTab)
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iBase = iCh * 6
        iS    = 0
        while (iS < 16) do
            iSlot = int(iS / iStride) % iCellLen
            iVIdx table iSlot, iCellTab
            iMidi table iBase + 1 + (iVIdx % 5), iChTab
            if (iMidi > 0) then
                if (iOctUp > 0 && (iS % 8 == 6)) then
                    iMidi += 12
                endif
                iSw   SwingSec iS, iSwing, iStepSec
                iWhen = iBar * iBarSec + iS * iStepSec + iSw
                iDur  = iStride * iStepSec * 1.5
                iNv   = (0.60 + (iS % 4 == 0 ? 0.18 : 0) + rnd(0.06)) * iVel
                iPan  = 0.42 * sin(iS * 0.62 + iBar * 0.45)
                schedule "JunoPluck", iWhen, iDur + 0.3, iMidi, iNv, iCut, iPan
            endif
            iS += iStride
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; WarmBassSeq - cozy round fingered bass sequencer using WarmSubBass
;   p4 = chordTab, p5 = beatsPerChord, p6 = patBar1, p7 = patBar2, p8 = vel, p9 = swing
; ----------------------------------------------------------------------------
instr WarmBassSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iPat1    = p6
    iPat2    = p7
    iVel     = p8
    iSwing   = p9
    iNumCh   = int(ftlen(iChTab) / 6)
    iBars    = int(p3 / iBarSec + 0.05)

    iPrevMidi = 0
    iBar = 0
    while (iBar < iBars) do
        iCh   = int((iBar * 4) / iBpc) % iNumCh
        iRoot table iCh * 6, iChTab
        iPat  = (iBar % 2 == 0 ? iPat1 : iPat2)
        iCnt  = int(ftlen(iPat) / 5)
        iK    = 0
        while (iK < iCnt) do
            iStep table iK * 5, iPat
            iOff  table iK * 5 + 1, iPat
            iDurS table iK * 5 + 2, iPat
            iV    table iK * 5 + 3, iPat
            iMidi = iRoot + iOff
            iSw   SwingSec iStep, iSwing, iStepSec
            iWhen = iBar * iBarSec + iStep * iStepSec + iSw
            schedule "WarmSubBass", iWhen, iDurS * iStepSec, iMidi, iV * iVel, iPrevMidi
            iPrevMidi = iMidi
            iK += 1
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; WarmResolveEnd - clean tonic resolution with FeltPiano + VelvetPad (zero Rhodes)
;   p4 = endChordTab, p5 = padCut, p6 = useGuitar (0/1)
; ----------------------------------------------------------------------------
instr WarmResolveEnd
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iTab     = p4
    iCut     = (p5 > 150 ? p5 : 720)
    iGuitar  = int(p6)
    iNumCh   = int(ftlen(iTab) / 6)

    iR0 table 0, iTab
    schedule "WarmSubBass", 0, iBarSec * 1.1, iR0, 0.62, 0
    iV = 0
    while (iV < 5) do
        iM0 table 1 + iV, iTab
        if (iM0 > 0) then
            schedule "FeltPiano", iV * 0.032, iBarSec * 1.3, iM0, 0.60, 1550, -0.22 + 0.11 * iV
            schedule "VelvetPad", 0, iBarSec * 1.2, iM0, 0.45, iCut, -0.70 + 1.40 * (iV / 4.0)
        endif
        iV += 1
    od
    if (iNumCh >= 2) then
        iR1 table 6, iTab
        schedule "WarmSubBass", iBarSec, iBarSec * 2.2, iR1, 0.58, iR0
        iV = 0
        while (iV < 5) do
            iM1 table 7 + iV, iTab
            if (iM1 > 0) then
                schedule "FeltPiano", iBarSec + iV * 0.042, iBarSec * 2.6, iM1, 0.56, 1450, -0.24 + 0.12 * iV
                schedule "VelvetPad", iBarSec, iBarSec * 2.2, iM1, 0.48, iCut * 0.85, -0.72 + 1.44 * (iV / 4.0)
                if (iGuitar > 0 && iV >= 2) then
                    schedule "WarmGuitar", iBarSec + (iV - 2) * 0.28, iBarSec * 1.8, iM1, 0.44, 2100, -0.2 + 0.2 * (iV - 2)
                endif
            endif
            iV += 1
        od
    endif
    turnoff
endin
