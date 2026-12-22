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
; CrossStick - physically modeled acoustic snare cross-stick (rim click)
;   p4 = vel, p5 = toneScale (1.0 default), p6 = pan (-1..+1)
; ----------------------------------------------------------------------------
instr CrossStick
    iVel  = p4
    iTone = (p5 > 0.5 ? p5 : 1.0) * (0.985 + rnd(0.03))
    iPan  = p6

    ; Sharp wooden stick-on-steel-rim exciter (~1.2ms crisp transient)
    aN    noise 1.0, 0.0
    aImpE expseg 1.0, 0.0012, 0.0001
    aExc  = aN * aImpE

    ; Direct crisp wooden clack burst (1.1-2.6 kHz, 3.8ms)
    aClkE expseg 1.0, 0.0038, 0.0001
    aClk  butterbp aN * aClkE, 1750 * iTone, 1400

    ; Palm-damped snare head + hollow shell cavity modes
    aSh0  mode aExc, 215 * iTone, 7
    aSh1  mode aExc, 315 * iTone, 10
    aSh2  mode aExc, 520 * iTone, 13
    aSh3  mode aExc, 635 * iTone, 15
    aShell = (aSh0 * 0.30 + aSh1 * 0.28 + aSh2 * 0.26 + aSh3 * 0.22)

    ; Woody stick/rim clack modal cluster (960-1620 Hz)
    aM1   mode aExc,  960 * iTone, 15
    aM2   mode aExc, 1170 * iTone, 18
    aM3   mode aExc, 1315 * iTone, 22
    aM4   mode aExc, 1470 * iTone, 19
    aM5   mode aExc, 1620 * iTone, 16
    aWood = (aM1 * 0.34 + aM2 * 0.58 + aM3 * 0.96 + aM4 * 0.52 + aM5 * 0.32)

    ; Crisp steel rim bite (~2550, ~3770 Hz, ultra-fast decay)
    aRim1 mode aExc, 2550 * iTone, 14
    aRim2 mode aExc, 3770 * iTone, 16
    aRimE expseg 1.0, 0.014, 0.0002
    aRim  = (aRim1 * 0.28 + aRim2 * 0.34) * aRimE

    ; Subtle snare-wire sympathetic whisper
    aWire butterbp aN, 3100, 2200
    aWrE  expseg 0.001, 0.002, 1.0, 0.038, 0.0003
    aSymp = aWire * aWrE * 0.055

    ; Natural tight acoustic decay (~68ms)
    aEnv  expseg 1.0, 0.068, 0.0006
    aAtk  linseg 0, 0.0004, 1.0, max(0.01, p3 - 0.0004), 1.0

    aMix  = (aShell * 0.52 + aWood * 1.10 + aClk * 0.62 + aRim * 0.60 + aSymp) * aEnv * aAtk
    aMix  butterhp aMix, 130
    aMix  butterlp aMix, 9200
    aSig  = tanh(aMix * 1.42) * iVel * 0.72

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.14
    gaRevR += aR * 0.14
endin

