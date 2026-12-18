# livemap.kmcd.dev

A real-time BGP visualization platform designed for 1080p and 4K live streaming. It ingests thousands of global BGP updates per second in Rust and renders them over an elevation and bathymetry Mollweide map in a GPU-accelerated WebGL2 frontend over the Connect protocol.

## Architecture

- **Collector (`src/` - Rust):** Consumes live BGP streams from RIPE RIS Live (WebSocket) and RouteViews (Kafka), runs real-time anomaly classification, RPKI validation, and Cloudflare Radar outage polling, and serves Connect, gRPC, and gRPC-Web (with CORS) via `connectrpc` on port `50051`.
- **Live Stream Viewer (`viewer/` - Vite + React + TypeScript + WebGL2):** Non-interactive broadcast display connecting via the Connect protocol (`@connectrpc/connect-web`). Renders real-time land topography, ocean bathymetry, a solar day/night terminator, submarine cables from `map.kmcd.dev`, up to 32,768 GPU-instanced additive pulses in a single draw call, and separable optical bloom.
- **Landing Site (`site/` - Cloudflare Pages):** Stream landing page at `livemap.kmcd.dev` with live YouTube status checks and map captures.

## Key Features

- **Land Elevation & Ocean Bathymetry:** Per-pixel analytical inverse Mollweide projection with real-time directional hillshading, hypsometric elevation ramps, ocean depth contours, and a live solar day/night terminator.
- **Submarine Cable Network:** 609 active fiber-optic submarine cables and 1,780 landing points from `data.map.kmcd.dev/all_cables.json` rendered directly in WebGL2.
- **Real-Time Anomaly & Outage Tracking:** Detects Hijacks, Route Leaks, Outages, Link Flaps, Path Hunting, and DDoS Mitigation, paired with direct Cloudflare Radar outage polling and on-map beacons.
- **Dual-Protocol RPKI Telemetry:** Live IPv4 and IPv6 RPKI validation meters plus rolling convergence rate sparklines and Tier-1 upstream transit insights.
- **Jitter Smoothing & Sleep Recovery:** Desynchronized smoothing queue absorbs network bursts and recovers cleanly from sleep or tab throttling.

## Running Locally

Tools (`rust`, `node`, `pnpm`, `buf`, `just`) are managed via `mise`:

```bash
mise install
just viewer-install
```

### 1. Start the Collector (Rust)

```bash
# Basic local run
just collector

# With Cloudflare Radar outages enabled
CLOUDFLARE_API_TOKEN=your_token just collector
```

The collector listens on `127.0.0.1:50051` for Connect, gRPC, and gRPC-Web requests. Use `--cors-origin` to restrict browser origins in production.

#### Collector tuning

`--bgp-workers N` runs N parser threads and N classification threads. The default is two pairs, with a supported range of 1–8. Parsers take up to 128 available messages at once, splitting batches above 64 KiB between messages. Each prefix goes to one worker, which reads the batches in arrival order. The queues are bounded, so a hot prefix or slow batch can still back up ingestion. Watch the raw queue depth and source lag in the ten-second ingest log.

Compare one, two and four worker pairs with the synthetic RIS benchmark. It checks the number of delivered prefixes and prints median throughput over three runs. It excludes network I/O, database writes and geolocation files.

```bash
cargo test --release --bin bgp-collector benchmark_bgp_workers -- --ignored --nocapture
```

#### Reading the numbers

