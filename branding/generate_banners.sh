#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/branding"
SRC_MAP="$ROOT/site/public/screenshots/live-pulses.jpg"
SRC_BACKBONE="$ROOT/site/public/screenshots/internet-backbone.jpg"

FONT_DISPLAY="/System/Library/Fonts/Supplemental/DIN Condensed Bold.ttf"
FONT_BODY="/System/Library/Fonts/Avenir Next.ttc"
FONT_MONO="/System/Library/Fonts/Menlo.ttc"

mkdir -p "$OUT"

if ! command -v magick >/dev/null 2>&1; then
  echo "ImageMagick (magick) is required." >&2
  exit 1
fi

echo "Generating YouTube Channel Banner (2560x1440, safe area 1546x423)..."
magick "$SRC_MAP" \
  -resize 2560x1440^ -gravity center -extent 2560x1440 \
  -modulate 72,115,100 \
  \( -size 2560x1440 radial-gradient:"rgba(3,6,12,0.38)-rgba(3,6,12,0.88)" \) -compose Over -composite \
  -fill "rgba(5,10,19,0.86)" -stroke "rgba(95,212,255,0.42)" -strokewidth 2 \
  -draw "roundrectangle 580,530 1980,910 18,18" \
  -fill "none" -stroke "rgba(95,212,255,0.18)" -strokewidth 1 \
  -draw "line 620,602 1940,602" \
  -fill "#5fd4ff" -stroke none \
  -draw "circle 652,568 662,568" \
  -font "$FONT_MONO" -pointsize 24 -fill "#8fdfff" -gravity NorthWest \
  -annotate +684+554 "LIVE 4K BGP TELEMETRY  ·  RIS LIVE + ROUTEVIEWS  ·  24/7 BROADCAST" \
  -font "$FONT_DISPLAY" -pointsize 138 -fill "#f4f8fd" -gravity Center \
  -annotate +0+4 "LIVEMAP.KMCD.DEV" \
  -font "$FONT_BODY" -pointsize 32 -fill "#c2d5e8" -gravity Center \
  -annotate +0+98 "Global Internet Routing, Outages, RPKI & Subsea Backbone in Real Time" \
  -font "$FONT_MONO" -pointsize 22 -fill "#9eb6cf" -gravity Center \
  -annotate +0+148 "HIJACKS   ·   ROUTE LEAKS   ·   DDOS MITIGATION   ·   FLAPS   ·   SUBMARINE CABLES" \
  "$OUT/youtube-banner.png"

echo "Generating Twitch Profile Banner (1200x480)..."
magick "$SRC_BACKBONE" \
  -resize 1200x480^ -gravity center -extent 1200x480 \
  -modulate 68,118,100 \
  \( -size 1200x480 radial-gradient:"rgba(3,6,12,0.42)-rgba(3,6,12,0.90)" \) -compose Over -composite \
  -fill "rgba(5,10,19,0.84)" -stroke "rgba(194,133,255,0.45)" -strokewidth 2 \
  -draw "roundrectangle 96,86 1104,394 16,16" \
  -fill "#c285ff" -stroke none \
  -draw "circle 136,132 144,132" \
  -font "$FONT_MONO" -pointsize 18 -fill "#d9b8ff" -gravity NorthWest \
  -annotate +160+121 "24/7 GLOBAL INTERNET ROUTING MONITOR  ·  1080P LIVE" \
  -font "$FONT_DISPLAY" -pointsize 102 -fill "#f4f8fd" -gravity Center \
  -annotate +0+2 "LIVEMAP.KMCD.DEV" \
  -font "$FONT_BODY" -pointsize 24 -fill "#c2d5e8" -gravity Center \
  -annotate +0+76 "Real-Time BGP Pulses, Outages, DDoS Mitigation & Procedural Synth Radio" \
  -font "$FONT_MONO" -pointsize 17 -fill "#8fdfff" -gravity Center \
  -annotate +0+118 "github.com/sudorandom/livemap.kmcd.dev   ·   map.kmcd.dev" \
  "$OUT/twitch-banner.png"

echo "Generating Channel Avatar (800x800)..."
magick -size 800x800 radial-gradient:"#0c1c36-#03060c" \
  -fill "none" -stroke "rgba(95,212,255,0.34)" -strokewidth 4 \
  -draw "ellipse 400,400 320,175 0,360" \
  -stroke "rgba(95,212,255,0.22)" -strokewidth 2 \
  -draw "ellipse 400,400 220,175 0,360" \
  -draw "ellipse 400,400 110,175 0,360" \
  -draw "line 80,400 720,400" \
  -draw "line 140,312 660,312" \
  -draw "line 140,488 660,488" \
  -fill "#5fd4ff" -stroke none \
  -draw "circle 290,342 302,342" \
  -fill "#ff3b4e" \
  -draw "circle 492,356 508,356" \
  -fill "#ffa033" \
  -draw "circle 382,450 395,450" \
  -fill "#c285ff" \
  -draw "circle 560,418 572,418" \
  -fill "rgba(4,9,17,0.88)" -stroke "rgba(95,212,255,0.48)" -strokewidth 3 \
  -draw "roundrectangle 110,336 690,464 18,18" \
  -font "$FONT_DISPLAY" -pointsize 92 -fill "#f4f8fd" -stroke none -gravity Center \
  -annotate +0+8 "LIVEMAP" \
  -font "$FONT_MONO" -pointsize 24 -fill "#5fd4ff" -gravity Center \
  -annotate +0+142 "KMCD.DEV" \
  "$OUT/channel-avatar.png"

echo "Generating Offline / Standby Screen (1920x1080)..."
magick "$SRC_MAP" \
  -resize 1920x1080^ -gravity center -extent 1920x1080 \
  -modulate 45,95,100 \
  \( -size 1920x1080 radial-gradient:"rgba(3,6,12,0.52)-rgba(3,6,12,0.94)" \) -compose Over -composite \
  -fill "rgba(5,10,19,0.88)" -stroke "rgba(95,212,255,0.38)" -strokewidth 2 \
  -draw "roundrectangle 410,340 1510,740 18,18" \
  -fill "#ffa033" -stroke none \
  -draw "circle 466,396 476,396" \
  -font "$FONT_MONO" -pointsize 22 -fill "#ffca7a" -gravity NorthWest \
  -annotate +494+383 "STREAM STANDBY  ·  COLLECTOR RECONNECTING OR MAINTENANCE" \
  -font "$FONT_DISPLAY" -pointsize 120 -fill "#f4f8fd" -gravity Center \
  -annotate +0-10 "LIVEMAP.KMCD.DEV" \
  -font "$FONT_BODY" -pointsize 30 -fill "#c2d5e8" -gravity Center \
  -annotate +0+74 "Live Global BGP Visualization Will Return Shortly" \
  -font "$FONT_MONO" -pointsize 22 -fill "#8fdfff" -gravity Center \
  -annotate +0+136 "Watch & listen anytime at https://livemap.kmcd.dev" \
  "$OUT/offline-screen.png"

ls -lh "$OUT"/*.png
