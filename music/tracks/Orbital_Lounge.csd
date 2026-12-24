; @meta title: Orbital Lounge
; @meta genre: Space Jazz / Bebop Noir
; @meta style: lofi
; @meta bpm: 112
; @meta key: Fm
; @meta source: Orbital_Lounge.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_lofi.inc"

; ============================================================================
; Track Global Mix & Club-Jazz Profile (340 beats @ 112 BPM = 182.1s / 3:02)
; ============================================================================
giBPM           = 112
gkSideEns       = 0.08
gkSideBass      = 0.06
gkDelaySec      = 0.4018                 ; subtle smoky dotted-8th slap @ 112 BPM
gkDelayFb       = 0.18
gkRevDecay      = 0.78
gkRevDamp       = 4800
gkTapeWow       = 0.06
gkTapeDust      = 0.0015
gkTapeFadeStart = 326.0 * (60.0 / giBPM) ; SECONDS: fades tape dust cleanly over 4.5s
gkStyleLp       = 14500

; ============================================================================
; Jazz Triplet-Pocket Swing Helper
;   Maps 16th-note grid steps to authentic 112 BPM triplet-swing timing:
;   sub 0 -> 0.00 beat, sub 1 -> 0.30 beat, sub 2 -> 0.645 beat, sub 3 -> 0.83 beat
; ============================================================================
opcode JazzSwing, i, ii
    iStep, iBeatSec xin
    iSub = int(iStep) % 4
    iOff = 0
    if (iSub == 1) then
        iOff = iBeatSec * 0.05
    elseif (iSub == 2) then
        iOff = iBeatSec * 0.145
    elseif (iSub == 3) then
        iOff = iBeatSec * 0.08
    endif
    xout iOff
endop

; ============================================================================
; TenorSax - Warm, raspy, expressive smoky tenor saxophone
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = scoopSemi (e.g. -0.45)
; ============================================================================
instr TenorSax
    iMidi  = p4
    iVel   = p5
    iPan   = p6
    iScoop = p7
    iDur   = max(0.10, p3)
    iBaseF = cpsmidinn(iMidi)

    ; Expressive scoop-up pitch attack + delayed soulful vibrato on held notes
    iScoopT = min(0.075, iDur * 0.34)
    kScoop  linseg iScoop, iScoopT, 0, max(0.03, iDur - iScoopT), 0
    iVibDel = min(0.19, iDur * 0.55)
    iVibRis = min(0.22, max(0.05, iDur * 0.35))
    kVibD   linseg 0, iVibDel, 0, iVibRis, 0.22, max(0.04, iDur), 0.26
    kVib    lfo kVibD, 5.25 + rnd(0.35), 0
    kFreq   = iBaseF * semitone(kScoop + kVib)

    ; Dynamic breath envelope: crisp reed tongue attack, rich sustain, warm release
    iAtk    = min(0.032, iDur * 0.22)
    kAEnv   linsegr 0, iAtk, 1.0, max(0.03, iDur - iAtk), 0.86, 0.14, 0
    kFEnv   linsegr 0.38, iAtk * 1.1, 1.0, min(0.18, iDur * 0.45), 0.74, max(0.04, iDur), 0.64, 0.14, 0.25

    ; Raspy reed core: sawtooth + narrow pulse + subtle sub-reed growl
    aSaw    vco2 0.56, kFreq, 0
    aPls    vco2 0.42, kFreq, 2, 0.32
    aGrowl  vco2 0.12, kFreq * 0.5, 12

    ; Breathy close-mic air & reed chiff
    aAir    pinker
    aAir    butterbp aAir, 2100, 1500
    kAirE   linsegr 0, 0.015, 0.13, 0.065, 0.045, max(0.04, iDur), 0.038, 0.10, 0

    aRaw    = (aSaw + aPls + aGrowl) * 0.62 + aAir * kAirE

    ; Dynamic lowpass + warm tenor saxophone formant resonances (450, 1150, 2400 Hz)
    kCut    = limit((1150 + 2600 * kFEnv * (0.55 + 0.55 * iVel)) * gkMacro, 650, 5600)
    aFilt   moogladder aRaw, kCut, 0.14
    aForm   pareq aFilt, 450,  ampdb(3.6), 1.4, 0
    aForm   pareq aForm, 1150, ampdb(4.4), 1.6, 0
    aForm   pareq aForm, 2400, ampdb(2.8), 1.7, 0
    aForm   butterhp aForm, 145

    ; Gentle brassy reed saturation bite
    kDrive  = 1.35 + 0.55 * iVel
    aOut    = tanh(aForm * kDrive) * kAEnv * iVel * 0.36

    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL  += aL * 0.78
    gaDryR  += aR * 0.78
    gaDelL  += aL * 0.14
    gaDelR  += aR * 0.14
    gaRevL  += aL * 0.36
    gaRevR  += aR * 0.36
endin

; ============================================================================
; UprightBass - Woody, punchy plucked acoustic double bass
;   p4 = midi, p5 = vel (0..1)
; ============================================================================
instr UprightBass
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iDur  = max(0.12, p3)

    ; Plucked string envelope: fast woody attack, resonant decay
    kAEnv linsegr 0, 0.008, 1.0, min(0.24, iDur * 0.55), 0.68, max(0.04, iDur * 0.45), 0.42, 0.09, 0
    kFEnv expseg 1.0, 0.19, 0.24, max(0.06, iDur), 0.16

    ; Slight finger-pluck pitch drop on initial transient
    kPch  expseg 1.028, 0.018, 1.0, max(0.05, iDur), 1.0
    kF    = iFreq * kPch

    ; Warm gut-string core: fundamental + woody saw + triangle
    aFund oscili 0.72, kF, giSine
    aSaw  vco2   0.34, kF, 0
    aTri  vco2   0.30, kF, 12
    aStr  butterlp (aFund + aSaw + aTri), limit(220 + 1450 * kFEnv * (0.6 + 0.5 * iVel), 180, 2600)

    ; Finger-pluck wood transient
    aClkN noise 0.65, 0
    aClk  butterbp aClkN, 1050, 700
    aClk2 butterbp aClkN, 2350, 1100
    aClkE expsega 1.0, 0.018, 0.001, max(0.02, iDur), 0.001
    aPlk  = (aClk * 0.75 + aClk2 * 0.40) * aClkE * (0.28 + 0.22 * iVel)

    ; Acoustic upright bass wooden body resonances (110 Hz thump + 380 Hz wood)
    aBody = aStr + aPlk
    aBody pareq aBody, 110, ampdb(3.2), 1.2, 0
    aBody pareq aBody, 380, ampdb(2.6), 1.5, 0
    aBody butterhp aBody, 42

    aOut  = tanh(aBody * 1.28) * kAEnv * iVel * 0.62

    ; Route directly to gaBassL/R (no 7800 Hz dry LP) + touch of club room
    gaBassL += aOut
    gaBassR += aOut
    gaRevL  += aOut * 0.10
    gaRevR  += aOut * 0.10
endin

