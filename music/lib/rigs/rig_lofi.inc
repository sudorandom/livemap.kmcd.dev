; ============================================================================
; rig_lofi.inc - Dusty Tape / Late-Night Beats Studio Rig
;
; Voices: DX7EP (warm FM tine electric piano), OrganWarm (Claribel flute organ
;         from csound-live-code), SubWarm (round muted sub bass), PlkDust
;         (waveguide pluck), plus muted TR-808 kit (drums_808.inc).
; Master: Subtle Solina stereo width, dark damped reverb, authentic tape
;         wow/flutter + vinyl dust (with gkTapeFadeStart in SECONDS), warm tilt.
; ============================================================================

#include "common.inc"
#include "../udos/solina_chorus.udo"
#include "drums_808.inc"

gkSideEns       = 0.30
gkSideBass      = 0.22
gkDelayFb       = 0.38
gkRevDecay      = 0.84
gkRevDamp       = 3400
gkTapeWow       = 0.42
gkTapeDust      = 0.006
gkTapeFadeStart = 9999.0
gkStyleLp       = 9400

giOrganFlute ftgen 0, 0, 65536, 10, \
    1, ampdbfs(-30), ampdbfs(-35), ampdbfs(-40), ampdbfs(-32), ampdbfs(-40), ampdbfs(-42)

; ----------------------------------------------------------------------------
; DX7EP - Classic warm DX7 FM electric piano (carrier + bell tine + tremolo)
;   p4 = midi, p5 = vel, p6 = pan, p7 = tineBright (0.5..3.0, default 1.4)
; ----------------------------------------------------------------------------
instr DX7EP
    iFreq = cpsmidinn(p4) * semitone(rnd(0.03) - 0.015)
    iVel  = p5
    iPan  = p6
    iTine = (p7 > 0.1 ? p7 : 1.4)

    ; Body carrier:modulator (1:1 warm FM) + sparkling tine (1:14)
    kBodyI expseg 1.3 * iVel, 0.35, 0.22, max(0.2, p3), 0.08
    kTineI expseg iTine * iVel, 0.075, 0.01, max(0.1, p3), 0.005
    kBodyE expseg 0.001, 0.006, 1.0, max(0.35, p3 * 0.92), 0.02
    kTineE expseg 0.001, 0.003, 1.0, 0.18, 0.002
    kRel   linenr 1.0, 0.004, 0.42, 0.01

    aBody  foscili 0.72, iFreq, 1, 1, kBodyI, giSine
    aTine  foscili 0.22, iFreq, 1, 14, kTineI, giSine
    kTrem  lfo 0.10, 4.2, 0
    aSig   = (aBody * kBodyE + aTine * kTineE) * (1.0 + kTrem) * kRel * iVel * 0.36
    aSig   butterlp aSig, limit(4200 * gkMacro, 1200, 9500)
    aSig   butterhp aSig, 130

    aL, aR pan2 aSig, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.55
    gaEnsR += aR * 0.55
    gaDryL += aL * 0.50
    gaDryR += aR * 0.50
    gaDelL += aL * 0.32
    gaDelR += aR * 0.32
    gaRevL += aL * 0.44
    gaRevR += aR * 0.44
endin

; ----------------------------------------------------------------------------
; OrganWarm - Warm Claribel 8' + 4' flute organ pad (from csound-live-code)
;   p4 = midi, p5 = vel, p6 = pan, p7 = baseCut (default 2400)
; ----------------------------------------------------------------------------
instr OrganWarm
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 200 ? p7 : 2400)

    kEnv  linsegr 0, 0.08, 1.0, max(0.1, p3 - 0.08), 0.9, 0.45, 0
    a1    oscili 0.60, iFreq, giOrganFlute
    a2    oscili 0.34, iFreq * 2.0, giOrganFlute
    aSig  butterlp (a1 + a2), limit(iCut * gkMacro, 500, 6800)
    aSig  butterhp aSig, 140
    aOut  = aSig * kEnv * iVel * 0.28

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.80
    gaEnsR += aR * 0.80
    gaRevL += aL * 0.50
    gaRevR += aR * 0.50
endin

; ----------------------------------------------------------------------------
; SubWarm - Round muted fingered lo-fi bass
;   p4 = midi, p5 = vel
; ----------------------------------------------------------------------------
instr SubWarm
    iFreq = cpsmidinn(p4)
    iVel  = p5

    kAEnv linsegr 0, 0.012, 1.0, max(0.06, p3 - 0.012), 0.84, 0.12, 0
    kFEnv expseg 1.0, 0.16, 0.25, max(0.06, p3), 0.15

    aFund oscili 0.72, iFreq, giSine
    aTri  vco2 0.28, iFreq, 12
    aH2   oscili 0.16, iFreq * 2.0, giSine
    aSig  butterlp (aFund + aTri + aH2), 240 + 380 * kFEnv * iVel
    aOut  = tanh(aSig * 1.2) * kAEnv * iVel * 0.52

    gaBassL += aOut
    gaBassR += aOut
endin