; ----------------------------------------------------------------------------
; AcousticSnare - physically modeled acoustic snare drum (shell + crack + wires)
;   p4 = vel, p5 = bodyHz (245 default), p6 = wireAmt (0.85 default),
;   p7 = decaySec (0.115 default), p8 = pan (-1..+1)
; ----------------------------------------------------------------------------
instr AcousticSnare
    iVel   = p4
    iBodyF = (p5 > 0 ? p5 : 245) * (0.99 + rnd(0.02))
    iScale = iBodyF / 178.0
    iWire  = (p6 > 0 ? p6 : 0.85)
    iDec   = (p7 > 0 ? p7 : 0.115)
    iPan   = p8

    aN1   noise 1.0, 0.0
    aN2   noise 1.0, 0.0

    ; Drumstick-on-head impulse exciter (~1.1ms)
    aImpE expseg 1.0, 0.0011, 0.0001
    aImp  = aN1 * aImpE

    ; Punchy high-tuned drumhead fundamental + damped shell overtones
    aF0   expseg iBodyF * 1.46, 0.011, iBodyF, 0.065, iBodyF * 0.94
    aMem0 oscili 0.88, aF0, giSine
    aMemE expseg 1.0, 0.056, 0.0004

    aO1   mode aImp, iBodyF * 1.59, 10
    aO2   mode aImp, iBodyF * 2.14, 11
    aO3   mode aImp, 680 * iScale, 9
    aO4   mode aImp, 850 * iScale, 9
    aBody = aMem0 * aMemE + (aO1 * 0.44 + aO2 * 0.28 + aO3 * 0.24 + aO4 * 0.22) * expseg(1.0, 0.050, 0.0004)

    ; Dry crisp stick-on-head transient crack (scales with drum tuning)
    aC1    mode aImp, 1180 * iScale, 7
    aC2    mode aImp, 1480 * iScale, 7
    aCrkN  butterbp aN1, 1450 * iScale, 1150 * iScale
    aCrkE  expseg 1.0, 0.015, 0.0002
    aSnapN butterhp aN1, 2500
    aSnapE expseg 1.0, 0.0042, 0.0001
    aCrack = (aC1 * 0.48 + aC2 * 0.42) * expseg(1.0, 0.020, 0.0003) + aCrkN * aCrkE * 0.72 + aSnapN * aSnapE * 0.56

    ; Organic rattling snare wires (bottom-head AM + stereo spread)
    aResHead oscili 1.0, iBodyF * 1.08, giSine
    aRes2    oscili 1.0, iBodyF * 1.72, giSine
    aBuzzMod = 0.80 + 0.14 * aResHead + 0.06 * aRes2

    aWireMidL butterbp aN1, 2750, 2200
    aWireMidR butterbp aN2, 2850, 2200
    aWireHiL  butterbp aN1, 6100, 4000
    aWireHiR  butterbp aN2, 6300, 4000

    aWEnv1 expseg 0.001, 0.0010, 1.0, iDec * 0.45, 0.20, iDec * 1.15, 0.0004
    aWEnv2 expseg 0.001, 0.0012, 1.0, iDec * 0.80, 0.0004

    aWireL = (aWireMidL * aWEnv1 * 0.86 + aWireHiL * aWEnv2 * 0.58) * aBuzzMod * iWire
    aWireR = (aWireMidR * aWEnv1 * 0.86 + aWireHiR * aWEnv2 * 0.58) * aBuzzMod * iWire

    aAtk   linseg 0, 0.0005, 1.0, max(0.01, p3 - 0.0005), 1.0
    aOutL  = tanh((aBody * 0.82 + aCrack * 0.78 + aWireL * 0.92) * 1.38) * aAtk * iVel * 0.66
    aOutR  = tanh((aBody * 0.82 + aCrack * 0.78 + aWireR * 0.92) * 1.38) * aAtk * iVel * 0.66
    aOutL  butterhp aOutL, 130
    aOutR  butterhp aOutR, 130
    aOutL  butterlp aOutL, 11200
    aOutR  butterlp aOutR, 11200

    gaDryL += aOutL * (0.95 - iPan * 0.25)
    gaDryR += aOutR * (0.95 + iPan * 0.25)
    gaRevL += aOutL * 0.18
    gaRevR += aOutR * 0.18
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
; GatedSnare — 80s LinnDrum / DMX punchy snare with lush stereo gated tail
;   p4 = vel, p5 = bodyHz, p6 = gateSec, p7 = brightHz, p8 = pan
; ----------------------------------------------------------------------------
instr GatedSnare
    iVel    = p4
    iBodyF  = (p5 > 0 ? p5 : 192)
    iGate   = (p6 > 0 ? p6 : 0.24)
    iBright = (p7 > 0 ? p7 : 6400)
    iPan    = p8

    ; Punchy low-mid drum shell
    aBF     expseg iBodyF * 1.75, 0.018, iBodyF, 0.09, iBodyF * 0.86
    aBody   oscili 1.0, aBF, giSine
    aTri    vco2 0.32, iBodyF * 1.02, 12
    aBEnv   expseg 1.0, 0.095, 0.0005

    ; Crisp dry snare snap
    aNL     noise 1.0, 0.0
    aNR     noise 1.0, 0.0
    aSnapL  butterbp aNL, 2150, 1800
    aSnapR  butterbp aNR, 2220, 1800
    aSnapE  expseg 1.0, 0.14, 0.0005

    ; Classic 80s gated stereo plate burst (flat hold then crisp gate drop)
    iHold   = max(0.05, iGate * 0.68)
    iDrop   = max(0.03, iGate * 0.32)
    kGateE  linseg 0, 0.004, 1.0, iHold, 0.82, iDrop, 0.0005, 0.5, 0.0001
    aGateL  butterhp aNL, 420
    aGateR  butterhp aNR, 440
    aGateL  butterlp aGateL, iBright
    aGateR  butterlp aGateR, iBright * 0.96
    aGateL  = (aGateL * 0.72 + aSnapL * 0.28) * a(kGateE) * 0.56
    aGateR  = (aGateR * 0.72 + aSnapR * 0.28) * a(kGateE) * 0.56

    aAtk    linseg 0, 0.0012, 1, max(0.01, p3 - 0.0012), 1
    aCore   = (aBody + aTri * 0.45) * aBEnv * 0.66
    aOutL   = tanh((aCore + aSnapL * aSnapE * 0.58 + aGateL) * 1.38) * aAtk * iVel * 0.58
    aOutR   = tanh((aCore + aSnapR * aSnapE * 0.58 + aGateR) * 1.38) * aAtk * iVel * 0.58
    aOutL   butterlp aOutL, iBright + 1400
    aOutR   butterlp aOutR, iBright + 1400

    gaDryL  += aOutL * (0.95 - iPan * 0.25)
    gaDryR  += aOutR * (0.95 + iPan * 0.25)
    gaRevL  += aOutL * 0.34
    gaRevR  += aOutR * 0.34
