; @meta title: Daytime Moon
; @meta genre: 90s Anime Twilight / Dream Synth
; @meta style: synthwave
; @meta bpm: 98
; @meta key: Em
; @meta source: Daytime_Moon.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/rigs/rig_synthwave.inc"

; Track-specific global tuning at 98 BPM (dreamy twilight folk-electronica)
giBPM      = 98
gkDelaySec = 0.4592     ; dotted-8th stereo ping-pong at 98 BPM
gkDelayFb  = 0.44
gkRevDecay = 0.90
gkRevDamp  = 5200
gkSideEns  = 0.16
gkSideBass = 0.14
gkStyleLp  = 14800

; ----------------------------------------------------------------------------
; LunarFlute - Dreamy breathy twilight flute/vocal-synth lead
;   p4 = midi, p5 = vel, p6 = pan, p7 = cutHz (optional, default 3200)
; ----------------------------------------------------------------------------
instr LunarFlute
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 400 ? p7 : 3200)

    kEnv  transegr 0, 0.11, 1.5, 1.0, max(0.08, p3 - 0.11), -1.2, 0.78, 0.55, -2.5, 0
    kVibD linseg 0, 0.22, 0.0045, max(0.05, p3 - 0.22), 0.0075
    kVib  oscili kVibD, 5.1, giSine
    kF    = iFreq * (1.0 + kVib)

    ; Warm fundamental + soft woody triangle + gentle octave shimmer
    aSin  oscili 0.52, kF, giSine
    aTri  oscili 0.34, kF * 1.001, giTri
    aOct  oscili 0.10, kF * 2.0, giSine

    ; Delicate chiff/breath transient
    kBrE  expseg 0.28, 0.09, 0.035, max(0.05, p3 - 0.09), 0.02
    aN    noise 1.0, 0
    aBr   butterbp aN, limit(iFreq * 2.2, 600, 5200), 900
    aBr   = aBr * kBrE

    aMix  = (aSin + aTri + aOct + aBr) * kEnv * iVel * 0.54
    aOut  butterlp aMix, limit(iCut * gkMacro, 900, 9000)
    aOut  butterhp aOut, 220

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.42
    gaDryR += aR * 0.42
    gaEnsL += aL * 0.36
    gaEnsR += aR * 0.36
    gaDelL += aL * 0.36
    gaDelR += aR * 0.36
    gaRevL += aL * 0.58
    gaRevR += aR * 0.58
endin

; ----------------------------------------------------------------------------
; CelestaBell - Crystalline moonlit bell / celesta sparkle
;   p4 = midi, p5 = vel, p6 = pan
; ----------------------------------------------------------------------------
instr CelestaBell
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6

    kEnv1 expsegr 0.001, 0.008, 1.0, max(0.25, p3), 0.015, 0.65, 0.0005
    kEnv2 expsegr 0.001, 0.004, 1.0, max(0.12, p3 * 0.45), 0.005, 0.25, 0.0005

    aCar  oscili 0.65 * kEnv1, iFreq, giSine
    aH2   oscili 0.22 * kEnv2, iFreq * 2.001, giSine
    aH3   oscili 0.10 * kEnv2, iFreq * 3.998, giSine
    aOut  = (aCar + aH2 + aH3) * iVel * 0.36
    aOut  butterhp aOut, 300

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.45
    gaDryR += aR * 0.45
    gaDelL += aL * 0.46
    gaDelR += aR * 0.46
    gaRevL += aL * 0.62
    gaRevR += aR * 0.62
endin