; ----------------------------------------------------------------------------
; PlkDust - Dusty waveguide pluck (from csound-live-code Plk)
;   p4 = midi, p5 = vel, p6 = pan, p7 = cutHz (default 4200)
; ----------------------------------------------------------------------------
instr PlkDust
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 300 ? p7 : 4200)

    aExc  mpulse iVel * 0.9, 1.0 / iFreq
    aExc  += random:a(-0.08, 0.08) * expseg(iVel, 0.018, 0.001, max(0.05, p3), 0.001)
    aW1   wguide1 aExc, iFreq, 7500, 0.78
    aW2   wguide1 aExc, iFreq * 2.0, 8500, 0.52
    aSig  k35hpf (aW1 + aW2 * 0.35), max(100, iFreq * 0.8), 0.6, 0, 1
    aSig  zdfladder aSig, expseg(limit(iCut * i(gkMacro), 600, 9000), max(0.15, p3), 240), 1.8
    kRel  linenr 1.0, 0.004, 0.35, 0.01
    aOut  = dcblock2(aSig) * kRel * 0.36

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.70
    gaDryR += aR * 0.70
    gaDelL += aL * 0.44
    gaDelR += aR * 0.44
    gaRevL += aL * 0.48
    gaRevR += aR * 0.48
endin

; ----------------------------------------------------------------------------
; MasterFX_Lofi - Subtle Solina Width + Dark Hall + Tape Wow/Flutter & Vinyl Dust
; ----------------------------------------------------------------------------
instr MasterFX_Lofi
    gkSidechain = gkSidechain * 0.968
    kScEns  = 1.0 - limit(gkSidechain * gkSideEns, 0, 0.75)
    kScBass = 1.0 - limit(gkSidechain * gkSideBass, 0, 0.68)

    ; Subtle Solina chorus on keys/organ bus
    aEnsL butterhp gaEnsL, 120
    aEnsR butterhp gaEnsR, 120
    aSolL solina_chorus aEnsL, 0.16, 0.45, 4.4, 0.14
    aSolR solina_chorus aEnsR, 0.19, 0.45, 4.7, 0.14
    aEnsL = (aEnsL * 0.58 + aSolL * 0.46) * kScEns
    aEnsR = (aEnsR * 0.58 + aSolR * 0.46) * kScEns

    ; Dark tape echo
    aFbL init 0
    aFbR init 0
    kDelMs = limit(gkDelaySec * 1000.0, 20, 1400)
    aTapL  vdelay3 gaDelL + aFbR * gkDelayFb, kDelMs, 1500
    aTapR  vdelay3 gaDelR + aFbL * gkDelayFb, kDelMs * 0.75, 1500
    aFbL   butterlp butterhp(aTapL, 280), 3200
    aFbR   butterlp butterhp(aTapR, 280), 3200

    ; Dark damped room reverb
    aRevL, aRevR reverbsc gaRevL + aTapL * 0.2, gaRevR + aTapR * 0.2, gkRevDecay, gkRevDamp
    aRevL  butterhp aRevL, 200
    aRevR  butterhp aRevR, 200

    ; Muted warm drums + round bass
    aDryL  butterlp gaDryL, 7800
    aDryR  butterlp gaDryR, 7800
    aBassL = gaBassL * kScBass
    aBassR = gaBassR * kScBass

    aMixL  = aDryL + aEnsL + aBassL + aTapL * 0.36 + aRevL * 0.36
    aMixR  = aDryR + aEnsR + aBassR + aTapR * 0.36 + aRevR * 0.36

    ; Authentic tape wow/flutter + vinyl dust (gkTapeFadeStart in SECONDS)
    if (gkTapeWow > 0.001) then
        aW1 poscil gkTapeWow * 0.70, 0.42, giSine
        aW2 poscil gkTapeWow * 0.20, 5.10, giSine
        aMixL vdelay3 aMixL, 4.5 + aW1 + aW2, 20
        aMixR vdelay3 aMixR, 4.6 + aW1 + aW2, 20
    endif
    if (gkTapeDust > 0.0001) then
        kTime times
        kDE   = 1.0
        if (kTime > gkTapeFadeStart) then
            kU  = limit((kTime - gkTapeFadeStart) / 4.5, 0, 1)
            kDE = (1.0 - kU) * (1.0 - kU)
        endif
        aPnk  pinker
        aDst  butterlp butterhp(aPnk, 360), 2900
        aMixL += aDst * gkTapeDust * kDE
        aMixR += aDst * gkTapeDust * 0.92 * kDE
    endif

    ; Warm high-frequency tilt + soft tape saturation
    aMixL pareq aMixL, 2600, ampdb(-2.2), 0.7, 2
    aMixR pareq aMixR, 2600, ampdb(-2.2), 0.7, 2
    aMixL butterlp dcblock2(aMixL), gkStyleLp
    aMixR butterlp dcblock2(aMixR), gkStyleLp
    aMixL = tanh(aMixL * 1.24) * 0.85
    aMixR = tanh(aMixR * 1.24) * 0.85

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

alwayson "MasterFX_Lofi"
