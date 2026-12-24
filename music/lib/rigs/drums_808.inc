; ============================================================================
; drums_808.inc - Classic Roland TR-808 Drum & Percussion Kit
;
; Adapted from Iain McCurdy's TR-808.csd & Steven Yi's csound-live-code
; for livemap.kmcd.dev modular rigs.
;
; Uniform p-field convention (works seamlessly with HexSeq & EuclidSeq):
;   p4 = tune (semitones/octaves offset, 0 = classic pitch)
;   p5 = vel  (0..1)
;   p6 = pan  (-1..1, 0 = center)
; ============================================================================

gi808RimWave ftgen 0, 0, 1024, 10, \
    0.971, 0.269, 0.041, 0.054, 0.011, 0.013, 0.08, 0.0065, 0.005, 0.004, \
    0.003, 0.003, 0.002, 0.002, 0.002, 0.002, 0.002, 0.001, 0.001, 0.001, \
    0.001, 0.001, 0.002, 0.001, 0.001

; ----------------------------------------------------------------------------
; TR808_BD - Deep gbuzz + sine-click 808 Bass Drum (triggers sidechain)
; ----------------------------------------------------------------------------
instr TR808_BD
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = max(0.35, min(p3, 1.1))

    ; Trigger global sidechain envelope
    gkSidechain = max(gkSidechain, iVel)

    kMul  transeg 0.20, p3 * 0.45, -14, 0.01, p3 * 0.55, 0, 0
    kBend transeg 0.55, 0.14, -4, 0, max(0.05, p3 - 0.14), 0, 0
    aSig  gbuzz 0.52, 50 * octave(iTune) * semitone(kBend), 18, 1, kMul, giCos
    aEnv  transeg 1, p3 - 0.004, -5.5, 0.0001
    aAtk  linseg 0, 0.003, 1, max(0.01, p3 - 0.003), 1
    aBody = aSig * aEnv * aAtk

    aImpE linseg 1, 0.06, 0, 0.01, 0
    aCps  expsega 380, 0.06, 48, 1, 48
    aImp  oscili aImpE, aCps * octave(iTune * 0.25), giSine

    aOut  = tanh(((aBody * 0.72) + (aImp * 0.34)) * 1.15) * iVel * 0.72
    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
endin

; ----------------------------------------------------------------------------
; TR808_SD - Dual-sine body + crisp bandpass/highpass noise snap
; ----------------------------------------------------------------------------
instr TR808_SD
    iTune   = p4
    iVel    = p5
    iPan    = p6
    p3      = 0.28
    iFrq    = 338 * octave(iTune)

    aEnv1   expseg 1, 0.09, 0.0001, p3 - 0.09, 0.0001
    aP1     oscili 1.0, iFrq, giSine
    aP2     oscili 0.32, iFrq * 0.5, giSine
    aPitch  = (aP1 + aP2) * 0.55 * aEnv1

    aEnv2   expon 1, p3, 0.0005
    aN      noise 0.75, 0
    aN      butbp aN, 9500 * octave(iTune), 9000
    aN      buthp aN, 1100
    kCf     expseg 5400, 0.09, 2800, p3 - 0.09, 2800
    aN      butlp aN, kCf

    aOut    = (aPitch + aN * aEnv2 * 0.85) * iVel * 0.46
    aL, aR  pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL  += aL
    gaDryR  += aR
    gaRevL  += aL * 0.22
    gaRevR  += aR * 0.22
endin

; ----------------------------------------------------------------------------
; TR808_Clap - Multi-burst Istvan Varga / 808 handclap
; ----------------------------------------------------------------------------
instr TR808_Clap
    iTune  = p4
    iVel   = p5
    iPan   = p6
    p3     = 0.36
    iBpFrq = 1046.5 * octave(iTune * 0.5)
    kBpBw  port iBpFrq * 0.25, 0.03, iBpFrq * 3.8
    iDec   = 0.34

    a1  = 1.0
    a1_ delay1 a1
    a1  = a1 - a1_
    a2  delay a1, 0.011
    a3  delay a1, 0.022
    a4  delay a1, 0.032

    a1  tone a1, 60.0
    a2  tone a2, 60.0
    a3  tone a3, 60.0
    a4  tone a4, 1.0 / iDec

    aEnv = a1 + a2 + a3 + a4 * 52.0 * iDec
    aN   noise 1.0, 0.0
    aSig butterbp aN * aEnv, iBpFrq, kBpBw
    aOut = tanh(aSig * 36.0) * iVel * 0.34

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.28
    gaRevR += aR * 0.28
endin

; ----------------------------------------------------------------------------
; TR808_CHH - 6-oscillator metallic closed hi-hat (chokes open hat)
; ----------------------------------------------------------------------------
instr TR808_CHH
    iTune = p4
    iVel  = p5
    iPan  = p6
    iOct  = octave(iTune)
    p3    = 0.075

    iOhh = nstrnum("TR808_OHH")
    if (active(iOhh) > 0) then
        turnoff2 iOhh, 0, 0
    endif

    aEnv  expsega 1, p3, 0.001
    a1    vco2 0.35, 296 * iOct, 2, 0.25
    a2    vco2 0.35, 285 * iOct, 2, 0.25
    a3    vco2 0.35, 365 * iOct, 2, 0.25
    a4    vco2 0.35, 348 * iOct, 2, 0.25
    a5    vco2 0.35, 420 * iOct, 2, 0.25
    a6    vco2 0.35, 835 * iOct, 2, 0.25
    aMet  sum a1, a2, a3, a4, a5, a6
    aMet  reson aMet, 5200 * iOct, 4800, 1
    aMet  buthp aMet, 5500
    aMet  buthp aMet, 5500

    aN    noise 0.55, 0
    aN    buthp aN, 8200
    aOut  = (aMet * 0.55 + aN * 0.45) * aEnv * iVel * 0.26

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.08
    gaRevR += aR * 0.08
