; ============================================================================
; livemap.kmcd.dev — Csound 7 Studio Orchestra Library (lib/studio.inc)
;
; Shared virtual-analog, FM, drum, suspense, and mastering orchestra included
; by every standard .csd track in music/tracks/.
; ============================================================================

sr     = 44100
ksmps  = 32
nchnls = 2
0dbfs  = 1.0

; Sine wavetable for FM and oscillators
giSine ftgen 0, 0, 16384, 10, 1

; Global audio buses
gaDryL  init 0
gaDryR  init 0
gaPadL  init 0
gaPadR  init 0
gaBassL init 0
gaBassR init 0
gaDelL  init 0
gaDelR  init 0
gaRevL  init 0
gaRevR  init 0

; Global modulation & mix parameters (overridden per track in <CsInstruments>)
giBPM           init 120
gkSidechain     init 0
gkCutoffMacro   init 0.92
gkDelaySec      init 0.375
gkDelayFb       init 0.45
gkRevDecay      init 0.85
gkRevDamp       init 4800
gkSidePad       init 0.40
gkSideBass      init 0.28
gkTapeWow       init 0.0
gkTapeDust      init 0.0
gkTapeFadeStart init 9999.0
gkWarmthTilt    init -0.3
gkStyleLp       init 16500

; ----------------------------------------------------------------------------
; Macro — smooth section-level filter cutoff automation
;   p4 = start multiplier, p5 = end multiplier
; ----------------------------------------------------------------------------
instr Macro
    kVal linseg p4, p3, p5
    gkCutoffMacro = kVal
endin

; ----------------------------------------------------------------------------
; Kick — punchy 909 / analog / lo-fi kick + sidechain trigger
;   p4 = vel, p5 = startHz, p6 = endHz, p7 = ampDecay, p8 = clickAmt, p9 = lpHz
; ----------------------------------------------------------------------------
instr Kick
    iVel    = p4
    iStart  = (p5 > 0 ? p5 : 148)
    iEnd    = (p6 > 0 ? p6 : 46)
    iDec    = (p7 > 0 ? p7 : 0.28)
    iClick  = (p8 >= 0 ? p8 : 0.26)
    iLp     = (p9 > 0 ? p9 : 6000)

    aFreq   expseg iStart, 0.048, iEnd, iDec * 2.5, iEnd * 0.92
    aBody   oscili 1.0, aFreq, giSine
    aEnv    expseg 0.001, 0.0015, 1.0, iDec * 2.6, 0.0005
    aAtk    linseg 0, 0.0015, 1, p3 - 0.0015, 1

    aClkN   noise 1.0, 0.0
    aClkS   oscili 1.0, 1900, giSine
    aClkE   expseg 1.0, 0.009, 0.0001
    aSig    = (aBody * aEnv * aAtk + (aClkS * 0.6 + aClkN * 0.4) * aClkE * iClick) * iVel
    aSig    = tanh(aSig * 1.45) * 0.72
    aSig    butterlp aSig, iLp

    gaDryL  += aSig
    gaDryR  += aSig
    gaRevL  += aSig * 0.04
    gaRevR  += aSig * 0.04

    kSc     expseg 1.0, 0.16, 0.001
    if (kSc * iVel > gkSidechain) then
        gkSidechain = kSc * iVel
    endif
endin

; ----------------------------------------------------------------------------
; Snare — pitched woody body + filtered noise snap
;   p4 = vel, p5 = bodyHz, p6 = noiseBpHz, p7 = noiseDecay, p8 = lpHz, p9 = pan
; ----------------------------------------------------------------------------
instr Snare
    iVel   = p4
    iBodyF = (p5 > 0 ? p5 : 185)
    iBpF   = (p6 > 0 ? p6 : 2100)
    iNDec  = (p7 > 0 ? p7 : 0.13)
    iLpF   = (p8 > 0 ? p8 : 7200)
    iPan   = p9

    aBF    expseg iBodyF * 1.55, 0.022, iBodyF, 0.12, iBodyF * 0.95
    aBody  oscili 1.0, aBF, giSine
    aBEnv  expseg 1.0, 0.085, 0.0005

    aN     noise 1.0, 0.0
    aBp    butterbp aN, iBpF, iBpF * 0.75
    aHp    butterhp aN, 620
    aNEnv  expseg 1.0, iNDec * 2.2, 0.0005

    aAtk   linseg 0, 0.0015, 1, p3 - 0.0015, 1
    aSig   = tanh((aBody * aBEnv * 0.58 + (aBp * 0.72 + aHp * 0.28) * aNEnv * 0.72) * 1.35) * aAtk * iVel * 0.62
    aSig   butterlp aSig, iLpF

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.20
    gaRevR += aR * 0.20
