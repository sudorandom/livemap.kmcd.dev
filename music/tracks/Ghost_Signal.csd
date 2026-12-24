; @meta title: Ghost Signal
; @meta genre: Cyber Breakbeat / SAC Electro
; @meta style: tech_noir
; @meta bpm: 134
; @meta key: F#m
; @meta source: Ghost_Signal.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>

#include "../lib/rigs/rig_electro_acid.inc"

; Stand Alone Complex cyber-breakbeat + soaring ethereal synth profile (408 beats @ 134 BPM = 182.7s)
giBPM      = 134
gkSideEns  = 0.34
gkSideBass = 0.28
gkDelaySec = 0.3358   ; dotted-8th @ 134 BPM
gkDelayFb  = 0.44
gkRevDecay = 0.88
gkRevDamp  = 5600
gkStyleLp  = 17500

; ----------------------------------------------------------------------------
; CyberBreakSeq - Crisp, hyper-detailed 134 BPM SAC-style breakbeat / IDM kit
;   Combines tight punchy 808/electronic kick, ghosted syncopated snare,
;   rapid 16th/32nd metallic hi-hat shuffles, and micro-glitch ticks.
;   p4 = mode (1=intro pulse, 2=full SAC breakbeat, 3=double-time rush, 4=strip)
;   p5 = velScale
; ----------------------------------------------------------------------------
instr CyberBreakSeq
    iBeatSec = 60.0 / giBPM
    iBarSec  = 4.0 * iBeatSec
    iStepSec = 0.25 * iBeatSec
    iMode    = int(p4)
    iVelS    = p5
    iBars    = int(p3 / iBarSec + 0.05)

    iBar = 0
    while (iBar < iBars) do
        iBarStart = iBar * iBarSec
        iS = 0
        while (iS < 16) do
            iT = iBarStart + iS * iStepSec

            ; Tight syncopated breakbeat kick (1, +of2, 4-e in mode 2/3)
            if (iMode >= 2) then
                if (iS == 0 || iS == 10 || (iMode >= 3 && iS == 6) || (iBar % 2 == 1 && iS == 14)) then
                    schedule "TR808_BD", iT, 0.28, 0.12, 0.90 * iVelS, 0.0
                endif
            elseif (iMode == 1 || iMode == 4) then
                if (iS == 0 || iS == 10) then
                    schedule "TR808_BD", iT, 0.25, 0.12, 0.72 * iVelS, 0.0
                endif
            endif

            ; Crisp main snare on 4 & 12 + SAC ghosted breakbeat snares on 7, 9, 15
            if (iMode >= 2) then
                if (iS == 4 || iS == 12) then
                    schedule "TR808_SD", iT, 0.24, 0.22, 0.86 * iVelS, 0.04
                    schedule "TR808_Clap", iT, 0.20, 0.18, 0.44 * iVelS, -0.06
                elseif (iS == 7 || iS == 9 || (iBar % 2 == 1 && iS == 15)) then
                    schedule "TR808_SD", iT, 0.14, 0.34, 0.38 * iVelS, -0.10
                endif
                ; Rapid 32nd-note breakbeat snare/glitch fill at end of every 4th bar
                if (iBar % 4 == 3 && (iS == 13 || iS == 14 || iS == 15)) then
                    schedule "TR808_SD", iT + 0.5 * iStepSec, 0.10, 0.40, 0.42 * iVelS, 0.12
                endif
            endif

            ; Relentless 16th-note crystalline hi-hats + 32nd-note glitch shuffles
            if (iMode >= 1) then
                iHatV = (iS % 4 == 0 ? 0.62 : (iS % 2 == 0 ? 0.48 : 0.34)) * iVelS
                schedule "TR808_CHH", iT, 0.06, 0.18, iHatV, 0.18 * sin(iS * 0.9)
                if (iMode >= 2 && (iS == 2 || iS == 14)) then
                    schedule "TR808_OHH", iT, 0.22, 0.15, 0.42 * iVelS, -0.18
                endif
                if (iMode >= 3 && (iS == 3 || iS == 11)) then
                    schedule "TR808_CHH", iT + 0.5 * iStepSec, 0.04, 0.32, 0.38 * iVelS, 0.28
                endif
            endif

            ; Micro-glitch digital rim/clave ticks
            if (iMode >= 1 && (iS == 3 || iS == 6 || iS == 11)) then
                if ((iBar + iS) % 2 == 0) then
                    schedule "TR808_Rimshot", iT, 0.03, 0.35, 0.36 * iVelS, -0.32
                endif
            endif

            iS += 1
        od
        iBar += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; EtherealChoirPad - Soaring, luminous Yoko Kanno / SAC soprano-choir & strings
