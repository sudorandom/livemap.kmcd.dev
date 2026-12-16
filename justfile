check:
	cargo fmt --all -- --check
	cargo clippy -- -D warnings -A clippy::collapsible_if
	just web-check
	just viewer-check

test:
	cargo test

web-install:
	cd web && mise exec -- pnpm install

web-check:
	cd web && mise exec -- pnpm run astro sync
	cd web && mise exec -- pnpm run check

web-dev:
	cd web && mise exec -- pnpm run dev

viewer-install:
	cd viewer && mise exec -- pnpm install

viewer-check:
	cd viewer && mise exec -- pnpm run check

viewer-build:
	cd viewer && mise exec -- pnpm run build

viewer:
	cd viewer && mise exec -- pnpm run dev

snapshot out="snapshots" window="300" endpoint="http://127.0.0.1:50051":
	node viewer/scripts/snapshot.mjs --endpoint "{{endpoint}}" --window "{{window}}" --out "{{out}}"

collector:
	RUST_BACKTRACE=1 cargo run --release --bin bgp-collector -- --mmdb ./assets/dbip-city-lite-2026-03.mmdb

indexer:
	RUST_LOG=info RUST_BACKTRACE=1 cargo run --bin bgp-indexer -- ./web/public/data

fauxrpc:
	fauxrpc run \
		--schema=proto \
		--addr=127.0.0.1:50051

music out="music/out":
	python3 music/render.py --in music/tracks --out "{{out}}" --force

music-catalog hours="7" out="/Volumes/stream/music/generated":
	python3 music/generate_catalog.py --signatures --hours "{{hours}}" --out music/build/catalog_csd
	python3 music/render.py --in music/tracks --out "{{out}}"
	python3 music/render.py --in music/build/catalog_csd --out "{{out}}"