endin

; ----------------------------------------------------------------------------
; Clap — 909-style 4-burst stereo handclap
;   p4 = vel, p5 = decaySec, p6 = pan
; ----------------------------------------------------------------------------
instr Clap
    iVel = p4
    iDec = (p5 > 0 ? p5 : 0.14)
    iPan = p6

    aN1  noise 1.0, 0.0
    aN2  noise 1.0, 0.0
    ; 4 micro-bursts spaced ~11ms apart + airy tail
    kE   linseg 0, 0.001, 0.9, 0.009, 0.15, 0.001, 0.95, 0.010, 0.18, 0.001, 0.92, 0.010, 0.20, 0.001, 1.0, iDec * 3.0, 0.0001
    aEnv = a(kE)

    aL   butterbp aN1, 1450, 900
    aL2  butterbp aN1, 2700, 1200
    aR   butterbp aN2, 1480, 900
    aR2  butterbp aN2, 2650, 1200

    aOutL = (aL * 0.65 + aL2 * 0.40) * aEnv * iVel * 0.44
    aOutR = (aR * 0.65 + aR2 * 0.40) * aEnv * iVel * 0.44
    gaDryL += aOutL * (0.9 - iPan * 0.25)
    gaDryR += aOutR * (0.9 + iPan * 0.25)
    gaRevL += aOutL * 0.24
    gaRevR += aOutR * 0.24
endin

; ----------------------------------------------------------------------------
; Hat — classic 6-oscillator metallic 808/909 cymbal network + air
;   p4 = vel, p5 = decaySec, p6 = toneHz, p7 = pan
; ----------------------------------------------------------------------------
instr Hat
    iVel  = p4
    iDec  = (p5 > 0 ? p5 : 0.04)
    iTone = (p6 > 0 ? p6 : 8200)
    iPan  = p7

    a1 vco2 0.16, 205.3, 10
    a2 vco2 0.16, 304.4, 10
    a3 vco2 0.16, 369.6, 10
    a4 vco2 0.16, 522.7, 10
    a5 vco2 0.16, 540.0, 10
    a6 vco2 0.16, 800.0, 10
    aN noise 0.45, 0.0

    aSrc = (a1 + a2 + a3 + a4 + a5 + a6) * 0.62 + aN * 0.38
    aHp  butterhp aSrc, 5600
    aBp  butterbp aSrc, iTone, iTone * 0.55
    aEnv expseg 0.001, 0.001, 1.0, iDec * 3.8, 0.0003
    aSig = (aHp * 0.55 + aBp * 0.45) * aEnv * iVel * 0.28

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.10
    gaRevR += aR * 0.10
endin

; ----------------------------------------------------------------------------
; Rim — tactile modular / Mr. Robot rimshot click
;   p4 = vel, p5 = freqHz, p6 = pan
; ----------------------------------------------------------------------------
instr Rim
    iVel  = p4
    iFreq = (p5 > 0 ? p5 : 860)
    iPan  = p6

    aP   oscili 1.0, iFreq, giSine
    aPE  expseg 1.0, 0.018, 0.0003
    aN   noise 1.0, 0.0
    aBp  butterbp aN, iFreq * 2.1, iFreq * 0.55
    aNE  expseg 1.0, 0.009, 0.0003
    aSig = tanh((aP * aPE * 0.72 + aBp * aNE * 0.55) * 1.45) * iVel * 0.42

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.22
    gaRevR += aR * 0.22
