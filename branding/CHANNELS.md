# YouTube & Twitch Channel Branding and Metadata

Assets in this folder are generated from real 4K captures via `bash branding/generate_banners.sh`:

- `branding/youtube-banner.png` (`2560x1440`, key copy centered in the `1546x423` safe area)
- `branding/twitch-banner.png` (`1200x480`)
- `branding/channel-avatar.png` (`800x800`)
- `branding/offline-screen.png` (`1920x1080`)
- `branding/metadata.json` (structured copy, tags, and panel definitions consumed by the coordinator)

## YouTube Channel

**Channel Name:** Live Internet Map (livemap.kmcd.dev)
**Handle:** `@livemap-kmcd` (or preferred channel handle)
**Category:** Science & Technology

**Default Live Stream Title:**
`Live 4K Global Internet Map | Real-Time BGP Routing, Outages & DDoS Signals`

**Channel About Description:**
Real-time 4K visualization of global BGP routing updates from RIPE RIS Live and RouteViews. Watch live internet outages, route leaks, potential BGP hijacks, link flaps, DDoS blackhole mitigations, RPKI validation, IPv6 adoption, and CISA Known Exploited Vulnerabilities over a GPU-rendered Mollweide world map with procedural Csound 7 background music.

Links:
- Website & Soundtracks: https://livemap.kmcd.dev/
- Interactive Submarine Cables & IXPs: https://map.kmcd.dev/
- Source Code: https://github.com/sudorandom/livemap.kmcd.dev
- Technical Writeup: https://kmcd.dev/posts/live-internet-map/

**YouTube Tags:**
`BGP`, `internet map`, `live internet map`, `networking`, `cybersecurity`, `data visualization`, `4K livestream`, `RPKI`, `IPv6`, `submarine cables`, `DDoS mitigation`, `internet outages`, `Cloudflare Radar`, `RIPE RIS`, `RouteViews`, `ambient synth`, `lo-fi radio`

## Twitch Channel

**Category:** Science & Technology
**Default Stream Title:**
`24/7 Live Global Internet Map | Real-Time BGP Routing, Outages & Procedural Synth`

**Bio (under 300 chars):**
24/7 live map of global BGP routing updates from RIPE RIS Live and RouteViews. Tracks outages, route leaks, link flaps, DDoS blackholing, RPKI security, and CISA exploited CVEs over a WebGL2 world map with original Csound 7 music.

**Twitch Tags:**
`BGP`, `Networking`, `Cybersecurity`, `DataViz`, `OpenSource`, `Rust`, `WebGL`, `LoFi`, `Synth`, `24x7`

### Twitch About Panels

1. **What Am I Watching?**
   Every pulse on the map is a live BGP routing update from RIPE NCC RIS Live and University of Oregon RouteViews. Red marks hijacks, route leaks, and sustained outages. Orange marks link flaps. Purple rings mark path hunting, and purple shields mark BGP blackhole DDoS mitigations. Blue shows routine routing table chatter.

2. **Rotating Telemetry Panels**
   The lower deck cycles between BGP State Breakdown, Flappiest Networks, DDoS Mitigation, Exploited CVEs (CISA KEV + NVD CVSS), Regional Volatility, RPKI Route Security, IPv6 Adoption, and the Internet Backbone cutaway.

3. **Music & Soundtracks**
   All background music is synthesized procedurally in Csound 7 across ambient, chill beats, lo-fi, smooth jazz, deep house, and dark synth styles. Stream or download the full catalog at https://livemap.kmcd.dev/#soundtracks.

4. **Open Source & Links**
   Built in Rust, TypeScript, WebGL2, and ConnectRPC.
   - Website: https://livemap.kmcd.dev/
   - Cables & IXPs Map: https://map.kmcd.dev/
   - GitHub: https://github.com/sudorandom/livemap.kmcd.dev