endin

; ----------------------------------------------------------------------------
; LinnTom — iconic 80s Simmons / LinnDrum pitched electronic tom
;   p4 = vel, p5 = startHz, p6 = endHz, p7 = pan
; ----------------------------------------------------------------------------
instr LinnTom
    iVel   = p4
    iStart = (p5 > 0 ? p5 : 195)
    iEnd   = (p6 > 0 ? p6 : 96)
    iPan   = p7

    aF     expseg iStart, 0.045, iEnd, 0.28, iEnd * 0.90
    aSin   oscili 1.0, aF, giSine
    aTri   vco2 0.28, iEnd * 1.01, 12
    aEnv   expseg 0.001, 0.0018, 1.0, 0.34, 0.0004

    aN     noise 1.0, 0.0
    aClk   butterbp aN, 2600, 1400
    aClkE  expseg 1.0, 0.016, 0.0002

    aSig   = tanh(((aSin * 0.82 + aTri * 0.24) * aEnv + aClk * aClkE * 0.28) * 1.32) * iVel * 0.54
    aSig   butterlp aSig, 5200

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.36
    gaRevR += aR * 0.36
endin

; ----------------------------------------------------------------------------
; Shaker — silky 16th-note synthwave / chillwave cabasa shaker
;   p4 = vel, p5 = decaySec, p6 = pan
; ----------------------------------------------------------------------------
instr Shaker
    iVel = p4
    iDec = (p5 > 0 ? p5 : 0.045)
    iPan = p6

    aN   noise 1.0, 0.0
    aHp  butterhp aN, 5200
    aBp  butterbp aN, 8400, 3600
    aEnv linseg 0, 0.009, 1.0, iDec, 0.0003
    aSig = (aHp * 0.45 + aBp * 0.55) * aEnv * iVel * 0.22

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.14
    gaRevR += aR * 0.14
