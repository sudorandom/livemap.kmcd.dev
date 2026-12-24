; ============================================================================
; rig_ambient.inc - Deep Space / Underwater / Telemetry Ambient Studio Rig
;
; Voices: WaveSeqPad (Korg Wavestation evolving wave-sequence pad via libsyi),
;         VoxHumana, FMGlassBell (crystalline FM chime), ModeChime (modal),
;         SubDrone (slow breathing sub bed).
; Master: Triple-BBD Solina Ensemble + Pitch-Shifted Shimmer Reverb (libsyi) +
;         long diffused stereo delay. ZERO sidechain pump for weightless float.
; ============================================================================

#include "common.inc"
#include "../udos/solina_chorus.udo"
#include "../udos/shimmer_reverb.udo"
#include "../udos/waveseq.udo"

gkDelayFb       = 0.56
gkRevDecay      = 0.94
gkRevDamp       = 5800
gkShimmerFb     = 0.36
gkShimmerRatio  = 2.0
gkStyleLp       = 15500

; Wavestation source single-cycle waveforms for WaveSeqPad
giWsW1 ftgen 201, 0, 8192, 10, 1, 0.35, 0.12, 0.04, 0.02
giWsW2 ftgen 202, 0, 8192, 10, 1, 0.0, 0.45, 0.0, 0.22, 0.0, 0.10
giWsW3 ftgen 203, 0, 8192, 10, 0.6, 0.8, 0.4, 0.35, 0.25, 0.18, 0.12, 0.08
giWsW4 ftgen 204, 0, 8192, 10, 1, 0.12, 0.08, 0.30, 0.05, 0.18

; Wave sequence definition table:
;   [numWaves, playMode(1=pingpong), startIdx, loopStart, loopEnd,
;    (tableNum, sr(0=osc), amp, unused, fadeTicks, durTicks) * N]
giWaveSeqDef ftgen 210, 0, -29, -2, \
    4, 1, 0, 0, 3, \
    201, 0, 0.9, 0, 14, 36, \
    202, 0, 0.8, 0, 16, 40, \
    203, 0, 0.7, 0, 18, 36, \
    204, 0, 0.85, 0, 16, 42

; ----------------------------------------------------------------------------
; WaveSeqPad - Evolving Korg Wavestation-style crossfading wavetable pad
;   p4 = midi, p5 = vel, p6 = pan, p7 = baseCut (default 1400)
; ----------------------------------------------------------------------------
instr WaveSeqPad
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 200 ? p7 : 1400)

    kEnv  transegr 0, 1.4, 1.5, 1.0, max(0.5, p3 - 1.4), 0, 1.0, 2.2, -2, 0
    kDet  lfo 0.0025, 0.19, 0
    aWs1  waveseq iFreq * (1 + kDet), giWaveSeqDef, giBPM * 0.5
    aWs2  waveseq iFreq * 0.5, giWaveSeqDef, giBPM * 0.25

    kLfoC lfo 0.28, 0.11, 0
    aSig  zdf2pole (aWs1 * 0.68 + aWs2 * 0.35), limit(iCut * (1 + kLfoC) * gkMacro, 240, 8500), 1.4, 0
    aSig  butterhp aSig, 110
    aOut  = aSig * kEnv * iVel * 0.26

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.72
    gaEnsR += aR * 0.72
    gaRevL += aL * 0.85
    gaRevR += aR * 0.85
endin

; ----------------------------------------------------------------------------
; FMGlassBell - Shimmering glassy FM bell chime (great with EuclidSeq)
;   p4 = midi, p5 = vel, p6 = pan, p7 = modRatio (default 3.5)
; ----------------------------------------------------------------------------
instr FMGlassBell
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iRat  = (p7 > 0.2 ? p7 : 3.5)
    p3    = max(p3, 1.4)

    kIdx  expseg 2.6 * i(gkMacro), 0.65, 0.08, max(0.2, p3), 0.02
    kEnv  expseg 0.001, 0.008, 1.0, max(0.6, p3 - 0.008), 0.001
    kRel  linenr 1.0, 0.005, 0.85, 0.01

    aSig  foscili 0.55, iFreq, 1.0, iRat, kIdx, giSine
    aSub  oscili 0.25, iFreq, giSine
    aOut  = (aSig + aSub) * kEnv * kRel * iVel * 0.28

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.55
    gaDryR += aR * 0.55
    gaDelL += aL * 0.62
    gaDelR += aR * 0.62
    gaRevL += aL * 0.90
    gaRevR += aR * 0.90
