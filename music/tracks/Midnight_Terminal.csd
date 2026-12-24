; @meta title: Midnight Terminal
; @meta genre: Lo-Fi Synthwave
; @meta style: lofi
; @meta bpm: 92
; @meta key: Dm
; @meta source: Midnight_Terminal.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/studio.inc"
#include "../lib/sequencer.inc"

; ----------------------------------------------------------------------------
; MotifSeq - swung 16th-grid melodic phrase sequencer for FeltPiano / WaveLead
;   Tuple format: [step16, midi, dur16, vel, glideOrLayback]
;   p4 = motifTab, p5 = loopBars, p6 = voice (1=FeltPiano, 2=WaveLead),
;   p7 = velScale, p8 = toneHz, p9 = swing, p10 = panWidth
; ----------------------------------------------------------------------------
instr MotifSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec

    iTab      = p4
    iLoopBars = (p5 >= 1 ? int(p5) : 4)
    iLoopSec  = iLoopBars * iBarSec
    iVoice    = int(p6)
    iVelS     = p7
    iTone     = (p8 > 200 ? p8 : 1800)
    iSwing    = p9
    iPanW     = p10

    iNumNotes = int(ftlen(iTab) / 5)
    iCycles   = int(p3 / iLoopSec + 0.05)
    iPrevMidi = 0

    iCyc = 0
    while (iCyc < iCycles) do
        iCycStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep  table iK * 5 + 0, iTab
            iMidi  table iK * 5 + 1, iTab
            iDur16 table iK * 5 + 2, iTab
            iVel   table iK * 5 + 3, iTab
            iGlide table iK * 5 + 4, iTab

            iSw   SwingSec int(iStep), iSwing, iStepSec
            iWhen = iCycStart + iStep * iStepSec + iSw
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawDur = iDur16 * iStepSec
                iDurSec = (iWhen + iRawDur <= p3 ? iRawDur : p3 - iWhen)
                iPan    = iPanW * sin(iK * 0.9 + iCyc * 0.7)
                if (iVoice == 2) then
                    iFrom = (iGlide > 0 && iPrevMidi > 0 ? iPrevMidi : 0)
                    schedule "WaveLead", iWhen, iDurSec, iMidi, iVel * iVelS, iTone, iPan, iFrom
                else
                    iLay = (iGlide > 0 ? 0.014 : 0.004) + rnd(0.006)
                    schedule "FeltPiano", iWhen + iLay, iDurSec, iMidi, iVel * iVelS, iTone, iPan
                endif
                iPrevMidi = iMidi
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; Track-level mix & tape profile (260 beats @ 92 BPM = 169.6s)
giBPM           = 92
gkSidePad       = 0.34
gkSideBass      = 0.22
gkDelaySec      = 0.391
gkDelayFb       = 0.42
gkRevDecay      = 0.88
gkRevDamp       = 4200
gkTapeWow       = 0.45
gkTapeDust      = 0.007
gkTapeFadeStart = 244.5 * (60.0 / giBPM)
gkWarmthTilt    = -1.8
gkStyleLp       = 9800

; Pocket chords: Dm9 -> Bbmaj7#11 -> Gm9 -> A7sus4
giChordsMain ftgen 10, 0, -24, -2, \
    38, 50, 57, 60, 64, 69, \
    34, 46, 53, 57, 62, 64, \
    31, 43, 50, 53, 57, 62, \
    33, 45, 52, 55, 62, 64

; Resolution cadence: Bbmaj7#11 -> Dm9
giChordEnd ftgen 11, 0, -12, -2, \
    34, 46, 53, 57, 62, 64, \
    38, 50, 57, 60, 64, 69

; Chorus chords: Dm9 -> Bbmaj7#11 -> Gm9 -> A7(b9)
giChordsDark ftgen 12, 0, -24, -2, \
    38, 50, 57, 60, 64, 69, \
    34, 46, 53, 57, 62, 64, \
    31, 43, 50, 53, 57, 62, \
    33, 45, 52, 55, 58, 61

; Half-cycle tail table for phase-locked entrances on bar 5 (Gm9 -> A7sus4)
giChordsGmToA ftgen 13, 0, -12, -2, \
    31, 43, 50, 53, 57, 62, \
    33, 45, 52, 55, 62, 64

