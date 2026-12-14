# livemap.kmcd.dev

A real-time BGP visualization platform designed for 1080p and 4K live streaming. It ingests thousands of global BGP updates per second in Rust and renders them over an elevation and bathymetry Mollweide map in a GPU-accelerated WebGL2 frontend over the Connect protocol.

## Architecture

- **Collector (`src/` - Rust):** Consumes live BGP streams from RIPE RIS Live (WebSocket) and RouteViews (Kafka), runs real-time anomaly classification, RPKI validation, and Cloudflare Radar outage polling, and serves Connect, gRPC, and gRPC-Web (with CORS) via `connectrpc` on port `50051`.
- **Live Stream Viewer (`viewer/` - Vite + React + TypeScript + WebGL2):** Non-interactive broadcast display connecting via the Connect protocol (`@connectrpc/connect-web`). Renders real-time land topography, ocean bathymetry, a solar day/night terminator, submarine cables from `map.kmcd.dev`, up to 32,768 GPU-instanced additive pulses in a single draw call, and separable optical bloom.
- **Guide Site (`web/` - Astro):** Companion interactive BGP explainer and report card at `bgp.kmcd.dev`.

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

### 2. Start the Broadcast Viewer (WebGL2)

```bash
just viewer
```

Open `http://localhost:5173/` (or add as an OBS Browser Source at `1920x1080` or `3840x2160`).

### OBS Browser Source Parameters

- `?endpoint=http://127.0.0.1:50051` - ConnectRPC backend URL
- `?demo=1` - Offline simulation stream for layout tuning
- `?tour=auto` - Periodic regional camera flyovers (`?tour=smart` glides to major new alerts)
- `?region=eu` - Pin a regional zoom (`na`, `sa`, `eu`, `apac`)
- `?hideUi=1` / `?minimalUi=1` - Hide or simplify HUD overlays
- `?solar=0` - Disable the live day/night solar terminator

### Producer Hotkeys

`M` Minimal HUD | `H` Hide HUD | `T` Toggle Regional Tour | `N` Next Region | `E` Cycle Elevation Preset | `C` Cycle Submarine Cables | `S` Toggle Solar Terminator | `D` Toggle Demo Simulation

## Development Checks

```bash
just check
just test
```
