; ============================================================================
; rig_synthwave.inc - 80s Outrun / Midnight Drive Studio Rig
;
; Voices: VoxHumana, SynBrass, SSaw (9-osc supersaw), MS20Bass (K35), SynHarp,
;         plus full TR-808 kit (drums_808.inc) and HexSeq / EuclidSeq.
; Master: Triple-BBD Solina Chorus (libsyi) on ensemble bus, bright 80s hall
;         reverb, crisp ping-pong stereo delay, clean punchy bus (zero tape mud).
; ============================================================================

#include "common.inc"
#include "../udos/solina_chorus.udo"
#include "drums_808.inc"

gkSideEns  = 0.36
gkSideBass = 0.24
gkDelayFb  = 0.42
gkRevDecay = 0.87
gkRevDamp  = 6400
gkStyleLp  = 17500

; ----------------------------------------------------------------------------
; VoxHumana - Classic 80s Gary Numan / Polymoog string-choir pad
;   p4 = midi, p5 = vel, p6 = pan, p7 = baseCut (optional, default 2200)
; ----------------------------------------------------------------------------
instr VoxHumana
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 200 ? p7 : 2200)

    kEnv  transegr 0, 0.38, 1, 1.0, max(0.2, p3 - 0.38), 0, 1.0, 0.9, -2, 0
    kLfoP lfo 0.125, 5.72, 1
    kLfoS lfo 0.012, 5.04, 1
    kLfoQ lfo 0.008, 3.50, 1

    aSaw  vco2 0.5, iFreq * (1 + kLfoS), 0
    aPls  vco2 0.5, iFreq * (1.0004 + kLfoQ), 2, 0.625 + kLfoP
    aMix  = (aSaw + aPls) * 0.24 * kEnv * iVel

    iKf   = 1.0 + (iFreq / 1200.0)
    aOut  butterlp aMix, limit(iCut * iKf * gkMacro, 400, 12000)
    aOut  butterhp aOut, 140

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL
    gaEnsR += aR
    gaRevL += aL * 0.52
    gaRevR += aR * 0.52
endin

; ----------------------------------------------------------------------------
; SynBrass - ZDF Ladder 80s analog polysynth brass
;   p4 = midi, p5 = vel, p6 = pan, p7 = peakCut (optional, default 6500)
; ----------------------------------------------------------------------------
instr SynBrass
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iPeak = (p7 > 400 ? p7 : 6500)

    kEnv  linsegr 0, 0.045, 1.0, max(0.1, p3 - 0.045), 0.85, 0.35, 0
    kCut  expseg limit(iPeak * i(gkMacro), 600, 14000), 0.28, 720, max(0.1, p3), 580

    a1    vco2 0.36, iFreq * 0.997, 0
    a2    vco2 0.36, iFreq * 1.003, 0
    a3    vco2 0.22, iFreq * 2.000, 0
    aSig  zdfladder (a1 + a2 + a3), kCut, 3.2
    aOut  = aSig * kEnv * iVel * 0.30

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.65
    gaEnsR += aR * 0.65
    gaDryL += aL * 0.40
    gaDryR += aR * 0.40
    gaRevL += aL * 0.38
    gaRevR += aR * 0.38
endin

; ----------------------------------------------------------------------------
; SSaw - 9-oscillator detuned Supersaw (lead / anthem chords)
;   p4 = midi, p5 = vel, p6 = pan, p7 = cutHz (optional, default 9500)
; ----------------------------------------------------------------------------
instr SSaw
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 400 ? p7 : 9500)

    aS = vco2(1, iFreq)
    aS += vco2(1, iFreq * cent(9.0))
    aS += vco2(1, iFreq * cent(-7.2))
    aS += vco2(0.7, iFreq * cent(1206.3))
    aS += vco2(0.7, iFreq * cent(1193.7))
    aS += vco2(0.7, iFreq * 2.0)
    aS += vco2(0.35, iFreq * cent(2405.5))
    aS += vco2(0.35, iFreq * cent(2394.5))
    aS *= 0.085

    kEnv linsegr 0, 0.02, 1.0, max(0.08, p3 - 0.02), 0.9, 0.25, 0
    aSig zdfladder aS, limit(iCut * gkMacro, 500, 15000), 1.2
    aSig butterhp aSig, 160
    aOut = aSig * kEnv * iVel * 0.44

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.55
    gaEnsR += aR * 0.55
    gaDryL += aL * 0.50
    gaDryR += aR * 0.50
    gaDelL += aL * 0.28
    gaDelR += aR * 0.28
    gaRevL += aL * 0.42
    gaRevR += aR * 0.42
endin