;   Contrasts the frantic cyber-breakbeat with a sweeping, aching harmonic bed.
;   p4 = midi, p5 = vel, p6 = pan, p7 = brightHz
; ----------------------------------------------------------------------------
instr EtherealChoirPad
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iBrt  = (p7 > 400 ? p7 : 3200)

    kEnv  transegr 0, 0.42, 1.4, 1.0, max(0.2, p3 - 0.42), 0, 0.92, 1.1, -2.5, 0
    kVib  lfo 0.0045, 5.4, 0
    kF    = iFreq * (1.0 + kVib)

    ; Detuned supersaw string base + airy vocal formant choir layer
    aS1   vco2 0.28, kF * 0.996, 0
    aS2   vco2 0.28, kF * 1.004, 0
    aS3   vco2 0.22, kF * 2.001, 0
    aStr  zdf2pole (aS1 + aS2 + aS3), limit(iBrt * gkMacro, 600, 9500), 0.9, 0

    aVox  gbuzz 0.36, kF, 18, 1, 0.68, giCos
    aF1   reson aVox, 620, 95, 2
    aF2   reson aVox, 1480, 140, 2
    aF3   reson aVox, 2750, 200, 2
    aCh   = (aF1 * 0.42 + aF2 * 0.38 + aF3 * 0.20) * 0.016

    aOut  butterhp (aStr * 0.52 + aCh * 0.68), 160
    aOut  = aOut * kEnv * iVel * 0.46

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL += aL * 0.72
    gaEnsR += aR * 0.72
    gaRevL += aL * 0.88
    gaRevR += aR * 0.88
endin

; ----------------------------------------------------------------------------
; CyberArpVoice - Shimmering high-tech digital pluck / crystalline synth arp
;   p4 = midi, p5 = vel, p6 = pan, p7 = cutHz
; ----------------------------------------------------------------------------
instr CyberArpVoice
    iFreq = cpsmidinn(p4)
    iVel  = p5
    iPan  = p6
    iCut  = (p7 > 400 ? p7 : 4400)

    kEnv  expseg 0.001, 0.004, 1.0, max(0.08, p3 * 0.92), 0.008
    kRel  linenr 1.0, 0.003, 0.14, 0.01
    kCut  expseg limit(iCut * i(gkMacro), 700, 12000), 0.12, 750, max(0.05, p3), 420

    aOsc  vco2 0.50, iFreq, 0
    aOsc  += vco2(0.35, iFreq * 2.002, 2, 0.30)
    aFm   foscili 0.28, iFreq, 1, 3.0, expseg(1.8, 0.09, 0.05), giSine
    aSig  zdf2pole (aOsc * 0.65 + aFm * 0.45), kCut, 1.6, 0
    aSig  butterhp aSig, 220
    aOut  = aSig * kEnv * kRel * iVel * 0.34

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.68
    gaDryR += aR * 0.68
    gaDelL += aL * 0.58
    gaDelR += aR * 0.58
    gaRevL += aL * 0.54
    gaRevR += aR * 0.54
endin

