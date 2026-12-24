; @meta title: Anycast Skyline
; @meta genre: 80s Outrun / Synthwave
; @meta style: synthwave
; @meta bpm: 108
; @meta key: Am
; @meta source: Anycast_Skyline.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/rigs/rig_synthwave.inc"

; Track-specific global tuning at 108 BPM
giBPM      = 108
gkDelaySec = 0.4167     ; dotted-8th stereo ping-pong at 108 BPM
gkDelayFb  = 0.40
gkRevDecay = 0.87
gkRevDamp  = 6600
gkSideEns  = 0.38
gkSideBass = 0.26
gkStyleLp  = 17500

; ----------------------------------------------------------------------------
; MS20BassSeq - Rolling 80s outrun 8th/16th bassline over a 6-col chord table
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = peakCut,
;   p8 = patternMode (0=driving 8ths, 1=octave gallop, 2=syncopated 16ths)
; ----------------------------------------------------------------------------
instr MS20BassSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iVel     = p6
    iCut     = (p7 > 200 ? p7 : 1450)
    iMode    = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)
    iStepsCh = int(iBpc * 4)

    iTot = int(p3 / iStepSec + 0.05)
    iS   = 0
    while (iS < iTot) do
        iCh   = int(iS / iStepsCh) % iNumCh
        iRoot table iCh * 6, iTab
        iInBar = iS % 16

        iFire  = 0
        iSemi  = 0
        iDurSt = 1.65
        iVelM  = 0.90
        iCutM  = 1.0

        if (iMode == 0) then
            ; Steady driving 8th-note pulse
            if (iInBar % 2 == 0) then
                iFire = 1
                iVelM = (iInBar % 4 == 0 ? 1.0 : 0.78)
                iCutM = (iInBar % 4 == 0 ? 1.08 : 0.82)
            endif
        elseif (iMode == 1) then
            ; Classic Outrun octave-jumping 8ths with 16th pickup
            if (iInBar % 2 == 0) then
                iFire = 1
                if (iInBar == 2 || iInBar == 6 || iInBar == 10 || iInBar == 14) then
                    iSemi = 12
                    iVelM = 0.84
                    iCutM = 1.15
                else
                    iVelM = (iInBar % 8 == 0 ? 1.0 : 0.88)
                    iCutM = 0.96
                endif
                if (iInBar == 12) then
                    iSemi = 7
                    iVelM = 0.86
                endif
            elseif (iInBar == 15) then
                iFire  = 1
                iSemi  = 12
                iDurSt = 0.95
                iVelM  = 0.72
                iCutM  = 1.20
            endif
        else
            ; High-energy climax 16th-note rolling synthwave bass
            iFire  = 1
            iDurSt = 0.92
            if (iInBar % 4 == 0) then
                iSemi = 0
                iVelM = 1.0
                iCutM = 1.18
            elseif (iInBar % 4 == 2) then
                iSemi = 12
                iVelM = 0.84
                iCutM = 1.08
            elseif (iInBar == 11 || iInBar == 15) then
                iSemi = 7
                iVelM = 0.74
                iCutM = 0.95
            else
                iSemi = 0
                iVelM = 0.68
                iCutM = 0.82
            endif
        endif

        if (iFire > 0) then
            iWhen = iS * iStepSec
            iDur  = iDurSt * iStepSec
            schedule "MS20Bass", iWhen, iDur, iRoot + iSemi, iVel * iVelM, 0, iCut * iCutM
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; HarpArpSeq - Crisp stereo SynHarp arpeggiator over a 6-col chord table
;   p4 = chordTab, p5 = beatsPerChord, p6 = arpPatTab, p7 = stride16 (1 or 2),
;   p8 = vel, p9 = octShift (semitones, e.g. 0 or 12), p10 = brightOct
; ----------------------------------------------------------------------------
instr HarpArpSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iArpTab  = p6
    iStride  = (p7 >= 1 ? int(p7) : 1)
    iVel     = p8
    iShift   = p9
    iBrt     = (p10 > 0.5 ? p10 : 3.2)

    iNumCh   = int(ftlen(iTab) / 6)
    iArpLen  = ftlen(iArpTab)
    iStepsCh = int(iBpc * 4)

    iTot = int(p3 / (iStepSec * iStride) + 0.05)
    iK   = 0
    while (iK < iTot) do
        iGrid = iK * iStride
        iCh   = int(iGrid / iStepsCh) % iNumCh
        iIdx  table (iK % iArpLen), iArpTab
        iMidi table iCh * 6 + 1 + (iIdx % 5), iTab
        if (iMidi > 0) then
            iWhen = iGrid * iStepSec
            iDur  = iStride * iStepSec * 1.35
            iPan  = -0.45 + 0.90 * ((iK % 8) / 7.0)
            iAcc  = (iK % 4 == 0 ? 1.08 : (iK % 2 == 0 ? 0.92 : 0.80))
            schedule "SynHarp", iWhen, iDur, iMidi + iShift, iVel * iAcc, iPan, iBrt
        endif
        iK += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BrassStabSeq - Syncopated 80s SynBrass chord stabs driven by a hex pattern
