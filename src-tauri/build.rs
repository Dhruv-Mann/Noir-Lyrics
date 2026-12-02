use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    let build_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    println!("cargo:rustc-env=NOIR_LYRICS_BUILD_STAMP={build_nanos}");
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=Cargo.toml");
    tauri_build::build()
}
