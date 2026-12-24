; ============================================================================
; rig_electro_acid.inc - Cyberpunk / Acid House / Dark Electro Studio Rig
;
; Voices: Acid303 (diodeladder resonant squelch), MS20Lead (K35 + wavefolder),
;         FM1Bass (3:1 metallic electro bass), ZdfChord (zdf2pole dark stabs),
;         plus full TR-808 kit (drums_808.inc) and HexSeq / EuclidSeq.
; Master: Tight, dry-forward punchy club bus with short dark room reverb,
;         snappy sidechain pump, and crisp stereo delay (zero lo-fi smear).
; ============================================================================

#include "common.inc"
#include "../udos/wavefolder.udo"
#include "drums_808.inc"

gkSideEns  = 0.48
gkSideBass = 0.36
gkDelayFb  = 0.34
gkRevDecay = 0.62
gkRevDamp  = 4200
gkStyleLp  = 18000

; ----------------------------------------------------------------------------
; Acid303 - Roland TB-303 style diode-ladder squelchy acid bass
;   p4 = midi, p5 = vel, p6 = res (4..15, default 10.5),
;   p7 = envAmt (Hz, default 2800), p8 = wave (0=saw, 1=square)
; ----------------------------------------------------------------------------
instr Acid303
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iRes  = (p6 > 0.5 ? limit(p6, 1.0, 15.5) : 10.5)
    iEnvA = (p7 > 100 ? p7 : 2800)
    iWave = int(p8)

    kFEnv expseg 1.0, 0.14, 0.04, max(0.05, p3), 0.01
    kAEnv linsegr 0, 0.003, 1.0, max(0.04, p3 - 0.003), 0.85, 0.04, 0

    if (iWave > 0) then
        aOsc vco2 0.85, iFreq, 2, 0.5
    else
        aOsc vco2 0.85, iFreq, 0
    endif

    kCut = limit((160 + iEnvA * kFEnv * (0.65 + 0.55 * iVel)) * gkMacro, 120, 11000)
    aSig diodeladder aOsc, kCut, iRes, 1, 1.4
    aSig butterhp aSig, 38
    aOut = tanh(aSig * 1.45) * kAEnv * iVel * 0.44

    gaBassL += aOut
    gaBassR += aOut
    gaDelL  += aOut * 0.22
    gaDelR  += aOut * 0.22
endin

; ----------------------------------------------------------------------------
; MS20Lead - Gritty Korg MS-20 K35 filter + wavefolder aggressive electro lead
;   p4 = midi, p5 = vel, p6 = pan, p7 = foldAmt (0.5..3.5, default 1.6)
; ----------------------------------------------------------------------------
instr MS20Lead
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iFold = (p7 > 0.1 ? p7 : 1.6)

    kEnv  linsegr 0, 0.012, 1.0, max(0.05, p3 - 0.012), 0.82, 0.14, 0
    kCut  expseg limit(5200 * i(gkMacro), 500, 13000), 0.18, limit(1400 * i(gkMacro), 300, 6000), max(0.05, p3), 900

    aOsc  vco2 0.65, iFreq, 0
    aOsc  += vco2(0.45, iFreq * 1.005, 2, 0.35)
    aFld  wavefolder aOsc * iFold
    aSig  k35hpf aFld, max(120, iFreq * 0.85), 2.5, 0, 1
    aSig  k35lpf aSig, kCut, 5.2, 0, 1
    aOut  = tanh(aSig * 1.2) * kEnv * iVel * 0.28

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.78
    gaDryR += aR * 0.78
    gaDelL += aL * 0.38
    gaDelR += aR * 0.38
    gaRevL += aL * 0.22
    gaRevR += aR * 0.22
endin