;   p4 = chordTab, p5 = beatsPerChord, p6 = "hexPattern", p7 = vel,
;   p8 = durSteps, p9 = peakCut
; ----------------------------------------------------------------------------
instr BrassStabSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    SPat     strget p6
    iVel     = p7
    iDurSt   = (p8 > 0.2 ? p8 : 2.2)
    iCut     = (p9 > 400 ? p9 : 5800)

    iNumCh   = int(ftlen(iTab) / 6)
    iStepsCh = int(iBpc * 4)
    iTot     = int(p3 / iStepSec + 0.05)

    iS = 0
    while (iS < iTot) do
        iHit HexHit SPat, iS
        if (iHit > 0) then
            iCh   = int(iS / iStepsCh) % iNumCh
            iWhen = iS * iStepSec
            iDur  = iDurSt * iStepSec
            iV    = 0
            while (iV < 4) do
                iMidi table iCh * 6 + 1 + iV, iTab
                if (iMidi > 0) then
                    iPan = -0.52 + 1.04 * (iV / 3.0)
                    schedule "SynBrass", iWhen + iV * 0.006, iDur, iMidi, iVel, iPan, iCut
                endif
                iV += 1
            od
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; NoiseRiser - Clean filtered noise transition sweep (riser or downlifter)
;   p4 = startHz, p5 = endHz, p6 = vel
; ----------------------------------------------------------------------------
instr NoiseRiser
    iF0  = p4
    iF1  = p5
    iVel = p6

    kCut expseg iF0, p3, iF1
    if (iF1 > iF0) then
        kEnv linseg 0, p3 * 0.88, 1.0, p3 * 0.12, 0
    else
        kEnv expseg 1.0, p3, 0.001
    endif

    aN   noise 0.55, 0
    aSig butterbp aN, limit(kCut, 180, 12000), limit(kCut * 0.45, 90, 3200)
    aOut = aSig * kEnv * iVel * 0.42

    gaEnsL += aOut * 0.55
    gaEnsR += aOut * 0.55
    gaRevL += aOut * 0.60
    gaRevR += aOut * 0.60
endin

</CsInstruments>
<CsScore>
; ============================================================================
; Chord Tables: 6 cols/row -> [bassMidi, n0, n1, n2, n3, n4] (Key: A minor)
; ============================================================================
; f10 Prog A: Am9 -> Fmaj7 -> Cmaj7 -> G6
f 10 0 -24 -2  45 57 60 64 67 71   41 53 57 60 64 69   48 55 60 64 67 71   43 55 59 62 64 67
; f11 Prog B1 (Chorus): Fmaj7 -> G6 -> Em7 -> Am9
f 11 0 -24 -2  41 53 57 60 64 69   43 55 59 62 64 67   40 52 55 59 62 67   45 57 60 64 67 71
; f12 Prog B2 (Chorus Lift): Fmaj7 -> G6 -> E7sus4 -> Am9
f 12 0 -24 -2  41 53 57 60 64 69   43 55 59 62 64 67   40 52 57 59 62 64   45 57 60 64 67 71
; f13 Prog C (Breakdown): Dm9 -> Am9 -> Fmaj7 -> E7sus4
f 13 0 -24 -2  50 53 57 60 64 69   45 57 60 64 67 71   41 53 57 60 64 69   40 52 57 59 62 64
; f14 Prog PreDrop (4-bar build): Fmaj7 -> G6
f 14 0 -12 -2  41 53 57 60 64 69   43 55 59 62 64 67