; ============================================================================
; JazzBrassHit - Punchy muted trumpet / trombone big-band section stab
;   p4 = midi, p5 = vel (0..1), p6 = pan (-1..1), p7 = muteBright (0.8..1.6)
; ============================================================================
instr JazzBrassHit
    iMidi  = p4
    iVel   = p5
    iPan   = p6
    iBrt   = (p7 > 0.2 ? p7 : 1.15)
    iDur   = max(0.09, p3)
    iBaseF = cpsmidinn(iMidi)

    ; Crisp horn lip-snap attack
    kSnap  linseg -0.22, min(0.024, iDur * 0.28), 0, max(0.02, iDur), 0
    kFreq  = iBaseF * semitone(kSnap)

    ; Punchy stab envelope
    iAtk   = 0.012
    kAEnv  linsegr 0, iAtk, 1.0, min(0.09, iDur * 0.45), 0.80, max(0.03, iDur), 0.62, 0.11, 0
    kFEnv  linsegr 0.35, 0.016, 1.0, min(0.11, iDur * 0.50), 0.56, max(0.03, iDur), 0.44, 0.10, 0.20

    ; Dual detuned brass section sawtooth + muted pulse
    aS1    vco2 0.54, kFreq, 0
    aS2    vco2 0.42, kFreq * 1.0045, 0
    aPls   vco2 0.26, kFreq, 2, 0.38
    aRaw   = (aS1 + aS2 + aPls) * 0.58

    ; Snappy brass filter + Harmon/muted horn formants
    kCut   = limit((850 + 3600 * kFEnv * iBrt * (0.6 + 0.45 * iVel)) * gkMacro, 600, 6800)
    aFilt  moogladder aRaw, kCut, 0.18
    aForm  pareq aFilt, 1580, ampdb(3.8), 1.5, 0
    aForm  pareq aForm, 3050, ampdb(2.4), 1.4, 0
    aForm  butterhp aForm, 210

    aOut   = tanh(aForm * 1.55) * kAEnv * iVel * 0.26

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.74
    gaDryR += aR * 0.74
    gaRevL += aL * 0.40
    gaRevR += aR * 0.40
endin

; ============================================================================
; JazzRide - Shimmering vintage Zildjian-style swung jazz ride cymbal
;   p4 = mode (0=ding, 1=skip-a-, 2=crash/sizzle), p5 = vel, p6 = pan
; ============================================================================
instr JazzRide
    iMode = int(p4)
    iVel  = p5
    iPan  = p6
    iDec  = (iMode == 2 ? 1.85 : (iMode == 1 ? 0.20 : 0.42))
    p3    = max(p3, iDec + 0.06)

    ; Crisp wood-tip stick ping (higher on skip note)
    iPingF = (iMode == 1 ? 3350 : 2880) * (0.985 + rnd(0.03))
    aPingE expsega 1.0, 0.022, 0.001, p3, 0.001
    aPing1 oscili 0.55, iPingF, giSine
    aPing2 oscili 0.35, iPingF * 1.47, giSine
    aPing  = (aPing1 + aPing2) * aPingE * (iMode == 2 ? 0.50 : 0.92)

    ; 6-oscillator inharmonic bronze shimmer + sparkling noise wash
    aWashE expsega 0.001, 0.004, 1.0, iDec, 0.0015
    a1     vco2 0.25, 314,  2, 0.28
    a2     vco2 0.25, 471,  2, 0.28
    a3     vco2 0.25, 629,  2, 0.28
    a4     vco2 0.25, 847,  2, 0.28
    a5     vco2 0.25, 1138, 2, 0.28
    a6     vco2 0.25, 1492, 2, 0.28
    aMet   sum a1, a2, a3, a4, a5, a6
    aMet   butterbp aMet, 5200, 3400
    aMet   butterhp aMet, 3100

    aN     noise 0.65, 0
    aN     butterbp aN, 5800, 3600
    aN     butterhp aN, 3600

    aWash  = (aMet * 0.52 + aN * 0.48) * aWashE * (iMode == 2 ? 1.15 : 0.72)
    aOut   = (aPing * 0.48 + aWash * 0.85) * iVel * 0.30

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.85
    gaDryR += aR * 0.85
    gaRevL += aL * 0.20
    gaRevR += aR * 0.20
endin

; ============================================================================
; JazzHatChick - Crisp foot-pedal hi-hat chick on beats 2 & 4
;   p4 = tune, p5 = vel, p6 = pan
; ============================================================================
instr JazzHatChick
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.07

    aEnv  expsega 0.001, 0.003, 1.0, 0.055, 0.001
    a1    vco2 0.30, 310 * octave(iTune), 2, 0.25
    a2    vco2 0.30, 448 * octave(iTune), 2, 0.25
    a3    vco2 0.30, 792 * octave(iTune), 2, 0.25
    aMet  butterhp (a1 + a2 + a3), 4200
    aN    noise 0.75, 0
    aN    butterbp aN, 6100, 3200
    aOut  = (aMet * 0.40 + aN * 0.60) * aEnv * iVel * 0.32

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.88
    gaDryR += aR * 0.88
    gaRevL += aL * 0.10
    gaRevR += aR * 0.10
endin

; ============================================================================
; JazzBrushRim - Jazz snare cross-stick rimshot, snappy accent, & brush swish
;   p4 = mode (0=rimshot, 1=snare accent, 2=brush swish), p5 = vel, p6 = pan
; ============================================================================
instr JazzBrushRim
    iMode = int(p4)
    iVel  = p5
    iPan  = p6

    if (iMode == 0) then
        p3    = 0.06
        aEnv1 expsega 1.0, 0.025, 0.001, 0.035, 0.001
        aW1   oscili 0.65, 1480 + rnd(40), gi808RimWave
        aW2   oscili 0.35, 2680 + rnd(60), giSine
        aN    noise 0.55, 0
        aN    butterbp aN, 2400, 1800
        aNE   expsega 1.0, 0.012, 0.001, 0.04, 0.001
        aOut  = ((aW1 + aW2) * aEnv1 * 0.65 + aN * aNE * 0.45) * iVel * 0.44
    elseif (iMode == 1) then
        p3    = 0.19
        aSE   expsega 1.0, 0.065, 0.001, 0.12, 0.001
        aCps  expsega 285, 0.028, 195, 0.15, 190
        aShl  oscili 0.55, aCps, giSine
        aN    noise 0.85, 0
        aN    butterbp aN, 3600, 3200
        aN    butterhp aN, 1200
        aNE   expsega 1.0, 0.14, 0.001, 0.04, 0.001
        aOut  = (aShl * aSE * 0.50 + aN * aNE * 0.68) * iVel * 0.42
    else
        p3    = 0.15
        aBE   linseg 0, 0.022, 1.0, 0.10, 0.12, 0.028, 0
        aN    pinker
        aN    butterbp aN, 3400, 2600
        aN    butterhp aN, 1500
        aOut  = aN * aBE * iVel * 0.32
    endif

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.82
    gaDryR += aR * 0.82
    gaRevL += aL * 0.24
    gaRevR += aR * 0.24
endin

; ============================================================================
; JazzKick - Punchy acoustic bebop bass drum (tight, warm, woody)
;   p4 = tune, p5 = vel, p6 = pan
; ============================================================================
instr JazzKick
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.28

    ; Subtle sidechain only so walking bass stays bold
    gkSidechain = max(gkSidechain, iVel * 0.38)

    aCps  expsega 168 * octave(iTune), 0.042, 62 * octave(iTune), 0.22, 56 * octave(iTune)
    aEnv  expsega 0.001, 0.004, 1.0, 0.22, 0.001
    aBody oscili 0.85, aCps, giSine
    aH2   oscili 0.22, aCps * 2.0, giSine

    ; Soft felt-beater transient
    aClkN noise 0.50, 0
    aClk  butterbp aClkN, 1750, 1200
    aClkE expsega 1.0, 0.012, 0.001, 0.20, 0.001

    aOut  = tanh(((aBody + aH2) * aEnv + aClk * aClkE * 0.26) * 1.20) * iVel * 0.64
    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.90
    gaDryR += aR * 0.90
    gaRevL += aL * 0.10
    gaRevR += aR * 0.10
endin

; ============================================================================
; Custom Bebop Jazz Sequencers
; ============================================================================