endin

; ----------------------------------------------------------------------------
; Tom — resonant analog tom for section transition fills
;   p4 = vel, p5 = startHz, p6 = endHz, p7 = pan
; ----------------------------------------------------------------------------
instr Tom
    iVel   = p4
    iStart = (p5 > 0 ? p5 : 150)
    iEnd   = (p6 > 0 ? p6 : 82)
    iPan   = p7

    aF   expseg iStart, 0.06, iEnd, 0.24, iEnd * 0.94
    aOsc oscili 1.0, aF, giSine
    aEnv expseg 0.001, 0.002, 1.0, 0.28, 0.0004
    aSig = tanh(aOsc * 1.25) * aEnv * iVel * 0.48

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.18
    gaRevR += aR * 0.18
endin

; ----------------------------------------------------------------------------
; SubImpact — cinematic deep sub-boom (92Hz -> 28Hz) for suspense pivots
;   p4 = vel
; ----------------------------------------------------------------------------
instr SubImpact
    iVel = p4
    aF   expseg 96, 0.18, 29, 1.8, 26
    aSub oscili 1.0, aF, giSine
    aSE  expseg 0.001, 0.008, 1.0, 1.9, 0.0004
    aN   noise 1.0, 0.0
    aRmb moogladder2 aN, 320, 0.25
    aRE  expseg 1.0, 0.35, 0.0004
    aSig = tanh((aSub * aSE * 0.90 + aRmb * aRE * 0.48) * 1.35) * iVel * 0.72

    gaDryL += aSig
    gaDryR += aSig
    gaRevL += aSig * 0.35
    gaRevR += aSig * 0.35

    kSc expseg 1.0, 0.38, 0.001
    if (kSc * iVel > gkSidechain) then
        gkSidechain = kSc * iVel
    endif
endin

; ----------------------------------------------------------------------------
; NoiseSweep — smooth stereo bandpass pink-noise riser / downlifter
;   p4 = vel, p5 = fromHz, p6 = toHz
; ----------------------------------------------------------------------------
instr NoiseSweep
    iVel  = p4
    iFrom = (p5 > 20 ? p5 : 220)
    iTo   = (p6 > 20 ? p6 : 4200)

    aNL  pinker
    aNR  pinker
    kFc  expseg iFrom, p3, iTo
    kEnv linseg 0, p3 * 0.5, 1, p3 * 0.5, 0
    kEnv = pow(max(kEnv, 0), 0.78)

    aL   butterbp aNL, kFc, kFc * 0.42
    aR   butterbp aNR, kFc * 1.04, kFc * 0.42
    aL   = aL * kEnv * iVel * 0.36
    aR   = aR * kEnv * iVel * 0.36

    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.55
    gaRevR += aR * 0.55
endin

; ----------------------------------------------------------------------------
; ChoralPad — detuned analog poly pad with optional 90s Hackers glass formant
;   p4 = midi, p5 = vel, p6 = baseCutoff, p7 = formantAmt, p8 = pan
; ----------------------------------------------------------------------------
instr ChoralPad
    iFreq   = cpsmidinn(p4)
    iVel    = p5
    iCut    = (p6 > 100 ? p6 : 860)
    iForm   = p7
    iPan    = p8

    iDet    = 1.0075
    kPw     lfo 0.22, 0.29, 0
    aS1     vco2 0.34, iFreq / iDet, 0
    aS2     vco2 0.34, iFreq * iDet, 0
    aP      vco2 0.24, iFreq * 1.001, 2, 0.5 + kPw
    aSub    vco2 0.18, iFreq * 0.5, 12

    kLfo    lfo 0.14, 0.17, 0
    kEnv    linenr 1.0, 0.75, 2.2, 0.01
    kFc     = limit(iCut * gkCutoffMacro * (1.0 + kLfo) * (0.45 + 0.55 * kEnv), 140, 10500)

    aRawL   = aS1 + aP + aSub
    aRawR   = aS2 + aP + aSub
    aL      moogladder2 aRawL, kFc, 0.22
    aR      moogladder2 aRawR, kFc * 1.03, 0.22

    if (iForm > 0.01) then
        aMono = 0.5 * (aRawL + aRawR)
        aFm1  butterbp aMono, 780, 260
        aFm2  butterbp aMono, 2020, 620
        aGls  = (aFm1 * 0.55 + aFm2 * 0.45) * iForm * 0.72
        aL    += aGls
        aR    += aGls * 0.92
    endif

    aL = aL * kEnv * iVel * 0.26 * (0.75 - iPan * 0.25)
    aR = aR * kEnv * iVel * 0.26 * (0.75 + iPan * 0.25)

    gaPadL += aL
    gaPadR += aR
    gaRevL += aL * 0.56
    gaRevR += aR * 0.56
