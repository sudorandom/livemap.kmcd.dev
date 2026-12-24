; @meta title: Neon Rain
; @meta genre: Rain Noir / Cinematic Synth
; @meta style: chillwave
; @meta bpm: 76
; @meta key: C#m
; @meta source: Neon_Rain.csd
<CsoundSynthesizer>
<CsOptions>
-W -3 -m0 -d
</CsOptions>
<CsInstruments>
#include "../lib/rigs/rig_synthwave.inc"

; Track-specific global tuning at 76 BPM (rain-soaked CS-80 noir)
giBPM      = 76
gkDelaySec = 0.5921     ; dotted-8th ping-pong delay at 76 BPM
gkDelayFb  = 0.46
gkRevDecay = 0.93
gkRevDamp  = 4800
gkSideEns  = 0.26
gkSideBass = 0.22
gkStyleLp  = 14800

; ----------------------------------------------------------------------------
; RainNoirBed - Soft stereo rain-on-glass atmosphere with clean fade in/out
;   p4 = level, p5 = fadeInSec, p6 = fadeOutSec
; ----------------------------------------------------------------------------
instr RainNoirBed
    iLvl  = p4
    iFi   = (p5 > 0.1 ? p5 : 4.0)
    iFo   = (p6 > 0.1 ? p6 : 6.0)
    kEnv  linseg 0, iFi, 1, max(0.1, p3 - iFi - iFo), 1, iFo, 0

    aNL   pinkish 0.5, 0, 20, 17
    aNR   pinkish 0.5, 0, 20, 31
    kModL lfo 550, 0.08, 0
    kModR lfo 550, 0.11, 0

    aRainL butterbp butterhp(aNL, 680), 2500 + kModL, 2100
    aRainR butterbp butterhp(aNR, 680), 2750 + kModR, 2100
    aMistL butterhp aNL, 5400
    aMistR butterhp aNR, 5400

    aOutL = (aRainL * 0.72 + aMistL * 0.16) * kEnv * iLvl
    aOutR = (aRainR * 0.72 + aMistR * 0.16) * kEnv * iLvl

    gaDryL += aOutL * 0.52
    gaDryR += aOutR * 0.52
    gaRevL += aOutL * 0.48
    gaRevR += aOutR * 0.48
endin

; ----------------------------------------------------------------------------
; CS80Lead - Weeping expressive CS-80 brass-lead with portamento & vibrato
;   p4 = midi, p5 = vel, p6 = pan, p7 = prevMidi (0 = no glide),
;   p8 = swellSec (default 0.42), p9 = peakCut (default 3600)
; ----------------------------------------------------------------------------
instr CS80Lead
    iFreq     = cpsmidinn(p4)
    iVel      = p5
    iPan      = p6
    iPrevFreq = (p7 > 10 ? cpsmidinn(p7) : iFreq)
    iGlide    = (p7 > 10 ? 0.15 : 0.005)
    iSwell    = (p8 > 0.05 ? p8 : 0.42)
    iPeak     = (p9 > 400 ? p9 : 3600)

    kPitch    expseg iPrevFreq, iGlide, iFreq, max(0.05, p3), iFreq
    kVibAmt   linseg 0, 0.34, 0, 0.62, 0.009, max(0.1, p3), 0.0115
    kVib      oscili kVibAmt, 5.15, giSine
    kCps      = kPitch * (1.0 + kVib)

    kAmpEnv   transegr 0, iSwell * 0.72, 1.4, 1.0, max(0.1, p3 - iSwell * 0.72), -1.0, 0.76, 0.95, -2.5, 0
    kCutEnv   transegr 420, iSwell, 1.8, iPeak, max(0.1, p3 - iSwell), -1.4, iPeak * 0.48, 0.95, -2.0, 320
    kCut      = limit(kCutEnv * gkMacro, 320, 10500)

    kPwm      lfo 0.14, 0.62, 1
    aSaw1     vco2 0.40, kCps * 0.9972, 0
    aSaw2     vco2 0.40, kCps * 1.0028, 0
    aPls      vco2 0.22, kCps * 0.5, 2, 0.5 + kPwm
    aSig      = aSaw1 + aSaw2 + aPls * 0.52
    aSig      zdfladder aSig, kCut, 2.5
    aSig      butterhp aSig, 150
    aOut      = tanh(aSig * 1.15) * kAmpEnv * iVel * 0.58

    aL, aR    pan2 aOut, (iPan + 1.0) * 0.5
    gaEnsL    += aL * 0.66
    gaEnsR    += aR * 0.66
    gaDryL    += aL * 0.24
    gaDryR    += aR * 0.24
    gaDelL    += aL * 0.36
    gaDelR    += aR * 0.36
    gaRevL    += aL * 0.72
    gaRevR    += aR * 0.72