; Arpeggio index cells (indices 0..4 into chord tones)
f 20 0 -16 -2  0 2 4 2 1 3 4 3 0 2 3 4 2 3 1 2
f 21 0 -16 -2  0 1 2 4 3 2 1 4 0 2 4 3 2 1 3 2

t 0 108

; ============================================================================
; SECTION 1: INTRO (Bars 1-8, Beats 0-32, 0:00-0:18)
; Lush VoxHumana horizon pad + shimmering SynHarp arp + bass/percussion entry
; ============================================================================
i "Macro"           0.00  32.00  0.42 0.86
i "ChordVoiceSeq"   0.00  32.00  "VoxHumana" 10 8 0.48 2100
i "HarpArpSeq"      0.00  32.00  10 8 20 1 0.48 12 3.1
i "MS20BassSeq"    16.00  16.00  10 8 0.62 1050 0
i "HexSeq"         16.00  16.00  "TR808_CHH"     "aaaa" 0.46 0.0 0 +0.22
i "EuclidSeq"      16.00  16.00  "TR808_Rimshot" 5 16 2 1 0.46 0.0 0 -0.25
i "NoiseRiser"     24.00   8.00  260 4400 0.42
; Intro bar 8 pickup fill
i "TR808_SD"       30.00   0.30  0 0.68 0
i "TR808_SD"       31.00   0.30  0 0.78 0
i "TR808_SD"       31.50   0.30  0 0.88 0

; ============================================================================
; SECTION 2: GROOVE A (Bars 9-24, Beats 32-96, 0:18-0:53)
; Full 808 Outrun groove + MS20 octave bass + SynBrass stabs & hook in bars 17-24
; ============================================================================
i "Macro"          32.00  64.00  0.88 1.02
i "NoiseRiser"     32.00   4.00  3800 280 0.32
i "ChordVoiceSeq"  32.00  64.00  "VoxHumana" 10 8 0.48 2350
i "MS20BassSeq"    32.00  64.00  10 8 0.80 1480 1
i "HarpArpSeq"     32.00  64.00  10 8 20 1 0.52 12 3.3

; TR-808 Drum Groove (bars 9-24, leaving beat 94-96 for fill)
i "HexSeq"         32.00  62.00  "TR808_BD"      "8888" 0.86 0.0 0 0.00
i "HexSeq"         32.00  62.00  "TR808_SD"      "0808" 0.82 0.0 0 0.00
i "HexSeq"         32.00  62.00  "TR808_CHH"     "eeee" 0.56 0.0 0 +0.20
i "HexSeq"         32.00  62.00  "TR808_OHH"     "0202" 0.46 0.0 0 +0.24
i "EuclidSeq"      48.00  46.00  "TR808_Maraca"  11 16 1 1 0.44 0.0 0 -0.28
i "EuclidSeq"      64.00  30.00  "TR808_Conga"   5 16 3 1 0.46 0.0 0.45 -0.35

; SynBrass syncopated stabs & counter-hook (bars 17-24, beats 64-96)
i "BrassStabSeq"   64.00  32.00  10 8 "8040" 0.36 2.2 5200

; SynBrass melodic motif entering at bar 17
i "SynBrass"       64.00   1.50  76 0.62 -0.15 5800
i "SynBrass"       66.00   1.00  79 0.65 -0.15 6000
i "SynBrass"       67.50   2.00  81 0.68 -0.15 6400
i "SynBrass"       70.00   1.50  79 0.60 -0.15 5600
i "SynBrass"       72.00   2.50  76 0.64 -0.15 6000
i "SynBrass"       75.50   1.50  72 0.58 -0.15 5400
i "SynBrass"       77.50   2.00  74 0.62 -0.15 5600

i "SynBrass"       80.00   1.50  76 0.64 -0.15 6000
i "SynBrass"       82.00   1.00  79 0.68 -0.15 6200
i "SynBrass"       83.50   2.00  84 0.72 -0.15 6800
i "SynBrass"       86.00   1.50  83 0.64 -0.15 6200
i "SynBrass"       88.00   2.50  79 0.64 -0.15 6000
i "SynBrass"       91.00   1.50  76 0.60 -0.15 5600
i "SynBrass"       92.50   2.50  74 0.62 -0.15 5400

