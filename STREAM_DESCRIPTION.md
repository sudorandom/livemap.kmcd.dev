This is a live 4K map of BGP routing updates across the global internet.

BGP (Border Gateway Protocol) is how the 80,000+ independent networks on the internet tell each other where to send traffic. Every pulse on the screen is a real announcement, withdrawal, or route change pulled live from RIPE NCC's RIS Live and University of Oregon's RouteViews collectors.

Interactive submarine cable and IXP map:
https://map.kmcd.dev/

WHAT THE PULSES MEAN
Incoming updates get classified in real time by routing behavior, color, and shape:

- Red: Critical events. Potential BGP hijacks (starburst), route leaks (diamond), bogons, and sustained prefix outages (expanding rings).
- Orange: Link flaps. Routes bouncing up and down from bad configs or flaky links, which forces routers everywhere to recalculate.
- Purple: Path hunting and DDoS mitigation. Routers testing alternate paths while the routing table settles (rings), or traffic getting steered through DDoS scrubbing centers and blackhole routes (shields).
- Blue: Routine routing table updates and background chatter.

MAP LAYERS & LIVE ALERTS
The base map draws global elevation, ocean depth, over 600 submarine fiber cables from map.kmcd.dev, and live day/night shading with city IP density glowing on the night side.

- Red pins mark verified outages and traffic drops from Cloudflare Radar (cable cuts, power failures, cyberattacks, or regional shutdowns).
- Yellow pins mark automated alerts spotted directly in the live BGP feeds, like possible hijacks, route leaks, or sudden prefix drops.

ROTATING PANELS & MAP LENSES
The bottom deck cycles through live views of the routing table. Every few minutes, the map switches into a country or backbone lens to match the panel on screen:

- BGP State Breakdown: Live message rates, ASNs, IPv4/IPv6 counts by category, and live feed throughput.
- Active Disruptions & BGP Alerts: Ongoing Cloudflare Radar outages and live BGP warnings on the map.
- Flappiest Networks: The networks and prefixes bouncing the hardest right now, plus 24-hour flap churn.
- DDoS Mitigation: Active BGP blackhole requests (65535:666 and provider :666 tags), target scope, and 24-hour mitigation trends.
- Exploited CVEs: Recent additions to the CISA Known Exploited Vulnerabilities catalog scored by NVD CVSS alongside a 12-month weekly chart.
- Regional Volatility: Country map showing where routing churn is spiking, with 24-hour best/worst regions and trendline.
- RPKI Route Security: Country map of cryptographic route validation, live IPv4 and IPv6 meters (Green = Valid, Red = Invalid, Grey = Unsigned), and 24-hour validation trends.
- IPv6 Adoption: Country map of IPv6 prefix share across the global routing table and 24-hour share trend.
- Internet Backbone: Subsea cable cutaway, regional peering hubs (IXPs), Tier-1 transit carriers, and global backbone totals.

WHY DOES THE WHOLE MAP FLASH PURPLE?
Occasionally a huge wave of purple pulses rolls across the whole map at once. Usually that means a major transit link or backbone router just went down. Thousands of networks lose their normal route at the same moment, so routers all over the world try backup paths until the table settles down again.

TECHNICAL STACK
- Output: 3840x2160 (4K) @ 30fps, Mollweide projection
- Data sources: RIPE NCC RIS Live, RouteViews (Kafka BMP), Cloudflare Radar, map.kmcd.dev
- Collector: Rust backend streaming over ConnectRPC
- Viewer: GPU-accelerated WebGL2 + React + TypeScript

LINKS
Source code (open source): https://github.com/sudorandom/livemap.kmcd.dev
Interactive cables & IXPs map: https://map.kmcd.dev/
Technical writeup: https://kmcd.dev/posts/live-internet-map/
RIPE RIS Live: https://ris-live.ripe.net/
RouteViews: https://www.routeviews.org/
Cloudflare Radar: https://radar.cloudflare.com/

MUSIC
The background music is procedural ambient, chill beats, lo-fi, smooth jazz, deep house, and dark synth synthesized with Csound 7. Stream or download every track at https://livemap.kmcd.dev/#soundtracks, or inspect the Csound scripts in the music/ folder on GitHub.

#BGP #Internet #Networking #Visualization #Cybersecurity #DataViz #4K #LiveStream #RPKI #IPv6