endin

; ----------------------------------------------------------------------------
; SnareHalo - Distant cavernous reverb-only tail layered with TR808_SD
;   p4 = tune, p5 = vel, p6 = pan
; ----------------------------------------------------------------------------
instr SnareHalo
    iTune = p4
    iVel  = p5
    iPan  = p6
    p3    = 0.42

    aEnv  expsega 0.01, 0.018, 1.0, p3 - 0.018, 0.001
    aN    noise 0.7, 0
    aN    butterbp aN, 1450 * octave(iTune * 0.5), 1800
    aN    butterhp aN, 320
    aOut  = aN * aEnv * iVel * 0.38

    aL, aR pan2 aOut, (iPan + 1.0) * 0.5
    gaRevL += aL
    gaRevR += aR
endin

; ----------------------------------------------------------------------------
; SubSwellSeq - Deep slow MS20Bass sub swells over a 6-col chord table
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = peakCut, p8 = mode
;   mode 0 = single long chord swell, mode 1 = slow breathing re-articulation
; ----------------------------------------------------------------------------
instr SubSwellSeq
    iBeatSec = 60.0 / giBPM
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iBpcSec  = iBpc * iBeatSec
    iVel     = p6
    iCut     = (p7 > 200 ? p7 : 560)
    iMode    = int(p8)
    iNumCh   = int(ftlen(iTab) / 6)

    iT   = 0
    iIdx = 0
    while (iT < p3 - 0.02) do
        iDur  = (iT + iBpcSec <= p3 ? iBpcSec : p3 - iT)
        iCh   = iIdx % iNumCh
        iRoot table iCh * 6, iTab

        if (iMode == 0 || iDur < 4.5 * iBeatSec) then
            schedule "MS20Bass", iT, max(0.3, iDur - 0.05), iRoot, iVel, 0, iCut
        else
            ; Deep 5.5-beat swell + gentle 2.5-beat breath pickup
            iD1 = 5.5 * iBeatSec
            iD2 = max(0.3, iDur - iD1 - 0.05)
            schedule "MS20Bass", iT, iD1 - 0.04, iRoot, iVel, 0, iCut
            schedule "MS20Bass", iT + iD1, iD2, iRoot, iVel * 0.76, 0, iCut * 0.85
        endif

        iT   += iBpcSec
        iIdx += 1
    od
    turnoff
endin

