; @meta title: Rain Cassette
; @meta genre: Dusty Tape Lo-Fi
; @meta style: lofi
; @meta bpm: 82
; @meta key: Em
; @meta source: Rain_Cassette.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_lofi.inc"

; ============================================================================
; Track Global Mix & Tape Profile (252 beats @ 82 BPM = 184.4s / 3:04)
; ============================================================================
giBPM           = 82
gkSideEns       = 0.28
gkSideBass      = 0.20
gkDelaySec      = 0.5488               ; dotted-8th tape echo @ 82 BPM
gkDelayFb       = 0.36
gkRevDecay      = 0.85
gkRevDamp       = 3200
gkTapeWow       = 0.44
gkTapeDust      = 0.0065
gkTapeFadeStart = 238.0 * (60.0 / giBPM) ; tape dust fades to 0 over 4.5s
gkStyleLp       = 9200

; ============================================================================
; Custom Swung Lo-Fi Sequencers (built on rig_lofi.inc voices & patterns.udo)
; ============================================================================

; ----------------------------------------------------------------------------
; EPCompSeq - Swung, humanized DX7EP jazz-lofi chord comping
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = tineBright,
;   p8 = swing, p9 = compMode (0=sustained, 1=push on 3&, 2=push on 2& + 4)
; ----------------------------------------------------------------------------
instr EPCompSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 4)
    iBpcSec  = iBpc * iBeatSec
    iVel     = p6
    iTine    = (p7 > 0.1 ? p7 : 1.35)
    iSwing   = p8
    iMode    = int(p9)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBpcSec <= p3 ? iBpcSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6

        ; Downbeat strummed chord
        iHold1 = (iMode == 0 ? max(0.25, iDur - 0.05) : min(iDur - 0.05, iBeatSec * 2.35))
        iV = 0
        while (iV < 5) do
            iMidi table iBase + 1 + iV, iTab
            if (iMidi > 0) then
                iPan   = -0.58 + 1.16 * (iV / 4.0)
                iStrum = iV * 0.015 + rnd(0.008)
                iNv    = iVel * (0.90 + rnd(0.14))
                schedule "DX7EP", iT + iStrum, iHold1, iMidi, iNv, iPan, iTine
            endif
            iV += 1
        od

        ; Optional syncopated lo-fi ghost comp inside the bar
        if (iMode >= 1 && iDur >= iBeatSec * 3.2) then
            iPushStep = (iMode == 1 ? 10 : 11)
            iSw       SwingOffset iPushStep, iSwing, iStepSec
            iWhen2    = iT + iPushStep * iStepSec + iSw
            iHold2    = max(0.22, (iT + iDur) - iWhen2 - 0.05)
            iV = 1
            while (iV < 5) do
                iMidi table iBase + 1 + iV, iTab
                if (iMidi > 0) then
                    iPan   = -0.45 + 1.05 * (iV / 4.0)
                    iStrum = (iV - 1) * 0.012 + rnd(0.006)
                    iNv    = iVel * (0.64 + rnd(0.10))
                    schedule "DX7EP", iWhen2 + iStrum, iHold2, iMidi, iNv, iPan, iTine * 0.85
                endif
                iV += 1
            od
        endif

        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; SubBassSeq - Swung round SubWarm bassline tracking chord roots