; ----------------------------------------------------------------------------
; BebopKitSeq - Classic swung jazz ride + 2&4 hat chick + rim/snare + kick
;   p4 = rideVel, p5 = hatVel, p6 = compVel, p7 = kickVel, p8 = mode (0=intro,1=groove,2=shout,3=trio)
; ----------------------------------------------------------------------------
instr BebopKitSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iRideV   = p4
    iHatV    = p5
    iCompV   = p6
    iKickV   = p7
    iMode    = int(p8)
    iSteps   = int(p3 / iStepSec + 0.05)

    iS = 0
    while (iS < iSteps) do
        iBarStep = iS % 16
        i2Bar    = iS % 32
        i4Bar    = iS % 64
        iSw      JazzSwing iS, iBeatSec
        iWhen    = iS * iStepSec + iSw + rnd(0.004)

        ; Classic swung jazz ride: ding (1), ding (2), -a- (2&), ding (3), ding (4), -a- (4&)
        if (iRideV > 0.001) then
            if (iBarStep == 0 || iBarStep == 8) then
                schedule "JazzRide", iWhen, 0.48, 0, iRideV * (0.94 + rnd(0.08)), 0.30
            elseif (iBarStep == 4 || iBarStep == 12) then
                schedule "JazzRide", iWhen, 0.45, 0, iRideV * (1.04 + rnd(0.08)), 0.30
            elseif (iBarStep == 6 || iBarStep == 14) then
                schedule "JazzRide", iWhen, 0.24, 1, iRideV * (0.76 + rnd(0.08)), 0.32
            endif
            ; Extra ride sizzle accent at bar 4 beat 4& in shout mode
            if (iMode == 2 && i4Bar == 62) then
                schedule "JazzRide", iWhen, 0.90, 2, iRideV * 0.72, 0.34
            endif
        endif

        ; Crisp foot hi-hat chick on beats 2 & 4
        if (iHatV > 0.001) then
            if (iBarStep == 4 || iBarStep == 12) then
                schedule "JazzHatChick", iWhen, 0.07, 0.0, iHatV * (0.96 + rnd(0.08)), -0.26
            endif
        endif

        ; Snappy brushed / rimshot / snare comping
        if (iCompV > 0.001) then
            if (iMode == 3) then
                ; Trio breakdown: smoky brush sweeps + crisp rimshot hits
                if (iBarStep == 4 || iBarStep == 12) then
                    schedule "JazzBrushRim", iWhen, 0.15, 2, iCompV * 0.78, -0.14
                endif
                if (i2Bar == 6 || i2Bar == 12 || i2Bar == 22 || i2Bar == 28) then
                    schedule "JazzBrushRim", iWhen, 0.06, 0, iCompV * (0.88 + rnd(0.10)), -0.16
                endif
            elseif (iMode == 0) then
                ; Intro: tight rimshot comping
                if (i2Bar == 12 || i2Bar == 22 || i2Bar == 28) then
                    schedule "JazzBrushRim", iWhen, 0.06, 0, iCompV * (0.85 + rnd(0.10)), -0.16
                endif
            else
                ; Groove & Shout: interactive bebop snare comping + rimshot
                if (i2Bar == 6 || i2Bar == 22) then
                    schedule "JazzBrushRim", iWhen, 0.18, 1, iCompV * (0.68 + rnd(0.10)), -0.12
                elseif (i2Bar == 12 || i2Bar == 28) then
                    schedule "JazzBrushRim", iWhen, 0.06, 0, iCompV * (0.88 + rnd(0.10)), -0.16
                elseif (i2Bar == 30) then
                    schedule "JazzBrushRim", iWhen, 0.18, 1, iCompV * (0.78 + rnd(0.10)), -0.12
                endif
                if (iMode == 2 && (i4Bar == 58 || i4Bar == 60 || i4Bar == 62)) then
                    ; Shout-chorus snare pickup fill
                    schedule "JazzBrushRim", iWhen, 0.18, 1, iCompV * (0.92 + rnd(0.08)), -0.10
                endif
            endif
        endif

        ; Punchy jazz kick accents ("dropping bombs" + solid downbeat anchor)
        if (iKickV > 0.001) then
            if (i2Bar == 0) then
                schedule "JazzKick", iWhen, 0.28, 0.0, iKickV * (0.94 + rnd(0.06)), 0.0
            elseif (i2Bar == 10 && iMode >= 1) then
                schedule "JazzKick", iWhen, 0.26, 0.0, iKickV * (0.74 + rnd(0.08)), 0.0
            elseif (i2Bar == 16) then
                schedule "JazzKick", iWhen, 0.28, 0.0, iKickV * (0.86 + rnd(0.06)), 0.0
            elseif (i2Bar == 26 && iMode >= 1) then
                schedule "JazzKick", iWhen, 0.26, 0.0, iKickV * (0.78 + rnd(0.08)), 0.0
            elseif (iMode == 2 && (i4Bar == 62)) then
                schedule "JazzKick", iWhen, 0.28, 0.0, iKickV * 0.96, 0.0
            endif
        endif

        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; WalkBassSeq - Confident swinging walking quarter-note UprightBass sequencer
;   Table rows: [step16, midi, dur16, vel]
;   p4 = bassTab, p5 = loopBars, p6 = velScale
; ----------------------------------------------------------------------------
instr WalkBassSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec
    iTab      = p4
    iLoopSec  = (p5 >= 1 ? int(p5) : 8) * iBarSec
    iVelS     = p6
    iNumNotes = int(ftlen(iTab) / 4)
    iCycles   = int(p3 / iLoopSec + 0.05)

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep table iK * 4 + 0, iTab
            iMidi table iK * 4 + 1, iTab
            iDurS table iK * 4 + 2, iTab
            iVel  table iK * 4 + 3, iTab
            iSw   JazzSwing iStep, iBeatSec
            iWhen = iCycStart + iStep * iStepSec + iSw + rnd(0.005)
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawD = iDurS * iStepSec
                iDur  = (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen)
                schedule "UprightBass", iWhen, max(0.09, iDur), iMidi, iVel * iVelS
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BebopCompSeq - Sharp, syncopated, crunchy DX7EP jazz piano comping stabs
;   p4 = chordTab (6-col), p5 = beatsPerChord, p6 = vel, p7 = tineBright,
;   p8 = patternMode (0=intro stabs, 1=charleston comp, 2=active bebop, 3=trio)
; ----------------------------------------------------------------------------
instr BebopCompSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iBpcSec  = iBpc * iBeatSec
    iVel     = p6
    iTine    = (p7 > 0.1 ? p7 : 1.95)
    iMode    = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBpcSec <= p3 ? iBpcSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6

        ; Hit 1: Crisp syncopated stab (alternates downbeat / beat 1& / beat 2&)
        if (iMode == 0) then
            iSt1 = (iIdx % 2 == 0 ? 0 : 2)
            iH1  = iBeatSec * 0.55
        elseif (iMode == 3) then
            iSt1 = (iIdx % 2 == 0 ? 0 : 6)
            iH1  = iBeatSec * 0.62
        else
            iSt1 = (iIdx % 2 == 0 ? 0 : 2)
            iH1  = iBeatSec * 0.42
        endif
        iSw1   JazzSwing iSt1, iBeatSec
        iWhen1 = iT + iSt1 * iStepSec + iSw1
        if (iWhen1 < p3 - 0.04) then
            iV = 0
            while (iV < 5) do
                iMidi table iBase + 1 + iV, iTab
                if (iMidi > 0) then
                    iPan   = -0.48 + 0.96 * (iV / 4.0)
                    iStrum = iV * 0.008 + rnd(0.004)
                    iNv    = iVel * (0.90 + rnd(0.14))
                    schedule "DX7EP", iWhen1 + iStrum, iH1, iMidi, iNv, iPan, iTine
                endif
                iV += 1
            od
        endif

        ; Hit 2: Charleston-style syncopated answer on beat 2& or beat 3&
        iSt2   = (iIdx % 2 == 0 ? 6 : 10)
        iSw2   JazzSwing iSt2, iBeatSec
        iWhen2 = iT + iSt2 * iStepSec + iSw2
        iH2    = (iMode == 2 ? iBeatSec * 0.34 : iBeatSec * 0.48)
        if (iWhen2 < p3 - 0.04 && iDur >= iBeatSec * 3.0) then
            iV = 0
            while (iV < 5) do
                iMidi table iBase + 1 + iV, iTab
                if (iMidi > 0) then
                    iPan   = -0.44 + 0.88 * (iV / 4.0)
                    iStrum = iV * 0.007 + rnd(0.004)
                    iNv    = iVel * (0.76 + rnd(0.14))
                    schedule "DX7EP", iWhen2 + iStrum, iH2, iMidi, iNv, iPan, iTine * 0.94
                endif
                iV += 1
            od
        endif

        ; Hit 3 (Active / Bebop mode): sharp anticipation stab on beat 4&
        if (iMode >= 1 && (iIdx % 2 == 1) && iDur >= iBeatSec * 3.5) then
            iSt3   = 14
            iSw3   JazzSwing iSt3, iBeatSec
            iWhen3 = iT + iSt3 * iStepSec + iSw3
            iH3    = iBeatSec * 0.28
            if (iWhen3 < p3 - 0.04) then
                iV = 1
                while (iV < 5) do
                    iMidi table iBase + 1 + iV, iTab
                    if (iMidi > 0) then
                        iPan   = -0.38 + 0.80 * (iV / 4.0)
                        iStrum = (iV - 1) * 0.006 + rnd(0.003)
                        iNv    = iVel * (0.72 + rnd(0.12))
                        schedule "DX7EP", iWhen3 + iStrum, iH3, iMidi, iNv, iPan, iTine * 1.05
                    endif
                    iV += 1
                od
            endif
        endif

        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BrassStabSeq - Punchy 3-voice big-band horn section stabs