endin

; ----------------------------------------------------------------------------
; Crash — lush 80s stereo cymbal wash for chorus and turnaround entries
;   p4 = vel, p5 = decaySec, p6 = pan
; ----------------------------------------------------------------------------
instr Crash
    iVel = p4
    iDec = (p5 > 0 ? p5 : 1.7)
    iPan = p6

    a1   vco2 0.14, 211.7, 10
    a2   vco2 0.14, 319.1, 10
    a3   vco2 0.14, 412.4, 10
    a4   vco2 0.14, 578.3, 10
    aNL  noise 0.55, 0.0
    aNR  noise 0.55, 0.0

    aEnv expseg 0.001, 0.012, 1.0, iDec * 1.9, 0.0003
    aL   butterhp (a1 + a2 + a3 + a4) * 0.42 + aNL * 0.58, 4200
    aR   butterhp (a1 + a2 + a3 + a4) * 0.42 + aNR * 0.58, 4400
    aL   butterlp aL, 12500
    aR   butterlp aR, 12500
    aL   = aL * aEnv * iVel * 0.20 * (0.9 - iPan * 0.2)
    aR   = aR * aEnv * iVel * 0.20 * (0.9 + iPan * 0.2)

    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.58
    gaRevR += aR * 0.58
endin

; ----------------------------------------------------------------------------
; SynthBrass — Juno-106 / OB-Xa warm analog poly-brass chord voice
;   p4 = midi, p5 = vel, p6 = baseCut, p7 = envAmt, p8 = atkSec, p9 = pan
; ----------------------------------------------------------------------------
instr SynthBrass
    iDrift = semitone(rnd(0.08) - 0.04)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iCut   = (p6 > 100 ? p6 : 780)
    iEnv   = (p7 > 0 ? p7 : 1850)
    iAtk   = (p8 > 0.005 ? p8 : 0.09)
    iPan   = p9

    ; Subtle analog pitch settle on onset
    kPSet  expseg 0.996, 0.045, 1.0, max(0.1, p3), 1.0
    kPw    lfo 0.20, 0.38, 0
    aS1    vco2 0.36, iFreq * kPSet * 0.9942, 0
    aS2    vco2 0.36, iFreq * kPSet * 1.0058, 0
    aPls   vco2 0.24, iFreq * kPSet * 1.0008, 2, 0.48 + kPw
    aSub   vco2 0.16, iFreq * 0.5, 12

    kAEnv  mxadsr iAtk, 0.55, 0.72, 0.85
    kFEnv  mxadsr iAtk * 1.35, 0.72, 0.38, 0.75
    kLfo   lfo 0.08, 0.23, 0
    kFc    = limit((iCut + iEnv * kFEnv * (0.65 + 0.35 * iVel)) * gkCutoffMacro * (1.0 + kLfo), 180, 9800)

    aL     moogladder2 (aS1 + aPls * 0.75 + aSub), kFc, 0.20
    aR     moogladder2 (aS2 + aPls * 0.75 + aSub), kFc * 1.025, 0.20

    aL     = tanh(aL * 1.12) * kAEnv * iVel * 0.23 * (0.78 - iPan * 0.24)
    aR     = tanh(aR * 1.12) * kAEnv * iVel * 0.23 * (0.78 + iPan * 0.24)

    gaPadL += aL
    gaPadR += aR
    gaRevL += aL * 0.48
    gaRevR += aR * 0.48
endin