endin

; ----------------------------------------------------------------------------
; TensionDrone — brooding Mr. Robot dark sub + detuned fifth analog drone
;   p4 = midi, p5 = vel
; ----------------------------------------------------------------------------
instr TensionDrone
    iMidi = p4
    while (iMidi > 43) do
        iMidi -= 12
    od
    iFreq = cpsmidinn(iMidi)
    iVel  = p5

    aSub  oscili 0.46, iFreq, giSine
    aS1   vco2 0.34, iFreq * 2.0 * 0.9965, 0
    aS2   vco2 0.34, iFreq * 2.0 * 1.0035, 0
    aFif  vco2 0.20, iFreq * 3.0 * 0.999, 12

    kLfo  lfo 0.30, 0.11, 0
    kEnv  linenr 1.0, 1.3, 2.6, 0.01
    kFc   = limit(240 * gkCutoffMacro * (0.78 + kLfo), 95, 1850)

    aL    moogladder2 aS1 + aFif, kFc, 0.34
    aR    moogladder2 aS2 + aFif, kFc * 1.04, 0.34

    aOutL = tanh((aSub + aL) * 1.25) * kEnv * iVel * 0.38
    aOutR = tanh((aSub + aR) * 1.25) * kEnv * iVel * 0.38

    gaDryL += aOutL
    gaDryR += aOutR
    gaRevL += aOutL * 0.34
    gaRevR += aOutR * 0.34
endin

; ----------------------------------------------------------------------------
; AnalogArp — Juno/Prophet-style 16th resonant analog arpeggio
;   p4 = midi, p5 = vel, p6 = baseCut, p7 = res, p8 = accent, p9 = pan
; ----------------------------------------------------------------------------
instr AnalogArp
    iDrift = semitone(rnd(0.05) - 0.025)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iCut   = (p6 > 80 ? p6 : 360)
    iRes   = (p7 > 0 ? p7 : 0.42)
    iAcc   = p8
    iPan   = p9

    aO1   vco2 0.52, iFreq, 0
    aO2   vco2 0.42, iFreq * 1.0042, 2, 0.38
    aSrc  = aO1 + aO2

    kFEnv expseg 1.0, 0.14 * (1.0 + 0.55 * iAcc), 0.05, 0.2, 0.01
    kAEnv mxadsr 0.004, 0.18, 0.22, 0.14
    kFc   = limit(iCut * gkCutoffMacro + 2250 * gkCutoffMacro * kFEnv * (0.55 + 0.45 * iVel + 0.5 * iAcc), 110, 11500)
    kRes  = limit(iRes + 0.12 * iAcc, 0.05, 0.78)

    aFilt moogladder2 aSrc, kFc, kRes
    aSig  = tanh(aFilt * 1.32) * kAEnv * iVel * 0.30
    aSig  butterhp aSig, 165

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaDelL += aL * 0.65
    gaDelR += aR * 0.65
    gaRevL += aL * 0.36
    gaRevR += aR * 0.36
endin

