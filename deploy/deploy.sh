#!/usr/bin/env bash
set -euo pipefail

# Cross-compile Linux x86_64 release binaries locally in Docker and ship ONLY runtime
# binaries, music/MMDB assets, and user systemd units to the stream host (zero Rust or rsync needed on host).
#
# Usage:
#   STREAM_HOST=kevin@<ip> bash deploy/deploy.sh                      # build & deploy all 3 binaries
#   STREAM_HOST=kevin@<ip> bash deploy/deploy.sh coordinator streamer # fast deploy (skip bgp-collector rebuild/restart)
HOST="${STREAM_HOST:-kevin@192.168.90.114}"
BUILDER_IMAGE="livemap-linux-builder:amd64"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

BINS=()
RESTART_COLLECTOR=0
RESTART_COORDINATOR=0
if [ "$#" -eq 0 ]; then
  BINS=(bgp-collector livemap-coordinator livemap-streamer)
  RESTART_COLLECTOR=1
  RESTART_COORDINATOR=1
else
  for arg in "$@"; do
    case "$arg" in
      collector|bgp-collector)
        BINS+=(bgp-collector)
        RESTART_COLLECTOR=1
        ;;
      coordinator|livemap-coordinator)
        BINS+=(livemap-coordinator)
        RESTART_COORDINATOR=1
        ;;
      streamer|livemap-streamer)
        BINS+=(livemap-streamer)
        ;;
      *)
        echo "Unknown target '$arg' (expected: collector, coordinator, streamer)" >&2
        exit 1
        ;;
    esac
  done
fi

if [ "${RESTART_COORDINATOR}" -eq 1 ]; then
  if [ ! -f viewer/dist/index.html ] \
    || [ -n "$(find viewer/src viewer/index.html -newer viewer/dist/index.html 2>/dev/null)" ]; then
    echo "Building viewer bundle locally..."
    (cd viewer && pnpm run build)
  fi
  if [ ! -f dashboard/dist/index.html ] \
    || [ -n "$(find dashboard/src dashboard/index.html viewer/src/gen/coordinator/v1/coordinator_pb.ts -newer dashboard/dist/index.html 2>/dev/null)" ]; then
    echo "Building ConnectRPC dashboard bundle locally..."
    (cd dashboard && pnpm run build)
  fi
fi

if ! docker info >/dev/null 2>&1; then
  if command -v colima >/dev/null 2>&1; then
    echo "Docker daemon is not running; starting Colima..."
    colima start
  else
    echo "ERROR: Docker daemon is not running and colima was not found." >&2
    exit 1
  fi
fi

echo "Ensuring Linux x86_64 Rust builder image (${BUILDER_IMAGE})..."
docker build --platform linux/amd64 -t "${BUILDER_IMAGE}" -f deploy/Dockerfile.linux-builder deploy

BIN_ARGS=()
for b in "${BINS[@]}"; do
  BIN_ARGS+=(--bin "$b")
done
# Coordinator and streamer spend their runtime in FFmpeg/Chromium/SQLite; skipping LTO for
# coordinator/streamer-only deploys cuts cross-link time from ~15 min down to ~30 seconds.
LTO_ENV=()
if [ "${RESTART_COLLECTOR}" -eq 0 ]; then
  LTO_ENV=(-e CARGO_PROFILE_RELEASE_LTO=off)
fi

echo "Cross-compiling Linux x86_64 release binaries (${BINS[*]})..."
mkdir -p "${REPO_ROOT}/target-linux-out"
docker run --rm --platform linux/amd64 \
  -v "${REPO_ROOT}:/work" \
  -v "livemap-cargo-registry:/usr/local/cargo/registry" \
  -v "livemap-cargo-git:/usr/local/cargo/git" \
  -v "livemap-linux-target:/cargo-target" \
  -w /work \
  -e CARGO_TARGET_DIR=/cargo-target \
  ${LTO_ENV[@]+"${LTO_ENV[@]}"} \
  "${BUILDER_IMAGE}" \
  bash -euo pipefail -c '
    cargo build --release "$@"
    for bin in "$@"; do
      [ "$bin" = "--bin" ] && continue
      cp "/cargo-target/release/${bin}" "/work/target-linux-out/${bin}"
      strip "/work/target-linux-out/${bin}" || true
    done
  ' -- "${BIN_ARGS[@]}"

echo "Preparing directories on ${HOST}..."
ssh "${HOST}" 'mkdir -p ~/.local/bin ~/.config/systemd/user ~/livemap/db ~/livemap/assets ~/livemap/music/out ~/livemap/music/tracks'