; ----------------------------------------------------------------------------
; PulseBass — rolling 80s Juno / Prophet synthwave bass with optional glide
;   p4 = midi, p5 = vel, p6 = baseCut, p7 = envAmt, p8 = res, p9 = accent, p10 = fromMidi
; ----------------------------------------------------------------------------
instr PulseBass
    iTgt    = cpsmidinn(p4)
    iSrc    = (p10 > 12 ? cpsmidinn(p10) : iTgt)
    iVel    = p5
    iCut    = (p6 > 60 ? p6 : 210)
    iEnvAmt = (p7 > 0 ? p7 : 1350)
    iRes    = (p8 > 0 ? p8 : 0.26)
    iAcc    = p9

    kFreq   expseg iSrc, 0.048, iTgt, max(0.05, p3), iTgt
    aSub    oscili 0.56, kFreq, giSine
    aS1     vco2 0.36, kFreq * 0.9978, 0
    aS2     vco2 0.36, kFreq * 1.0022, 0
    aSqr    vco2 0.22, kFreq * 0.5, 2, 0.48

    kFEnv   expseg 1.0, 0.115 * (1.0 + 0.40 * iAcc), 0.10, 0.20, 0.03
    kAEnv   mxadsr 0.003, 0.16, 0.62, 0.12
    kFc     = limit(iCut * gkCutoffMacro + iEnvAmt * gkCutoffMacro * kFEnv * (0.58 + 0.42 * iVel + 0.65 * iAcc), 85, 5200)
    kRes    = limit(iRes + 0.14 * iAcc, 0.05, 0.68)

    aUp     moogladder2 (aS1 + aS2 + aSqr), kFc, kRes
    aSig    = tanh((aSub + aUp * 0.92) * 1.34) * kAEnv * iVel * 0.45

    ; Keep sub mono on bass bus; send high-passed sheen to Juno chorus bus
    gaBassL += aSig
    gaBassR += aSig
    aSheen  butterhp aUp * kAEnv * iVel * 0.11, 260
    gaPadL  += aSheen
    gaPadR  += aSheen
endin

; ----------------------------------------------------------------------------
; DreamPluck — warm chillwave analog + soft FM nostalgic pluck
;   p4 = midi, p5 = vel, p6 = cutHz, p7 = pan
; ----------------------------------------------------------------------------
instr DreamPluck
    iDrift = semitone(rnd(0.06) - 0.03)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iCut   = (p6 > 150 ? p6 : 2400)
    iPan   = p7

    aTri   vco2 0.46, iFreq, 12
    aPls   vco2 0.34, iFreq * 1.0035, 2, 0.36
    kFmE   expseg 1.0, 0.085, 0.005
    aFm    foscili 0.28, iFreq, 1.0, 2.0, (0.45 + 0.75 * iVel) * kFmE, giSine

    kAEnv  expseg 0.001, 0.004, 1.0, 0.46, 0.0006
    kFEnv  expseg 1.0, 0.18, 0.14, 0.35, 0.06
    kFc    = limit(iCut * gkCutoffMacro * (0.28 + 0.72 * kFEnv * (0.65 + 0.35 * iVel)), 180, 9200)

    aSig   moogladder2 (aTri + aPls + aFm), kFc, 0.18
    aSig   = tanh(aSig * 1.18) * kAEnv * iVel * 0.30
    aSig   butterhp aSig, 175

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.78
    gaDryR += aR * 0.78
    gaPadL += aL * 0.28
    gaPadR += aR * 0.28
    gaDelL += aL * 0.76
    gaDelR += aR * 0.76
    gaRevL += aL * 0.52
    gaRevR += aR * 0.52
endin

