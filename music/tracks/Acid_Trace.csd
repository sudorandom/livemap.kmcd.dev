; @meta title: Acid Trace
; @meta genre: Dark Acid / Industrial Electro
; @meta style: acid_house
; @meta bpm: 126
; @meta key: Cm
; @meta source: Acid_Trace.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_electro_acid.inc"

; Cold, hypnotic, straight-16th dark acid / warehouse techno profile (380 beats @ 126 BPM = 181.0s)
giBPM      = 126
gkSideEns  = 0.52
gkSideBass = 0.40
gkDelaySec = 0.357
gkDelayFb  = 0.38
gkRevDecay = 0.68
gkRevDamp  = 3400
gkStyleLp  = 16500

; ----------------------------------------------------------------------------
; AcidSeq - Straight machine-tight 16th-note TB-303 / FM1Bass sequencer
;   Table 4-tuples per step: [midi (0=rest), dur16, accent (0/1), resOffset]
; ----------------------------------------------------------------------------
instr AcidSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iTrans   = p5
    iVelS    = p6
    iRes     = p7
    iEnvBase = (p8 > 100 ? p8 : 2400)
    iWave    = int(p9)
    iSwing   = p10
    iMode    = int(p11)

    iPatLen  = int(ftlen(iTab) / 4)
    iSteps   = int(p3 / iStepSec + 0.05)

    iS = 0
    while (iS < iSteps) do
        iIdx  = (iS % iPatLen) * 4
        iMidi table iIdx + 0, iTab
        iDur  table iIdx + 1, iTab
        iAcc  table iIdx + 2, iTab
        iPar  table iIdx + 3, iTab

        if (iMidi > 0) then
            iSw   SwingOffset iS, iSwing, iStepSec
            iWhen = iS * iStepSec + iSw
            if (iWhen < p3 - 0.02) then
                iRawDur = max(0.35, iDur) * iStepSec
                iDurSec = (iWhen + iRawDur <= p3 ? iRawDur : p3 - iWhen)
                iNote   = iMidi + iTrans
                iVel    = iVelS * (iAcc > 0.5 ? 1.0 : 0.72)

                if (iMode == 1) then
                    iMod = iRes * (iAcc > 0.5 ? 1.20 : 0.80)
                    schedule "FM1Bass", iWhen, iDurSec, iNote, iVel, 0, iMod
                else
                    iStepRes = limit(iRes + (iAcc > 0.5 ? 1.5 : 0) + iPar, 2.0, 15.0)
                    iStepEnv = iEnvBase * (iAcc > 0.5 ? 1.45 : 0.78)
                    schedule "Acid303", iWhen, iDurSec, iNote, iVel, iStepRes, iStepEnv, iWave
                endif
            endif
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; RiffSeq - Slow, brooding MS20Lead dark industrial phrase sequencer
; ----------------------------------------------------------------------------
instr RiffSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec

    iTab      = p4
    iLoopBars = (p5 >= 1 ? int(p5) : 4)
    iLoopSec  = iLoopBars * iBarSec
    iVelS     = p6
    iFold     = (p7 > 0.1 ? p7 : 1.8)
    iSwing    = p8
    iPanW     = p9

    iNumNotes = int(ftlen(iTab) / 4)
    iCycles   = int(p3 / iLoopSec + 0.05)

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep  table iK * 4 + 0, iTab
            iMidi  table iK * 4 + 1, iTab
            iDur16 table iK * 4 + 2, iTab
            iVel   table iK * 4 + 3, iTab

            iWhen = iCycStart + iStep * iStepSec
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawDur = iDur16 * iStepSec
                iDurSec = (iWhen + iRawDur <= p3 ? iRawDur : p3 - iWhen)
                iPan    = iPanW * sin(iK * 0.9 + iCyc * 0.6)
                schedule "MS20Lead", iWhen, iDurSec, iMidi, iVel * iVelS, iPan, iFold
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; RiserNoise - Bandpass-swept cold industrial transition riser
; ----------------------------------------------------------------------------
instr RiserNoise
    iAmp   = p4
    iStart = (p5 > 60 ? p5 : 220)
    iEnd   = (p6 > 200 ? p6 : 4800)

    kEnv  transeg 0.001, p3 * 0.88, 2.6, 1.0, p3 * 0.12, -3.5, 0.001
    kCf   expseg iStart, p3, iEnd
    aN    noise 0.7, 0
    aSig  butterbp aN, kCf, kCf * 0.40
    aSig  butterhp aSig, 180
    aOut  = aSig * kEnv * iAmp

    gaEnsL += aOut * 0.72
    gaEnsR += aOut * 0.72
    gaRevL += aOut * 0.48
    gaRevR += aOut * 0.48