; Bar 24 transition fill into Chorus
i "TR808_BD"       94.00   0.40  0 0.86 0
i "TR808_Conga"    94.50   0.30  0.89 0.64 -0.25
i "TR808_Conga"    95.00   0.30  0.45 0.68 +0.10
i "TR808_SD"       95.50   0.30  0 0.88 0
i "TR808_Clap"     95.50   0.35  0 0.72 0

; ============================================================================
; SECTION 3: CHORUS / ANTHEM B (Bars 25-40, Beats 96-160, 0:53-1:29)
; Harmonic lift (Fmaj7->G6->Em7->Am9 / E7sus4->Am9) + soaring SSaw Anthem Lead
; ============================================================================
i "Macro"          96.00  64.00  1.00 1.12
i "NoiseRiser"     96.00   4.50  4200 280 0.34

; First 8 bars (Prog B1: Fmaj7 -> G6 -> Em7 -> Am9)
i "ChordVoiceSeq"  96.00  32.00  "VoxHumana" 11 8 0.50 2600
i "ChordVoiceSeq"  96.00  32.00  "SynBrass"  11 8 0.32 5600
i "MS20BassSeq"    96.00  32.00  11 8 0.82 1650 1
i "HarpArpSeq"     96.00  32.00  11 8 21 1 0.56 12 3.5

; Second 8 bars (Prog B2: Fmaj7 -> G6 -> E7sus4 -> Am9)
i "ChordVoiceSeq" 128.00  32.00  "VoxHumana" 12 8 0.52 2800
i "BrassStabSeq"  128.00  32.00  12 8 "8208" 0.35 2.4 6200
i "MS20BassSeq"   128.00  32.00  12 8 0.84 1750 1
i "HarpArpSeq"    128.00  32.00  12 8 21 1 0.58 12 3.6

; Full Chorus 808 Kit + Clap + Cowbell
i "HexSeq"         96.00  62.00  "TR808_BD"      "8888" 0.90 0.0 0 0.00
i "HexSeq"         96.00  62.00  "TR808_SD"      "0808" 0.86 0.0 0 0.00
i "HexSeq"         96.00  62.00  "TR808_Clap"    "0808" 0.64 0.0 0 -0.10
i "HexSeq"         96.00  62.00  "TR808_CHH"     "eeee" 0.58 0.0 0 +0.20
i "HexSeq"         96.00  62.00  "TR808_OHH"     "0202" 0.48 0.0 0 +0.24
i "EuclidSeq"      96.00  62.00  "TR808_Maraca"  11 16 1 1 0.46 0.0 0 -0.28
i "EuclidSeq"     128.00  30.00  "TR808_Cowbell" 5 16 2 1 0.42 0.0 0 +0.34

; SSaw Anthem Lead - Phrase 1 (bars 25-32, beats 96-128)
; Over Fmaj7 (96-104)
i "SSaw"           96.00   2.00  81 0.62 +0.08 8200
i "SSaw"           98.50   1.00  79 0.58 +0.08 7800
i "SSaw"           99.50   2.00  76 0.60 +0.08 7800
i "SSaw"          102.00   1.80  79 0.62 +0.08 8200
; Over G6 (104-112)
i "SSaw"          104.00   2.50  83 0.66 +0.08 8800
i "SSaw"          107.00   1.00  79 0.58 +0.08 8000
i "SSaw"          108.00   2.50  74 0.60 +0.08 7800
i "SSaw"          111.00   0.90  76 0.58 +0.08 8000
; Over Em7 (112-120)
i "SSaw"          112.00   2.00  79 0.62 +0.08 8400
i "SSaw"          114.50   1.50  81 0.66 +0.08 8600
i "SSaw"          116.00   2.50  76 0.60 +0.08 8000
i "SSaw"          119.00   0.90  74 0.58 +0.08 7600
; Over Am9 (120-128)
i "SSaw"          120.00   2.50  72 0.60 +0.08 7800
i "SSaw"          123.00   1.00  74 0.58 +0.08 8000
i "SSaw"          124.00   3.20  76 0.62 +0.08 8400