- Active country-wide alerts draw a red outline and fill over the affected country. Their cards point to the country even when a network also reports a city. Alerts without a known location still get a card without a connector.
- Regional volatility rises from green through orange to red. Grey indicates missing data.
- Purple shields show BGP blackholing requests associated with DDoS mitigation. The collector looks for the BLACKHOLE community (`65535:666`) on IPv4 /24 or more specific routes and IPv6 /48 or more specific routes. It also recognizes provider-specific `ASN:666` tags on host routes. A request alone cannot confirm an attack and does not increase the alert count.
- The Exploited CVEs panel shows additions to [CISA’s Known Exploited Vulnerabilities catalog](https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json) today and yesterday in UTC. It uses the catalog's `dateAdded` field, which can be later than the original CVE publication date. The panel shows up to four entries with the highest CVSS base scores from [NVD](https://nvd.nist.gov/developers/vulnerabilities). Newer catalog additions break ties. It uses the newest available CVSS version and prefers primary assessments within that version. Unscored entries sort last. The collector checks every 30 minutes and retries after five minutes if CISA is unavailable. The panel stays in rotation when the weekly chart is available, even on days without new entries.
- On the Exploited CVEs panel, the stacked bars below the summary show weekly catalog additions over the 12 months ending on the last successful refresh. Weeks start on Monday in UTC and include weekend reports. The first and last bars can represent partial weeks. Each bar groups CVEs by score (9–10, 7–8.9, or below 7). Grey segments represent unscored CVEs. The collector refreshes older scores daily and checks recent and unscored CVEs on every successful catalog poll. It sends weekly counts for the chart and individual CVEs only for today and yesterday.
- The DDoS Mitigation panel counts distinct origin ASNs and prefixes over five minutes. The tag chart groups prefixes by the standard [BLACKHOLE community](https://datatracker.ietf.org/doc/html/rfc7999) alone, another `ASN:666` tag alone, or both observed during the window. Other `:666` tags are a heuristic restricted to host routes. These counts describe observed requests. The feeds cannot establish whether a network dropped traffic or used another defense.
- The target chart splits the same prefixes into single IPs (IPv4 /32 or IPv6 /128) and larger address blocks. Each chart counts a prefix once across all peers and origin ASNs. Both charts cover the entire map and update as observations arrive or expire.
- Each country card shows distinct prefixes, single IPs, address blocks and the networks announcing them. The collector uses the prefix’s geolocation. One ASN may appear in several countries. Prefixes without a country count under **Unknown country**. Each card lists up to three ASNs ranked by distinct prefixes in that country and shows how many more contributed.
- The map fills the top and bottom rows before using the Pacific margins. If space runs out, countries with the most prefixes get labels first. Shields use country centroids. The viewer omits long connectors and leaves countries without coordinates unpinned. Other live panels show up to 16 network shields without labels or lines.
- A flap counts when two collectors have each seen three withdrawal and return cycles for the same prefix and origin within 180 seconds. Both must see another withdrawal before the next count. Reports in the same second count at most once per prefix.
- The Flappiest Networks panel and country cards require at least 30 confirmed flaps per origin ASN in the last 30 minutes, including at least five in the last five minutes. Both rolling windows count flaps across the network’s prefixes. A network drops out when either count falls below its minimum. The map assigns each ASN and all its flaps to the country of its busiest flapping prefix. Each card shows the network count and five-minute flap total, including qualifying networks outside the top three. It lists the three networks with the most flaps in that country and their five-minute counts. **Unknown country** collects networks whose busiest prefix has no country. When space runs out, countries with the most networks get cards first.
- The leaderboard ranks by the five-minute count and uses the daily count to break ties. The BGP State panel still reports individual link flap events. The displayed prefix is the network's busiest one over five minutes. Legacy recovery counts are excluded, so the first upgrade starts with an empty leaderboard.
- Alerts compare distinct affected prefixes in the last completed 60 seconds with the preceding four minutes. They require at least two prefixes, a positive increase over the rounded-up mean, a score of at least one standard deviation (with a one-prefix floor), and the impact threshold for their scope. The viewer omits the percentage when the baseline is zero.
- `GetRecentAlerts` with `live_only = true` returns the latest observations from the last three minutes. The default request keeps the indexer's daily top ten per classification, using four-hour peaks per target.

### 2. Start the Broadcast Viewer (WebGL2)

```bash
just viewer
```

Open `http://localhost:5173/` (or add as an OBS Browser Source at `1920x1080` or `3840x2160`).

Once BGP State Breakdown and another panel are available, automatic rotation alternates between BGP State Breakdown and the next available panel. Each turn lasts 24 seconds in live mode or 16.8 seconds in the demo, plus a short transition. Other panels take turns in order, skipping missing data. Alerts stay on the map without restarting the panel timer.

### OBS Browser Source Parameters

- `?endpoint=http://127.0.0.1:50051` - ConnectRPC backend URL
- `?demo=1` - Offline simulation stream for layout tuning
- `?slide=states` - Pin a lower-third panel (`disruptions`, `warnings`, `states`, `flappiest`, `ddos`, `vulnerabilities`, `countries`, `rpki`, `ipv6`, `backbone`)
- `?hideUi=1` / `?minimalUi=1` - Hide or simplify HUD overlays
- `?solar=0` - Disable the live day/night solar shading

### Producer Hotkeys

`M` Minimal HUD | `H` Hide HUD | `N` Next Panel | `E` Cycle Elevation Preset | `C` Cycle Submarine Cables | `S` Toggle Solar Shading | `D` Toggle Demo Simulation

## Development Checks

```bash
just check
just test
```