;   Table rows: [step16, dur16, vel, n1, n2, n3]
;   p4 = brassTab, p5 = loopBars, p6 = velScale, p7 = muteBright
; ----------------------------------------------------------------------------
instr BrassStabSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iLoopSec = (p5 >= 1 ? int(p5) : 8) * iBarSec
    iVelS    = p6
    iBrt     = (p7 > 0.2 ? p7 : 1.18)
    iNumHits = int(ftlen(iTab) / 6)
    iCycles  = int(p3 / iLoopSec + 0.05)

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumHits) do
            iStep table iK * 6 + 0, iTab
            iDurS table iK * 6 + 1, iTab
            iVel  table iK * 6 + 2, iTab
            iN1   table iK * 6 + 3, iTab
            iN2   table iK * 6 + 4, iTab
            iN3   table iK * 6 + 5, iTab
            iSw   JazzSwing iStep, iBeatSec
            iWhen = iCycStart + iStep * iStepSec + iSw + rnd(0.004)
            if (iWhen < p3 - 0.02) then
                iRawD = iDurS * iStepSec
                iDur  = max(0.09, (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen))
                if (iN1 > 0) then
                    schedule "JazzBrassHit", iWhen,         iDur, iN1, iVel * iVelS * 0.92, -0.34, iBrt * 0.94
                endif
                if (iN2 > 0) then
                    schedule "JazzBrassHit", iWhen + 0.005, iDur, iN2, iVel * iVelS * 0.96,  0.04, iBrt
                endif
                if (iN3 > 0) then
                    schedule "JazzBrassHit", iWhen + 0.009, iDur, iN3, iVel * iVelS * 1.00,  0.36, iBrt * 1.06
                endif
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; JazzLineSeq - Swung melody / solo sequencer for TenorSax or DX7EP
;   Table rows: [step16, midi, dur16, vel, pan, p7param]
;   p4 = "InstrName", p5 = tab, p6 = loopBars, p7 = velScale
; ----------------------------------------------------------------------------
instr JazzLineSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec
    SInstr    strget p4
    iTab      = p5
    iLoopSec  = (p6 >= 1 ? int(p6) : 8) * iBarSec
    iVelS     = p7
    iNumNotes = int(ftlen(iTab) / 6)
    iCycles   = int(p3 / iLoopSec + 0.05)

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep table iK * 6 + 0, iTab
            iMidi table iK * 6 + 1, iTab
            iDurS table iK * 6 + 2, iTab
            iVel  table iK * 6 + 3, iTab
            iPan  table iK * 6 + 4, iTab
            iP7   table iK * 6 + 5, iTab
            iSw   JazzSwing iStep, iBeatSec
            iWhen = iCycStart + iStep * iStepSec + iSw + rnd(0.006)
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawD = iDurS * iStepSec
                iDur  = (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen)
                schedule SInstr, iWhen, max(0.09, iDur), iMidi, iVel * iVelS, iPan, iP7
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ============================================================================
; Harmonic Progression Tables: [bassMidi, n0, n1, n2, n3, n4] (Key of F minor)
;   8-bar Bebop Noir cycle:
;   Fm9 -> Bb13 -> Ebmaj9 -> Abmaj7 -> Dm7b5 -> G7b9 -> Cm9 -> C7#9
; ============================================================================
giProgMain ftgen 10, 0, -48, -2, \
    41, 56, 60, 63, 67, 70, \
    46, 56, 60, 62, 67, 70, \
    39, 55, 58, 62, 65, 70, \
    44, 55, 58, 60, 63, 68, \
    38, 53, 56, 60, 62, 67, \
    43, 53, 56, 59, 62, 67, \
    36, 55, 58, 62, 63, 67, \
    36, 52, 58, 63, 68, 72

; ============================================================================
; Walking Upright Bass Tables: [step16, midi, dur16, vel] (8 bars / 128 steps)
;   Fm9 -> Bb13 -> Ebmaj9 -> Abmaj7 -> Dm7b5 -> G7b9 -> Cm9 -> C7#9
;   with chromatic approach notes & occasional swung skip-note pickups!
; ============================================================================

; Walking Line A (Confident, swinging quarter-note groove) - 35 notes = 140 values
giBassWalkA ftgen 20, 0, -140, -2, \
    0,   41, 3.6, 0.94, \
    4,   43, 3.5, 0.80, \
    8,   44, 3.6, 0.84, \
    12,  45, 3.5, 0.88, \
    16,  46, 3.6, 0.92, \
    20,  44, 3.5, 0.80, \
    24,  41, 3.6, 0.84, \
    28,  40, 3.5, 0.88, \
    32,  39, 3.6, 0.94, \
    36,  41, 3.5, 0.80, \
    40,  43, 3.6, 0.84, \
    44,  45, 3.5, 0.88, \
    48,  44, 3.6, 0.92, \
    52,  43, 3.5, 0.80, \
    56,  41, 3.6, 0.84, \
    60,  39, 2.2, 0.86, \
    62,  39, 1.5, 0.62, \
    64,  38, 3.6, 0.94, \
    68,  41, 3.5, 0.82, \
    72,  44, 3.6, 0.86, \
    76,  42, 3.5, 0.88, \
    80,  43, 3.6, 0.94, \
    84,  41, 3.5, 0.82, \
    88,  39, 3.6, 0.84, \
    92,  37, 3.5, 0.88, \
    96,  36, 3.6, 0.94, \
    100, 38, 3.5, 0.80, \
    104, 39, 3.6, 0.84, \
    108, 40, 3.5, 0.88, \
    112, 43, 3.6, 0.92, \
    116, 42, 3.5, 0.82, \
    120, 41, 3.6, 0.84, \
    124, 40, 2.2, 0.90, \
    126, 40, 1.5, 0.68, \
    30,  40, 1.4, 0.56