; SSaw Anthem Lead - Phrase 2 with heroic high lift (bars 33-40, beats 128-160)
; Over Fmaj7 (128-136)
i "SSaw"          128.00   2.00  81 0.66 +0.08 8800
i "SSaw"          130.50   1.50  84 0.68 +0.08 9400
i "SSaw"          132.00   2.50  81 0.64 +0.08 8800
i "SSaw"          135.00   0.90  79 0.60 +0.08 8400
; Over G6 (136-144)
i "SSaw"          136.00   2.00  83 0.68 +0.08 9400
i "SSaw"          138.50   1.50  86 0.72 +0.08 9800
i "SSaw"          140.00   3.00  83 0.66 +0.08 9000
; Over E7sus4 (144-152)
i "SSaw"          144.00   2.00  81 0.66 +0.08 9000
i "SSaw"          146.50   1.50  79 0.62 +0.08 8600
i "SSaw"          148.00   3.00  76 0.62 +0.08 8400
; Over Am9 (152-160)
i "SSaw"          152.00   2.00  79 0.64 +0.08 8600
i "SSaw"          154.50   1.50  76 0.60 +0.08 8200
i "SSaw"          156.00   3.50  81 0.66 +0.08 8800

; Bar 40 transition out into Breakdown
i "TR808_BD"      158.00   0.45  0 0.84 0
i "TR808_SD"      159.00   0.30  0 0.78 0

; ============================================================================
; SECTION 4: BREAKDOWN / STARLIGHT HIGHWAY (Bars 41-52, Beats 160-208, 1:29-1:56)
; Drums drop out; VoxHumana + half-time SynHarp + SynBrass call-and-response,
; then 4-bar accelerating build into Climax C
; ============================================================================
i "Macro"         160.00  32.00  0.54 0.78
i "Macro"         192.00  16.00  0.78 1.08
i "NoiseRiser"    160.00   5.00  3600 240 0.30

; Bars 41-48 (Prog C: Dm9 -> Am9 -> Fmaj7 -> E7sus4)
i "ChordVoiceSeq" 160.00  32.00  "VoxHumana" 13 8 0.52 2200
i "HarpArpSeq"    160.00  32.00  13 8 20 2 0.50 12 2.8
i "EuclidSeq"     160.00  32.00  "TR808_Claves" 5 16 1 1 0.46 0.0 0 +0.30

; Expressive SynBrass solo lines in Breakdown (beats 162-190)
i "SynBrass"      162.00   2.50  74 0.60 -0.18 4400
i "SynBrass"      165.00   1.50  76 0.62 -0.18 4600
i "SynBrass"      166.50   2.50  72 0.58 -0.18 4200
i "SynBrass"      170.00   2.50  76 0.62 -0.18 4800
i "SynBrass"      173.00   1.50  79 0.66 -0.18 5000
i "SynBrass"      174.50   2.50  76 0.60 -0.18 4600
i "SynBrass"      178.00   2.50  81 0.66 -0.18 5200
i "SynBrass"      181.00   1.50  79 0.62 -0.18 5000
i "SynBrass"      182.50   2.50  76 0.60 -0.18 4800
i "SynBrass"      186.00   2.00  74 0.62 -0.18 5000
i "SynBrass"      188.50   3.00  76 0.66 -0.18 5400

; Bars 49-52 (Beats 192-208): 4-bar tension build on Fmaj7 -> G6
i "ChordVoiceSeq" 192.00  16.00  "VoxHumana" 14 8 0.54 2700
i "HarpArpSeq"    192.00  16.00  14 8 21 1 0.56 12 3.5
i "MS20BassSeq"   192.00  16.00  14 8 0.78 1550 0
i "NoiseRiser"    196.00  12.00  240 6200 0.48

; Accelerating kick + snare roll into Climax
i "HexSeq"        192.00   8.00  "TR808_BD"   "8080" 0.80 0.0 0 0
i "HexSeq"        200.00   6.00  "TR808_BD"   "8888" 0.88 0.0 0 0
i "HexSeq"        200.00   4.00  "TR808_SD"   "8888" 0.66 0.0 0 0
i "HexSeq"        204.00   2.00  "TR808_SD"   "aaaa" 0.76 0.0 0 0
i "HexSeq"        206.00   1.50  "TR808_SD"   "ffff" 0.86 0.0 0 0
i "TR808_Clap"    207.50   0.35  0 0.80 0

