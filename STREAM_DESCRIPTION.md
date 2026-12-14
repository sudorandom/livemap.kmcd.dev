Live map of global BGP routing updates as they happen.

BGP (Border Gateway Protocol) is how networks across the internet tell each other where to send traffic. Every pulse on the map is a live routing update, withdrawal, or route change pulled from RIPE NCC's RIS Live and University of Oregon's RouteViews collectors.

Companion site with daily summaries and BGP explainers:
https://bgp.kmcd.dev/

WHAT THE COLORS MEAN
Incoming updates are classified by routing behavior:

- Red: Critical events. Potential hijacks, route leaks, bogons, and sustained prefix outages.
- Orange: Link flaps. Routes repeatedly bouncing up and down due to unstable links or bad configs.
- Purple: Path hunting and DDoS mitigation. Routers exploring backup paths during convergence, or traffic getting redirected to scrubbing centers.
- Blue: Normal background discovery and routing table chatter.

MAP OVERLAYS
The base map renders global land and ocean elevation alongside submarine fiber cables from https://map.kmcd.dev/ and the current day/night solar line. Verified internet outages and traffic anomalies from Cloudflare Radar are pinned directly on the map as they are reported.

RPKI VALIDATION BARS
RPKI lets networks cryptographically sign which Autonomous Systems are allowed to announce a given IP range. The status bars track the current IPv4 and IPv6 split:

- Green: Valid (signed and matches the origin ASN).
- Red: Invalid (mismatch, often a misconfiguration or hijack).
- Grey: Not found (no ROA published yet). Most of the routing table still sits here or only recently started adopting RPKI.

SUDDEN WAVES OF PURPLE
Every so often a wave of purple pulses sweeps across the whole map at once. That usually means a major transit link or backbone router dropped and routers worldwide are cycling through backup paths until the table settles again.

ROUTING BEACONS
The collector also watches RIPE routing beacons, which are test prefixes announced and withdrawn on a fixed schedule to measure global propagation delay:
https://ris.ripe.net/docs/routing-beacons/

STACK
- Data sources: RIPE NCC RIS Live, RouteViews Kafka BMP, Cloudflare Radar, map.kmcd.dev cables
- Backend: Rust collector streaming over ConnectRPC
- Frontend: WebGL2 + React + TypeScript (Mollweide projection)
- Stream output: 3840x2160 @ 30fps

LINKS
Source code: https://github.com/sudorandom/livemap.kmcd.dev
Technical writeup: https://kmcd.dev/posts/live-internet-map/
RIS Live: https://ris-live.ripe.net/
Companion site: https://bgp.kmcd.dev/

MUSIC
Ambient and lo-fi tracks from https://freetouse.com/music

#BGP #Internet #Networking #Visualization #Cybersecurity #DataViz #4K #LiveStream #Technology #RPKI