endin

; ============================================================================
; DARK PHRYGIAN HARMONIC & HYPNOTIC ACID TABLES (C Phrygian)
; ============================================================================

; Stark warehouse progression: Cm(add9) -> Dbmaj7(#11) -> Cm -> G7(b9)
giChordsDark ftgen 10, 0, -24, -2, \
    36, 48, 55, 60, 62, 63, \
    37, 49, 56, 60, 61, 67, \
    36, 48, 55, 58, 60, 63, \
    43, 47, 55, 56, 60, 62

; Resolution tonic: dark open Cm
giChordEnd ftgen 11, 0, -6, -2, \
    36, 48, 55, 60, 63, 0

; Acid303 Intro / Breakdown: hypnotic relentless C2 pedal + Phrygian Db2 sting (16 steps x 4)
giAcidPulse ftgen 20, 0, -64, -2, \
    36, 0.70, 1, 0.6,  36, 0.55, 0, 0.0,  36, 0.60, 0, 0.2,  37, 0.75, 1, 0.9, \
    36, 0.60, 0, 0.0,  36, 0.55, 0, 0.0,  36, 0.65, 1, 0.7,  36, 0.55, 0, 0.0, \
    36, 0.70, 1, 0.6,  36, 0.55, 0, 0.0,  39, 0.70, 1, 0.8,  36, 0.55, 0, 0.0, \
    37, 0.75, 1, 1.0,  36, 0.55, 0, 0.0,  36, 0.60, 0, 0.2,  35, 0.65, 0, 0.4

; Acid303 Main Hypnotic Sequence A: relentless dark 303 ostinato (16 steps x 4)
giAcidDarkA ftgen 21, 0, -64, -2, \
    36, 0.72, 1, 0.8,  36, 0.55, 0, 0.0,  37, 0.68, 1, 1.0,  36, 0.55, 0, 0.0, \
    39, 0.72, 1, 0.9,  36, 0.55, 0, 0.0,  36, 0.60, 0, 0.2,  43, 0.75, 1, 1.1, \
    36, 0.72, 1, 0.8,  36, 0.55, 0, 0.0,  37, 0.70, 1, 1.0,  36, 0.55, 0, 0.0, \
    48, 0.70, 1, 1.3,  39, 0.60, 0, 0.3,  37, 0.72, 1, 1.1,  36, 0.55, 0, 0.0

; Acid303 Climax Mutation B: 2-bar menacing warehouse 303 squelch (32 steps x 4)
giAcidDarkB ftgen 22, 0, -128, -2, \
    36, 0.72, 1, 0.9,  36, 0.55, 0, 0.0,  37, 0.70, 1, 1.1,  36, 0.55, 0, 0.0, \
    39, 0.75, 1, 1.0,  36, 0.55, 0, 0.0,  43, 0.72, 1, 1.2,  36, 0.55, 0, 0.0, \
    37, 0.75, 1, 1.2,  37, 0.55, 0, 0.0,  48, 0.72, 1, 1.4,  37, 0.55, 0, 0.2, \
    43, 0.72, 1, 1.1,  39, 0.60, 0, 0.3,  37, 0.75, 1, 1.2,  36, 0.55, 0, 0.0, \
    36, 0.72, 1, 0.9,  36, 0.55, 0, 0.0,  48, 0.70, 1, 1.4,  36, 0.55, 0, 0.0, \
    49, 0.75, 1, 1.5,  36, 0.55, 0, 0.0,  43, 0.72, 1, 1.2,  36, 0.55, 0, 0.0, \
    39, 0.72, 1, 1.0,  37, 0.68, 1, 1.2,  36, 0.55, 0, 0.0,  43, 0.72, 1, 1.1, \
    37, 0.75, 1, 1.3,  36, 0.55, 0, 0.0,  35, 0.72, 1, 1.1,  36, 0.55, 0, 0.0

; FM1Bass cold driving straight 8th-note industrial sub-pedal (16 steps x 4)
giSubPedal ftgen 23, 0, -64, -2, \
    36, 1.60, 1, 0.0,   0, 0.00, 0, 0.0,  36, 1.40, 0, 0.0,   0, 0.00, 0, 0.0, \
    36, 1.60, 1, 0.0,   0, 0.00, 0, 0.0,  36, 1.40, 0, 0.0,   0, 0.00, 0, 0.0, \
    36, 1.60, 1, 0.0,   0, 0.00, 0, 0.0,  36, 1.40, 0, 0.0,   0, 0.00, 0, 0.0, \
    37, 1.60, 1, 0.0,   0, 0.00, 0, 0.0,  36, 1.40, 0, 0.0,   0, 0.00, 0, 0.0

; MS20Lead Dark Theme A: slow, ominous, sustained Phrygian industrial line (4 bars = 64 steps)
giLeadDarkA ftgen 30, 0, -32, -2, \
     0, 60, 12.0, 0.84, \
    12, 61,  4.0, 0.90, \
    16, 63, 10.0, 0.86, \
    26, 61,  6.0, 0.80, \
    32, 60, 12.0, 0.86, \
    44, 67,  4.0, 0.92, \
    48, 68, 10.0, 0.88, \
    58, 67,  6.0, 0.82

; MS20Lead Dark Theme B: upper-register cold siren climax (4 bars = 64 steps)
giLeadDarkB ftgen 31, 0, -36, -2, \
     0, 72, 10.0, 0.88, \
    10, 73,  6.0, 0.92, \
    16, 75, 10.0, 0.88, \
    26, 73,  6.0, 0.84, \
    32, 72,  8.0, 0.86, \
    40, 67,  8.0, 0.82, \
    48, 68,  8.0, 0.90, \
    56, 67,  4.0, 0.84, \
    60, 61,  4.0, 0.86

</CsInstruments>
<CsScore>
t 0 126

; ============================================================================
; SECTION 1: COLD WAREHOUSE KICK + SUB-ACID INTRO (0:00 - 0:23 | beats 0-48)
; ============================================================================
i "Macro"         0    16   0.30  0.54
i "HexSeq"        0    16   "TR808_BD"      "8888"  0.90  0.00  -0.08  0.00
i "HexSeq"        0    16   "TR808_CHH"     "2222"  0.48  0.00   0.00  0.14
i "AcidSeq"       0    16   20    0    0.78  10.0  2200  0  0.00  0

i "Macro"         16   32   0.54  0.86
i "HexSeq"        16   32   "TR808_BD"      "8888"  0.94  0.00  -0.08  0.00
i "HexSeq"        16   32   "TR808_CHH"     "aaaa"  0.54  0.00   0.00  0.16
i "HexSeq"        16   32   "TR808_OHH"     "2222"  0.48  0.00   0.00 -0.16
i "HexSeq"        32   16   "TR808_Clap"    "0808"  0.70  0.00   0.00  0.00
i "AcidSeq"       16   32   21    0    0.86  11.2  2700  0  0.00  0
i "ChordVoiceSeq" 32   16   "ZdfChord" 10   8   0.26  1500

; ============================================================================
; SECTION 2: HYPNOTIC ACID DRIVE A (0:23 - 0:53 | beats 48-112)
; ============================================================================
i "Macro"         48   32   0.86  1.16
i "Macro"         80   32   1.16  0.96
i "HexSeq"        48   64   "TR808_BD"      "8888"  0.96  0.00  -0.08  0.00
i "HexSeq"        48   64   "TR808_SD"      "0808"  0.74  0.00  -0.06  0.00
i "HexSeq"        48   64   "TR808_Clap"    "0808"  0.74  0.00   0.00 -0.06
i "HexSeq"        48   64   "TR808_CHH"     "ffff"  0.54  0.00   0.00  0.18
i "HexSeq"        48   64   "TR808_OHH"     "2222"  0.54  0.00   0.00 -0.18
i "HexSeq"        48   64   "TR808_Rimshot" "0040"  0.44  0.00  -0.12  0.26
i "AcidSeq"       48   32   21    0    0.92  12.0  3000  0  0.00  0
i "AcidSeq"       80   32   23    0    0.86  2.4   2200  0  0.00  1
i "AcidSeq"       80   32   21    12   0.78  12.2  3200  1  0.00  0
i "ChordVoiceSeq" 48   64   "ZdfChord" 10   16  0.30  1900
i "RiserNoise"    104  8    0.34  220  4600

; ============================================================================
; SECTION 3: INDUSTRIAL DARK ELECTRO B (0:53 - 1:24 | beats 112-176)
; ============================================================================
i "Macro"         112  32   1.02  1.28
i "Macro"         144  32   1.28  1.10
i "HexSeq"        112  64   "TR808_BD"      "8888"  0.98  0.00  -0.08  0.00
i "HexSeq"        112  64   "TR808_SD"      "0808"  0.80  0.00  -0.06  0.00
i "HexSeq"        112  64   "TR808_Clap"    "0808"  0.76  0.00   0.00 -0.08
i "HexSeq"        112  64   "TR808_CHH"     "ffff"  0.58  0.00   0.00  0.20
i "HexSeq"        112  64   "TR808_OHH"     "2222"  0.56  0.00   0.00 -0.20
i "AcidSeq"       112  64   23    0    0.90  2.6   2200  0  0.00  1
i "AcidSeq"       112  64   22    0    0.84  12.6  3300  0  0.00  0
i "RiffSeq"       112  64   30    4    0.78  1.95  0.00  0.26
i "ChordVoiceSeq" 112  64   "ZdfChord" 10   16  0.32  2200

; ============================================================================
; SECTION 4: STARK ACID BREAKDOWN & FILTER SWEEP (1:24 - 1:47 | beats 176-224)
; ============================================================================
i "Macro"         176  16   0.34  0.72
i "Macro"         192  32   0.72  1.38
i "ChordVoiceSeq" 176  48   "ZdfChord" 10   16  0.30  1500
i "AcidSeq"       176  16   20    0    0.82  11.0  2600  0  0.00  0
i "AcidSeq"       192  32   21    0    0.92  13.0  3500  0  0.00  0
i "HexSeq"        208  8    "TR808_SD"      "0808"  0.70  0.00  -0.06  0.00
i "HexSeq"        216  4    "TR808_SD"      "aaaa"  0.78  0.00  -0.06  0.00
i "HexSeq"        220  4    "TR808_SD"      "ffff"  0.86  0.00  -0.06  0.00
i "RiserNoise"    212  12   0.42  200  5400

; ============================================================================
; SECTION 5: RELENTLESS WAREHOUSE CLIMAX C (1:47 - 2:25 | beats 224-304)
; ============================================================================
i "Macro"         224  40   1.16  1.38
i "Macro"         264  40   1.38  1.12
i "HexSeq"        224  80   "TR808_BD"      "8888"  1.00  0.00  -0.08  0.00
i "HexSeq"        224  80   "TR808_SD"      "0808"  0.84  0.00  -0.06  0.00
i "HexSeq"        224  80   "TR808_Clap"    "0808"  0.80  0.00   0.00 -0.08
i "HexSeq"        224  80   "TR808_CHH"     "ffff"  0.60  0.00   0.00  0.20
i "HexSeq"        224  80   "TR808_OHH"     "2222"  0.58  0.00   0.00 -0.20
i "HexSeq"        224  80   "TR808_Rimshot" "0040"  0.46  0.00  -0.12  0.26
i "AcidSeq"       224  80   23    0    0.92  2.8   2200  0  0.00  1
i "AcidSeq"       224  32   22    0    0.86  12.8  3400  0  0.00  0
i "AcidSeq"       256  48   22    12   0.82  13.2  3500  1  0.00  0
i "RiffSeq"       224  32   30    4    0.78  2.05  0.00  0.26
i "RiffSeq"       256  48   31    4    0.82  2.20  0.00  0.30
i "ChordVoiceSeq" 224  80   "ZdfChord" 10   16  0.32  2400

; ============================================================================
; SECTION 6: HYPNOTIC STRIP-BACK & TONIC DECAY (2:25 - 3:01 | beats 304-380)
; ============================================================================
i "Macro"         304  32   1.04  0.58
i "HexSeq"        304  32   "TR808_BD"      "8888"  0.90  0.00  -0.08  0.00
i "HexSeq"        304  32   "TR808_Clap"    "0808"  0.66  0.00   0.00 -0.06
i "HexSeq"        304  32   "TR808_CHH"     "aaaa"  0.52  0.00   0.00  0.16
i "HexSeq"        304  32   "TR808_OHH"     "2222"  0.46  0.00   0.00 -0.16
i "AcidSeq"       304  32   21    0    0.82  10.8  2600  0  0.00  0
i "ChordVoiceSeq" 304  32   "ZdfChord" 10   16  0.26  1600

i "Macro"         336  24   0.58  0.30
i "HexSeq"        336  24   "TR808_BD"      "8888"  0.76  0.00  -0.08  0.00
i "HexSeq"        336  24   "TR808_CHH"     "2222"  0.42  0.00   0.00  0.14
i "AcidSeq"       336  24   20    0    0.70  9.5   2000  0  0.00  0

; Dark tonic Cm resolution + natural room decay to silence
i "Macro"         360  20   0.30  0.18
i "ChordVoiceSeq" 360  12   "ZdfChord" 11   12  0.28  1100
i "FM1Bass"       360  8    36    0.66  0   1.2
i "Acid303"       360  4    36    0.54  7.5 1300  0
f 0 380
e
</CsScore>
</CsoundSynthesizer>
