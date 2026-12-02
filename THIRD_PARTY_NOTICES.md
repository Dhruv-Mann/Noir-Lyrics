# Third-Party Notices

Noir-Lyrics incorporates or communicates with the following open-source software, fonts, and public services.

## Rust Dependencies (`src-tauri/Cargo.toml`)
- **tauri** / **tauri-build** / **tauri-plugin-opener** / **tauri-plugin-single-instance** — Apache-2.0 OR MIT
- **windows** (`windows-rs` 0.58) — MIT OR Apache-2.0
- **serde** / **serde_json** — MIT OR Apache-2.0
- **tokio** — MIT
- **reqwest** (with `rustls-tls`) — MIT OR Apache-2.0
- **rusqlite** (`bundled` SQLite, Public Domain) — MIT
- **base64** — MIT OR Apache-2.0

## JavaScript / Frontend Dependencies (`package.json`)
- **react** / **react-dom** — MIT
- **three** — MIT
- **@react-three/fiber** — MIT
- **@react-three/drei** — MIT
- **framer-motion** — MIT
- **lucide-react** — ISC
- **tailwindcss** / **@tailwindcss/vite** — MIT
- **@tauri-apps/api** / **@tauri-apps/plugin-opener** — Apache-2.0 OR MIT

## Public Lyric Data Providers (Online Lookups Only)
Noir-Lyrics does not redistribute copyrighted lyric databases; timed lyrics are queried dynamically on user playback from:
- **LRCLIB** (`lrclib.net`)
- **LyricsPlus** mirrors
- **Karalyr** (`karalyr.com`)
- **NetEase Cloud Music** public lyric search endpoints

## Typography Fallbacks
System-installed typography stacks only (zero external font CDN requests): Cormorant Garamond / Georgia / Palatino Linotype serif display faces; Inter / Segoe UI sans-serif; JetBrains Mono / Cascadia Code / Consolas monospace faces.

## Platform Compatibility Notice
Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.
