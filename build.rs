use std::env;
use std::fs;
use std::path::Path;

fn collect_files(base: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.path());
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            println!("cargo:rerun-if-changed={}", path.display());
            collect_files(base, &path, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(base) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                let abs_str = path
                    .canonicalize()
                    .unwrap_or(path)
                    .to_string_lossy()
                    .to_string();
                out.push((rel_str, abs_str));
            }
        }
    }
}

fn emit_static_bundle(
    dir_rel: &str,
    out_file: &str,
    fn_name: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")?;
    let dist_dir = Path::new(&manifest_dir).join(dir_rel);
    println!("cargo:rerun-if-changed={dir_rel}");

    let mut files = Vec::new();
    if dist_dir.is_dir() {
        collect_files(&dist_dir, &dist_dir, &mut files);
    }

    let out_dir = env::var("OUT_DIR")?;
    let dest = Path::new(&out_dir).join(out_file);
    let code = if files.is_empty() {
        format!("pub fn {fn_name}(_path: &str) -> Option<&'static [u8]> {{\n    None\n}}\n")
    } else {
        let mut s = format!(
            "pub fn {fn_name}(path: &str) -> Option<&'static [u8]> {{\n    match path {{\n"
        );
        for (rel, abs) in &files {
            println!("cargo:rerun-if-changed={}", abs);
            s.push_str(&format!(
                "        {:?} => Some(include_bytes!({:?})),\n",
                rel, abs
            ));
        }
        s.push_str("        _ => None,\n    }\n}\n");
        s
    };
    fs::write(dest, code)?;
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=proto/livemap/v1/livemap.proto");
    println!("cargo:rerun-if-changed=proto/summary/v1/summary.proto");
    println!("cargo:rerun-if-changed=proto/coordinator/v1/coordinator.proto");

    unsafe {
        std::env::set_var("PROTOC", protoc_bin_vendored::protoc_bin_path()?);
    }

    connectrpc_build::Config::new()
        .files(&[
            "proto/livemap/v1/livemap.proto",
            "proto/summary/v1/summary.proto",
            "proto/coordinator/v1/coordinator.proto",
        ])
        .includes(&["proto"])
        .include_file("_connectrpc.rs")
        .emit_descriptor_set("livemap_descriptor.bin")
        .compile()?;

    emit_static_bundle(
        "dashboard/dist",
        "dashboard_assets.rs",
        "get_dashboard_asset",
    )?;
    emit_static_bundle("viewer/dist", "viewer_assets.rs", "get_viewer_asset")?;

    Ok(())
}