; Walking Line B (Solo & Shout variation with higher upper-register turns) - 35 notes = 140 values
giBassWalkB ftgen 21, 0, -140, -2, \
    0,   41, 3.6, 0.95, \
    4,   48, 3.5, 0.82, \
    8,   47, 3.6, 0.86, \
    12,  45, 3.5, 0.88, \
    16,  46, 3.6, 0.94, \
    20,  43, 3.5, 0.80, \
    24,  41, 3.6, 0.84, \
    28,  40, 3.5, 0.88, \
    32,  39, 3.6, 0.95, \
    36,  43, 3.5, 0.82, \
    40,  46, 3.6, 0.86, \
    44,  45, 3.5, 0.88, \
    48,  44, 3.6, 0.94, \
    52,  48, 3.5, 0.82, \
    56,  46, 3.6, 0.84, \
    60,  39, 2.2, 0.88, \
    62,  39, 1.5, 0.64, \
    64,  38, 3.6, 0.95, \
    68,  44, 3.5, 0.84, \
    72,  46, 3.6, 0.86, \
    76,  42, 3.5, 0.90, \
    80,  43, 3.6, 0.95, \
    84,  47, 3.5, 0.84, \
    88,  44, 3.6, 0.86, \
    92,  37, 3.5, 0.88, \
    96,  36, 3.6, 0.95, \
    100, 43, 3.5, 0.82, \
    104, 42, 3.6, 0.86, \
    108, 40, 3.5, 0.88, \
    112, 36, 3.6, 0.94, \
    116, 38, 3.5, 0.82, \
    120, 39, 3.6, 0.86, \
    124, 40, 2.2, 0.92, \
    126, 40, 1.5, 0.70, \
    94,  37, 1.4, 0.58

; ============================================================================
; TenorSax Melody & Solo Tables: [step16, midi, dur16, vel, pan, scoopSemi]
;   All original F-minor / F-dorian / F-blues bebop licks (with blue note B=71/59!)
; ============================================================================

; Head A1 (8 bars / 128 steps): Swaggering blues-noir main theme - 30 notes = 180 values
giHeadA1 ftgen 30, 0, -180, -2, \
    0,   65, 2.0, 0.86,  0.04, -0.35, \
    2,   68, 2.0, 0.90,  0.06, -0.45, \
    4,   70, 2.0, 0.92,  0.06,  0.00, \
    6,   71, 2.2, 0.96,  0.08, -0.55, \
    8,   72, 5.2, 0.98,  0.08, -0.25, \
    18,  74, 2.0, 0.92,  0.10, -0.40, \
    20,  72, 2.0, 0.84,  0.06,  0.00, \
    22,  70, 2.0, 0.86,  0.04,  0.00, \
    24,  68, 3.8, 0.88,  0.02, -0.30, \
    32,  67, 5.0, 0.90,  0.04, -0.35, \
    38,  65, 2.0, 0.80,  0.00,  0.00, \
    40,  67, 2.0, 0.86,  0.02,  0.00, \
    42,  70, 4.2, 0.92,  0.06, -0.40, \
    48,  72, 3.6, 0.94,  0.08, -0.35, \
    52,  70, 2.0, 0.84,  0.04,  0.00, \
    54,  68, 2.0, 0.82,  0.02,  0.00, \
    56,  67, 4.4, 0.86,  0.00, -0.25, \
    66,  68, 2.0, 0.86,  0.04, -0.30, \
    68,  71, 2.2, 0.94,  0.08, -0.50, \
    70,  72, 2.0, 0.92,  0.08,  0.00, \
    72,  74, 4.4, 0.96,  0.10, -0.40, \
    80,  75, 2.0, 0.96,  0.12, -0.45, \
    82,  74, 2.0, 0.86,  0.08,  0.00, \
    84,  71, 2.0, 0.90,  0.06, -0.35, \
    86,  70, 3.8, 0.86,  0.04,  0.00, \
    96,  72, 5.2, 0.94,  0.06, -0.40, \
    104, 70, 2.0, 0.86,  0.04,  0.00, \
    106, 68, 2.0, 0.84,  0.02,  0.00, \
    112, 75, 4.5, 0.98,  0.12, -0.60, \
    118, 72, 5.5, 0.92,  0.06, -0.25

; Head A2 (8 bars / 128 steps): Answered second chorus with higher climactic peak - 31 notes = 186 values
giHeadA2 ftgen 31, 0, -186, -2, \
    0,   72, 2.0, 0.90,  0.06, -0.35, \
    2,   75, 2.0, 0.94,  0.10, -0.45, \
    4,   77, 4.8, 1.00,  0.12, -0.50, \
    10,  75, 2.0, 0.86,  0.08,  0.00, \
    12,  74, 2.0, 0.88,  0.06,  0.00, \
    16,  74, 3.6, 0.94,  0.08, -0.40, \
    20,  72, 2.0, 0.86,  0.04,  0.00, \
    22,  70, 2.0, 0.84,  0.02,  0.00, \
    24,  69, 4.2, 0.88,  0.02, -0.35, \
    32,  70, 2.0, 0.88,  0.04, -0.25, \
    34,  74, 4.2, 0.96,  0.10, -0.45, \
    40,  75, 2.0, 0.92,  0.10,  0.00, \
    42,  74, 2.0, 0.86,  0.08,  0.00, \
    44,  72, 2.0, 0.84,  0.04,  0.00, \
    48,  72, 4.6, 0.94,  0.06, -0.35, \
    54,  70, 2.0, 0.84,  0.02,  0.00, \
    56,  68, 4.0, 0.86,  0.00, -0.25, \
    64,  68, 2.0, 0.86,  0.02, -0.30, \
    66,  71, 2.0, 0.94,  0.06, -0.50, \
    68,  72, 2.0, 0.92,  0.08,  0.00, \
    70,  74, 2.0, 0.94,  0.10,  0.00, \
    72,  77, 4.2, 0.98,  0.12, -0.45, \
    80,  79, 3.8, 1.00,  0.14, -0.55, \
    84,  77, 2.0, 0.90,  0.10,  0.00, \
    86,  74, 2.0, 0.88,  0.08,  0.00, \
    88,  71, 3.8, 0.92,  0.06, -0.40, \
    96,  72, 4.4, 0.94,  0.08, -0.35, \
    102, 70, 2.0, 0.86,  0.04,  0.00, \
    104, 68, 2.0, 0.84,  0.02,  0.00, \
    112, 75, 3.8, 0.98,  0.12, -0.60, \
    116, 72, 7.0, 0.94,  0.06, -0.25

