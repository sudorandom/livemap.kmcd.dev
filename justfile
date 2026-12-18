check:
	cargo fmt --all -- --check
	cargo clippy -- -D warnings -A clippy::collapsible_if
	just viewer-check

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

site port="8788":
	cd site && npx --yes wrangler pages dev public --port "{{port}}"

snapshot out="snapshots" window="300" endpoint="http://127.0.0.1:50051":
	node viewer/scripts/snapshot.mjs --endpoint "{{endpoint}}" --window "{{window}}" --out "{{out}}"

collector:
	RUST_BACKTRACE=1 cargo run --release --bin bgp-collector -- --mmdb ./assets/dbip-city-lite-2026-03.mmdb

indexer out="data":
	RUST_LOG=info RUST_BACKTRACE=1 cargo run --bin bgp-indexer -- "{{out}}"

fauxrpc:
	fauxrpc run \
		--schema=proto \
		--addr=127.0.0.1:50051

music out="music/out":
	python3 music/render.py --in music/tracks --out "{{out}}" --force

music-upload bucket="livemap-soundtracks" out="music/out":
	python3 music/render.py --in music/tracks --out "{{out}}"
	for f in "{{out}}"/*.mp3; do npx wrangler r2 object put "{{bucket}}/$(basename "$f")" --file "$f" --content-type audio/mpeg --remote; done

music-catalog hours="7" out="/Volumes/stream/music/generated":
	python3 music/generate_catalog.py --signatures --hours "{{hours}}" --out music/build/catalog_csd
	python3 music/render.py --in music/tracks --out "{{out}}"
	python3 music/render.py --in music/build/catalog_csd --out "{{out}}"