; ----------------------------------------------------------------------------
; SACLead - Soaring, melancholic cyber-operatic lead (Yoko Kanno synth-vocal)
;   p4 = midi, p5 = vel, p6 = pan, p7 = prevMidi (0=no glide)
; ----------------------------------------------------------------------------
instr SACLead
    iFreq = cpsmidinn(p4)
    iPrev = (p7 > 20 ? cpsmidinn(p7) : iFreq)
    iVel  = p5
    iPan  = p6

    kPort expseg iPrev, 0.065, iFreq, max(0.05, p3), iFreq
    kVibE linseg 0, 0.16, 0, 0.22, 1, max(0.05, p3), 1
    kVib  lfo 0.0065 * kVibE, 5.6, 0
    kF    = kPort * (1.0 + kVib)

    kEnv  transegr 0, 0.04, 1.2, 1.0, max(0.08, p3 - 0.04), -0.5, 0.86, 0.38, -2.5, 0
    aS1   vco2 0.45, kF, 0
    aS2   vco2 0.35, kF * 1.004, 2, 0.38
    aAir  butterbp pinker() * 0.10, kF * 2.5, kF * 1.2
    aRaw  = aS1 + aS2 + aAir
    aSig  zdfladder aRaw, limit(3600 * gkMacro, 900, 11000), 1.4
    aF1   reson aRaw, 740, 120, 2
    aF2   reson aRaw, 1850, 180, 2
    aMix  = aSig * 0.62 + (aF1 * 0.45 + aF2 * 0.55) * 0.014
    aOut  butterhp aMix, 200
    aOut  = tanh(aOut * 1.15) * kEnv * iVel * 0.36

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaDryL += aL * 0.70
    gaDryR += aR * 0.70
    gaDelL += aL * 0.54
    gaDelR += aR * 0.54
    gaRevL += aL * 0.76
    gaRevR += aR * 0.76
endin

; ----------------------------------------------------------------------------
; DrivingBassSeq - Relentless 16th-note SAC trance/electro bassline
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = mode (0=FM1Bass, 1=Acid303)
; ----------------------------------------------------------------------------
instr DrivingBassSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iVelS    = p6
    iMode    = int(p7)
    iNumCh   = int(ftlen(iTab) / 6)
    iSteps   = int(p3 / iStepSec + 0.05)

    iS = 0
    while (iS < iSteps) do
        iCh   = int((iS / 4.0) / iBpc) % iNumCh
        iRoot table iCh * 6, iTab
        iWhen = iS * iStepSec
        ; Driving 16th pattern with octave jump on offbeats (classic SAC / Inner Universe drive)
        iPatStep = iS % 8
        if (iPatStep != 1) then
            iMidi = iRoot + (iPatStep == 2 || iPatStep == 6 ? 12 : 0)
            iVel  = iVelS * (iPatStep == 0 || iPatStep == 4 ? 1.0 : 0.74)
            iDur  = (iPatStep == 0 ? 1.4 : 0.85) * iStepSec
            if (iMode == 1) then
                schedule "Acid303", iWhen, iDur, iMidi, iVel * 0.78, 8.8, 2200, 0
            else
                schedule "FM1Bass", iWhen, iDur, iMidi, iVel, 0, 2.2
            endif
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; CyberArpSeq - Rapid 16th-note digital arpeggio across 6-col chord table
;   p4 = chordTab, p5 = beatsPerChord, p6 = cellTab, p7 = vel, p8 = cutHz, p9 = octUp
; ----------------------------------------------------------------------------
instr CyberArpSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.25 * iBeatSec
    iChTab   = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iCellTab = p6
    iVelS    = p7
    iCut     = (p8 > 300 ? p8 : 4200)
    iOct     = int(p9)
    iNumCh   = int(ftlen(iChTab) / 6)
    iCellLen = ftlen(iCellTab)
    iSteps   = int(p3 / iStepSec + 0.05)

    iS = 0
    while (iS < iSteps) do
        iCh   = int((iS / 4.0) / iBpc) % iNumCh
        iIdx  table iS % iCellLen, iCellTab
        iMidi table iCh * 6 + 1 + (int(iIdx) % 5), iChTab
        if (iMidi > 0) then
            iNote = iMidi + (iOct > 0 ? 12 : 0)
            iVel  = iVelS * (iS % 4 == 0 ? 1.0 : 0.72)
            iPan  = 0.42 * sin(iS * 0.7)
            schedule "CyberArpVoice", iS * iStepSec, iStepSec * 1.15, iNote, iVel, iPan, iCut
        endif
        iS += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; LeadPhraseSeq - 4-tuple phrase sequencer for SACLead