; ----------------------------------------------------------------------------
; RaindropArpSeq - Sparse glistening SynHarp raindrop arpeggios
;   p4 = chordTab, p5 = beatsPerChord, p6 = vel, p7 = octShift (0 or 12),
;   p8 = mode (0=sparse droplets, 1=noir shimmer, 2=climax cascade), p9 = brightOct
; ----------------------------------------------------------------------------
instr RaindropArpSeq
    iBeatSec = 60.0 / giBPM
    iStepSec = 0.5 * iBeatSec   ; 8th-note grid at 76 BPM
    iTab     = p4
    iBpc     = (p5 > 0 ? p5 : 8)
    iVel     = p6
    iOct     = p7
    iMode    = int(p8)
    iBrt     = (p9 > 0.5 ? p9 : 2.9)
    iNumCh   = int(ftlen(iTab) / 6)
    iStepsCh = int(iBpc * 2)

    iTot = int(p3 / iStepSec + 0.05)
    iS   = 0
    while (iS < iTot) do
        iCh    = int(iS / iStepsCh) % iNumCh
        iInCh  = iS % iStepsCh
        iFire  = 0
        iVoice = 0
        iVelM  = 0.85
        iExtraOct = 0

        if (iMode == 0) then
            ; Sparse contemplative raindrops (4-5 droplets per 2-bar chord)
            if (iInCh == 0) then
                iFire = 1
                iVoice = 1
                iVelM = 0.92
            elseif (iInCh == 3) then
                iFire = 1
                iVoice = 3
                iVelM = 0.78
            elseif (iInCh == 6) then
                iFire = 1
                iVoice = 4
                iVelM = 0.86
            elseif (iInCh == 10) then
                iFire = 1
                iVoice = 2
                iVelM = 0.72
            elseif (iInCh == 13) then
                iFire = 1
                iVoice = 4
                iExtraOct = 12
                iVelM = 0.64
            endif
        elseif (iMode == 1) then
            ; Flowing melancholic shimmer
            if (iInCh == 0 || iInCh == 2 || iInCh == 5 || iInCh == 7 || iInCh == 9 || iInCh == 12 || iInCh == 14) then
                iFire = 1
                iVoice = (iInCh * 3 + iCh) % 5
                iVelM = (iInCh % 4 == 0 ? 0.95 : 0.76)
                if (iInCh == 7 || iInCh == 14) then
                    iExtraOct = 12
                    iVelM = 0.68
                endif
            endif
        else
            ; Majestic cascading raindrops
            if (iInCh % 2 == 0 || iInCh == 5 || iInCh == 11 || iInCh == 15) then
                iFire = 1
                iVoice = (iInCh * 2 + 1) % 5
                iVelM = (iInCh % 4 == 0 ? 0.96 : 0.78)
                if (iInCh == 6 || iInCh == 11 || iInCh == 14) then
                    iExtraOct = 12
                    iVelM = 0.72
                endif
            endif
        endif

        if (iFire > 0) then
            iMidi table iCh * 6 + 1 + iVoice, iTab
            if (iMidi > 0) then
                iWhen = iS * iStepSec + rnd(0.012)
                iPan  = -0.68 + 1.36 * ((iS * 3 + iVoice) % 5) / 4.0
                iDur  = iStepSec * (iMode == 0 ? 2.4 : 1.7)
                schedule "SynHarp", iWhen, iDur, iMidi + iOct + iExtraOct, iVel * iVelM, iPan, iBrt
            endif
        endif
        iS += 1
    od
    turnoff
endin

</CsInstruments>
<CsScore>
; Tempo: 76 BPM (1 bar = 4 beats = 3.1579 s; 62 bars = 248 beats = 195.8 s = 3:16)
t 0 76