; Solo B1 (8 bars / 128 steps): Soulful mid-register blues licks & blue-note bends - 36 notes = 216 values
giSoloB1 ftgen 32, 0, -216, -2, \
    2,   65, 1.8, 0.84,  0.02, -0.30, \
    4,   68, 1.8, 0.88,  0.04, -0.40, \
    6,   71, 2.2, 0.96,  0.08, -0.65, \
    8,   72, 3.6, 0.94,  0.08,  0.00, \
    12,  70, 1.8, 0.84,  0.04,  0.00, \
    14,  68, 1.8, 0.82,  0.02,  0.00, \
    16,  70, 2.0, 0.88,  0.04, -0.30, \
    18,  74, 3.8, 0.94,  0.08, -0.45, \
    22,  72, 1.8, 0.84,  0.06,  0.00, \
    24,  70, 1.8, 0.84,  0.04,  0.00, \
    26,  69, 3.4, 0.88,  0.02, -0.35, \
    34,  67, 1.8, 0.84,  0.00, -0.25, \
    36,  70, 1.8, 0.88,  0.04,  0.00, \
    38,  72, 1.8, 0.90,  0.06,  0.00, \
    40,  74, 3.6, 0.94,  0.08, -0.40, \
    44,  75, 1.8, 0.92,  0.10,  0.00, \
    46,  74, 1.8, 0.86,  0.08,  0.00, \
    48,  72, 3.6, 0.92,  0.06, -0.30, \
    52,  68, 1.8, 0.84,  0.02,  0.00, \
    54,  67, 1.8, 0.82,  0.00,  0.00, \
    56,  65, 3.4, 0.86, -0.02, -0.25, \
    64,  65, 1.8, 0.84,  0.00, -0.25, \
    66,  68, 1.8, 0.88,  0.04, -0.35, \
    68,  71, 1.8, 0.94,  0.08, -0.50, \
    70,  72, 1.8, 0.92,  0.08,  0.00, \
    72,  74, 2.0, 0.96,  0.10,  0.00, \
    74,  77, 4.2, 0.98,  0.12, -0.50, \
    80,  75, 1.8, 0.92,  0.10,  0.00, \
    82,  74, 1.8, 0.88,  0.08,  0.00, \
    84,  71, 2.0, 0.92,  0.06, -0.40, \
    86,  70, 3.8, 0.88,  0.04,  0.00, \
    96,  72, 3.6, 0.94,  0.06, -0.35, \
    100, 75, 2.0, 0.96,  0.10, -0.45, \
    104, 72, 2.0, 0.88,  0.06,  0.00, \
    112, 75, 4.0, 0.98,  0.12, -0.60, \
    118, 74, 4.6, 0.92,  0.08, -0.30

; Solo B2 (8 bars / 128 steps): Climbing double-time bebop runs & high blues wails - 46 notes = 276 values
giSoloB2 ftgen 33, 0, -276, -2, \
    0,   72, 1.0, 0.88,  0.06,  0.00, \
    1,   74, 1.0, 0.90,  0.08,  0.00, \
    2,   75, 1.0, 0.92,  0.10,  0.00, \
    3,   77, 1.2, 0.96,  0.12,  0.00, \
    4,   79, 3.8, 1.00,  0.14, -0.45, \
    8,   77, 1.8, 0.90,  0.10,  0.00, \
    10,  75, 1.8, 0.88,  0.08,  0.00, \
    12,  74, 1.8, 0.88,  0.06,  0.00, \
    14,  72, 1.8, 0.86,  0.04,  0.00, \
    16,  74, 2.0, 0.94,  0.08, -0.35, \
    18,  77, 2.0, 0.96,  0.10, -0.40, \
    20,  79, 1.0, 0.94,  0.12,  0.00, \
    21,  77, 1.0, 0.90,  0.10,  0.00, \
    22,  74, 1.8, 0.88,  0.08,  0.00, \
    24,  72, 1.8, 0.86,  0.04,  0.00, \
    26,  70, 3.6, 0.88,  0.02, -0.30, \
    32,  70, 1.8, 0.88,  0.04, -0.25, \
    34,  74, 1.8, 0.92,  0.08,  0.00, \
    36,  75, 1.8, 0.94,  0.10,  0.00, \
    38,  77, 1.8, 0.96,  0.12,  0.00, \
    40,  79, 4.2, 1.00,  0.14, -0.50, \
    46,  77, 1.8, 0.90,  0.10,  0.00, \
    48,  75, 3.6, 0.94,  0.08, -0.35, \
    52,  72, 1.8, 0.88,  0.04,  0.00, \
    54,  70, 1.8, 0.86,  0.02,  0.00, \
    56,  68, 3.6, 0.86,  0.00, -0.25, \
    64,  72, 1.0, 0.88,  0.06,  0.00, \
    65,  74, 1.0, 0.90,  0.08,  0.00, \
    66,  75, 1.0, 0.94,  0.10,  0.00, \
    67,  77, 1.0, 0.96,  0.12,  0.00, \
    68,  80, 4.6, 1.00,  0.16, -0.55, \
    74,  77, 1.8, 0.92,  0.12,  0.00, \
    76,  75, 1.8, 0.90,  0.08,  0.00, \
    80,  79, 2.0, 0.98,  0.14, -0.45, \
    82,  77, 1.8, 0.92,  0.10,  0.00, \
    84,  75, 1.8, 0.90,  0.08,  0.00, \
    86,  74, 1.8, 0.88,  0.06,  0.00, \
    88,  71, 3.8, 0.94,  0.06, -0.50, \
    96,  72, 1.8, 0.92,  0.06, -0.30, \
    98,  75, 1.8, 0.94,  0.10,  0.00, \
    100, 77, 1.8, 0.96,  0.12,  0.00, \
    102, 79, 1.8, 0.98,  0.14,  0.00, \
    104, 80, 4.8, 1.00,  0.16, -0.60, \
    112, 79, 2.0, 0.96,  0.14, -0.35, \
    114, 75, 2.0, 0.92,  0.10,  0.00, \
    116, 72, 6.2, 0.94,  0.06, -0.25

; Solo B3 (8 bars / 128 steps): Peak swagger & tumbling bebop descent into Trio - 38 notes = 228 values
giSoloB3 ftgen 34, 0, -228, -2, \
    0,   77, 3.8, 0.98,  0.12, -0.50, \
    4,   80, 2.0, 1.00,  0.16, -0.45, \
    6,   82, 4.8, 1.00,  0.16, -0.60, \
    12,  80, 1.8, 0.92,  0.12,  0.00, \
    14,  77, 1.8, 0.90,  0.10,  0.00, \
    16,  79, 2.0, 0.94,  0.12, -0.35, \
    18,  77, 1.8, 0.90,  0.10,  0.00, \
    20,  74, 1.8, 0.88,  0.08,  0.00, \
    22,  72, 1.8, 0.86,  0.04,  0.00, \
    24,  70, 3.8, 0.88,  0.02, -0.30, \
    32,  74, 2.0, 0.94,  0.08, -0.40, \
    34,  75, 1.8, 0.94,  0.10,  0.00, \
    36,  74, 1.8, 0.88,  0.08,  0.00, \
    38,  70, 1.8, 0.86,  0.04,  0.00, \
    40,  72, 3.8, 0.92,  0.06, -0.30, \
    48,  75, 2.0, 0.94,  0.10, -0.40, \
    50,  72, 1.8, 0.88,  0.06,  0.00, \
    52,  70, 1.8, 0.86,  0.04,  0.00, \
    54,  68, 1.8, 0.84,  0.02,  0.00, \
    56,  67, 3.8, 0.86,  0.00, -0.25, \
    64,  71, 2.0, 0.94,  0.06, -0.55, \
    66,  72, 1.8, 0.92,  0.08,  0.00, \
    68,  74, 1.8, 0.94,  0.10,  0.00, \
    70,  77, 3.6, 0.98,  0.12, -0.45, \
    76,  74, 1.8, 0.88,  0.08,  0.00, \
    80,  75, 1.0, 0.94,  0.10,  0.00, \
    81,  74, 1.0, 0.90,  0.08,  0.00, \
    82,  72, 1.0, 0.88,  0.06,  0.00, \
    83,  71, 1.0, 0.88,  0.04,  0.00, \
    84,  70, 1.8, 0.86,  0.02,  0.00, \
    86,  68, 1.8, 0.84,  0.00,  0.00, \
    88,  67, 3.6, 0.86, -0.02, -0.25, \
    96,  67, 2.0, 0.84,  0.00, -0.20, \
    98,  70, 2.0, 0.88,  0.04, -0.30, \
    100, 72, 4.0, 0.90,  0.06, -0.25, \
    108, 70, 2.0, 0.82,  0.04,  0.00, \
    112, 68, 2.0, 0.82,  0.02,  0.00, \
    114, 65, 7.5, 0.84,  0.00, -0.30