;   Tuple: [step16, midi, dur16, vel]
; ----------------------------------------------------------------------------
instr LeadPhraseSeq
    iBeatSec  = 60.0 / giBPM
    iBarSec   = 4.0 * iBeatSec
    iStepSec  = 0.25 * iBeatSec
    iTab      = p4
    iLoopBars = (p5 >= 1 ? int(p5) : 8)
    iLoopSec  = iLoopBars * iBarSec
    iVelS     = p6
    iNumNotes = int(ftlen(iTab) / 4)
    iCycles   = int(p3 / iLoopSec + 0.05)
    iPrev     = 0

    iCyc = 0
    while (iCyc < iCycles) do
        iStart = iCyc * iLoopSec
        iK = 0
        while (iK < iNumNotes) do
            iStep table iK * 4 + 0, iTab
            iMidi table iK * 4 + 1, iTab
            iDur  table iK * 4 + 2, iTab
            iVel  table iK * 4 + 3, iTab
            iWhen = iStart + iStep * iStepSec
            if (iMidi > 0 && iWhen < p3 - 0.02) then
                iRawD = iDur * iStepSec
                iDurS = (iWhen + iRawD <= p3 ? iRawD : p3 - iWhen)
                iPan  = 0.16 * sin(iK * 0.8)
                schedule "SACLead", iWhen, iDurS, iMidi, iVel * iVelS, iPan, iPrev
                iPrev = iMidi
            endif
            iK += 1
        od
        iCyc += 1
    od
    turnoff
endin