; ----------------------------------------------------------------------------
; FmBell — glassy 1984 DX7 electric bell / nostalgic synthwave sparkle
;   p4 = midi, p5 = vel, p6 = pan
; ----------------------------------------------------------------------------
instr FmBell
    iFreq = cpsmidinn(p4) * semitone(rnd(0.04) - 0.02)
    iVel  = p5
    iPan  = p6

    kEnv1 expseg 0.001, 0.003, 1.0, 1.35, 0.0005
    kEnv2 expseg 1.0, 0.14, 0.004
    aWarm foscili 0.72, iFreq, 1.0, 1.0, (0.35 + 0.55 * iVel) * kEnv2, giSine
    aTing foscili 0.34, iFreq, 1.0, 3.5, (0.80 + 1.10 * iVel) * kEnv2, giSine
    aSig  = (aWarm * kEnv1 + aTing * kEnv2 * 0.55) * iVel * 0.24
    aSig  butterlp aSig, 6200
    aSig  butterhp aSig, 240

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.75
    gaDryR += aR * 0.75
    gaPadL += aL * 0.25
    gaPadR += aR * 0.25
    gaDelL += aL * 0.72
    gaDelR += aR * 0.72
    gaRevL += aL * 0.64
    gaRevR += aR * 0.64
endin

; ----------------------------------------------------------------------------
; WaveLead — soaring nostalgic synthwave mono/unison lead with portamento glide
;   p4 = midi, p5 = vel, p6 = cutoffHz, p7 = pan, p8 = prevMidi (0 = subtle scoop)
; ----------------------------------------------------------------------------
instr WaveLead
    iTgt   = cpsmidinn(p4)
    iSrc   = (p8 > 12 ? cpsmidinn(p8) : iTgt * semitone(-0.18))
    iGlSec = (p8 > 12 ? 0.085 : 0.042)
    iVel   = p5
    iCut   = (p6 > 200 ? p6 : 2300)
    iPan   = p7

    kGlide expseg iSrc, iGlSec, iTgt, max(0.1, p3), iTgt
    kVibD  linseg 0, 0.18, 0, 0.34, 0.0062, 10, 0.0062
    kVib   lfo kVibD, 4.7, 0
    kF     = kGlide * (1.0 + kVib)

    aS1    vco2 0.34, kF * 0.9955, 0
    aS2    vco2 0.34, kF * 1.0045, 0
    aTri   vco2 0.32, kF, 12
    aAir   oscili 0.14, kF * 2.0, giSine
    kAirE  expseg 1.0, 0.28, 0.04

    kEnv   mxadsr 0.036, 0.52, 0.64, 0.76
    kFEnv  mxadsr 0.045, 0.65, 0.45, 0.60
    kFc    = limit(iCut * gkCutoffMacro * (0.42 + 0.68 * kFEnv * (0.65 + 0.35 * iVel)), 260, 9800)

    aL     moogladder2 (aS1 + aTri + aAir * kAirE), kFc, 0.22
    aR     moogladder2 (aS2 + aTri + aAir * kAirE), kFc * 1.02, 0.22
    aL     = tanh(aL * 1.18) * kEnv * iVel * 0.26 * (0.82 - iPan * 0.24)
    aR     = tanh(aR * 1.18) * kEnv * iVel * 0.26 * (0.82 + iPan * 0.24)
    aL     butterhp aL, 190
    aR     butterhp aR, 190

    gaDryL += aL * 0.76
    gaDryR += aR * 0.76
    gaPadL += aL * 0.32
    gaPadR += aR * 0.32
    gaDelL += aL * 0.74
    gaDelR += aR * 0.74
    gaRevL += aL * 0.64
    gaRevR += aR * 0.64
endin