; ----------------------------------------------------------------------------
; MS20Bass - Gritty Korg MS-20 K35 HPF+LPF rolling synthwave bass
;   p4 = midi, p5 = vel, p6 = pan, p7 = peakCut (optional, default 1400)
; ----------------------------------------------------------------------------
instr MS20Bass
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPeak = (p7 > 200 ? p7 : 1400)

    aEnv  expseg limit(iPeak * i(gkMacro), 240, 4800), 0.11, max(90, iFreq * 2.1), max(0.05, p3), max(80, iFreq * 1.8)
    kAEnv linsegr 0, 0.004, 1.0, max(0.05, p3 - 0.004), 0.85, 0.06, 0

    aSig  vco2 0.75, iFreq, 0
    aSub  oscili 0.45, iFreq * 0.5, giSine
    aSig  k35hpf aSig, iFreq * 0.95, 3.2, 0, 1
    aSig  k35lpf aSig, aEnv, 4.8, 0, 1
    aOut  = tanh((aSig * 0.68 + aSub * 0.42) * 1.2) * kAEnv * iVel * 0.46

    gaBassL += aOut
    gaBassR += aOut
endin

; ----------------------------------------------------------------------------
; SynHarp - Crisp ZDF analog arpeggio pluck
;   p4 = midi, p5 = vel, p6 = pan, p7 = brightOct (optional, default 3.4)
; ----------------------------------------------------------------------------
instr SynHarp
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iOct  = octcps(iFreq)
    iBrt  = (p7 > 0.5 ? p7 : 3.4)

    aSig  vco2 0.45, iFreq, 0
    aSig  += vco2(0.35, iFreq * 0.9988, 0)
    aSig  += vco2(0.35, iFreq * 1.0012, 0)

    aCut  = cpsoct(limit(linseg:a(iOct + iBrt, 0.018, iOct + 1.6, 0.22, iOct + 0.4), 4.5, 13.5))
    aSig  zdfladder aSig, aCut * gkMacro, 1.4
    aSig  zdf2pole aSig, max(80, iFreq * 0.6), 0.6, 1
    kEnv  linsegr 0, 0.006, 1.0, max(0.04, p3 - 0.006), 0.4, 0.18, 0
    aOut  = aSig * kEnv * iVel * 0.34

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.72
    gaDryR += aR * 0.72
    gaDelL += aL * 0.48
    gaDelR += aR * 0.48
    gaRevL += aL * 0.38
    gaRevR += aR * 0.38
endin

; ----------------------------------------------------------------------------
; MasterFX_Synthwave - Solina 3-BBD Ensemble + Crisp 80s Ping-Pong + Plate Hall
; ----------------------------------------------------------------------------
instr MasterFX_Synthwave
    gkSidechain = gkSidechain * 0.962
    kScEns  = 1.0 - limit(gkSidechain * gkSideEns, 0, 0.80)
    kScBass = 1.0 - limit(gkSidechain * gkSideBass, 0, 0.72)

    ; Solina triple-BBD stereo ensemble on gaEnsL/R
    aEnsL butterhp gaEnsL, 120
    aEnsR butterhp gaEnsR, 120
    aSolL solina_chorus aEnsL, 0.18, 0.65, 5.8, 0.22
    aSolR solina_chorus aEnsR, 0.21, 0.65, 6.1, 0.22
    aEnsL = (aEnsL * 0.45 + aSolL * 0.65) * kScEns
    aEnsR = (aEnsR * 0.45 + aSolR * 0.65) * kScEns

    ; Clean ping-pong stereo delay
    aFbL init 0
    aFbR init 0
    kDelMs = limit(gkDelaySec * 1000.0, 20, 1400)
    aDelInL = gaDelL + aFbR * gkDelayFb
    aDelInR = gaDelR + aFbL * gkDelayFb
    aTapL   vdelay3 aDelInL, kDelMs, 1500
    aTapR   vdelay3 aDelInR, kDelMs * 0.75, 1500
    aFbL    butterlp butterhp(aTapL, 260), 6200
    aFbR    butterlp butterhp(aTapR, 260), 6200

    ; Bright 80s hall reverb
    aRevInL = gaRevL + aTapL * 0.22
    aRevInR = gaRevR + aTapR * 0.22
    aRevL, aRevR reverbsc aRevInL, aRevInR, gkRevDecay, gkRevDamp
    aRevL   butterhp aRevL, 180
    aRevR   butterhp aRevR, 180

    ; Punchy low end + wide clean 80s stereo mix
    aBassL  = gaBassL * kScBass
    aBassR  = gaBassR * kScBass

    aMixL   = gaDryL + aEnsL + aBassL + aTapL * 0.40 + aRevL * 0.36
    aMixR   = gaDryR + aEnsR + aBassR + aTapR * 0.40 + aRevR * 0.36
    aMixL   butterlp dcblock2(aMixL), gkStyleLp
    aMixR   butterlp dcblock2(aMixR), gkStyleLp
    aMixL   = tanh(aMixL * 1.10) * 0.88
    aMixR   = tanh(aMixR * 1.10) * 0.88

    out aMixL, aMixR

    gaDryL = 0
    gaDryR = 0
    gaEnsL = 0
    gaEnsR = 0
    gaBassL = 0
    gaBassR = 0
    gaDelL = 0
    gaDelR = 0
    gaRevL = 0
    gaRevR = 0
endin

alwayson "MasterFX_Synthwave"