; ----------------------------------------------------------------------------
; TwilightHarpSeq - Acoustic-like glistening SynHarp arpeggiator
;   p4 = chordTab, p5 = beatsPerChord, p6 = arpPatTab, p7 = stride16 (1 or 2),
;   p8 = vel, p9 = octShift (semitones, e.g. 0 or 12), p10 = brightOct
; ----------------------------------------------------------------------------
instr TwilightHarpSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iArpTab  = p6
    iStride  = (p7 >= 1 ? int(p7) : 1)
    iVel     = p8
    iShift   = p9
    iBrt     = (p10 > 0.5 ? p10 : 2.3)

    iNumCh   = int(ftlen(iTab) / 6)
    iArpLen  = ftlen(iArpTab)
    iStepsCh = int(iBpc * 4)

    iTot = int(p3 / (iStepSec * iStride) + 0.05)
    iK   = 0
    while (iK < iTot) do
        iGrid = iK * iStride
        iCh   = int(iGrid / iStepsCh) % iNumCh
        iIdx  table (iK % iArpLen), iArpTab
        if (iIdx >= 0) then
            iMidi table iCh * 6 + 1 + (iIdx % 5), iTab
            if (iMidi > 0) then
                iMicro = (iK % 2 == 1 ? 0.007 : 0.0)
                iWhen  = iGrid * iStepSec + iMicro
                iDur   = iStride * iStepSec * 2.4
                iPan   = -0.42 + 0.84 * ((iK % 8) / 7.0)
                iAcc   = (iK % 8 == 0 ? 1.06 : (iK % 4 == 0 ? 0.94 : 0.78))
                schedule "SynHarp", iWhen, iDur, iMidi + iShift, iVel * iAcc, iPan, iBrt
            endif
        endif
        iK += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; WarmSubSeq - Gentle, low-filtered MS20Bass twilight foundation
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = peakCut,
;   p8 = mode (0=sustained breathing, 1=gentle folk pulse)
; ----------------------------------------------------------------------------
instr WarmSubSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iVel     = p6
    iCut     = (p7 > 200 ? p7 : 540)
    iMode    = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)
    iStepsCh = int(iBpc * 4)

    iTot = int(p3 / iStepSec + 0.05)
    iS   = 0
    while (iS < iTot) do
        iCh    = int(iS / iStepsCh) % iNumCh
        iRoot  table iCh * 6, iTab
        iInBar = iS % 16

        iFire  = 0
        iSemi  = 0
        iDurSt = 7.5
        iVelM  = 0.92

        if (iMode == 0) then
            ; Long warm floating half-notes
            if (iInBar == 0) then
                iFire  = 1
                iDurSt = 7.6
                iVelM  = 1.0
            elseif (iInBar == 8) then
                iFire  = 1
                iDurSt = 7.4
                iVelM  = 0.82
            endif
        else
            ; Gentle folk-ballad dotted-quarter + 8th pickup
            if (iInBar == 0) then
                iFire  = 1
                iDurSt = 5.6
                iVelM  = 1.0
            elseif (iInBar == 6) then
                iFire  = 1
                iDurSt = 2.0
                iVelM  = 0.72
            elseif (iInBar == 8) then
                iFire  = 1
                iDurSt = 5.6
                iVelM  = 0.88
            elseif (iInBar == 14) then
                iFire  = 1
                iSemi  = 7
                iDurSt = 1.8
                iVelM  = 0.66
            endif
        endif

        if (iFire > 0) then
            iWhen = iS * iStepSec
            iDur  = min(iDurSt * iStepSec, p3 - iWhen)
            if (iDur > 0.08) then
                schedule "MS20Bass", iWhen, iDur, iRoot + iSemi, iVel * iVelM, 0, iCut
            endif
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; BrassSwellSeq - Restrained warm SynBrass sunset swells on chord changes
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = peakCut
; ----------------------------------------------------------------------------
instr BrassSwellSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpcSec  = (p5 > 0 ? p5 : 8) * iBeatSec
    iVel     = p6
    iCut     = (p7 > 400 ? p7 : 2200)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.05) do
        iDur  = min(iBpcSec * 0.86, p3 - iT)
        iCh   = iIdx % iNumCh
        iBase = iCh * 6
        iV    = 0
        while (iV < 4) do
            iMidi table iBase + 1 + iV, iTab
            if (iMidi > 0) then
                iPan = -0.50 + 1.00 * (iV / 3.0)
                schedule "SynBrass", iT + 0.06 + iV * 0.016, max(0.3, iDur), iMidi, iVel, iPan, iCut
            endif
            iV += 1
        od
        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; TwilightWind - Soft airy twilight breeze transition swell