;   Pattern table rows: [step16, semiOffset, dur16, vel]
;   p4 = chordTab, p5 = beatsPerChord, p6 = patTabA, p7 = patTabB,
;   p8 = velScale, p9 = swing
; ----------------------------------------------------------------------------
instr SubBassSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iChTab   = p4
    iBpcSec  = (p5 > 0 ? p5 : 4) * iBeatSec
    iPatA    = p6
    iPatB    = p7
    iVelS    = p8
    iSwing   = p9
    iNumCh   = int(ftlen(iChTab) / 6)

    iT   = 0
    iBar = 0
    while (iT < p3 - 0.02) do
        iCh   = int((iT + 0.01) / iBpcSec) % iNumCh
        iRoot table iCh * 6, iChTab
        iPat  = (iBar % 2 == 0 ? iPatA : iPatB)
        iN    = int(ftlen(iPat) / 4)

        iK = 0
        while (iK < iN) do
            iStep table iK * 4 + 0, iPat
            iSemi table iK * 4 + 1, iPat
            iDurS table iK * 4 + 2, iPat
            iVel  table iK * 4 + 3, iPat
            iSw   SwingOffset int(iStep), iSwing, iStepSec
            iWhen = iT + iStep * iStepSec + iSw
            if (iWhen < p3 - 0.02) then
                iRawD = iDurS * iStepSec
                iDur  = (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen)
                schedule "SubWarm", iWhen, max(0.08, iDur), iRoot + iSemi, iVel * iVelS
            endif
            iK += 1
        od
        iT   += 4.0 * iBeatSec
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; MotifSeq - Swung 16th-grid melody sequencer for PlkDust or DX7EP bell lead
;   Motif table rows: [step16, midi, dur16, vel, pan]
;   p4 = "InstrName", p5 = motifTab, p6 = loopBars, p7 = velScale,
;   p8 = toneParam (cutHz for PlkDust, tineBright for DX7EP), p9 = swing
; ----------------------------------------------------------------------------
instr MotifSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec
    SInstr    strget p4
    iTab      = p5
    iLoopSec  = (p6 >= 1 ? int(p6) : 4) * iBarSec
    iVelS     = p7
    iTone     = p8
    iSwing    = p9
    iNumNotes = int(ftlen(iTab) / 5)
    iCycles   = int(p3 / iLoopSec + 0.05)

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep table iK * 5 + 0, iTab
            iMidi table iK * 5 + 1, iTab
            iDurS table iK * 5 + 2, iTab
            iVel  table iK * 5 + 3, iTab
            iPan  table iK * 5 + 4, iTab
            iSw   SwingOffset int(iStep), iSwing, iStepSec
            iWhen = iCycStart + iStep * iStepSec + iSw + rnd(0.009)
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawD = iDurS * iStepSec
                iDur  = (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen)
                schedule SInstr, iWhen, max(0.12, iDur), iMidi, iVel * iVelS, iPan, iTone
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ============================================================================
; Harmonic Tables: [bassMidi, n0, n1, n2, n3, n4] (Key of E minor)
; ============================================================================

; Prog A: Em9 -> Cmaj9 -> Am11 -> B7#9
giProgA ftgen 10, 0, -24, -2, \
    40, 52, 55, 62, 66, 71, \
    36, 52, 55, 59, 62, 67, \
    45, 52, 55, 60, 62, 67, \
    47, 51, 57, 62, 66, 71

; Prog B (Hook): Cmaj9 -> Bm11 -> Am9 -> B7#9
giProgB ftgen 11, 0, -24, -2, \
    36, 52, 55, 59, 62, 67, \
    47, 50, 54, 57, 62, 64, \
    45, 48, 55, 59, 64, 67, \
    47, 51, 57, 62, 66, 71

; Prog C (Breakdown, 8 beats/chord): Em9 -> Gmaj9 -> Cmaj9 -> B7sus4
giProgC ftgen 12, 0, -24, -2, \
    40, 52, 55, 62, 66, 71, \
    43, 54, 57, 59, 62, 67, \
    36, 52, 55, 59, 62, 67, \
    47, 52, 54, 57, 62, 66

; Outro approach: Am11 -> Cmaj9
giOutroPre ftgen 13, 0, -12, -2, \
    45, 52, 55, 60, 62, 67, \
    36, 52, 55, 59, 62, 67

; Final tonic resolve: Em9
giOutroEnd ftgen 14, 0, -6, -2, \
    40, 52, 55, 59, 62, 66

; ============================================================================
; Bass Pattern Tables: [step16, semiOffset, dur16, vel]
; ============================================================================
giBassA ftgen 20, 0, -16, -2, \
    0,  0,  6, 0.88, \
    7,  0,  2, 0.56, \
    10, 7,  4, 0.72, \
    14, 5,  2, 0.52

giBassB ftgen 21, 0, -16, -2, \
    0,  0,  5, 0.86, \
    6,  7,  3, 0.60, \
    10, 0,  4, 0.76, \
    14, 12, 2, 0.48