; Trio Breakdown Right-Hand Bluesy DX7EP Licks (8 bars / 128 steps) - 24 notes = 144 values
giTrioEPLicks ftgen 35, 0, -144, -2, \
    4,   77, 3.2, 0.68,  0.22, 2.10, \
    8,   75, 2.0, 0.60,  0.14, 1.90, \
    10,  72, 3.8, 0.64,  0.18, 2.00, \
    18,  74, 3.6, 0.66,  0.24, 2.15, \
    24,  70, 3.4, 0.60,  0.12, 1.85, \
    34,  70, 2.0, 0.62,  0.16, 1.95, \
    36,  74, 3.8, 0.68,  0.22, 2.15, \
    42,  75, 2.0, 0.64,  0.26, 2.10, \
    44,  72, 3.6, 0.62,  0.14, 1.95, \
    50,  72, 2.0, 0.60,  0.16, 1.95, \
    52,  68, 4.0, 0.62,  0.10, 1.85, \
    66,  71, 2.0, 0.68,  0.20, 2.20, \
    68,  72, 2.0, 0.66,  0.18, 2.10, \
    70,  74, 3.8, 0.70,  0.24, 2.20, \
    82,  75, 2.0, 0.70,  0.26, 2.20, \
    84,  74, 2.0, 0.64,  0.18, 2.00, \
    86,  71, 3.8, 0.66,  0.14, 2.10, \
    98,  72, 3.6, 0.68,  0.20, 2.15, \
    104, 70, 2.0, 0.62,  0.12, 1.95, \
    106, 68, 2.0, 0.60,  0.10, 1.90, \
    112, 75, 3.2, 0.72,  0.26, 2.25, \
    116, 74, 2.0, 0.66,  0.18, 2.10, \
    118, 72, 2.0, 0.64,  0.14, 2.00, \
    120, 70, 4.0, 0.64,  0.10, 1.95

; Shout Chorus TenorSax Riff (8 bars / 128 steps): Punchy big-band trading licks - 30 notes = 180 values
giShoutSax ftgen 36, 0, -180, -2, \
    0,   77, 1.8, 0.96,  0.08, -0.40, \
    2,   75, 1.8, 0.92,  0.06,  0.00, \
    4,   77, 3.2, 1.00,  0.12, -0.50, \
    14,  74, 1.8, 0.92,  0.08, -0.30, \
    16,  77, 2.0, 0.98,  0.12, -0.45, \
    18,  79, 3.6, 1.00,  0.14, -0.50, \
    32,  75, 1.8, 0.94,  0.10, -0.35, \
    34,  74, 1.8, 0.90,  0.06,  0.00, \
    36,  75, 3.2, 0.98,  0.12, -0.45, \
    46,  72, 1.8, 0.90,  0.06,  0.00, \
    48,  75, 2.0, 0.96,  0.10, -0.40, \
    50,  77, 3.6, 1.00,  0.14, -0.50, \
    64,  74, 1.8, 0.94,  0.08, -0.35, \
    66,  77, 1.8, 0.98,  0.12, -0.40, \
    68,  80, 3.8, 1.00,  0.16, -0.55, \
    78,  79, 1.8, 0.96,  0.14,  0.00, \
    80,  77, 1.8, 0.94,  0.10,  0.00, \
    82,  74, 1.8, 0.92,  0.08,  0.00, \
    84,  71, 3.4, 0.96,  0.06, -0.50, \
    96,  72, 1.8, 0.94,  0.06, -0.35, \
    98,  75, 1.8, 0.96,  0.10,  0.00, \
    100, 77, 1.8, 0.98,  0.12,  0.00, \
    102, 79, 1.8, 1.00,  0.14,  0.00, \
    104, 80, 3.8, 1.00,  0.16, -0.55, \
    112, 79, 1.8, 0.98,  0.14, -0.35, \
    114, 77, 1.8, 0.96,  0.12,  0.00, \
    116, 75, 1.8, 0.94,  0.10,  0.00, \
    118, 74, 1.8, 0.94,  0.08,  0.00, \
    120, 72, 2.0, 0.96,  0.06,  0.00, \
    124, 75, 3.2, 1.00,  0.12, -0.60

; ============================================================================
; JazzBrassHit Section Stab Tables: [step16, dur16, vel, n1, n2, n3] (8 bars / 128 steps)
; ============================================================================

; Head Call-and-Response Brass Stabs (8 bars) - 10 hits = 60 values
giBrassHead ftgen 40, 0, -60, -2, \
    14,  1.8, 0.86,  60, 63, 67, \
    28,  2.2, 0.90,  62, 67, 70, \
    46,  1.8, 0.84,  58, 62, 65, \
    60,  2.4, 0.92,  60, 63, 68, \
    78,  1.8, 0.88,  56, 60, 65, \
    90,  2.0, 0.92,  59, 62, 68, \
    94,  1.8, 0.96,  59, 65, 68, \
    108, 2.0, 0.90,  58, 63, 67, \
    122, 1.8, 0.94,  58, 63, 68, \
    126, 2.0, 1.00,  58, 64, 70

; Solo Background Big-Band Riff Punches (8 bars) - 12 hits = 72 values
giBrassSolo ftgen 41, 0, -72, -2, \
    6,   1.6, 0.78,  60, 63, 67, \
    14,  1.6, 0.82,  60, 63, 67, \
    22,  1.8, 0.84,  62, 67, 70, \
    38,  1.6, 0.80,  58, 62, 67, \
    54,  1.8, 0.84,  60, 63, 68, \
    62,  1.6, 0.86,  60, 63, 68, \
    70,  1.6, 0.84,  56, 60, 65, \
    86,  1.8, 0.88,  59, 62, 68, \
    94,  1.8, 0.92,  59, 65, 68, \
    102, 1.6, 0.86,  58, 63, 67, \
    118, 1.8, 0.92,  58, 63, 68, \
    126, 1.8, 0.98,  58, 64, 70

; Shout Chorus Big-Band Stabs (8 bars, trading with sax!) - 14 hits = 84 values
giBrassShout ftgen 42, 0, -84, -2, \
    8,   1.8, 0.94,  63, 67, 72, \
    12,  1.6, 0.98,  63, 67, 72, \
    24,  1.8, 0.94,  62, 67, 70, \
    28,  2.0, 1.00,  62, 67, 74, \
    40,  1.8, 0.94,  62, 65, 70, \
    44,  1.6, 0.98,  62, 65, 70, \
    56,  1.8, 0.96,  60, 63, 68, \
    60,  2.0, 1.00,  60, 63, 72, \
    74,  1.8, 0.96,  60, 65, 68, \
    88,  1.8, 0.96,  59, 65, 68, \
    92,  2.0, 1.00,  59, 65, 71, \
    108, 1.8, 0.96,  62, 67, 72, \
    122, 1.6, 0.98,  63, 68, 72, \
    126, 2.0, 1.00,  64, 70, 75

</CsInstruments>
<CsScore>
t 0 112

; ============================================================================
; INTRO: Swinging Upright Bass + Jazz Ride + Smoky EP Stabs (beats 0-32 | 0:00-0:17.1)
; ============================================================================
i "Macro"        0    32   0.86   0.98
; Confident walking upright bass from bar 1
i "WalkBassSeq"  0    32   20     8      0.94
; Classic swung jazz ride + 2&4 hat chick (rimshot & kick enter bars 5-8)
i "BebopKitSeq"  0    16   0.92   0.78   0.00   0.00   0
i "BebopKitSeq"  16   16   0.96   0.82   0.76   0.62   0
; Sharp syncopated smoky DX7EP comping stabs
i "BebopCompSeq" 0    32   10     4      0.46   1.95   0
; Punchy 2-hit brass pickup on beat 30-31.5 launching into Head A!
i "JazzBrassHit" 30.0 0.45 58     0.86  -0.32   1.15
i "JazzBrassHit" 30.0 0.45 63     0.90   0.04   1.20
i "JazzBrassHit" 30.0 0.45 68     0.94   0.34   1.25
i "JazzBrassHit" 31.3 0.50 58     0.92  -0.32   1.20
i "JazzBrassHit" 31.3 0.50 64     0.96   0.04   1.25
i "JazzBrassHit" 31.3 0.50 70     1.00   0.34   1.30

