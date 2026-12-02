# How Noir-Lyrics Works — Architecture & Tech Stack Guide

Noir-Lyrics is split into two cooperating layers: a **native Rust backend** (talking to Windows/macOS media APIs, Spotify OAuth, LRCLIB, and SQLite) and a **GPU-accelerated web frontend** (turning playback timestamps and album artwork into real-time 3D shaders, typography, and canvas worlds inside a lightweight desktop window).

---

## 1. What Rust Does (`src-tauri/src/`)

Rust handles everything close to the operating system, network security, and disk persistence:

1. **Reads Live System Media Sessions ([media_windows.rs](src-tauri/src/media_windows.rs), [media_macos.rs](src-tauri/src/media_macos.rs))**
   - On Windows, Noir-Lyrics uses the `windows` crate (`0.58`) with WinRT `Media_Control` and `Storage_Streams` to query `GlobalSystemMediaTransportControlsSessionManager` (**GSMTC**) — the OS media hub behind the Windows volume flyout.
   - Because WinRT COM calls can block, Rust runs them on a background thread pool via `tokio::task::spawn_blocking`, inspects `SourceAppUserModelId` to recognize **Apple Music**, **Spotify**, browsers, TIDAL, or VLC, extrapolates playback position using `LastUpdatedTime`, and streams album thumbnails into cached base64 images.
2. **Runs a Local OAuth 2.0 PKCE Server & Spotify Poller ([spotify.rs](src-tauri/src/spotify.rs))**
   - Connects to Spotify **without hardcoding any client secret** using **OAuth 2.0 PKCE** (`rand`, `sha2`, `base64`, `url`): generates a random `code_verifier`, hashes it with SHA-256 into `code_challenge`, opens your browser, and spins up a temporary `tokio::net::TcpListener` on `127.0.0.1:43821`.
   - When Spotify redirects to `/callback`, Rust verifies `state`, exchanges the code for tokens, stores them in SQLite, emits `"spotify-status-changed"` to the UI, and polls `/v1/me/player/currently-playing` with automatic token refresh.
3. **Fetches & Parses Synced Lyrics ([lyrics_client.rs](src-tauri/src/lyrics_client.rs), [lrc.rs](src-tauri/src/lrc.rs))**
   - Uses `reqwest` (`0.12` + `rustls-tls`) to query **LRCLIB** (`/api/get` with `/api/search` fallback) and `lrc.rs` to parse `[mm:ss.xx]`, `[offset:±ms]`, repeated chorus lines, and enhanced `<mm:ss.xx>` word tags (synthesizing proportional word timings when only line-level LRC exists).
4. **Persists Settings, Lyrics Cache & Tokens ([storage.rs](src-tauri/src/storage.rs), [models.rs](src-tauri/src/models.rs))**
   - Embeds SQLite directly via `rusqlite` (`bundled`, `WAL` mode) inside `noir_lyrics.db` in your OS app-data directory.

**Why Rust?** Zero garbage-collector pauses, direct access to Windows WinRT COM APIs, safe async networking (`tokio`), and a tiny compiled native binary with minimal idle RAM/CPU compared to Electron/Node.

---

## 2. What Tauri 2 Does ([tauri.conf.json](src-tauri/tauri.conf.json), [default.json](src-tauri/capabilities/default.json), [lib.rs](src-tauri/src/lib.rs))

- **OS WebView2 Window Shell:** Instead of bundling Chromium (~150+ MB), Tauri 2 opens a frameless native window rendered by Windows **WebView2** (Edge's system engine) with a strict Content Security Policy.
- **Least-Privilege Capabilities (`default.json`):** Tauri v2 locks down window APIs by default; Noir-Lyrics grants only explicit permissions (`allow-start-dragging`, `allow-set-always-on-top`, `allow-set-fullscreen`, `allow-set-size`, etc.)—never `allow-all`.
- **Typed `invoke` IPC Bridge:** `lib.rs` exposes 10 `#[tauri::command]` endpoints (`get_playback_state`, `fetch_lyrics`, `save_settings`, etc.) that [src/lib/tauri.ts](src/lib/tauri.ts) calls cleanly over IPC.

---

## 3. What React 19, TypeScript, Vite 6, Tailwind v4 & Framer Motion Do

- **60fps Playback Interpolation ([useNoirLyricsSession.ts](src/hooks/useNoirLyricsSession.ts)):** Polls Rust every `650ms` and runs a `requestAnimationFrame` clock anchored to `performance.now()` between polls so lyrics glide at 60fps without spamming IPC.
- **Offscreen Album Color Extraction ([colorExtract.ts](src/lib/colorExtract.ts)):** Samples artwork onto a `36×36` offscreen `<canvas>` to compute `dominant`, `accent`, and `glow` RGB themes dynamically.
- **Code-Split UI Shell ([App.tsx](src/App.tsx), [vite.config.ts](vite.config.ts)):** TypeScript enforces exact Rust/TS struct parity, Tailwind v4 styles the minimal glass chrome, and `React.lazy` splits each heavy visualizer into its own chunk.

---

## 4. What Three.js, React Three Fiber, GLSL Shaders & Canvas 2D Do

- **Three.js + React Three Fiber + Custom GLSL Shaders:** R3F (`<Canvas>`) mounts GPU-rendered 3D worlds (`SaturnMode` & `KineticMode`), running custom **GLSL vertex & fragment shaders** per pixel on the GPU (procedural planetary storm bands, Fresnel atmosphere rim glow, ring shadow casting, volumetric nebula light shafts, and **real-time WebGLRenderTarget -> GLSL ASCII Art post-processing**!) alongside `THREE.CanvasTexture` 3D typography.
- **HTML5 Canvas 2D & CSS 3D:** Modes like `NeuralMode`, `ConstellationMode`, and `WaveformMode` render ultra-crisp 2D Bézier axons, orbits, and harmonic ink ribbons directly on DPR-scaled `<canvas>` elements, while `PrismMode` uses CSS 3D optical glass dispersion.

---

## 5. Exact Search Terms to Study on the Internet

- `Tauri v2 IPC commands invoke capabilities permissions default.json`
- `Windows GSMTC GlobalSystemMediaTransportControlsSessionManager Rust windows crate`
- `OAuth 2.0 PKCE authorization code flow RFC 7636 code_verifier code_challenge`
- `LRC timestamp format enhanced LRC word sync LRCLIB API`
- `React Three Fiber useFrame frameloop demand THREE.CanvasTexture`
- `Three.js GLSL vertex shader fragment shader ShaderMaterial uniforms varyings`
- `Fresnel atmospheric rim shader GLSL dot normal viewDirection`
- `WebGLRenderTarget ASCII art post-processing fragment shader GLSL`
- `Cargo profile release lto strip opt-level Rust binary size optimization`