endin

; ----------------------------------------------------------------------------
; ModeChime - Resonant modal bell/marimba strike (from csound-live-code)
;   p4 = midi, p5 = vel, p6 = pan, p7 = decayQ (default 90)
; ----------------------------------------------------------------------------
instr ModeChime
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iQ    = (p7 > 10 ? p7 : 90)
    p3    = max(p3, 1.6)

    aImp  mpulse iVel * 0.65, 0
    aM1   mode aImp, iFreq, iQ
    aM2   mode aImp, iFreq * 2.756, iQ * 0.55
    aM3   mode aImp, iFreq * 5.404, iQ * 0.25
    kRel  linenr 1.0, 0.003, 0.75, 0.01
    aOut  = (aM1 * 0.65 + aM2 * 0.24 + aM3 * 0.11) * kRel * 0.34

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.60
    gaDryR += aR * 0.60
    gaDelL += aL * 0.52
    gaDelR += aR * 0.52
    gaRevL += aL * 0.80
    gaRevR += aR * 0.80
endin

; ----------------------------------------------------------------------------
; SubDrone - Deep, weightless slow-breathing sub foundation
;   p4 = midi, p5 = vel
; ----------------------------------------------------------------------------
instr SubDrone
    iFreq = cpsmidinn(p4)
    iVel  = p5

    kEnv  transegr 0, 2.0, 1.5, 1.0, max(1.0, p3 - 2.0), 0, 1.0, 2.5, -2, 0
    kLfo  lfo 0.18, 0.09, 0
    a1    oscili 0.65, iFreq, giSine
    a2    vco2 0.22, iFreq * 2.0, 12
    a2    butterlp a2, 190 + 90 * (1 + kLfo)
    aOut  = (a1 + a2) * kEnv * iVel * 0.34

    gaBassL += aOut
    gaBassR += aOut
endin

; ----------------------------------------------------------------------------
; MasterFX_Ambient - Solina Ensemble + Shimmer Reverb (Octave Hall) + Diffused Delay
; ----------------------------------------------------------------------------
instr MasterFX_Ambient
    ; Solina triple-BBD stereo ensemble
    aEnsL butterhp gaEnsL, 100
    aEnsR butterhp gaEnsR, 100
    aSolL solina_chorus aEnsL, 0.14, 0.75, 4.6, 0.18
    aSolR solina_chorus aEnsR, 0.17, 0.75, 4.9, 0.18
    aEnsL = aEnsL * 0.40 + aSolL * 0.68
    aEnsR = aEnsR * 0.40 + aSolR * 0.68

    ; Diffused stereo tape delay
    aFbL init 0
    aFbR init 0
    kDelMs = limit(gkDelaySec * 1000.0, 40, 1800)
    aTapL  vdelay3 gaDelL + aFbR * gkDelayFb, kDelMs, 2000
    aTapR  vdelay3 gaDelR + aFbL * gkDelayFb, kDelMs * 0.667, 2000
    aFbL   butterlp butterhp(aTapL, 220), 4600
    aFbR   butterlp butterhp(aTapR, 220), 4600

    ; Pitch-shifted ethereal shimmer reverb (libsyi)
    aShmInL = (gaRevL + aTapL * 0.28) * 0.55
    aShmInR = (gaRevR + aTapR * 0.28) * 0.55
    aShmL, aShmR shimmer_reverb aShmInL, aShmInR, 35, gkRevDecay, gkRevDamp, gkShimmerFb, 120, gkShimmerRatio
    aShmL  butterhp aShmL, 160
    aShmR  butterhp aShmR, 160

    aMixL  = gaDryL + aEnsL + gaBassL + aTapL * 0.44 + aShmL * 0.52
    aMixR  = gaDryR + aEnsR + gaBassR + aTapR * 0.44 + aShmR * 0.52
    aMixL  butterlp dcblock2(aMixL), gkStyleLp
    aMixR  butterlp dcblock2(aMixR), gkStyleLp
    aMixL  = tanh(aMixL * 1.05) * 0.90
    aMixR  = tanh(aMixR * 1.05) * 0.90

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

alwayson "MasterFX_Ambient"