; ============================================================================
; HEAD A: Bold TenorSax Blues-Noir Theme + Brass Responses (beats 32-96 | 0:17.1-0:51.4)
; ============================================================================
; Chorus 1 (beats 32-64)
i "Macro"        32   32   0.98   1.04
i "WalkBassSeq"  32   32   20     8      0.98
i "BebopKitSeq"  32   32   1.00   0.86   0.86   0.82   1
i "BebopCompSeq" 32   32   10     4      0.46   2.05   1
i "JazzLineSeq"  32   32   "TenorSax"    30     8      0.96
i "BrassStabSeq" 32   32   40     8      0.92   1.18

; Chorus 2 (beats 64-96)
i "Macro"        64   32   1.04   1.08
i "WalkBassSeq"  64   32   21     8      1.00
i "BebopKitSeq"  64   32   1.02   0.88   0.90   0.86   1
i "BebopCompSeq" 64   32   10     4      0.48   2.10   1
i "JazzLineSeq"  64   32   "TenorSax"    31     8      0.98
i "BrassStabSeq" 64   32   40     8      0.96   1.22

; ============================================================================
; SOLO B: Climbing TenorSax Bebop Improv (beats 96-192 | 0:51.4-1:42.9)
; ============================================================================
; Solo Chorus 1 (beats 96-128): Soulful blues bends & pocket swagger
i "Macro"        96   32   1.06   1.10
i "WalkBassSeq"  96   32   20     8      1.00
i "BebopKitSeq"  96   32   1.02   0.88   0.92   0.86   1
i "BebopCompSeq" 96   32   10     4      0.48   2.15   2
i "JazzLineSeq"  96   32   "TenorSax"    32     8      0.98

; Solo Chorus 2 (beats 128-160): Climbing double-time bebop runs + brass punches
i "Macro"        128  32   1.10   1.14
i "WalkBassSeq"  128  32   21     8      1.02
i "BebopKitSeq"  128  32   1.05   0.90   0.96   0.90   2
i "BebopCompSeq" 128  32   10     4      0.50   2.22   2
i "JazzLineSeq"  128  32   "TenorSax"    33     8      1.00
i "BrassStabSeq" 128  32   41     8      0.90   1.22

; Solo Chorus 3 (beats 160-192): Peak wails & tumbling bebop descent into trio
i "Macro"        160  32   1.14   0.94
i "WalkBassSeq"  160  32   20     8      1.00
i "BebopKitSeq"  160  32   1.02   0.86   0.90   0.84   1
i "BebopCompSeq" 160  32   10     4      0.46   2.08   1
i "JazzLineSeq"  160  32   "TenorSax"    34     8      0.98
i "BrassStabSeq" 160  16   41     8      0.86   1.18

; ============================================================================
; BREAKDOWN: Smoky Trio Groove (beats 192-224 | 1:42.9-2:00.0)
;   UprightBass + DX7EP comping & bluesy right-hand licks + brushes/rimshot/ride
; ============================================================================
i "Macro"        192  16   0.88   0.84
i "Macro"        208  16   0.84   1.04
i "WalkBassSeq"  192  32   20     8      0.96
i "BebopKitSeq"  192  32   0.88   0.80   0.86   0.56   3
i "BebopCompSeq" 192  32   10     4      0.42   1.90   3
i "JazzLineSeq"  192  32   "DX7EP"       35     8      0.94
; Crisp snare + brass pickup into the Reprise
i "JazzBrushRim" 222.5 0.18 1     0.86  -0.12
i "JazzBrushRim" 223.3 0.18 1     0.94  -0.10
i "JazzBrassHit" 222.7 0.45 58    0.92  -0.32   1.20
i "JazzBrassHit" 222.7 0.45 64    0.96   0.04   1.25
i "JazzBrassHit" 222.7 0.45 70    1.00   0.34   1.30

; ============================================================================
; HEAD REPRISE & BIG FINISH (beats 224-340 | 2:00.0-3:02.1)
; ============================================================================
; Head Reprise Chorus 1 (beats 224-256)
i "Macro"        224  32   1.04   1.10
i "WalkBassSeq"  224  32   20     8      1.00
i "BebopKitSeq"  224  32   1.04   0.88   0.92   0.88   1
i "BebopCompSeq" 224  32   10     4      0.48   2.15   1
i "JazzLineSeq"  224  32   "TenorSax"    30     8      0.98
i "BrassStabSeq" 224  32   40     8      0.96   1.24

; Head Reprise Chorus 2 (beats 256-288)
i "Macro"        256  32   1.10   1.14
i "WalkBassSeq"  256  32   21     8      1.02
i "BebopKitSeq"  256  32   1.06   0.90   0.96   0.90   2
i "BebopCompSeq" 256  32   10     4      0.50   2.22   2
i "JazzLineSeq"  256  32   "TenorSax"    31     8      1.00
i "BrassStabSeq" 256  32   40     8      1.00   1.28

; Big-Band Shout Chorus (beats 288-320): Sax + Brass trading punches!
i "Macro"        288  32   1.14   1.18
i "WalkBassSeq"  288  32   21     8      1.04
i "BebopKitSeq"  288  32   1.08   0.92   1.00   0.94   2
i "BebopCompSeq" 288  32   10     4      0.52   2.28   2
i "JazzLineSeq"  288  32   "TenorSax"    36     8      1.02
i "BrassStabSeq" 288  32   42     8      1.02   1.32

; ============================================================================
; CLASSIC JAZZ STING FINALE: Sharp Fm9/13 Hit + Ride Sizzle + Clean Fade
;   (beats 320-340 | 2:51.4-3:02.1)
; ============================================================================
i "Macro"        320  20   1.16   0.78

; Sharp Fm9/13 Big-Band Sting on beat 320
i "UprightBass"  320.0 3.2  41    1.04
i "JazzKick"     320.0 0.30 0.0   0.98   0.00
i "JazzBrushRim" 320.0 0.20 1     0.92  -0.12
i "JazzRide"     320.0 4.5  2     1.04   0.32

; Crunchy Fm9/13 piano chord (Ab3, C4, D4[13], Eb4, G4)
i "DX7EP"        320.00 1.4 56    0.58  -0.46   2.25
i "DX7EP"        320.01 1.4 60    0.58  -0.22   2.25
i "DX7EP"        320.02 1.4 62    0.60   0.00   2.30
i "DX7EP"        320.03 1.4 63    0.58   0.22   2.25
i "DX7EP"        320.04 1.4 67    0.60   0.46   2.30

; Full Seatbelts brass section sting (Fm9/13)
i "JazzBrassHit" 320.00 1.15 56   0.96  -0.42   1.26
i "JazzBrassHit" 320.01 1.15 62   0.98  -0.14   1.30
i "JazzBrassHit" 320.01 1.15 67   1.00   0.18   1.32
i "JazzBrassHit" 320.02 1.15 72   1.00   0.44   1.35

; TenorSax bluesy sign-off flourish landing on the 13th (D5) -> 9th (G4)
i "TenorSax"     320.00 1.35 77   1.02   0.08  -0.45
i "TenorSax"     321.50 0.65 74   0.88   0.06  -0.30
i "TenorSax"     322.25 1.85 72   0.84   0.04  -0.25

e 340
</CsScore>
</CsoundSynthesizer>