; ----------------------------------------------------------------------------
; Bass — deep Moog / SH-101 / smooth acid bass
;   p4 = midi, p5 = vel, p6 = baseCut, p7 = envAmt, p8 = res, p9 = accent
; ----------------------------------------------------------------------------
instr Bass
    iFreq   = cpsmidinn(p4)
    iVel    = p5
    iCut    = (p6 > 60 ? p6 : 190)
    iEnvAmt = (p7 > 0 ? p7 : 1200)
    iRes    = (p8 > 0 ? p8 : 0.38)
    iAcc    = p9

    aSub  oscili 0.58, iFreq, giSine
    aSaw  vco2 0.54, iFreq, 0
    aSqr  vco2 0.22, iFreq * 0.5, 2, 0.45

    kFEnv expseg 1.0, 0.15 * (1.0 + 0.45 * iAcc), 0.08, 0.25, 0.02
    kAEnv mxadsr 0.004, 0.22, 0.72, 0.22
    kFc   = limit(iCut * gkCutoffMacro + iEnvAmt * gkCutoffMacro * kFEnv * (0.60 + 0.40 * iVel + 0.80 * iAcc), 75, 5800)
    kRes  = limit(iRes + 0.18 * iAcc, 0.05, 0.78)

    aUp   moogladder2 aSaw + aSqr, kFc, kRes
    aSig  = tanh((aSub + aUp) * 1.42) * kAEnv * iVel * 0.46

    gaBassL += aSig
    gaBassR += aSig
endin

; ----------------------------------------------------------------------------
; Rhodes — warm FM electric piano with suitcase stereo autopan tremolo
;   p4 = midi, p5 = vel, p6 = tineBright, p7 = pan
; ----------------------------------------------------------------------------
instr Rhodes
    iDrift  = semitone(rnd(0.06) - 0.03)
    iFreq   = cpsmidinn(p4) * iDrift
    iVel    = p5
    iBright = (p6 > 0 ? p6 : 0.50)
    iPan    = p7

    iPitchScale = pow(2.0, (60.0 - p4) / 36.0)
    kBody   expseg 0.001, 0.0045, 1.0, 3.0 * iPitchScale, 0.002
    kRel    linenr 1.0, 0.004, 0.38, 0.01
    kTine   expseg 1.0, 0.24 * iPitchScale, 0.01
    kBell   expseg 1.0, 0.05, 0.001

    kNdx    = (0.35 + 1.15 * iVel * iBright) * kTine
    aCar    foscili 1.0, iFreq, 1.0, 2.0, kNdx, giSine
    aH3     oscili 0.14 * kTine, iFreq * 3.0, giSine
    aBel    oscili 0.08 * iBright * kBell * iVel, iFreq * 7.0, giSine

    aSig    = tanh((aCar * kBody + aH3 + aBel) * 1.15) * kRel * iVel * 0.28
    aSig    butterlp aSig, 2600 + 1400 * iVel
    aSig    butterhp aSig, 125

    kTrem   lfo 0.18, 2.7, 0
    iBaseP  = limit(iPan + (p4 - 60) * 0.018, -0.7, 0.7)
    aL      = aSig * (1.0 - kTrem) * (0.78 - 0.28 * iBaseP)
    aR      = aSig * (1.0 + kTrem) * (0.78 + 0.28 * iBaseP)

    gaPadL  += aL
    gaPadR  += aR
    gaDelL  += aL * 0.38
    gaDelR  += aR * 0.38
    gaRevL  += aL * 0.64
    gaRevR  += aR * 0.64
endin

; ----------------------------------------------------------------------------
; GlassPluck — crystalline FM glass marimba / kalimba bell pluck
;   p4 = midi, p5 = vel, p6 = pan
; ----------------------------------------------------------------------------
instr GlassPluck
    iFreq = cpsmidinn(p4) * semitone(rnd(0.04) - 0.02)
    iVel  = p5
    iPan  = p6

    kEnv  expseg 0.001, 0.003, 1.0, 0.58, 0.0005
    kFmE  expseg 1.0, 0.13, 0.01
    aFM   foscili 1.0, iFreq, 1.0, 3.0, (0.55 + 0.95 * iVel) * kFmE, giSine
    aH4   oscili 0.12 * kFmE, iFreq * 4.0, giSine
    aSig  = (aFM * kEnv + aH4) * iVel * 0.26
    aSig  butterlp aSig, 4200
    aSig  butterhp aSig, 210

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaDelL += aL * 0.74
    gaDelR += aR * 0.74
    gaRevL += aL * 0.60
    gaRevR += aR * 0.60