; ============================================================================
; SECTION 5: CLIMAX C (Bars 53-68, Beats 208-272, 1:56-2:31)
; Full skyline illumination: rolling 16th MS20Bass + harmonized SSaw Anthem
; + SynBrass stabs + full TR-808 kit + Cowbell & Congas
; ============================================================================
i "Macro"         208.00  64.00  1.06 1.15
i "NoiseRiser"    208.00   5.00  5400 260 0.36

; Prog B1 (208-240) then Prog B2 (240-272)
i "ChordVoiceSeq" 208.00  32.00  "VoxHumana" 11 8 0.50 2850
i "BrassStabSeq"  208.00  32.00  11 8 "8208" 0.35 2.2 6400
i "MS20BassSeq"   208.00  32.00  11 8 0.80 1820 2
i "HarpArpSeq"    208.00  32.00  11 8 21 1 0.56 12 3.7

i "ChordVoiceSeq" 240.00  32.00  "VoxHumana" 12 8 0.52 3000
i "BrassStabSeq"  240.00  32.00  12 8 "8240" 0.36 2.4 6600
i "MS20BassSeq"   240.00  32.00  12 8 0.82 1900 2
i "HarpArpSeq"    240.00  32.00  12 8 21 1 0.58 12 3.8

; Full Climax TR-808 Percussion
i "HexSeq"        208.00  62.00  "TR808_BD"      "888a" 0.90 0.0 0 0.00
i "HexSeq"        208.00  62.00  "TR808_SD"      "0808" 0.86 0.0 0 0.00
i "HexSeq"        208.00  62.00  "TR808_Clap"    "0808" 0.66 0.0 0 -0.10
i "HexSeq"        208.00  62.00  "TR808_CHH"     "eeee" 0.58 0.0 0 +0.20
i "HexSeq"        208.00  62.00  "TR808_OHH"     "0202" 0.48 0.0 0 +0.24
i "EuclidSeq"     208.00  62.00  "TR808_Maraca"  11 16 1 1 0.46 0.0 0 -0.28
i "EuclidSeq"     208.00  62.00  "TR808_Cowbell" 5 16 2 1 0.42 0.0 0 +0.34
i "EuclidSeq"     240.00  30.00  "TR808_Conga"   5 16 3 1 0.46 0.0 0.45 -0.36

; SSaw Climax Lead - Part 1 (bars 53-60, beats 208-240)
i "SSaw"          208.00   2.00  81 0.64 +0.10 9200
i "SSaw"          210.50   1.00  79 0.58 +0.10 8600
i "SSaw"          211.50   2.00  76 0.60 +0.10 8600
i "SSaw"          214.00   1.80  79 0.62 +0.10 9000
i "SSaw"          216.00   2.50  83 0.66 +0.10 9600
i "SSaw"          219.00   1.00  79 0.58 +0.10 8800
i "SSaw"          220.00   2.50  74 0.60 +0.10 8400
i "SSaw"          223.00   0.90  76 0.58 +0.10 8600
i "SSaw"          224.00   2.00  79 0.64 +0.10 9000
i "SSaw"          226.50   1.50  81 0.66 +0.10 9400
i "SSaw"          228.00   2.50  84 0.68 +0.10 9800
i "SSaw"          231.00   0.90  83 0.62 +0.10 9200
i "SSaw"          232.00   2.50  79 0.64 +0.10 9000
i "SSaw"          235.00   1.00  76 0.58 +0.10 8600
i "SSaw"          236.00   3.20  81 0.66 +0.10 9400

