# Stream Host Setup Log (Debian 13 Trixie)

Reproducible setup commands run on `dratini` (`192.168.90.114`, AMD Ryzen 7 255 / Radeon 780M, Debian 13.8 Trixie).

## 1. Passwordless sudo (run on host)

```bash
echo 'kevin ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/kevin >/dev/null \
  && sudo chmod 0440 /etc/sudoers.d/kevin \
  && sudo visudo -cf /etc/sudoers.d/kevin
```

## 2. Configure Debian 13 apt mirrors (needed after offline USB install)

The Debian DVD/USB installer disables its `cdrom:` source on finish and leaves no network mirrors.

```bash
sudo tee /etc/apt/sources.list.d/debian.sources >/dev/null <<'EOF'
Types: deb
URIs: https://deb.debian.org/debian
Suites: trixie trixie-updates
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

Types: deb
URIs: https://security.debian.org/debian-security
Suites: trixie-security
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
EOF
```

## 3. Install runtime packages and configure 24/7 headless streaming

```bash
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  ffmpeg \
  chromium \
  mesa-vulkan-drivers \
  mesa-va-drivers \
  vulkan-tools \
  vainfo \
  sqlite3 \
  curl \
  fonts-dejavu-core \
  fonts-liberation \
  sway \
  wf-recorder \
  grim \
  gstreamer1.0-tools \
  gstreamer1.0-plugins-bad

# Permanent headless access to /dev/dri/renderD128 and auto-start user services on boot
sudo usermod -aG video,render kevin
sudo loginctl enable-linger kevin

# Prevent desktop power management from suspending the box mid-broadcast
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target

# Keep TCP pacing smooth for bursty 4K RTMPS keyframes without BBRv1 ProbeRTT/rate-collapse stalls
sudo tee /etc/sysctl.d/99-livemap-net.conf >/dev/null <<'EOF'
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = cubic
net.ipv4.tcp_slow_start_after_idle = 0
fs.pipe-max-size = 4194304
EOF
sudo sysctl --system
```

## 4. Firmware update (UEFI dbx)

```bash
sudo fwupdmgr get-upgrades
sudo fwupdmgr update --assume-yes --no-reboot-check
# Takes effect on next reboot (which also refreshes user@1000 supplementary video/render groups)
```

## 5. Migrate collector and coordinator databases from previous host (`ekans`)

```bash
# On previous host: take WAL-safe SQLite backups
ssh kevin@192.168.91.51 '
  rm -rf /tmp/ekans-migrate && mkdir -p /tmp/ekans-migrate
  sqlite3 ~/livemap/db/coordinator.db ".backup /tmp/ekans-migrate/coordinator.db"
  sqlite3 ~/livemap/db/state.db ".backup /tmp/ekans-migrate/state.db"
  cp -f ~/livemap/db/city-ips.png ~/livemap/db/peering-cities.png \
        ~/livemap/db/peering-hubs.json ~/livemap/db/regional-backbone.json /tmp/ekans-migrate/
  sqlite3 /tmp/ekans-migrate/coordinator.db "DELETE FROM kv_settings WHERE key = '\''desired_running_outputs'\'';"
'

# Stream archive straight into new host ~/livemap/db/
ssh kevin@192.168.91.51 'tar -czf - -C /tmp/ekans-migrate .' \
  | ssh kevin@192.168.90.114 'mkdir -p ~/livemap/db && tar -xzf - -C ~/livemap/db'

ssh kevin@192.168.91.51 'rm -rf /tmp/ekans-migrate'
```

## 6. Cross-compile and deploy from workstation

```bash
STREAM_HOST=kevin@192.168.90.114 just deploy
# Fast coordinator/streamer-only updates later:
STREAM_HOST=kevin@192.168.90.114 just deploy coordinator streamer
```