; ----------------------------------------------------------------------------
; FM1Bass - Crisp 3:1 C:M FM metallic electro bass (from csound-live-code)
;   p4 = midi, p5 = vel, p6 = pan, p7 = modIdx (default 2.4)
; ----------------------------------------------------------------------------
instr FM1Bass
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iIdx  = (p7 > 0.1 ? p7 : 2.4)

    kIdx  expseg iIdx * i(gkMacro), 0.18, 0.08, max(0.04, p3), 0.04
    kEnv  linsegr 0, 0.003, 1.0, max(0.04, p3 - 0.003), 0.85, 0.05, 0
    aSig  foscili 0.65, iFreq, 1, 3, kIdx, giSine
    aSub  oscili 0.42, iFreq, giSine
    aOut  = tanh((aSig * 0.65 + aSub * 0.50) * 1.15) * kEnv * iVel * 0.48

    gaBassL += aOut
    gaBassR += aOut
endin

; ----------------------------------------------------------------------------
; ZdfChord - Tight zdf2pole dark warehouse / electro chord stab
;   p4 = midi, p5 = vel, p6 = pan, p7 = cutHz (default 2600)
; ----------------------------------------------------------------------------
instr ZdfChord
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 200 ? p7 : 2600)

    kEnv  linsegr 0, 0.008, 1.0, max(0.06, p3 - 0.008), 0.45, 0.16, 0
    kCut  expseg limit(iCut * 1.8 * i(gkMacro), 400, 12000), 0.16, limit(iCut * 0.5, 220, 4000), max(0.05, p3), 380

    a1    vco2 0.45, iFreq * 0.996, 0
    a2    vco2 0.45, iFreq * 1.004, 2, 0.35
    aSig  zdf2pole (a1 + a2), kCut, 2.2, 0
    aSig  butterhp aSig, 180
    aOut  = aSig * kEnv * iVel * 0.28

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.70
    gaEnsR += aR * 0.70
    gaDelL += aL * 0.34
    gaDelR += aR * 0.34
    gaRevL += aL * 0.24
    gaRevR += aR * 0.24
endin

; ----------------------------------------------------------------------------
; MasterFX_ElectroAcid - Tight Dry-Forward Club Bus (Minimal Reverb Smear)
; ----------------------------------------------------------------------------
instr MasterFX_ElectroAcid
    gkSidechain = gkSidechain * 0.945
    kScEns  = 1.0 - limit(gkSidechain * gkSideEns, 0, 0.85)
    kScBass = 1.0 - limit(gkSidechain * gkSideBass, 0, 0.78)

    aEnsL = gaEnsL * kScEns
    aEnsR = gaEnsR * kScEns

    ; Tight dotted-8th stereo delay
    aFbL init 0
    aFbR init 0
    kDelMs  = limit(gkDelaySec * 1000.0, 20, 1200)
    aTapL   vdelay3 gaDelL + aFbR * gkDelayFb, kDelMs, 1300
    aTapR   vdelay3 gaDelR + aFbL * gkDelayFb, kDelMs * 0.5, 1300
    aFbL    butterlp butterhp(aTapL, 320), 5400
    aFbR    butterlp butterhp(aTapR, 320), 5400

    ; Short dark room reverb (keeps drums & acid crisp!)
    aRevL, aRevR reverbsc gaRevL, gaRevR, gkRevDecay, gkRevDamp
    aRevL   butterhp aRevL, 260
    aRevR   butterhp aRevR, 260

    aBassL  = gaBassL * kScBass
    aBassR  = gaBassR * kScBass

    aMixL   = gaDryL + aEnsL + aBassL + aTapL * 0.30 + aRevL * 0.18
    aMixR   = gaDryR + aEnsR + aBassR + aTapR * 0.30 + aRevR * 0.18
    aMixL   butterlp dcblock2(aMixL), gkStyleLp
    aMixR   butterlp dcblock2(aMixR), gkStyleLp
    aMixL   = tanh(aMixL * 1.18) * 0.86
    aMixR   = tanh(aMixR * 1.18) * 0.86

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

alwayson "MasterFX_ElectroAcid"