endin

; ----------------------------------------------------------------------------
; TR808_OHH - 6-oscillator metallic open hi-hat
; ----------------------------------------------------------------------------
instr TR808_OHH
    iTune = p4
    iVel  = p5
    iPan  = p6
    iOct  = octave(iTune)
    p3    = 0.42

    aEnv  expsega 1, p3, 0.002
    a1    vco2 0.35, 296 * iOct, 2, 0.25
    a2    vco2 0.35, 285 * iOct, 2, 0.25
    a3    vco2 0.35, 365 * iOct, 2, 0.25
    a4    vco2 0.35, 348 * iOct, 2, 0.25
    a5    vco2 0.35, 420 * iOct, 2, 0.25
    a6    vco2 0.35, 835 * iOct, 2, 0.25
    aMet  sum a1, a2, a3, a4, a5, a6
    aMet  reson aMet, 5200 * iOct, 4800, 1
    aMet  buthp aMet, 5500
    aMet  buthp aMet, 5500

    aN    noise 0.55, 0
    aN    buthp aN, 8200
    aOut  = (aMet * 0.55 + aN * 0.45) * aEnv * iVel * 0.24

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.14
    gaRevR += aR * 0.14
endin

; ----------------------------------------------------------------------------
; TR808_Rimshot - Woody resonant 808 rimshot
; ----------------------------------------------------------------------------
instr TR808_Rimshot
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.045
    iFrq  = 1700 * octave(iTune)

    aEnv1 expsega 1, 0.028, 0.001, 0.02, 0.001
    aRing oscili 1, iFrq, gi808RimWave
    aRing butbp aRing, iFrq, iFrq * 4
    aRing = aRing * aEnv1 * 0.5

    aN    noise 0.7, 0
    aEnv2 expsega 1, 0.015, 0.001, 0.03, 0.001
    aN    buthp aN, 900
    aN    butlp aN, 4200
    aOut  = (aRing + aN * aEnv2 * 0.55) * iVel * 0.42

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.18
    gaRevR += aR * 0.18
endin

; ----------------------------------------------------------------------------
; TR808_Claves - Crisp pitched 808 wood clave
; ----------------------------------------------------------------------------
instr TR808_Claves
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.06
    iFrq  = 2500 * octave(iTune)

    aEnv  expsega 1, 0.045, 0.001, 0.02, 0.001
    aFMod expsega 2.8, 0.0001, 1, 0.06, 1
    aSig  oscili aEnv, iFrq * aFMod, giSine
    aOut  = aSig * iVel * 0.24

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaDelL += aL * 0.24
    gaDelR += aR * 0.24
    gaRevL += aL * 0.16
    gaRevR += aR * 0.16
endin

; ----------------------------------------------------------------------------
; TR808_Cowbell - Classic 562/845 Hz dual-square 808 cowbell
; ----------------------------------------------------------------------------
instr TR808_Cowbell
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.36
    iF1   = 562 * octave(iTune)
    iF2   = 845 * octave(iTune)

    kEnv1 transeg 1, p3 * 0.28, -22, 0.22, p3 * 0.72, -10, 0.02
    kEnv2 expon 1, p3, 0.0008
    a1    vco2 0.6, iF1, 2, 0.5
    a2    vco2 0.6, iF2, 2, 0.5
    aMix  = a1 + a2
    aLp   butlp aMix, 6500
    aBp   reson aMix, iF2, 45, 1
    aOut  dcblock2 (aBp * 0.18 + aLp * 0.65)
    aOut  buthp aOut, 650
    aOut  = aOut * kEnv1 * kEnv2 * iVel * 0.18

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.18
    gaRevR += aR * 0.18
endin

; ----------------------------------------------------------------------------
; TR808_Maraca - Crisp 808 shaker/maraca
; ----------------------------------------------------------------------------
instr TR808_Maraca
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.075
    iOct  = octave(iTune)

    aEnv  expsega 0.4, 0.012, 1.0, 0.010, 0.04, 0.055, 0.001
    aN    noise 0.75, 0
    aN    buthp aN, limit(6000 * iOct, 1000, 14000)
    aN    butlp aN, limit(12000 * iOct, 2000, 16000)
    aOut  = aN * aEnv * iVel * 0.22

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
endin

; ----------------------------------------------------------------------------
; TR808_Conga - Tunable 808 Conga (p4 = 0 low 227Hz, 0.45 mid 310Hz, 0.89 hi 420Hz)
; ----------------------------------------------------------------------------
instr TR808_Conga
    iTune = p4
    iVel  = p5
    iPan  = p6
    iFrq  = 227 * octave(iTune)
    p3    = 0.30

    aEnv  transeg 0.7, 1.0 / iFrq, 1, 1, p3 - (1.0 / iFrq), -6, 0.001
    aFrq  expsega iFrq * 2.8, 0.25 / iFrq, iFrq, p3, iFrq
    aSig  oscili aEnv, aFrq, giSine
    aOut  = aSig * iVel * 0.34

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL
    gaDryR += aR
    gaRevL += aL * 0.20
    gaRevR += aR * 0.20
endin