; ----------------------------------------------------------------------------
; FeltPiano - warm upright felt piano (soft hammer, natural woody decay, zero FM harshness)
;   p4 = midi, p5 = vel, p6 = warmthHz, p7 = pan
; ----------------------------------------------------------------------------
instr FeltPiano
    iDrift = semitone(rnd(0.025) - 0.0125)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iWarm  = (p6 > 300 ? p6 : 1650)
    iPan   = p7

    ; Higher notes decay faster like a real upright piano string
    iScale = pow(2.0, (60.0 - p4) / 30.0)
    kEnv1  expseg 0.001, 0.009, 1.0, 2.8 * iScale, 0.002
    kEnv2  expseg 0.001, 0.007, 1.0, 1.4 * iScale, 0.001
    kEnv3  expseg 0.001, 0.005, 1.0, 0.55 * iScale, 0.0005
    kRel   linenr 1.0, 0.006, 0.45, 0.01

    ; Warm additive partials with subtle piano string inharmonicity
    aH1    oscili 0.68 * kEnv1, iFreq, giSine
    aH2    oscili 0.24 * kEnv2, iFreq * 2.0006, giSine
    aH3    oscili 0.10 * kEnv3 * (0.45 + 0.55 * iVel), iFreq * 3.0018, giSine
    aH4    oscili 0.04 * kEnv3 * iVel, iFreq * 4.0035, giSine

    ; Soft muted felt hammer thump (warm wood body, no metallic click)
    aN     noise 1.0, 0.0
    aThmp  butterbp aN, 290, 220
    aThmpE expseg 1.0, 0.018, 0.0003

    aBody  = aH1 + aH2 + aH3 + aH4 + aThmp * aThmpE * 0.14 * iVel
    aSig   butterlp aBody, limit(iWarm * (0.65 + 0.55 * iVel), 650, 4200)
    aSig   butterhp aSig, 85
    aSig   = tanh(aSig * 1.12) * kRel * iVel * 0.34

    ; Subtle natural keyboard stereo spread
    iBaseP = limit(iPan + (p4 - 60) * 0.015, -0.65, 0.65)
    aL, aR pan2 aSig, (iBaseP + 1.0) * 0.5
    gaDryL += aL * 0.72
    gaDryR += aR * 0.72
    gaPadL += aL * 0.22
    gaPadR += aR * 0.22
    gaRevL += aL * 0.52
    gaRevR += aR * 0.52
endin

; ----------------------------------------------------------------------------
; WarmGuitar - Karplus-Strong clean jazz / nylon plucked guitar with wooden body
;   p4 = midi, p5 = vel, p6 = toneHz, p7 = pan
; ----------------------------------------------------------------------------
instr WarmGuitar
    iDrift = semitone(rnd(0.03) - 0.015)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iTone  = (p6 > 400 ? p6 : 2400)
    iPan   = p7

    ; Physical waveguide plucked string (method 1 = simple averaging lowpass)
    aStr   pluck 0.75, iFreq, iFreq, 0, 1
    ; Warm hollow-body resonance
    aB1    butterbp aStr, 195, 120
    aB2    butterbp aStr, 430, 220
    aMix   = aStr * 0.78 + aB1 * 0.24 + aB2 * 0.16

    kAtk   linseg 0, 0.006, 1, max(0.05, p3 - 0.006), 1
    kRel   linenr 1.0, 0.004, 0.32, 0.01
    kCut   expseg limit(iTone * (0.85 + 0.45 * iVel), 900, 5200), 0.38, limit(iTone * 0.52, 550, 2600)

    aSig   butterlp aMix, kCut
    aSig   butterhp aSig, 95
    aSig   = tanh(aSig * 1.15) * a(kAtk) * kRel * iVel * 0.34

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.78
    gaDryR += aR * 0.78
    gaPadL += aL * 0.18
    gaPadR += aR * 0.18
    gaDelL += aL * 0.34
    gaDelR += aR * 0.34
    gaRevL += aL * 0.46
    gaRevR += aR * 0.46
endin