endin

; ----------------------------------------------------------------------------
; SynthLead — warm expressive vibrato synth lead tucked into chorus/delay/hall
;   p4 = midi, p5 = vel, p6 = cutoffHz, p7 = pan
; ----------------------------------------------------------------------------
instr SynthLead
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iCut  = (p6 > 200 ? p6 : 1780)
    iPan  = p7

    kVibD linseg 0, 0.14, 0, 0.28, 0.0052, 10, 0.0052
    kVib  lfo kVibD, 4.1, 0
    kF    = iFreq * (1.0 + kVib)

    aO1   vco2 0.30, kF * 0.9972, 0
    aO2   vco2 0.30, kF * 1.0028, 2, 0.42
    aTri  vco2 0.36, kF, 12
    aBel  oscili 0.20, kF * 2.0, giSine
    kBelE expseg 1.0, 0.26, 0.001

    kEnv  mxadsr 0.052, 0.65, 0.48, 0.88
    kFc   = limit(iCut * (0.45 + 0.62 * kEnv * (0.6 + 0.4 * iVel)), 220, 9500)
    aSig  moogladder2 (aO1 + aO2 + aTri + aBel * kBelE), kFc, 0.22
    aSig  = aSig * kEnv * iVel * 0.28
    aSig  butterhp aSig, 200

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaDelL += aL * 0.80
    gaDelR += aR * 0.80
    gaRevL += aL * 0.72
    gaRevR += aR * 0.72
endin

; ----------------------------------------------------------------------------
; EerieStrings — haunted high-register bowed minor-2nd/tritone harmonics
;   p4 = midi, p5 = vel
; ----------------------------------------------------------------------------
instr EerieStrings
    iFreq = cpsmidinn(p4)
    iVel  = p5

    kVib  lfo 0.0052, 4.7, 0
    kTrem lfo 0.18, 0.34, 0
    kF    = iFreq * (1.0 + kVib)

    aS1   vco2 0.35, kF * 0.998, 0
    aS2   vco2 0.35, kF * 1.002, 0
    aAir  oscili 0.22, kF * 2.0, giSine

    kEnv  linenr 1.0, 0.80, 1.9, 0.01
    aL    butterbp (aS1 + aAir), iFreq * 1.35, iFreq * 0.70
    aR    butterbp (aS2 + aAir), iFreq * 1.40, iFreq * 0.70
    aL    = aL * kEnv * (0.82 + kTrem) * iVel * 0.22
    aR    = aR * kEnv * (0.82 - kTrem) * iVel * 0.22

    gaDryL += aL * 0.55
    gaDryR += aR * 0.55
    gaRevL += aL * 0.92
    gaRevR += aR * 0.92
endin

