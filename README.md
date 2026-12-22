# livemap.kmcd.dev

Real-time global BGP visualization and 24/7 broadcast platform for 1080p and 4K live streams. A Rust collector ingests tens of thousands of BGP updates per second from RIPE RIS Live and RouteViews, and a raw WebGL2 frontend renders them over a live Mollweide world map.

![Live global BGP map](docs/screenshots/live-map.jpg)

## Components

- **Collector (`src/main.rs`, `bgp-collector`):** Ingests live BGP streams from RIPE RIS Live and RouteViews, classifies hijacks, route leaks, outages, link flaps, path hunting, and DDoS blackholing, polls Cloudflare Radar and CISA KEV, and serves ConnectRPC on port `50051`.
- **Viewer (`viewer/`):** React + TypeScript + raw WebGL2 frontend (no mapping or 3D libraries). Renders an analytical inverse-Mollweide elevation/bathymetry map, solar day/night terminator, submarine cables, GPU-instanced event pulses with bloom, and rotating telemetry panels.
- **Coordinator & Dashboard (`src/coordinator/`, `dashboard/`):** Control plane, SQLite state store, OAuth/platform sync, chat integration, and live broadcast dashboard on port `50052`.
- **Media Plane (`src/streamer/`, `livemap-streamer`):** Detached headless Wayland DMA-BUF / Chrome CDP capture daemon, crossfading soundtrack mixer, VA-API H.264 encoder, and RTMP/RTMPS output pipeline on port `50053`.
- **Landing Site (`site/`):** Public Cloudflare Pages site for `livemap.kmcd.dev`.

## Views

### Anomaly & Outage Callouts

![BGP anomalies and outage callouts](docs/screenshots/map-alerts.jpg)

### Broadcast Control Dashboard

![Broadcast coordinator dashboard](docs/screenshots/dashboard.jpg)

## Running Locally

Tools (`rust`, `node`, `pnpm`, `buf`, `just`) are managed with `mise`:

```bash
mise install
just viewer-install
just dashboard-install
```

Start the collector:

```bash
just collector
# Optional: enable Cloudflare Radar outages
CLOUDFLARE_API_TOKEN=your_token just collector
```

Start the viewer (`http://127.0.0.1:5173/`):

```bash
just viewer
```

Or run the full coordinator + dashboard + hosted viewer (`http://127.0.0.1:50052/`):

```bash
just coordinator-dev
```

## Viewer Parameters & Hotkeys

- `?endpoint=http://127.0.0.1:50051` sets the ConnectRPC collector URL.
- `?demo=1` runs an offline simulation stream.
- `?layout=vertical` switches to the 9:16 vertical broadcast layout.
- `?slide=states` pins a lower-third panel (`disruptions`, `warnings`, `states`, `flappiest`, `ddos`, `vulnerabilities`, `countries`, `rpki`, `ipv6`, `backbone`).
- `?hideUi=1` or `?minimalUi=1` hides or simplifies HUD overlays.
- `?solar=0` disables day/night solar shading.

Hotkeys: `M` Minimal HUD | `H` Hide HUD | `N` Next Panel | `E` Elevation Preset | `C` Submarine Cables | `S` Solar Shading | `D` Demo Mode

## Checks & Tests

```bash
just check
just test
```