; SSaw Climax Lead - Part 2 (bars 61-68, beats 240-272) with wide harmony voice
; Main voice (+0.14)
i "SSaw"          240.00   2.00  81 0.64 +0.14 9400
i "SSaw"          242.50   1.50  84 0.66 +0.14 9800
i "SSaw"          244.00   2.50  88 0.70 +0.14 10400
i "SSaw"          247.00   0.90  86 0.64 +0.14 9800
i "SSaw"          248.00   2.00  83 0.66 +0.14 9600
i "SSaw"          250.50   1.50  86 0.70 +0.14 10200
i "SSaw"          252.00   3.00  83 0.66 +0.14 9600
i "SSaw"          256.00   2.00  81 0.66 +0.14 9600
i "SSaw"          258.50   1.50  79 0.64 +0.14 9200
i "SSaw"          260.00   3.00  83 0.66 +0.14 9600
i "SSaw"          264.00   2.00  84 0.70 +0.14 10000
i "SSaw"          266.50   1.50  83 0.64 +0.14 9400
i "SSaw"          268.00   3.50  81 0.66 +0.14 9400

; Lower 3rd/6th harmony voice (-0.24)
i "SSaw"          240.00   2.00  76 0.40 -0.24 7600
i "SSaw"          242.50   1.50  81 0.40 -0.24 7800
i "SSaw"          244.00   2.50  84 0.44 -0.24 8200
i "SSaw"          248.00   2.00  79 0.40 -0.24 7800
i "SSaw"          250.50   1.50  83 0.44 -0.24 8000
i "SSaw"          252.00   3.00  79 0.40 -0.24 7800
i "SSaw"          256.00   2.00  76 0.40 -0.24 7600
i "SSaw"          260.00   3.00  76 0.40 -0.24 7600
i "SSaw"          264.00   2.00  79 0.44 -0.24 8000
i "SSaw"          268.00   3.50  76 0.44 -0.24 7800

; Bar 68 fill softening into Outro
i "TR808_BD"      270.00   0.40  0 0.84 0
i "TR808_SD"      271.00   0.30  0 0.74 0
i "TR808_Conga"   271.50   0.30  0.45 0.58 -0.20

; ============================================================================
; SECTION 6: OUTRO & CLEAN TONIC RESOLUTION (Bars 69-80 + tail, Beats 272-334)
; ============================================================================
; Bars 69-76 (Beats 272-304): Stripped-down midnight cruise fading gently
i "Macro"         272.00  32.00  0.90 0.52
i "ChordVoiceSeq" 272.00  32.00  "VoxHumana" 10 8 0.48 2150
i "MS20BassSeq"   272.00  32.00  10 8 0.66 1250 0
i "HarpArpSeq"    272.00  32.00  10 8 20 1 0.48 12 3.0
i "HexSeq"        272.00  32.00  "TR808_BD"  "8888" 0.72 0.0 0 0.00
i "HexSeq"        272.00  32.00  "TR808_CHH" "aaaa" 0.44 0.0 0 +0.20

; Bars 77-78 (Beats 304-312): Fmaj7 -> G6 cadence without drums
i "Macro"         304.00  20.00  0.52 0.36
i "ChordVoiceSeq" 304.00   8.00  "VoxHumana" 14 4 0.44 1850
i "HarpArpSeq"    304.00   8.00  14 4 20 2 0.40 12 2.6

; Bars 79-80 (Beats 312-322): Clean Am9 tonic resolution + gentle final harp bloom
i "VoxHumana"     312.00   9.50  57 0.46 -0.60 1700
i "VoxHumana"     312.02   9.50  60 0.44 -0.28 1700
i "VoxHumana"     312.04   9.50  64 0.44 +0.05 1700
i "VoxHumana"     312.06   9.50  67 0.40 +0.35 1700
i "VoxHumana"     312.08   9.50  71 0.40 +0.62 1700
i "MS20Bass"      312.00   4.50  45 0.60  0.00  900

; Final ascending Am9 SynHarp bloom (beats 312-319)
i "SynHarp"       312.00   1.60  69 0.40 -0.40 2.5
i "SynHarp"       313.00   1.60  72 0.38 -0.20 2.5
i "SynHarp"       314.00   1.60  76 0.38  0.00 2.5
i "SynHarp"       315.00   1.60  79 0.36 +0.20 2.4
i "SynHarp"       316.00   1.80  83 0.34 +0.35 2.4
i "SynHarp"       317.50   2.40  81 0.34 +0.10 2.2

; Clean reverb & delay tail fading completely to silence (beats 322-334 = ~6.7s tail)
e 334.0
</CsScore>
</CsoundSynthesizer>