; ============================================================================
; CHORD TABLES (6 cols per chord: [bassMidi, n0, n1, n2, n3, n4])
; Key of C# minor: C#m9 -> Amaj7 -> F#m9 -> G#7sus4
; ============================================================================
; f10: Main Progression (C#m9 -> Amaj7 -> F#m9 -> G#7sus4)
f 10 0 -24 -2 \
    37  49 56 59 63 64 \
    45  52 57 61 64 68 \
    42  54 57 61 64 68 \
    44  51 56 61 63 66

; f11: Noir Swell B Progression (Emaj7 -> Badd9 -> F#m11 -> G#7sus4)
f 11 0 -24 -2 \
    40  52 59 63 68 71 \
    47  54 59 61 63 66 \
    42  54 57 59 61 64 \
    44  51 56 61 63 68

; f12: Majestic Climax Voicings (C#m9 -> Amaj7#11 -> F#m9 -> G#7sus4)
f 12 0 -24 -2 \
    37  56 61 63 64 71 \
    45  57 61 63 64 68 \
    42  54 61 64 68 69 \
    44  56 61 63 66 73

; f13: Tension Bridge (C#m9 -> G#7sus4)
f 13 0 -12 -2 \
    37  49 56 59 63 64 \
    44  51 56 61 63 66

; f14: Outro Resolution (C#m9 suspended)
f 14 0 -6 -2 \
    37  49 56 59 63 64

; ============================================================================
; GLOBAL RAIN ATMOSPHERE (fades in smoothly, fades to silence before tail)
; ============================================================================
i "RainNoirBed"  0  236  0.075  5.0  10.0

; ============================================================================
; SECTION 1: NEON RAIN INTRO (Bars 1-8, Beats 0-32, 0:00 - 0:25)
; ============================================================================
i "Macro"           0   32   0.36  0.72
i "ChordVoiceSeq"   0   32   "VoxHumana"  10  8  0.46  1650
i "RaindropArpSeq"  0   32   10  8  0.46  12  0  2.6
; Deep sub bass enters on Bar 5 (beat 16)
i "SubSwellSeq"    16   16   10  8  0.54  480  0

; ============================================================================
; SECTION 2: CS-80 BRASS THEME A (Bars 9-16, Beats 32-64, 0:25 - 0:51)
; ============================================================================
i "Macro"          32   24   0.72  1.08
i "Macro"          56    8   1.08  0.86

i "ChordVoiceSeq"  32   32   "VoxHumana"  10  8  0.56  2150
i "ChordVoiceSeq"  32   32   "SynBrass"   10  8  0.54  3300
i "SubSwellSeq"    32   32   10  8  0.68  590  0
i "RaindropArpSeq" 32   32   10  8  0.44  12  0  2.8

; Weeping CS-80 Lead Melody - Theme A (slow portamento + aftertouch vibrato)
; Bar 9-10 (C#m9): G#4 -> A4 -> G#4 -> E4
i "CS80Lead"  33.0  4.8   68  0.66  -0.12   0  0.55  3200
i "CS80Lead"  37.8  1.2   69  0.62  -0.10  68  0.22  3400
i "CS80Lead"  39.0  2.6   68  0.58  -0.08  69  0.30  2900
; Bar 11-12 (Amaj7): E4 -> G#4 -> C#5 -> B4
i "CS80Lead"  41.6  3.4   64  0.64  -0.05  68  0.42  3100
i "CS80Lead"  45.0  3.0   68  0.68   0.04  64  0.38  3500
; Bar 13-14 (F#m9): A4 -> G#4 -> F#4 -> E4
i "CS80Lead"  48.5  3.5   69  0.70   0.08  68  0.45  3700
i "CS80Lead"  52.0  2.0   68  0.64   0.10  69  0.25  3300
i "CS80Lead"  54.0  2.8   66  0.62   0.06  68  0.35  3000
; Bar 15-16 (G#7sus4): D#4 -> F#4 -> G#4 (unresolved noir sigh)
i "CS80Lead"  57.0  2.5   63  0.60   0.02  66  0.38  2900
i "CS80Lead"  59.5  4.2   68  0.66  -0.04  63  0.52  3400

; ============================================================================
; SECTION 3: HEARTBEAT NOIR SWELL B (Bars 17-28, Beats 64-112, 0:51 - 1:28)
; ============================================================================
i "Macro"          64   24   0.86  1.16
i "Macro"          88   24   1.16  0.94

; Bars 17-24: Emaj7 -> Badd9 -> F#m11 -> G#7sus4
i "ChordVoiceSeq"  64   32   "VoxHumana"  11  8  0.60  2400
i "ChordVoiceSeq"  64   32   "SynBrass"   11  8  0.60  3800
i "SubSwellSeq"    64   32   11  8  0.74  660  1
i "RaindropArpSeq" 64   32   11  8  0.48  12  1  3.0

; Bars 25-28: Return to C#m9 -> G#7sus4
i "ChordVoiceSeq"  96   16   "VoxHumana"  13  8  0.60  2300
i "ChordVoiceSeq"  96   16   "SynBrass"   13  8  0.58  3600
i "SubSwellSeq"    96   16   13  8  0.74  640  1
i "RaindropArpSeq" 96   16   13  8  0.44  12  1  2.9

; Slow colossal heartbeat TR808_BD + distant reverb-drenched TR808_SD
i "HexSeq"         64   48   "TR808_BD"   "82008002"  0.78  0.0  -0.18  0.0
i "HexSeq"         64   48   "TR808_SD"   "00800080"  0.48  0.0  -0.28  0.04
i "HexSeq"         64   48   "SnareHalo"  "00800080"  0.68  0.0  -0.25 -0.04

; CS-80 Lead - Noir Swell B Counter-Theme (soaring melancholic inquiry)
; Bar 17-18 (Emaj7): B4 -> D#5 -> E5 -> D#5
i "CS80Lead"  65.0  3.0   71  0.68   0.10  68  0.44  3600
i "CS80Lead"  68.0  3.8   75  0.72   0.12  71  0.48  4000
; Bar 19-20 (Badd9): C#5 -> B4 -> F#4
i "CS80Lead"  72.0  2.5   73  0.70   0.08  75  0.32  3800
i "CS80Lead"  74.5  3.5   71  0.66   0.04  73  0.42  3400
i "CS80Lead"  78.0  2.2   66  0.60   0.00  71  0.32  3000
; Bar 21-22 (F#m11): A4 -> B4 -> C#5 -> B4
i "CS80Lead"  81.0  2.8   69  0.68  -0.06  66  0.38  3500
i "CS80Lead"  83.8  4.0   73  0.74  -0.10  69  0.50  4100
; Bar 23-24 (G#7sus4): B4 -> G#4 -> F#4 -> G#4
i "CS80Lead"  88.0  2.4   71  0.66  -0.06  73  0.30  3600
i "CS80Lead"  90.4  5.0   68  0.68   0.00  71  0.55  3400
; Bar 25-28 (C#m9 -> G#7sus4): descending rain sigh
i "CS80Lead"  97.0  4.5   76  0.70   0.08  68  0.55  3900
i "CS80Lead" 101.5  2.5   75  0.66   0.06  76  0.28  3500
i "CS80Lead" 104.0  3.0   73  0.64   0.02  75  0.35  3300
i "CS80Lead" 107.0  4.2   68  0.58  -0.04  73  0.48  2800

; ============================================================================
; SECTION 4: QUIET RAINDROP INTERLUDE (Bars 29-36, Beats 112-144, 1:28 - 1:54)
; ============================================================================
i "Macro"         112   16   0.86  0.42
i "Macro"         128   16   0.42  0.72

; Drums & bass drop out; crystalline raindrops + whisper-soft VoxHumana choir
i "ChordVoiceSeq" 112   32   "VoxHumana"  10  8  0.46  1550
i "RaindropArpSeq" 112  32   10  8  0.54  12  0  3.2
; Subtle deep sub bass returns on Bar 33 (beat 128)
i "SubSwellSeq"   128   16   10  8  0.50  450  0

; Lone fragile CS-80 solo phrase in the rain (Bars 33-36)
i "CS80Lead" 129.0  3.8   61  0.54  -0.14   0  0.55  2500
i "CS80Lead" 132.8  2.2   63  0.56  -0.10  61  0.30  2700
i "CS80Lead" 135.0  3.0   64  0.58  -0.04  63  0.38  2900
i "CS80Lead" 138.0  2.5   68  0.62   0.04  64  0.36  3200
i "CS80Lead" 140.5  3.2   66  0.58   0.08  68  0.42  3000

; ============================================================================
; SECTION 5: MAJESTIC CLIMAX (Bars 37-52, Beats 144-208, 1:54 - 2:44)
; ============================================================================
i "Macro"         144   24   0.72  1.24
i "Macro"         168   24   1.24  1.34
i "Macro"         192   16   1.34  1.06

; Two full 8-bar cycles of majestic wide-voiced C#m9 -> Amaj7#11 -> F#m9 -> G#7sus4
i "ChordVoiceSeq" 144   64   "VoxHumana"  12  8  0.66  2600
i "ChordVoiceSeq" 144   64   "SynBrass"   12  8  0.70  4600
i "SubSwellSeq"   144   64   12  8  0.82  740  1
i "RaindropArpSeq" 144  64   12  8  0.52  12  2  3.3

; Colossal heartbeat kick + cavernous distant snare
i "HexSeq"        144   64   "TR808_BD"   "82008020"  0.86  0.0  -0.18  0.0
i "HexSeq"        144   64   "TR808_SD"   "00800080"  0.54  0.0  -0.28  0.04
i "HexSeq"        144   64   "SnareHalo"  "00800080"  0.76  0.0  -0.25 -0.04

; Climax CS-80 Lead - Cycle 1 (Bars 37-44): soaring anthem in C#m
i "CS80Lead" 145.0  3.5   68  0.72  -0.08  66  0.45  4000
i "CS80Lead" 148.5  3.5   73  0.76  -0.04  68  0.45  4400
i "CS80Lead" 152.0  4.2   75  0.78   0.02  73  0.48  4600
i "CS80Lead" 156.2  3.4   76  0.80   0.08  75  0.40  4800
i "CS80Lead" 160.0  3.0   75  0.74   0.06  76  0.35  4300
i "CS80Lead" 163.0  3.2   73  0.74   0.02  75  0.38  4100
i "CS80Lead" 166.2  2.2   71  0.70  -0.02  73  0.28  3800
i "CS80Lead" 168.4  5.8   73  0.76  -0.06  71  0.55  4300

; Climax CS-80 Lead - Cycle 2 (Bars 45-52): emotional peak up to F#5 -> E5 -> C#5
i "CS80Lead" 176.5  3.5   73  0.78  -0.08  73  0.42  4500
i "CS80Lead" 180.0  3.8   76  0.82   0.00  73  0.45  4900
i "CS80Lead" 184.0  4.5   78  0.84   0.08  76  0.50  5200
i "CS80Lead" 188.5  3.2   76  0.78   0.06  78  0.34  4600
i "CS80Lead" 192.0  3.5   75  0.76   0.02  76  0.38  4300
i "CS80Lead" 195.5  3.0   73  0.72  -0.02  75  0.36  4000
i "CS80Lead" 198.5  3.0   71  0.68  -0.06  73  0.38  3600
i "CS80Lead" 201.5  5.5   68  0.68  -0.08  71  0.55  3400

; ============================================================================
; SECTION 6: LONG MELANCHOLIC C#m9 FADE TO SILENCE (Bars 53-62, Beats 208-248)
; ============================================================================
i "Macro"         208   28   1.06  0.26

; Final lone heartbeat kick and distant thunder snare
i "TR808_BD"      208    0.9  -0.18  0.74   0.0
i "TR808_SD"      210    0.4  -0.28  0.44   0.04
i "SnareHalo"     210    0.5  -0.25  0.66  -0.04

; Long suspended C#m9 chord dissolving into the rain and hall reverb
i "ChordVoiceSeq" 208   24   "VoxHumana"  14 24  0.52  1900
i "ChordVoiceSeq" 208   16   "SynBrass"   14 16  0.48  2800
i "SubSwellSeq"   208   18   14 18  0.58  460  0
i "RaindropArpSeq" 208  20   14 20  0.40  12  0  2.5

; Final sighing CS-80 farewell phrase (E4 -> D#4 -> C#4)
i "CS80Lead"      210.0  4.2   64  0.58  -0.04  68  0.52  2800
i "CS80Lead"      214.2  3.4   63  0.52   0.00  64  0.42  2400
i "CS80Lead"      217.6  6.4   61  0.46   0.04  63  0.65  2100

; Allow full 0.93-decay hall reverb tail to fade naturally to silence
e 250
</CsScore>
</CsoundSynthesizer>