;   p4 = startHz, p5 = endHz, p6 = vel
; ----------------------------------------------------------------------------
instr TwilightWind
    iF0  = p4
    iF1  = p5
    iVel = p6

    kCut expseg iF0, p3, iF1
    kEnv linseg 0, p3 * 0.55, 1.0, p3 * 0.45, 0
    aN   noise 0.45, 0
    aSig butterbp aN, limit(kCut, 240, 4200), limit(kCut * 0.55, 140, 1800)
    aOut = aSig * kEnv * iVel * 0.28

    gaEnsL += aOut * 0.50
    gaEnsR += aOut * 0.50
    gaRevL += aOut * 0.72
    gaRevR += aOut * 0.72
endin

</CsInstruments>
<CsScore>
; ============================================================================
; Chord Tables: 6 cols/row -> [bassMidi, n0, n1, n2, n3, n4] (Key: Em / G)
; ============================================================================
; f10 Prog A (Intro / Verse / Outro): Em9 -> Cmaj7 -> Gmaj7 -> Dadd9/F#
f 10 0 -24 -2  40 52 55 59 62 66   48 55 59 60 64 67   43 55 59 62 66 67   42 54 57 62 64 69
; f11 Prog B1 (Chorus): Cmaj7 -> Dadd9 -> Bm7 -> Em9
f 11 0 -24 -2  48 55 59 60 64 67   50 54 57 62 64 69   47 54 59 62 66 69   40 52 55 59 62 66
; f12 Prog B2 (Chorus Lift): Cmaj7 -> D6 -> B7sus4 -> Em9
f 12 0 -24 -2  48 55 59 60 64 67   50 54 57 59 62 66   47 54 57 59 64 66   40 52 55 59 62 66
; f13 Prog C (Breakdown): Am9 -> Em9 -> Cmaj7 -> Dadd9/F#
f 13 0 -24 -2  45 52 55 57 60 64   40 52 55 59 62 66   48 55 59 60 64 67   42 54 57 62 64 69
; f14 Prog Cadence (2-chord bridge/outro): Cmaj7 -> Dadd9/F#
f 14 0 -12 -2  48 55 59 60 64 67   42 54 57 62 64 69

; Arpeggio index cells (indices 0..4 into chord tones, -1 = gentle breath rest)
f 20 0 -16 -2  0 2 4 3 1 3 4 -1 0 2 3 4 2 4 3 -1
f 21 0 -16 -2  0 1 2 4 3 2 4 3 0 2 3 4 2 3 1 2
f 22 0 -8  -2  0 2 4 3 1 3 4 2

t 0 98

; ============================================================================
; SECTION 1: TWILIGHT INTRO (Bars 1-8, Beats 0-32, 0:00-0:20)
; Glistening SynHarp folk-arpeggios + Solina-chorused VoxHumana haze + bells
; ============================================================================
i "Macro"           0.00  32.00  0.44 0.76
i "ChordVoiceSeq"   0.00  32.00  "VoxHumana" 10 8 0.42 1750
i "TwilightHarpSeq" 0.00  32.00  10 8 20 2 0.44 12 2.2
i "EuclidSeq"      16.00  16.00  "TR808_Maraca" 7 16 1 1 0.30 0.04 0 -0.26

; Moonlit CelestaBell droplets (bars 5-8, beats 16-32)
i "CelestaBell"    16.00   2.20  79 0.30 +0.28
i "CelestaBell"    19.00   2.00  78 0.26 -0.22
i "CelestaBell"    22.00   2.40  76 0.28 +0.18
i "CelestaBell"    24.00   2.20  83 0.30 -0.25
i "CelestaBell"    27.00   2.00  81 0.28 +0.24
i "CelestaBell"    30.00   2.50  78 0.26 -0.15
i "TwilightWind"   26.00   6.00  380 1800 0.26