; WarmSubBass 5-tuples: [step16, semi, dur16, vel, unused]
giBassPat1 ftgen 20, 0, -20, -2, \
    0,  0,  6, 0.90, 0, \
    6,  7,  2, 0.54, 0, \
    8,  0,  5, 0.78, 0, \
    14, 12, 2, 0.52, 0

giBassPat2 ftgen 21, 0, -20, -2, \
    0,  0,  5, 0.88, 0, \
    6,  12, 3, 0.56, 0, \
    10, 0,  4, 0.82, 0, \
    14, 7,  2, 0.54, 0

; Arp & guitar voice index cells (0..4 into chord voicing)
giArpCell ftgen 30, 0, -6, -2, 0, 2, 1, 3, 2, 4
giGtrCell ftgen 31, 0, -8, -2, 0, 2, 3, 1, 4, 2, 3, 1

; Upper FeltPiano 8-bar motif (128 steps across Dm9 -> Bbmaj7#11 -> Gm9 -> A7sus4)
giFeltMotif ftgen 40, 0, -75, -2, \
    2,   76,  6, 0.74, 1, \
    9,   77,  3, 0.62, 0, \
    12,  74, 10, 0.70, 1, \
    26,  72,  6, 0.58, 0, \
    34,  76,  8, 0.72, 1, \
    44,  74,  6, 0.66, 0, \
    52,  69, 10, 0.60, 1, \
    66,  74,  6, 0.68, 0, \
    72,  79,  6, 0.76, 1, \
    78,  77,  6, 0.66, 0, \
    86,  70,  4, 0.60, 0, \
    90,  69,  6, 0.64, 1, \
    98,  74,  8, 0.70, 1, \
    108, 76,  8, 0.66, 0, \
    118, 79,  8, 0.62, 1

; WaveLead 4-bar Theme A (64 steps across Dm9 -> Bbmaj7#11 -> Gm9 -> A7b9)
giWaveLeadA ftgen 41, 0, -45, -2, \
    0,  69,  4, 0.72, 0, \
    4,  76, 10, 0.82, 1, \
    16, 77,  4, 0.76, 1, \
    20, 76,  6, 0.78, 1, \
    26, 74,  6, 0.70, 1, \
    34, 70,  6, 0.74, 0, \
    40, 74,  7, 0.78, 1, \
    48, 73,  8, 0.76, 1, \
    56, 70,  6, 0.68, 1

; WaveLead 4-bar Theme B (upper-register climax answer)
giWaveLeadB ftgen 42, 0, -50, -2, \
    0,  74,  4, 0.76, 0, \
    4,  81,  8, 0.84, 1, \
    12, 79,  4, 0.72, 1, \
    16, 76,  8, 0.80, 1, \
    24, 74,  7, 0.72, 1, \
    34, 79,  6, 0.80, 0, \
    40, 77,  4, 0.74, 1, \
    44, 74,  4, 0.70, 1, \
    48, 76,  6, 0.76, 1, \
    54, 73,  8, 0.74, 1

; Breakdown 4-bar FeltPiano preview (64 steps over Gm9 -> A7sus4)
giFeltBreak ftgen 43, 0, -40, -2, \
    2,  74,  6, 0.66, 0, \
    8,  79,  6, 0.74, 1, \
    14, 77,  6, 0.64, 0, \
    22, 70,  4, 0.58, 0, \
    26, 69,  6, 0.62, 1, \
    34, 74,  8, 0.68, 1, \
    44, 76,  8, 0.64, 0, \
    54, 79,  8, 0.60, 1

</CsInstruments>
<CsScore>
t 0 92

; Section A: Dusty tape & felt intro (0:00 - 0:10 | beats 0-16)
i "Macro"          0     16    0.55  0.78
i "DroneBed"       0     16    10    0.34
i "VelvetPadSeq"   0     16    10    8     0.38  580
i "FeltChordSeq"   0     16    10    8     0.46  0.15  1350

; Section B1: Laid-back lofi pocket (0:10 - 0:31 | beats 16-48)
i "Macro"          16    32    0.78  0.95
i "DroneBed"       16    32    10    0.24
i "VelvetPadSeq"   16    32    10    8     0.36  720
i "FeltChordSeq"   16    32    10    8     0.42  0.16  1550
i "WarmBassSeq"    16    32    10    8     20    21    0.66  0.16
i "JunoArpSeq"     32    16    13    8     30    2     0.36  1850  0.16  0
i "DrumSeq"        16    32    12    1     0.16  2

; Section C1: First nocturnal synth swell (0:31 - 0:52 | beats 48-80)
i "Macro"          48    32    0.95  1.08
i "VelvetPadSeq"   48    32    12    4     0.42  840
i "BrassPadSeq"    48    32    12    4     0.32  740   1450  0.18
i "WarmBassSeq"    48    32    12    4     20    21    0.74  0.14
i "JunoArpSeq"     48    32    12    4     30    1     0.44  2200  0.14  1
i "DrumSeq"        48    32    12    2     0.14  2
i "NoiseSweep"     76    4     0.22  280   2400

; Section D: Route-drop breakdown + motif preview (0:52 - 1:13 | beats 80-112)
i "SubImpact"      80    3     0.38
i "Macro"          80    16    1.02  0.62
i "Macro"          96    16    0.62  0.86
i "DroneBed"       80    32    10    0.36
i "VelvetPadSeq"   80    32    10    8     0.34  540
i "DreamArpSeq"    80    32    10    8     30    2     0.26  1900  0.14  1  1  1
i "FeltChordSeq"   96    16    13    8     0.36  0.14  1280
i "MotifSeq"       96    16    43    4     1     0.50  1720  0.14  0.22
i "DrumSeq"        104   8     7     1     0.14  2

; Section B2: Second pocket with upper piano motif & fingerpicked guitar (1:13 - 1:34 | beats 112-144)
i "Macro"          112   32    0.86  0.98
i "DroneBed"       112   32    10    0.22
i "VelvetPadSeq"   112   32    10    8     0.36  740
i "FeltChordSeq"   112   32    10    8     0.38  0.16  1500
i "GuitarArpSeq"   112   32    10    8     31    2     0.34  2150  0.16
i "WarmBassSeq"    112   32    10    8     20    21    0.68  0.16
i "MotifSeq"       112   32    40    8     1     0.56  1820  0.16  0.25
i "DrumSeq"        112   32    5     1     0.16  2

; Section C2: Climax synthwave payoff with portamento WaveLead (1:34 - 2:16 | beats 144-208)
i "Macro"          144   32    0.98  1.08
i "VelvetPadSeq"   144   32    12    4     0.42  860
i "BrassPadSeq"    144   32    12    4     0.33  760   1500  0.16
i "WarmBassSeq"    144   32    12    4     20    21    0.76  0.14
i "JunoArpSeq"     144   32    12    4     30    1     0.42  2150  0.14  1
i "MotifSeq"       144   32    41    4     2     0.54  1950  0.14  0.20
i "DrumSeq"        144   32    12    2     0.14  2

i "Macro"          176   32    1.08  0.94
i "VelvetPadSeq"   176   32    12    4     0.44  880
i "BrassPadSeq"    176   32    12    4     0.34  780   1550  0.16
i "WarmBassSeq"    176   32    12    4     20    21    0.76  0.14
i "JunoArpSeq"     176   32    12    4     30    1     0.40  2200  0.14  1
i "DreamArpSeq"    176   32    12    4     30    2     0.22  2200  0.14  1  1  1
i "MotifSeq"       176   32    42    4     2     0.56  2150  0.14  0.24
i "DrumSeq"        176   32    12    2     0.14  2

; Section E: Cooldown & strip-back (2:16 - 2:36 | beats 208-240)
i "Macro"          208   32    0.92  0.68
i "VelvetPadSeq"   208   32    10    8     0.36  680
i "FeltChordSeq"   208   32    10    8     0.40  0.15  1420
i "WarmBassSeq"    208   32    10    8     20    21    0.62  0.15
i "MotifSeq"       208   32    40    8     1     0.44  1620  0.15  0.22
i "DrumSeq"        208   32    5     0     0.15  2

; Outro: Plagal/Lydian tonic resolution + reverb hall decay (2:36 - 2:50 | beats 240-260)
i "Macro"          240   20    0.68  0.52
i "WarmResolveEnd" 240   12    11    620   1
e
</CsScore>
</CsoundSynthesizer>