echo "Uploading Linux x86_64 binaries (${BINS[*]}) and systemd units to ${HOST}..."
COPYFILE_DISABLE=1 tar -czf - \
  -C "${REPO_ROOT}/target-linux-out" "${BINS[@]}" \
  -C "${REPO_ROOT}/deploy" livemap-collector.service livemap-streamer.service livemap-coordinator.service \
  | ssh "${HOST}" "
    set -euo pipefail
    tmp=\$(mktemp -d)
    trap 'rm -rf \"\$tmp\"' EXIT
    tar -xzf - -C \"\$tmp\"
    for bin in ${BINS[*]}; do
      install -m 0755 \"\$tmp/\$bin\" \"\$HOME/.local/bin/\${bin}.new\"
      mv -f \"\$HOME/.local/bin/\${bin}.new\" \"\$HOME/.local/bin/\${bin}\"
    done
    cp \"\$tmp\"/livemap-*.service \"\$HOME/.config/systemd/user/\"
  "

# Upload latest MMDB file only if missing or size changed on host
latest_mmdb=$(ls -1t assets/dbip-city-lite-*.mmdb 2>/dev/null | head -n 1 || true)
if [ -n "${latest_mmdb}" ]; then
  mmdb_base="$(basename "${latest_mmdb}")"
  local_size="$(stat -f%z "${latest_mmdb}" 2>/dev/null || stat -c%s "${latest_mmdb}")"
  remote_size="$(ssh "${HOST}" "stat -c%s \"\$HOME/livemap/assets/${mmdb_base}\" 2>/dev/null || echo 0")"
  if [ "${local_size}" != "${remote_size}" ]; then
    echo "Uploading ${mmdb_base} (${local_size} bytes)..."
    COPYFILE_DISABLE=1 tar -cf - -C assets "${mmdb_base}" | ssh "${HOST}" 'tar -xf - -C ~/livemap/assets'
  else
    echo "MMDB ${mmdb_base} already up to date on ${HOST}."
  fi
  ssh "${HOST}" "ln -sfn '${mmdb_base}' ~/livemap/assets/dbip-city-lite.mmdb"
else
  echo "WARNING: No local assets/dbip-city-lite-*.mmdb found; geolocation will be disabled." >&2
fi

# Sync music tracks/metadata only if missing or count differs
local_mp3_count=$(ls -1 music/out/*.mp3 2>/dev/null | wc -l | tr -d ' ')
remote_mp3_count=$(ssh "${HOST}" 'ls -1 ~/livemap/music/out/*.mp3 2>/dev/null | wc -l | tr -d " "')
if [ "${local_mp3_count}" -gt 0 ] && [ "${local_mp3_count}" != "${remote_mp3_count}" ]; then
  echo "Uploading ${local_mp3_count} soundtrack MP3s and .csd metadata..."
  COPYFILE_DISABLE=1 tar -cf - music/out music/tracks | ssh "${HOST}" 'tar -xf - -C ~/livemap'
elif [ -d music/tracks ]; then
  echo "Soundtracks (${remote_mp3_count} MP3s) already present on ${HOST}; syncing .csd metadata..."
  COPYFILE_DISABLE=1 tar -cf - music/tracks | ssh "${HOST}" 'tar -xf - -C ~/livemap'
fi

echo "Activating systemd user services on ${HOST}..."
ssh "${HOST}" bash -s -- "${RESTART_COLLECTOR}" "${RESTART_COORDINATOR}" <<'EOF'
set -euo pipefail
RESTART_COLLECTOR="$1"
RESTART_COORDINATOR="$2"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "WARNING: ffmpeg not found in PATH on $(hostname)" >&2
fi
if ! command -v google-chrome >/dev/null 2>&1 && ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  echo "WARNING: google-chrome/chromium not found in PATH on $(hostname)" >&2
fi

if command -v loginctl >/dev/null 2>&1; then
  loginctl enable-linger "$USER" 2>/dev/null || true
fi

systemctl --user daemon-reload
systemctl --user enable livemap-collector.service livemap-streamer.service livemap-coordinator.service

systemctl --user start livemap-collector.service livemap-streamer.service livemap-coordinator.service
if [ "${RESTART_COLLECTOR}" -eq 1 ]; then
  systemctl --user restart livemap-collector.service
fi
if [ "${RESTART_COORDINATOR}" -eq 1 ]; then
  systemctl --user restart livemap-coordinator.service
fi

sleep 2
systemctl --user status livemap-collector.service livemap-streamer.service livemap-coordinator.service --no-pager || true
EOF
