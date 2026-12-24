check:
	cargo fmt --all -- --check
	cargo clippy -- -D warnings -A clippy::collapsible_if
	just viewer-check
	just dashboard-check

proto:
	buf generate

test:
	cargo test
	cd viewer && mise exec -- pnpm test

viewer-install:
	cd viewer && mise exec -- pnpm install

viewer-check:
	cd viewer && mise exec -- pnpm run check

viewer-build:
	cd viewer && mise exec -- pnpm run build

viewer:
	cd viewer && mise exec -- pnpm run dev

dashboard-install:
	cd dashboard && mise exec -- pnpm install

dashboard-check:
	cd dashboard && mise exec -- pnpm run check

dashboard-build:
	cd dashboard && mise exec -- pnpm run build

dashboard:
	cd dashboard && mise exec -- pnpm run dev

site port="8788":
	cd site && npx --yes wrangler pages dev public --port "{{port}}"

snapshot out="snapshots" window="300" endpoint="http://127.0.0.1:50051":
	node viewer/scripts/snapshot.mjs --endpoint "{{endpoint}}" --window "{{window}}" --out "{{out}}"

collector:
	RUST_BACKTRACE=1 cargo run --release --bin bgp-collector -- --mmdb ./assets/dbip-city-lite-2026-03.mmdb

coordinator:
	cargo build --release --bin livemap-streamer
	RUST_LOG=info RUST_BACKTRACE=1 cargo run --release --bin livemap-coordinator -- --collector-url http://127.0.0.1:50051

coordinator-dev port="50052" mode="browser" engine="auto":
	@echo "Dashboard: http://127.0.0.1:{{port}}/"
	@echo "Hosted Viewer: http://127.0.0.1:{{port}}/viewer/"
	cargo build --bin livemap-streamer
	RUST_LOG=info RUST_BACKTRACE=1 cargo run --bin livemap-coordinator -- \
		--listen "127.0.0.1:{{port}}" \
		--public-url "http://127.0.0.1:{{port}}" \
		--collector-url http://127.0.0.1:50051 \
		--db-path db/coordinator-dev.db \
		--capture-mode "{{mode}}" \
		--capture-engine "{{engine}}"

streamer-stop:
	-pkill -f "livemap-streamer"

deploy *targets:
	bash deploy/deploy.sh {{targets}}

daily-post:
	cargo run --bin livemap-coordinator -- daily-post --dry-run

daily-timelapse hours="24":
	node scripts/daily-timelapse.mjs --endpoint http://127.0.0.1:50051 --hours "{{hours}}"

banners:
	bash branding/generate_banners.sh

indexer out="data":
	RUST_LOG=info RUST_BACKTRACE=1 cargo run --bin bgp-indexer -- "{{out}}"

fauxrpc:
	fauxrpc run \
		--schema=proto \
		--addr=127.0.0.1:50051

music out="music/out":
	python3 music/render.py --in music/tracks/ --out "{{out}}"

music-force out="music/out":
	python3 music/render.py --in music/tracks/ --out "{{out}}" --force

music-metadata out="music/out":
	python3 music/export_catalog.py --csd-dir music/tracks --mp3-dir "{{out}}"

music-upload bucket="livemap-soundtracks" out="music/out":
	python3 music/render.py --in music/tracks --out "{{out}}"
	for f in "{{out}}"/*.mp3; do npx --yes cf r2 objects put "$(basename "$f")" --bucket-name "{{bucket}}" --file "$f" --content-type audio/mpeg; done

music-catalog hours="7" out="/Volumes/stream/music/generated":
	python3 music/generate_catalog.py --signatures --hours "{{hours}}" --out music/build/catalog_csd
	python3 music/render.py --in music/tracks --out "{{out}}"
	python3 music/render.py --in music/build/catalog_csd --out "{{out}}"