; ============================================================================
; Melodic Motif Tables: [step16, midi, dur16, vel, pan]
; ============================================================================

; PlkDust Hook A (4 bars / 64 steps over Prog B: Cmaj9 -> Bm11 -> Am9 -> B7#9)
giPlkHookA ftgen 30, 0, -65, -2, \
    2,  76,  4, 0.74,  0.18, \
    6,  74,  3, 0.62,  0.10, \
    10, 71,  6, 0.70, -0.12, \
    18, 74,  4, 0.72,  0.22, \
    22, 76,  3, 0.66,  0.14, \
    26, 78,  5, 0.76, -0.18, \
    32, 79,  5, 0.78,  0.20, \
    38, 76,  4, 0.68,  0.05, \
    42, 74,  5, 0.64, -0.16, \
    50, 75,  4, 0.72,  0.16, \
    54, 78,  4, 0.74, -0.12, \
    58, 74,  3, 0.60,  0.08, \
    61, 71,  3, 0.58, -0.18

; PlkDust Hook B (4 bars / 64 steps over Prog A: Em9 -> Cmaj9 -> Am11 -> B7#9)
giPlkHookB ftgen 31, 0, -60, -2, \
    0,  78,  5, 0.76,  0.20, \
    6,  76,  4, 0.68, -0.10, \
    10, 74,  6, 0.66,  0.14, \
    18, 79,  5, 0.78, -0.18, \
    24, 78,  4, 0.70,  0.12, \
    28, 76,  4, 0.64, -0.06, \
    34, 74,  5, 0.70,  0.18, \
    40, 72,  4, 0.64, -0.16, \
    44, 71,  4, 0.62,  0.08, \
    50, 75,  5, 0.72, -0.14, \
    56, 78,  4, 0.74,  0.22, \
    60, 76,  4, 0.66,  0.00

; Dusty Breakdown Raindrop Motif (8 bars / 128 steps over Prog C)
giPlkBreak ftgen 32, 0, -55, -2, \
    4,   78,  6, 0.62,  0.26, \
    12,  76,  8, 0.56, -0.22, \
    24,  71,  8, 0.52,  0.12, \
    38,  74,  6, 0.60, -0.24, \
    48,  78,  8, 0.64,  0.20, \
    60,  79,  6, 0.58, -0.16, \
    70,  76,  8, 0.62,  0.24, \
    82,  74,  8, 0.54, -0.20, \
    98,  76,  6, 0.60,  0.16, \
    108, 78,  6, 0.64, -0.18, \
    118, 74,  8, 0.56,  0.10

; Upper DX7EP Bell Answer (4 bars / 64 steps over Prog A in Return C)
giEPBell ftgen 33, 0, -40, -2, \
    6,  83,  6, 0.52, -0.24, \
    14, 78,  6, 0.46,  0.20, \
    24, 79,  6, 0.50, -0.16, \
    30, 76,  6, 0.44,  0.18, \
    40, 79,  6, 0.50, -0.22, \
    46, 74,  6, 0.44,  0.16, \
    54, 78,  6, 0.52, -0.12, \
    60, 75,  4, 0.46,  0.20

; Winding-down Coda Pluck (4 bars / 64 steps over Prog A in Cooldown E)
giPlkCoda ftgen 34, 0, -40, -2, \
    2,  76,  6, 0.60,  0.18, \
    10, 74,  6, 0.54, -0.14, \
    20, 71,  8, 0.56,  0.16, \
    30, 74,  6, 0.50, -0.18, \
    38, 76,  6, 0.58,  0.20, \
    46, 72,  6, 0.52, -0.12, \
    54, 74,  5, 0.54,  0.14, \
    60, 71,  4, 0.48, -0.10

</CsInstruments>
<CsScore>
t 0 82

; ============================================================================
; INTRO: Tape Dust & Rainy DX7EP (beats 0-16 | 4 bars | 0:00 - 0:11.7)
; ============================================================================
i "Macro"           0    16   0.62   0.80
i "EPCompSeq"       0    16   10     4    0.46   1.15   0.22   0
i "EuclidSeq"       8     8   "TR808_Maraca"  11  16  1  1  0.20  0.22  -0.20  -0.24

; ============================================================================
; SECTION A: Swung Pocket A (beats 16-48 | 8 bars | 0:11.7 - 0:35.1)
; ============================================================================
i "Macro"          16    32   0.80   0.94
i "EPCompSeq"      16    32   10     4    0.44   1.35   0.22   1
i "ChordVoiceSeq"  32    16   "OrganWarm"     10  4  0.24  1650
i "SubBassSeq"     16    32   10     4    20     21   0.78  0.22
i "HexSeq"         16    32   "TR808_BD"      "812080a0"  0.64  0.22  -0.14   0.00
i "HexSeq"         16    32   "TR808_Rimshot" "0808"      0.48  0.22  -0.10  -0.08
i "HexSeq"         24    24   "TR808_Rimshot" "00010010"  0.18  0.22  -0.04  -0.16
i "HexSeq"         16    32   "TR808_CHH"     "aaaa"      0.26  0.22  -0.14   0.18
i "EuclidSeq"      16    32   "TR808_Maraca"  11  16  1  1  0.22  0.22  -0.20  -0.24

; ============================================================================
; SECTION B: Organ + PlkDust Hook B (beats 48-96 | 12 bars | 0:35.1 - 1:10.2)
; ============================================================================
i "Macro"          48    48   0.94   1.04
; Bars 1-8 of Hook B: Prog B (Cmaj9 -> Bm11 -> Am9 -> B7#9)
i "EPCompSeq"      48    32   11     4    0.42   1.45   0.22   2
i "ChordVoiceSeq"  48    32   "OrganWarm"     11  4  0.34  2250
i "SubBassSeq"     48    32   11     4    20     21   0.82  0.22
i "MotifSeq"       48    32   "PlkDust"       30  4  0.84  3800  0.22
; Bars 9-12 of Hook B: Prog A lift with Hook B variation
i "EPCompSeq"      80    16   10     4    0.42   1.50   0.22   2
i "ChordVoiceSeq"  80    16   "OrganWarm"     10  4  0.36  2400
i "SubBassSeq"     80    16   10     4    20     21   0.82  0.22
i "MotifSeq"       80    16   "PlkDust"       31  4  0.86  4100  0.22
; Swung 808 Kit with warm layered SD + Rimshot + subtle OHH
i "HexSeq"         48    48   "TR808_BD"      "812080a0"  0.66  0.22  -0.14   0.00
i "HexSeq"         48    48   "TR808_SD"      "0808"      0.38  0.22  -0.18   0.04
i "HexSeq"         48    48   "TR808_Rimshot" "0808"      0.30  0.22  -0.10  -0.10
i "HexSeq"         48    48   "TR808_CHH"     "aaaa"      0.28  0.22  -0.12   0.18
i "EuclidSeq"      48    48   "TR808_CHH"      5  16  3  1  0.14  0.22  -0.06   0.26
i "HexSeq"         48    48   "TR808_OHH"     "00000002"  0.18  0.22  -0.12   0.22
i "EuclidSeq"      48    48   "TR808_Maraca"  11  16  1  1  0.22  0.22  -0.20  -0.24

; ============================================================================
; SECTION C: Dusty Breakdown (beats 96-128 | 8 bars | 1:10.2 - 1:33.7)
; ============================================================================
i "Macro"          96    16   0.98   0.68
i "Macro"         112    16   0.68   0.88
i "ChordVoiceSeq"  96    32   "OrganWarm"     12  8  0.34  1750
i "EPCompSeq"      96    32   12     8    0.42   1.10   0.22   0
i "MotifSeq"       96    32   "PlkDust"       32  8  0.74  3100  0.22
; Quiet percussion tiptoes back in for the last 4 bars
i "EuclidSeq"     112    16   "TR808_Maraca"  11  16  1  1  0.20  0.22  -0.22  -0.24
i "HexSeq"        116    12   "TR808_Rimshot" "0808"      0.28  0.22  -0.12  -0.08

; ============================================================================
; SECTION D: Warm Return C (beats 128-192 | 16 bars | 1:33.7 - 2:20.5)
; ============================================================================
; Part D1 (beats 128-160, Prog A): Full pocket + PlkDust & DX7EP bell dialogue
i "Macro"         128    32   0.88   1.04
i "EPCompSeq"     128    32   10     4    0.40   1.40   0.22   1
i "ChordVoiceSeq" 128    32   "OrganWarm"     10  4  0.34  2200
i "SubBassSeq"    128    32   10     4    20     21   0.82  0.22
i "MotifSeq"      128    32   "PlkDust"       31  4  0.80  3900  0.22
i "MotifSeq"      144    16   "DX7EP"         33  4  0.76  1.85  0.22

; Part D2 (beats 160-192, Prog B): Peak cozy glow + Hook A reprise
i "Macro"         160    32   1.04   0.96
i "EPCompSeq"     160    32   11     4    0.42   1.50   0.22   2
i "ChordVoiceSeq" 160    32   "OrganWarm"     11  4  0.38  2550
i "SubBassSeq"    160    32   11     4    20     21   0.84  0.22
i "MotifSeq"      160    32   "PlkDust"       30  4  0.86  4200  0.22

; Full swung 808 pocket across Return C
i "HexSeq"        128    64   "TR808_BD"      "812080a0"  0.66  0.22  -0.14   0.00
i "HexSeq"        128    64   "TR808_SD"      "0808"      0.40  0.22  -0.18   0.04
i "HexSeq"        128    64   "TR808_Rimshot" "0808"      0.30  0.22  -0.10  -0.10
i "HexSeq"        128    64   "TR808_CHH"     "aaaa"      0.28  0.22  -0.12   0.18
i "EuclidSeq"     128    64   "TR808_CHH"      5  16  3  1  0.15  0.22  -0.06   0.26
i "HexSeq"        128    64   "TR808_OHH"     "00000002"  0.18  0.22  -0.12   0.22
i "EuclidSeq"     128    64   "TR808_Maraca"  11  16  1  1  0.22  0.22  -0.20  -0.24

; ============================================================================
; SECTION E: Cooldown & Strip-Back (beats 192-224 | 8 bars | 2:20.5 - 2:43.9)
; ============================================================================
i "Macro"         192    32   0.92   0.72
i "EPCompSeq"     192    32   10     4    0.42   1.25   0.22   1
i "ChordVoiceSeq" 192    32   "OrganWarm"     10  4  0.28  1800
i "SubBassSeq"    192    32   10     4    20     21   0.70  0.22
i "MotifSeq"      192    32   "PlkDust"       34  4  0.72  3300  0.22
i "HexSeq"        192    32   "TR808_BD"      "802080a0"  0.54  0.22  -0.14   0.00
i "HexSeq"        192    32   "TR808_Rimshot" "0808"      0.38  0.22  -0.10  -0.08
i "EuclidSeq"     192    32   "TR808_Maraca"  11  16  1  1  0.18  0.22  -0.22  -0.24

; ============================================================================
; OUTRO: Clean Tonic Resolution + Tape Dust Fadeout (beats 224-252 | 3:04.4)
; ============================================================================
i "Macro"         224    28   0.72   0.52
; Approach cadence: Am11 (4 beats) -> Cmaj9 (4 beats)
i "EPCompSeq"     224     8   13     4    0.42   1.10   0.22   0
i "ChordVoiceSeq" 224     8   "OrganWarm"     13  4  0.26  1550
i "SubWarm"       224     3.8 45     0.58
i "SubWarm"       228     3.8 36     0.56
; Final Em9 tonic chord (beats 232-240) + gentle PlkDust closing sigh
i "EPCompSeq"     232     8   14     8    0.44   1.05   0.22   0
i "ChordVoiceSeq" 232     7.5 "OrganWarm"     14  8  0.28  1400
i "SubWarm"       232     7.2 40     0.56
i "PlkDust"       232.5   2.5 78     0.52  0.14  2600
i "PlkDust"       234.5   4.0 76     0.50 -0.10  2200

e 252
</CsScore>
</CsoundSynthesizer>