; ============================================================================
; STAND ALONE COMPLEX HARMONY & MELODY TABLES (Key of F# minor)
; ============================================================================

; Main SAC progression: F#m9 -> Dmaj7 -> Bm9 -> C#7sus4/C#7
giChordsMain ftgen 10, 0, -24, -2, \
    42, 54, 61, 64, 66, 68, \
    38, 50, 57, 61, 66, 69, \
    35, 47, 54, 57, 61, 66, \
    37, 49, 56, 61, 65, 68

; Chorus soaring lift: Dmaj7 -> Eadd9 -> F#m9 -> A/C#
giChordsChorus ftgen 11, 0, -24, -2, \
    38, 50, 57, 61, 66, 69, \
    40, 52, 59, 63, 66, 68, \
    42, 54, 61, 64, 66, 69, \
    37, 49, 57, 61, 64, 69

; Tonic resolution: Dmaj7 -> F#m9
giChordEnd ftgen 12, 0, -12, -2, \
    38, 50, 57, 61, 66, 69, \
    42, 54, 61, 64, 66, 68

; 8-step digital arp cell
giArpCell ftgen 30, 0, -8, -2, 0, 2, 4, 3, 1, 3, 4, 2

; SAC Verse Theme A (8 bars = 128 steps over F#m9 -> Dmaj7 -> Bm9 -> C#7)
giThemeA ftgen 40, 0, -56, -2, \
     0, 73,  8, 0.84, \
     8, 76,  6, 0.88, \
    14, 78, 10, 0.92, \
    24, 76,  8, 0.80, \
    32, 74,  8, 0.86, \
    40, 73,  6, 0.82, \
    46, 69, 10, 0.84, \
    56, 73,  8, 0.78, \
    64, 71,  8, 0.86, \
    72, 74,  6, 0.90, \
    78, 73, 10, 0.88, \
    88, 69,  8, 0.80, \
    96, 68, 12, 0.88, \
   112, 73, 14, 0.84

; SAC Chorus Soaring Theme B (8 bars = 128 steps over Dmaj7 -> Eadd9 -> F#m9 -> A/C#)
giThemeB ftgen 41, 0, -64, -2, \
     0, 78,  8, 0.92, \
     8, 81,  6, 0.96, \
    14, 80, 10, 0.94, \
    24, 76,  8, 0.86, \
    32, 80,  8, 0.92, \
    40, 83,  6, 0.98, \
    46, 81, 10, 0.94, \
    56, 78,  8, 0.88, \
    64, 76,  8, 0.90, \
    72, 78,  6, 0.92, \
    78, 81, 10, 0.96, \
    88, 80,  8, 0.88, \
    96, 78, 10, 0.92, \
   106, 76,  6, 0.86, \
   112, 73, 10, 0.88, \
   122, 76,  6, 0.82

</CsInstruments>
<CsScore>
t 0 134

; ============================================================================
; SECTION 1: DIGITAL ARP + CYBER-GLITCH INTRO (0:00 - 0:21 | beats 0-48)
; ============================================================================
i "Macro"          0    48   0.52  0.92
i "CyberArpSeq"    0    48   10    8   30   0.64  3600  1
i "ChordVoiceSeq"  16   32   "EtherealChoirPad" 10 8 0.56 2600
i "CyberBreakSeq"  16   32   1     0.78
i "DrivingBassSeq" 32   16   10    8   0.72  0

; ============================================================================
; SECTION 2: SAC BREAKBEAT VERSE A (0:21 - 0:50 | beats 48-112)
; ============================================================================
i "Macro"          48   64   0.92  1.12
i "CyberBreakSeq"  48   64   2     0.94
i "DrivingBassSeq" 48   64   10    8   0.86  0
i "CyberArpSeq"    48   64   10    8   30   0.62  4200  1
i "ChordVoiceSeq"  48   64   "EtherealChoirPad" 10 8 0.66 3200
i "LeadPhraseSeq"  64   48   40    8   0.86

; ============================================================================
; SECTION 3: SOARING OPERATIC CHORUS B (0:50 - 1:19 | beats 112-176)
; ============================================================================
i "Macro"          112  64   1.12  1.24
i "CyberBreakSeq"  112  64   3     0.98
i "DrivingBassSeq" 112  64   11    8   0.90  0
i "DrivingBassSeq" 112  64   11    8   0.62  1
i "CyberArpSeq"    112  64   11    8   30   0.66  4800  1
i "ChordVoiceSeq"  112  64   "EtherealChoirPad" 11 8 0.78 3800
i "LeadPhraseSeq"  112  64   41    8   0.94

; ============================================================================
; SECTION 4: FLOATING NET-DIVE BREAKDOWN (1:19 - 1:47 | beats 176-240)
; ============================================================================
i "Macro"          176  32   0.88  0.56
i "Macro"          208  32   0.56  1.06
i "ChordVoiceSeq"  176  64   "EtherealChoirPad" 10 16 0.74 2800
i "CyberArpSeq"    176  64   10    16  30   0.56  3400  1
i "LeadPhraseSeq"  192  32   40    8   0.76
i "CyberBreakSeq"  208  32   1     0.82
i "DrivingBassSeq" 224  16   10    8   0.78  0

; ============================================================================
; SECTION 5: FULL CYBER-BREAKBEAT CLIMAX C (1:47 - 2:30 | beats 240-336)
; ============================================================================
i "Macro"          240  64   1.14  1.28
i "Macro"          304  32   1.28  1.04
i "CyberBreakSeq"  240  96   3     1.00
i "DrivingBassSeq" 240  64   11    8   0.92  0
i "DrivingBassSeq" 240  64   11    8   0.68  1
i "DrivingBassSeq" 304  32   10    8   0.88  0
i "CyberArpSeq"    240  64   11    8   30   0.68  5000  1
i "CyberArpSeq"    304  32   10    8   30   0.64  4400  1
i "ChordVoiceSeq"  240  64   "EtherealChoirPad" 11 8 0.82 4000
i "ChordVoiceSeq"  304  32   "EtherealChoirPad" 10 8 0.74 3400
i "LeadPhraseSeq"  240  64   41    8   0.96
i "LeadPhraseSeq"  304  32   40    8   0.84

; ============================================================================
; SECTION 6: OUTRO & CLEAN F#m9 RESOLUTION (2:30 - 3:03 | beats 336-408)
; ============================================================================
i "Macro"          336  40   0.98  0.54
i "CyberBreakSeq"  336  32   4     0.72
i "CyberArpSeq"    336  40   10    8   30   0.52  3200  1
i "ChordVoiceSeq"  336  32   "EtherealChoirPad" 10 8 0.62 2400

; Final Dmaj7 -> F#m9 luminous decay into hall reverb
i "Macro"          368  40   0.54  0.34
i "ChordVoiceSeq"  368  20   "EtherealChoirPad" 12 10 0.64 2000
i "FM1Bass"        368  10   38    0.58  0   1.4
i "FM1Bass"        378  10   42    0.62  0   1.2
i "SACLead"        378  10   73    0.66  0.0 76
e 408
</CsScore>
</CsoundSynthesizer>
