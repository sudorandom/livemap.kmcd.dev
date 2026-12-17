use super::*;

// In-memory replay measures dispatch, parsing, classification and output drain.
// No external feeds, geolocation files or persistent databases are required.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "throughput benchmark, run separately with --release"]
async fn benchmark_bgp_workers() {
    for pairs in [1, 2, 4] {
        for size in [1, 16] {
            let n = 196608 / size;
            let mut samples = Vec::new();
            for _ in 0..3 {
                let (tx, mut rx) = mpsc::channel(8192);
                let workers = BgpWorkerPool::new(
                    pairs,
                    Arc::new(Classifier::new(65536, None, None)),
                    Arc::new(Geolocation::new(vec![])),
                    tx,
                    tokio::runtime::Handle::current(),
                );
                let templates: Vec<_> = (0..4096).map(|i| update(i, size)).collect();
                let start = Instant::now();
                let input = tokio::spawn(async move {
                    for i in 0..n {
                        workers
                            .submit(RawWorkItem::RisLive(templates[i % 4096].clone()))
                            .await;
                    }
                });
                let mut received = 0;
                while rx.recv().await.is_some() {
                    received += 1;
                }
                input.await.unwrap();
                assert_eq!(received, n * size);
                samples.push(received as f64 / start.elapsed().as_secs_f64());
            }
            samples.sort_by(f64::total_cmp);
            eprintln!(
                "{pairs} pairs, {size} prefixes/update: {:.0} prefixes/s (median of three)",
                samples[1]
            );
        }
    }
}

fn update(i: usize, size: usize) -> Utf8Bytes {
    let prefixes: Vec<_> = (0..size)
        .map(|j| {
            let k = (i * size + j) % 16384;
            format!("23.{}.{}.0/24", k / 256, k % 256)
        })
        .collect();
    let data = json!({
        "host": format!("rrc{:02}", i % 16),
        "peer": "192.0.2.1",
        "peer_asn": "100",
        "type": "UPDATE",
        "timestamp": 1_700_000_000,
        "id": format!("rrc01-{i}"),
        "path": [100, 200, 300, 400],
        "announcements": [{"next_hop": "192.0.2.1", "prefixes": prefixes}]
    });
    json!({"type": "ris_message", "data": data})
        .to_string()
        .into()
}