; ============================================================================
; SECTION 2: GENTLE VERSE A (Bars 9-24, Beats 32-96, 0:20-0:59)
; Prog A (Em9 -> Cmaj7 -> Gmaj7 -> Dadd9/F#) x2
; Delicate 808 pulse + warm low-filtered MS20Bass + wistful LunarFlute melody
; ============================================================================
i "Macro"          32.00  64.00  0.76 0.90
i "ChordVoiceSeq"  32.00  64.00  "VoxHumana" 10 8 0.44 1950
i "TwilightHarpSeq" 32.00 64.00  10 8 20 1 0.42 12 2.35
i "WarmSubSeq"     32.00  64.00  10 8 0.52 520 0

; Delicate, floating 808 pulse (never harsh)
i "HexSeq"         32.00  62.00  "TR808_BD"      "8002" 0.56 0.03 -0.08 0.00
i "HexSeq"         32.00  62.00  "TR808_Rimshot" "0404" 0.40 0.04  0.00 -0.18
i "HexSeq"         32.00  62.00  "TR808_CHH"     "a0a0" 0.30 0.04 -0.10 +0.22
i "EuclidSeq"      32.00  62.00  "TR808_Maraca"  9 16 1 1 0.32 0.04 0 -0.26

; LunarFlute Verse A - Phrase 1 (bars 9-16, beats 32-64)
; Over Em9 (32-40)
i "LunarFlute"     33.00   2.40  71 0.56 +0.06 3100
i "LunarFlute"     35.50   1.20  74 0.52 +0.06 3000
i "LunarFlute"     37.00   2.60  76 0.58 +0.06 3300
; Over Cmaj7 (40-48)
i "LunarFlute"     40.50   2.20  79 0.60 +0.06 3400
i "LunarFlute"     43.00   1.40  78 0.54 +0.06 3200
i "LunarFlute"     44.50   3.00  76 0.56 +0.06 3100
; Over Gmaj7 (48-56)
i "LunarFlute"     49.00   2.20  74 0.54 +0.06 3100
i "LunarFlute"     51.50   1.40  71 0.50 +0.06 2900
i "LunarFlute"     53.00   2.60  67 0.50 +0.06 2800
; Over Dadd9/F# (56-64)
i "LunarFlute"     56.50   2.40  69 0.52 +0.06 3000
i "LunarFlute"     59.50   1.40  71 0.54 +0.06 3100
i "LunarFlute"     61.00   2.60  74 0.56 +0.06 3200

; LunarFlute Verse A - Phrase 2 with higher longing arc (bars 17-24, beats 64-96)
; Over Em9 (64-72)
i "LunarFlute"     65.00   2.20  76 0.58 +0.06 3300
i "LunarFlute"     67.50   1.40  78 0.58 +0.06 3400
i "LunarFlute"     69.00   2.60  79 0.62 +0.06 3600
; Over Cmaj7 (72-80)
i "LunarFlute"     72.50   2.40  83 0.64 +0.06 3800
i "LunarFlute"     75.00   1.40  79 0.58 +0.06 3400
i "LunarFlute"     76.50   3.00  76 0.56 +0.06 3200
; Over Gmaj7 (80-88)
i "LunarFlute"     81.00   2.20  78 0.58 +0.06 3400
i "LunarFlute"     83.50   1.40  74 0.54 +0.06 3100
i "LunarFlute"     85.00   2.60  71 0.54 +0.06 3000
; Over Dadd9/F# (88-96)
i "LunarFlute"     88.50   2.20  74 0.56 +0.06 3200
i "LunarFlute"     91.00   1.60  76 0.58 +0.06 3400
i "LunarFlute"     93.00   2.60  78 0.60 +0.06 3500

; Subtle CelestaBell counter-notes in second half of Verse A
i "CelestaBell"    72.00   2.00  88 0.24 -0.30
i "CelestaBell"    80.00   2.00  86 0.24 +0.30
i "CelestaBell"    88.00   2.20  81 0.24 -0.25
i "TwilightWind"   90.00   6.00  420 2200 0.28

; Soft rimshot pickup into Chorus
i "TR808_Rimshot"  94.50   0.10  0.0 0.30 -0.15
i "TR808_Rimshot"  95.50   0.10  0.0 0.34 -0.15

; ============================================================================
; SECTION 3: BITTERSWEET CHORUS B (Bars 25-40, Beats 96-160, 0:59-1:38)
; Prog B1 (Cmaj7 -> Dadd9 -> Bm7 -> Em9) then Prog B2 (Cmaj7 -> D6 -> B7sus4 -> Em9)
; Warm SynBrass sunset swells + soaring LunarFlute & soft low-passed SSaw duet
; ============================================================================
i "Macro"          96.00  64.00  0.90 1.02

; Bars 25-32 (Prog B1)
i "ChordVoiceSeq"  96.00  32.00  "VoxHumana" 11 8 0.48 2200
i "BrassSwellSeq"  96.00  32.00  11 8 0.24 2100
i "TwilightHarpSeq" 96.00 32.00  11 8 21 1 0.44 12 2.55
i "WarmSubSeq"     96.00  32.00  11 8 0.56 580 1

; Bars 33-40 (Prog B2)
i "ChordVoiceSeq" 128.00  32.00  "VoxHumana" 12 8 0.50 2350
i "BrassSwellSeq" 128.00  32.00  12 8 0.26 2300
i "TwilightHarpSeq" 128.00 32.00 12 8 21 1 0.46 12 2.65
i "WarmSubSeq"    128.00  32.00  12 8 0.58 610 1

; Tender, floating Chorus 808 pulse
i "HexSeq"         96.00  62.00  "TR808_BD"      "8020" 0.60 0.03 -0.08 0.00
i "HexSeq"         96.00  62.00  "TR808_Rimshot" "0404" 0.44 0.04  0.00 -0.18
i "HexSeq"         96.00  62.00  "TR808_CHH"     "aaaa" 0.34 0.04 -0.10 +0.24
i "EuclidSeq"      96.00  62.00  "TR808_Maraca"  11 16 1 1 0.34 0.04 0 -0.28

; Soaring Chorus Melody - Phrase 1 (bars 25-32, beats 96-128)
; LunarFlute (+0.08) doubled by soft low-pass filtered SSaw (-0.12)
; Over Cmaj7 (96-104)
i "LunarFlute"     96.00   2.60  79 0.62 +0.08 3600
i "SSaw"           96.00   2.50  79 0.30 -0.12 2000
i "LunarFlute"     99.00   1.40  83 0.64 +0.08 3800
i "SSaw"           99.00   1.30  83 0.32 -0.12 2100
i "LunarFlute"    100.50   2.80  81 0.60 +0.08 3600
i "SSaw"          100.50   2.70  81 0.29 -0.12 1950
; Over Dadd9 (104-112)
i "LunarFlute"    104.00   2.60  78 0.60 +0.08 3500
i "SSaw"          104.00   2.50  78 0.29 -0.12 1950
i "LunarFlute"    107.00   1.40  81 0.62 +0.08 3700
i "SSaw"          107.00   1.30  81 0.30 -0.12 2050
i "LunarFlute"    108.50   2.80  76 0.58 +0.08 3400
i "SSaw"          108.50   2.70  76 0.28 -0.12 1900
; Over Bm7 (112-120)
i "LunarFlute"    112.00   2.40  74 0.58 +0.08 3400
i "SSaw"          112.00   2.30  74 0.28 -0.12 1900
i "LunarFlute"    115.00   1.40  78 0.60 +0.08 3600
i "SSaw"          115.00   1.30  78 0.29 -0.12 2000
i "LunarFlute"    116.50   2.80  79 0.62 +0.08 3700
i "SSaw"          116.50   2.70  79 0.30 -0.12 2050
; Over Em9 (120-128)
i "LunarFlute"    120.00   2.60  76 0.60 +0.08 3500
i "SSaw"          120.00   2.50  76 0.28 -0.12 1950
i "LunarFlute"    123.00   1.40  74 0.56 +0.08 3300
i "LunarFlute"    124.50   3.00  76 0.58 +0.08 3400
i "SSaw"          124.50   2.80  76 0.28 -0.12 1900

; Soaring Chorus Melody - Phrase 2 with luminous apex (bars 33-40, beats 128-160)
; Over Cmaj7 (128-136)
i "LunarFlute"    128.00   2.60  79 0.64 +0.08 3800
i "SSaw"          128.00   2.50  79 0.32 -0.12 2150
i "LunarFlute"    131.00   1.40  83 0.66 +0.08 4000
i "SSaw"          131.00   1.30  83 0.33 -0.12 2250
i "LunarFlute"    132.50   2.80  84 0.68 +0.08 4100
i "SSaw"          132.50   2.70  84 0.34 -0.12 2300
; Over D6 (136-144)
i "LunarFlute"    136.00   2.60  83 0.66 +0.08 3900
i "SSaw"          136.00   2.50  83 0.32 -0.12 2200
i "LunarFlute"    139.00   1.40  81 0.62 +0.08 3700
i "SSaw"          139.00   1.30  81 0.30 -0.12 2100
i "LunarFlute"    140.50   2.80  78 0.60 +0.08 3500
i "SSaw"          140.50   2.70  78 0.29 -0.12 2000
; Over B7sus4 (144-152)
i "LunarFlute"    144.00   2.60  79 0.62 +0.08 3700
i "SSaw"          144.00   2.50  79 0.31 -0.12 2100
i "LunarFlute"    147.00   1.40  78 0.60 +0.08 3600
i "LunarFlute"    148.50   2.80  76 0.60 +0.08 3500
i "SSaw"          148.50   2.70  76 0.30 -0.12 2000
; Over Em9 (152-160)
i "LunarFlute"    152.00   2.40  74 0.58 +0.08 3400
i "LunarFlute"    154.50   1.40  76 0.58 +0.08 3400
i "LunarFlute"    156.00   3.40  71 0.56 +0.08 3200
i "SSaw"          156.00   3.20  71 0.26 -0.12 1850

; ============================================================================
; SECTION 4: ETHEREAL BREAKDOWN (Bars 41-50, Beats 160-200, 1:38-2:02)
; Drums & bass vanish; floating Solina VoxHumana + half-time SynHarp
; + moonlit CelestaBell & reflective LunarFlute dialogue
; ============================================================================
i "Macro"         160.00  32.00  0.54 0.72
i "Macro"         192.00   8.00  0.72 0.96
i "TwilightWind"  160.00   6.00  2000 360 0.24

; Bars 41-48 (Prog C: Am9 -> Em9 -> Cmaj7 -> Dadd9/F#)
i "ChordVoiceSeq" 160.00  32.00  "VoxHumana" 13 8 0.38 1850
i "TwilightHarpSeq" 160.00 32.00 13 8 22 2 0.36 12 2.15

; Reflective LunarFlute + CelestaBell moonlit call-and-response
i "LunarFlute"    162.00   2.80  76 0.54 -0.14 2900
i "LunarFlute"    165.50   2.20  79 0.56 -0.14 3100
i "CelestaBell"   168.00   2.50  83 0.28 +0.26
i "CelestaBell"   170.00   2.50  81 0.26 +0.32
i "LunarFlute"    172.00   3.00  78 0.54 -0.14 3000
i "CelestaBell"   176.00   2.40  84 0.28 +0.24
i "LunarFlute"    178.00   2.60  79 0.56 -0.14 3100
i "LunarFlute"    181.00   2.40  76 0.54 -0.14 2950
i "CelestaBell"   184.00   2.40  81 0.28 +0.28
i "LunarFlute"    186.00   2.40  74 0.54 -0.14 3000
i "LunarFlute"    188.50   3.00  78 0.58 -0.14 3300

; Bars 49-50 (Beats 192-200): 2-bar luminous lift on Cmaj7 -> Dadd9/F#
i "ChordVoiceSeq" 192.00   8.00  "VoxHumana" 14 4 0.40 2150
i "TwilightHarpSeq" 192.00 8.00  14 4 21 1 0.38 12 2.55
i "WarmSubSeq"    192.00   8.00  14 4 0.42 540 0
i "TwilightWind"  193.00   7.00  360 2600 0.30
i "EuclidSeq"     192.00   8.00  "TR808_Maraca" 9 16 1 1 0.26 0.04 0 -0.26

; ============================================================================
; SECTION 5: LUMINOUS FINAL CHORUS (Bars 51-66, Beats 200-264, 2:02-2:42)
; Prog B1 (200-232) then Prog B2 (232-264)
; Radiantly layered: VoxHumana + warm SynBrass swells + glistening SynHarp
; + soaring harmonized melody (LunarFlute + soft SSaw + CelestaBell sparkles)
; ============================================================================
i "Macro"         200.00  64.00  0.96 1.06

; Bars 51-58 (Prog B1)
i "ChordVoiceSeq" 200.00  32.00  "VoxHumana" 11 8 0.50 2350
i "BrassSwellSeq" 200.00  32.00  11 8 0.26 2350
i "TwilightHarpSeq" 200.00 32.00 11 8 21 1 0.46 12 2.70
i "WarmSubSeq"    200.00  32.00  11 8 0.58 620 1

; Bars 59-66 (Prog B2)
i "ChordVoiceSeq" 232.00  32.00  "VoxHumana" 12 8 0.52 2500
i "BrassSwellSeq" 232.00  32.00  12 8 0.28 2500
i "TwilightHarpSeq" 232.00 32.00 12 8 21 1 0.48 12 2.80
i "WarmSubSeq"    232.00  32.00  12 8 0.60 640 1

; Tender, floating Final Chorus 808 pulse
i "HexSeq"        200.00  62.00  "TR808_BD"      "8020" 0.62 0.03 -0.08 0.00
i "HexSeq"        200.00  62.00  "TR808_Rimshot" "0404" 0.44 0.04  0.00 -0.18
i "HexSeq"        200.00  62.00  "TR808_CHH"     "aaaa" 0.34 0.04 -0.10 +0.24
i "EuclidSeq"     200.00  62.00  "TR808_Maraca"  11 16 1 1 0.36 0.04 0 -0.28

; Final Chorus Melody - Phrase 1 (bars 51-58, beats 200-232)
i "LunarFlute"    200.00   2.60  79 0.64 +0.10 3800
i "SSaw"          200.00   2.50  79 0.32 -0.14 2200
i "CelestaBell"   200.00   2.20  91 0.22 +0.34
i "LunarFlute"    203.00   1.40  83 0.66 +0.10 4000
i "SSaw"          203.00   1.30  83 0.34 -0.14 2300
i "LunarFlute"    204.50   2.80  81 0.62 +0.10 3800
i "SSaw"          204.50   2.70  81 0.30 -0.14 2150

i "LunarFlute"    208.00   2.60  78 0.62 +0.10 3700
i "SSaw"          208.00   2.50  78 0.30 -0.14 2150
i "CelestaBell"   208.00   2.20  90 0.22 -0.34
i "LunarFlute"    211.00   1.40  81 0.64 +0.10 3900
i "SSaw"          211.00   1.30  81 0.32 -0.14 2250
i "LunarFlute"    212.50   2.80  76 0.60 +0.10 3600
i "SSaw"          212.50   2.70  76 0.29 -0.14 2100

i "LunarFlute"    216.00   2.40  74 0.60 +0.10 3600
i "SSaw"          216.00   2.30  74 0.29 -0.14 2100
i "CelestaBell"   216.00   2.20  86 0.22 +0.32
i "LunarFlute"    219.00   1.40  78 0.62 +0.10 3800
i "SSaw"          219.00   1.30  78 0.30 -0.14 2200
i "LunarFlute"    220.50   2.80  79 0.64 +0.10 3900
i "SSaw"          220.50   2.70  79 0.32 -0.14 2250

i "LunarFlute"    224.00   2.60  76 0.62 +0.10 3700
i "SSaw"          224.00   2.50  76 0.30 -0.14 2150
i "CelestaBell"   224.00   2.20  88 0.22 -0.32
i "LunarFlute"    227.00   1.40  74 0.58 +0.10 3500
i "LunarFlute"    228.50   3.00  76 0.60 +0.10 3600
i "SSaw"          228.50   2.80  76 0.29 -0.14 2100

; Final Chorus Melody - Phrase 2 with radiant high bloom & soft harmony (bars 59-66, beats 232-264)
; Over Cmaj7 (232-240)
i "LunarFlute"    232.00   2.60  83 0.66 +0.12 4000
i "SSaw"          232.00   2.50  83 0.33 -0.16 2350
i "LunarFlute"    232.00   2.60  79 0.36 -0.24 3000
i "CelestaBell"   232.00   2.40  95 0.22 +0.36
i "LunarFlute"    235.00   1.40  84 0.68 +0.12 4200
i "SSaw"          235.00   1.30  84 0.34 -0.16 2400
i "LunarFlute"    236.50   2.80  86 0.70 +0.12 4300
i "SSaw"          236.50   2.70  86 0.35 -0.16 2450
i "LunarFlute"    236.50   2.80  83 0.38 -0.24 3100
; Over D6 (240-248)
i "LunarFlute"    240.00   2.60  83 0.66 +0.12 4000
i "SSaw"          240.00   2.50  83 0.33 -0.16 2350
i "LunarFlute"    240.00   2.60  78 0.36 -0.24 3000
i "CelestaBell"   240.00   2.40  90 0.22 -0.36
i "LunarFlute"    243.00   1.40  81 0.64 +0.12 3900
i "SSaw"          243.00   1.30  81 0.31 -0.16 2250
i "LunarFlute"    244.50   2.80  78 0.62 +0.12 3700
i "SSaw"          244.50   2.70  78 0.30 -0.16 2150
; Over B7sus4 (248-256)
i "LunarFlute"    248.00   2.60  79 0.64 +0.12 3900
i "SSaw"          248.00   2.50  79 0.32 -0.16 2250
i "LunarFlute"    248.00   2.60  76 0.36 -0.24 3000
i "CelestaBell"   248.00   2.40  88 0.22 +0.34
i "LunarFlute"    251.00   1.40  78 0.62 +0.12 3700
i "LunarFlute"    252.50   2.80  76 0.62 +0.12 3600
i "SSaw"          252.50   2.70  76 0.30 -0.16 2100
; Over Em9 (256-264)
i "LunarFlute"    256.00   2.40  74 0.58 +0.10 3400
i "LunarFlute"    258.50   1.40  76 0.58 +0.10 3400
i "LunarFlute"    260.00   3.60  71 0.56 +0.10 3200
i "SSaw"          260.00   3.40  71 0.26 -0.14 1900

; ============================================================================
; SECTION 6: SOFT HARP & CHOIR OUTRO (Bars 67-74 + tail, Beats 264-306, 2:42-3:07)
; ============================================================================
; Bars 67-70 (Beats 264-280): Prog A half-length, drums fading to maraca whisper
i "Macro"         264.00  16.00  0.86 0.58
i "ChordVoiceSeq" 264.00  16.00  "VoxHumana" 10 4 0.36 1850
i "TwilightHarpSeq" 264.00 16.00 10 4 20 2 0.34 12 2.25
i "WarmSubSeq"    264.00  16.00  10 4 0.36 460 0
i "EuclidSeq"     264.00  16.00  "TR808_Maraca" 7 16 1 1 0.20 0.04 0 -0.26

; Final wistful LunarFlute sigh
i "LunarFlute"    265.00   2.40  76 0.50 +0.06 2800
i "LunarFlute"    268.00   2.60  79 0.52 +0.06 2900
i "LunarFlute"    272.00   2.60  78 0.48 +0.06 2700
i "LunarFlute"    276.00   3.20  74 0.46 +0.06 2600

; Bars 71-72 (Beats 280-288): Cmaj7 -> Dadd9/F# twilight cadence without percussion
i "Macro"         280.00  18.00  0.58 0.34
i "ChordVoiceSeq" 280.00   8.00  "VoxHumana" 14 4 0.34 1650
i "TwilightHarpSeq" 280.00 8.00  14 4 22 2 0.30 12 2.05

; Bars 73-74 (Beats 288-296): Final Em9 VoxHumana choir haze + soft harp & bell bloom
i "VoxHumana"     288.00   7.50  52 0.34 -0.58 1500
i "VoxHumana"     288.02   7.50  55 0.32 -0.28 1500
i "VoxHumana"     288.04   7.50  59 0.32 +0.04 1500
i "VoxHumana"     288.06   7.50  62 0.30 +0.32 1500
i "VoxHumana"     288.08   7.50  66 0.28 +0.58 1500
i "MS20Bass"      288.00   4.20  40 0.36  0.00  420

; Ascending Em9 SynHarp + CelestaBell moonlight fade (beats 288-295)
i "SynHarp"       288.00   1.80  64 0.32 -0.38 2.1
i "SynHarp"       289.00   1.80  67 0.30 -0.18 2.1
i "SynHarp"       290.00   1.80  71 0.30 +0.02 2.0
i "SynHarp"       291.00   1.80  74 0.28 +0.20 2.0
i "SynHarp"       292.00   2.00  78 0.26 +0.36 1.9
i "CelestaBell"   292.50   3.00  83 0.24 +0.18
i "CelestaBell"   294.00   3.20  76 0.22 -0.12

; Clean reverb & delay tail fading completely to silence (beats 296-306 = ~6.1s tail)
e 306.0
</CsScore>
</CsoundSynthesizer>
