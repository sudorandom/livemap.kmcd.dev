# Procedural Stream Music (Csound 7)

Standard Csound 7 (`.csd` + `.inc`) synthesis library and batch mastering pipeline for generating original lo-fi, dark analog synth, progressive/deep house, and *Mr. Robot*-inspired suspense tracks for the `livemap.kmcd.dev` 24/7 BGP visualization stream.

## Architecture

- `lib/studio.inc`: Shared Csound 7 studio orchestra using standard Csound opcodes (`vco2`, `moogladder2`, `foscili`, `reverbsc`, `vdelay3`, `pinker`, `pareq`, `dcblock2`, `limit`). Includes drums (909/808/lo-fi Kick, Snare, 4-burst Clap, 6-oscillator metallic Hat, Rim, Tom, cinematic SubImpact, stereo NoiseSweep), synths (ChoralPad, TensionDrone, AnalogArp, Bass, Rhodes, GlassPluck, SynthLead, EerieStrings), and `MasterFX` (Juno BBD chorus, sidechain ducking, stereo ping-pong tape delay, Sean Costello `reverbsc` hall reverb, optional lo-fi tape wow/vinyl dust, and mastering EQ/limiter).
- `lib/sequencer.inc`: Pure Csound pattern and section sequencer instruments (`ChordPad`, `DroneBed`, `RhodesComp`, `ArpSeq`, `BassSeq`, `DrumSeq`, `ResolveEnd`) driven directly from standard `<CsScore>` tables and events.
- `tracks/*.csd`: 10 standalone, directly playable Csound `.csd` tracks (~5 minutes each plus two ~10-minute three-act suites, including 4 high-suspense tracks).
- `render.py`: Parallel multi-core Csound renderer + two-pass EBU R128 loudness mastering (`-13.5 LUFS`, true peak `<= -1.0 dBFS`) to 192 kbps 44.1 kHz stereo MP3 with full ID3v2.3 + ID3v1 tags and full-duration continuity / clean-ending verification.
- `generate_catalog.py`: Emits additional deterministic, standalone `.csd` files to scale smoothly to 5-10+ hours of varied music across all six styles.

## Usage

Requires `csound` (`brew install csound`), `python3`, and `ffmpeg` (with `libmp3lame`).

```bash
# Render all checked-in tracks/*.csd into music/out/
just music

# Render checked-in tracks directly to the stream volume
just music /Volumes/stream/music/generated

# Generate and render ~7 hours of varied Csound tracks to the stream volume
# Existing MP3s are skipped automatically unless --force is passed
just music-catalog 7 /Volumes/stream/music/generated

# Play or render any individual .csd directly with Csound
csound -odac music/tracks/Zero_Day_Intrusion.csd
csound -W -3 -o Zero_Day_Intrusion.wav music/tracks/Zero_Day_Intrusion.csd
```
