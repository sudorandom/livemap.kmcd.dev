fn main() -> Result<(), Box<dyn std::error::Error>> {
    unsafe {
        std::env::set_var("PROTOC", protoc_bin_vendored::protoc_bin_path()?);
    }

    connectrpc_build::Config::new()
        .files(&[
            "proto/livemap/v1/livemap.proto",
            "proto/summary/v1/summary.proto",
        ])
        .includes(&["proto"])
        .include_file("_connectrpc.rs")
        .emit_descriptor_set("livemap_descriptor.bin")
        .compile()?;

    Ok(())
}