; ----------------------------------------------------------------------------
; MasterFX — Juno BBD chorus, sidechain ducking, stereo ping-pong tape delay,
;            Sean Costello reverbsc hall, optional lo-fi tape & bus mastering
; ----------------------------------------------------------------------------
instr MasterFX
    ; Smooth sidechain release
    gkSidechain = gkSidechain * 0.965
    kScPad  = 1.0 - limit(gkSidechain * gkSidePad, 0, 0.82)
    kScBass = 1.0 - limit(gkSidechain * gkSideBass, 0, 0.75)

    ; 1. Juno-60 style stereo BBD chorus on pad/rhodes bus
    aPadL butterhp gaPadL, 130
    aPadR butterhp gaPadR, 130
    aLfo1 lfo 3.2, 0.45, 0
    aLfo2 lfo 3.2, 0.51, 0
    aChL  vdelay3 aPadL, 9.5 + aLfo1, 30
    aChR  vdelay3 aPadR, 9.5 + aLfo2, 30
    aPadL = (aPadL * 0.72 + (aChL * 0.65 + aChR * 0.35) * 0.45) * a(kScPad)
    aPadR = (aPadR * 0.72 + (aChR * 0.65 + aChL * 0.35) * 0.45) * a(kScPad)

    ; 2. Sidechained bass bus
    aBassL = gaBassL * a(kScBass)
    aBassR = gaBassR * a(kScBass)

    ; 3. Stereo ping-pong tape delay
    aFbL init 0
    aFbR init 0
    kDelMs = limit(gkDelaySec * 1000.0, 40, 1400)
    aInM   = 0.5 * (gaDelL + gaDelR)
    aTapL  vdelay3 tanh(aInM * 0.65 + gaDelL * 0.35 + aFbR * gkDelayFb), kDelMs, 1500
    aTapR  vdelay3 tanh(aFbL * gkDelayFb + gaDelR * 0.25), kDelMs * 1.012, 1500
    aFbL   butterhp aTapL, 240
    aFbL   butterlp aFbL, 3400
    aFbR   butterhp aTapR, 240
    aFbR   butterlp aFbR, 3400

    ; 4. Sean Costello studio stereo hall reverb (reverbsc)
    aRevInL = gaRevL + aFbL * 0.38
    aRevInR = gaRevR + aFbR * 0.38
    aRevL, aRevR reverbsc aRevInL, aRevInR, gkRevDecay, gkRevDamp

    ; 5. Sum master mix
    aMixL = gaDryL + aPadL + aBassL + aFbL * 0.34 + aRevL * 0.44
    aMixR = gaDryR + aPadR + aBassR + aFbR * 0.34 + aRevR * 0.44

    ; 6. Optional lo-fi tape wow, saturation, and cleanly fading vinyl dust
    if (gkTapeWow > 0.05 || gkTapeDust > 0.0001) then
        aW1   lfo gkTapeWow, 0.37, 0
        aW2   lfo gkTapeWow * 0.28, 1.38, 0
        aMixL vdelay3 aMixL, 4.5 + aW1 + aW2, 20
        aMixR vdelay3 aMixR, 4.6 + aW1 + aW2, 20
        aMixL = tanh(aMixL * 1.28) * 0.84
        aMixR = tanh(aMixR * 1.28) * 0.84

        if (gkTapeDust > 0.0001) then
            kTime times
            kDE   = 1.0
            if (kTime > gkTapeFadeStart) then
                kU  = limit((kTime - gkTapeFadeStart) / 4.5, 0, 1)
                kDE = (1.0 - kU) * (1.0 - kU)
            endif
            aPnk  pinker
            aDst  butterhp aPnk, 360
            aDst  butterlp aDst, 3100
            aMixL += aDst * gkTapeDust * kDE
            aMixR += aDst * gkTapeDust * 0.92 * kDE
        endif
    endif

    ; 7. Mastering EQ, DC block, smooth safety ceiling
    aMixL dcblock2 aMixL
    aMixR dcblock2 aMixR
    aMixL pareq aMixL, 320, 0.84, 0.9, 0
    aMixR pareq aMixR, 320, 0.84, 0.9, 0
    aMixL pareq aMixL, 7500, ampdb(gkWarmthTilt), 0.7, 2
    aMixR pareq aMixR, 7500, ampdb(gkWarmthTilt), 0.7, 2
    aMixL butterlp aMixL, gkStyleLp
    aMixR butterlp aMixR, gkStyleLp

    ; Gentle transparent bus saturation + brickwall safety
    aMixL = 0.92 * tanh(aMixL * 0.95)
    aMixR = 0.92 * tanh(aMixR * 0.95)
    aMixL limit aMixL, -0.95, 0.95
    aMixR limit aMixR, -0.95, 0.95

    outs aMixL, aMixR

    ; Clear global buses each k-cycle
    gaDryL  = 0
    gaDryR  = 0
    gaPadL  = 0
    gaPadR  = 0
    gaBassL = 0
    gaBassR = 0
    gaDelL  = 0
    gaDelR  = 0
    gaRevL  = 0
    gaRevR  = 0
endin

alwayson "MasterFX"