; ----------------------------------------------------------------------------
; VelvetPad - lush warm nocturnal analog pad (Juno/Prophet velvet bed, zero harshness)
;   p4 = midi, p5 = vel, p6 = baseCut, p7 = pan
; ----------------------------------------------------------------------------
instr VelvetPad
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iCut  = (p6 > 150 ? p6 : 760)
    iPan  = p7

    kPw   lfo 0.18, 0.24, 0
    aS1   vco2 0.26, iFreq * 0.9955, 0
    aS2   vco2 0.26, iFreq * 1.0045, 0
    aTri  vco2 0.34, iFreq, 12
    aPls  vco2 0.18, iFreq * 1.0012, 2, 0.48 + kPw
    aSub  oscili 0.18, iFreq * 0.5, giSine

    kLfo  lfo 0.10, 0.14, 0
    kEnv  linenr 1.0, 0.65, 1.9, 0.01
    kFc   = limit(iCut * gkCutoffMacro * (1.0 + kLfo) * (0.55 + 0.45 * kEnv), 180, 4800)

    aL    moogladder2 (aS1 + aTri + aPls * 0.65 + aSub), kFc, 0.14
    aR    moogladder2 (aS2 + aTri + aPls * 0.65 + aSub), kFc * 1.02, 0.14
    aL    = tanh(aL * 1.08) * kEnv * iVel * 0.24 * (0.76 - iPan * 0.24)
    aR    = tanh(aR * 1.08) * kEnv * iVel * 0.24 * (0.76 + iPan * 0.24)

    gaPadL += aL
    gaPadR += aR
    gaRevL += aL * 0.58
    gaRevR += aR * 0.58
endin

; ----------------------------------------------------------------------------
; JunoPluck - warm Roland Juno-60 style coding-synthwave pluck & arpeggio voice
;   p4 = midi, p5 = vel, p6 = cutHz, p7 = pan
; ----------------------------------------------------------------------------
instr JunoPluck
    iDrift = semitone(rnd(0.035) - 0.0175)
    iFreq  = cpsmidinn(p4) * iDrift
    iVel   = p5
    iCut   = (p6 > 200 ? p6 : 2100)
    iPan   = p7

    aSaw   vco2 0.40, iFreq, 0
    aPls   vco2 0.34, iFreq * 1.0028, 2, 0.42
    aSub   vco2 0.22, iFreq * 0.5, 12

    kAEnv  expseg 0.001, 0.0035, 1.0, 0.34, 0.0005
    kFEnv  expseg 1.0, 0.12, 0.12, 0.28, 0.04
    kFc    = limit(iCut * gkCutoffMacro * (0.24 + 0.76 * kFEnv * (0.60 + 0.40 * iVel)), 190, 7600)

    aSig   moogladder2 (aSaw + aPls + aSub), kFc, 0.22
    aSig   = tanh(aSig * 1.18) * kAEnv * iVel * 0.29
    aSig   butterhp aSig, 150

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.72
    gaDryR += aR * 0.72
    gaPadL += aL * 0.30
    gaPadR += aR * 0.30
    gaDelL += aL * 0.68
    gaDelR += aR * 0.68
    gaRevL += aL * 0.44
    gaRevR += aR * 0.44
endin

; ----------------------------------------------------------------------------
; WarmSubBass - cozy round upright / fingered electric bass with smooth glide
;   p4 = midi, p5 = vel, p6 = prevMidi
; ----------------------------------------------------------------------------
instr WarmSubBass
    iTgt   = cpsmidinn(p4)
    iSrc   = (p6 > 12 ? cpsmidinn(p6) : iTgt)
    iVel   = p5

    kFreq  expseg iSrc, 0.055, iTgt, max(0.06, p3), iTgt
    aFund  oscili 0.68, kFreq, giSine
    aTri   vco2 0.28, kFreq, 12
    aH2    oscili 0.16, kFreq * 2.0, giSine

    kAEnv  mxadsr 0.008, 0.28, 0.72, 0.18
    kFEnv  expseg 1.0, 0.14, 0.18, 0.4, 0.12
    aBody  butterlp (aFund + aTri + aH2), 260 + 420 * kFEnv * iVel
    aSig   = tanh(aBody * 1.25) * kAEnv * iVel * 0.48

    gaBassL += aSig
    gaBassR += aSig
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
