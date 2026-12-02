<p align="center">
  <img src="branding/hero-banner.png" alt="Noir-Lyrics — Cinematic 3D lyrics for Apple Music on Windows" width="100%" />
</p>

# Noir-Lyrics

**Cinematic, word-synchronized 3D lyrics stage for Apple Music on Windows.**

> Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.

---

## Highlights

- **Zero Login, Zero Friction:** Reads playback metadata and timeline position locally from Windows Global System Media Transport Controls (GSMTC) + WASAPI hardware audio metering — no Apple ID or credentials required.
- **3D Neural Constellation Stage:** Real-time Three.js / React Three Fiber lyric typography with Close-Up and Orbit cameras, artwork-derived ambient palette, and automatic WebGL fallback.
- **Word-Synced Lyric Resolution:** Queries LyricsPlus, Karalyr, LRCLIB, and NetEase with strict duration matching, manual search/re-match (`Search Lyrics`), and persistent per-song sync offsets (`[` / `]` for ±50 ms).
- **Desktop Polish:** Single-instance focus routing, monitor-validated window geometry persistence, Compact floating mode (`M`), Always-on-Top (`T`), Fullscreen (`F` / `F11`), optional Launch at Windows Startup (OFF by default), and one-click local cache reset.

---

## System Requirements

- **OS:** Windows 10 (1809+) or Windows 11 (x64)
- **Web Runtime:** Microsoft Edge WebView2 Runtime (automatically checked and downloaded silently by the installer if missing)
- **Graphics:** Hardware-accelerated GPU / WebGL2 recommended (software-safe fallback stage included)
- **Music Player:** Apple Music for Windows (`AppleInc.AppleMusicWin` / `Apple Music`)
- **Network:** Required for first-time lyric lookups; cached lyrics (`250` entries, `30`-day TTL) play offline

---

## Installation

1. Download **`Noir-Lyrics_1.0.0_x64-setup.exe`** (and optional `.sha256` verification file) from the release page.
2. Verify the SHA-256 hash if desired:
   ```powershell
   Get-FileHash .\Noir-Lyrics_1.0.0_x64-setup.exe -Algorithm SHA256
   ```
3. Run the installer (`currentUser` per-user install — no administrator elevation required).
4. Note on unsigned preview builds: until an Authenticode certificate is applied, Windows SmartScreen may display an "Unknown publisher" prompt — click **More info** -> **Run anyway** if you trust the verified SHA-256 checksum.

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `[` / `]` | Nudge current song sync offset by `-50 ms` / `+50 ms` (saved per track) |
| `-` / `+` | Nudge current song sync offset by `-100 ms` / `+100 ms` |
| `C` | Switch camera angle (Close-Up / Orbit) |
| `F` or `F11` | Toggle Fullscreen |
| `T` | Toggle Always on Top |
| `M` | Toggle Compact Floating Mode |
| `L` | Toggle Dark / Light Theme |
| `S` or `Ctrl+,` | Open or Close Settings |
| `Right-Click` | Open Quick Stage Context Menu |

---

## Privacy & Local Storage

Noir-Lyrics uses **zero user accounts**, **zero telemetry**, and **zero analytics**.

- Outbound HTTPS requests occur **only** when looking up lyrics (track title, artist, album, duration) from LRCLIB, LyricsPlus, Karalyr, or NetEase, or when loading album artwork over `https://*.mzstatic.com`.
- Preferences, per-track sync offsets, window geometry, and cached lyrics are stored locally in `%LOCALAPPDATA%\com.noirlyrics.app\noir_lyrics.db` (SQLite).
- Rotating diagnostics logs (`1 MB` active + `1 MB` backup) and crash logs are stored locally in `%LOCALAPPDATA%\com.noirlyrics.app\logs` and never leave your machine unless you open/share them manually.
- Running the uninstaller removes the Startup registry entry (if enabled) and offers to remove local AppData files cleanly.

---

## Building From Source (Windows x64)

### Prerequisites

- Node.js 20 LTS (`npm`)
- Rust stable (`cargo`, MSVC x64 Build Tools)
- Windows 10/11 SDK

### Commands

```powershell
# Install frontend dependencies
npm ci

# Type-check and bundle frontend
npx tsc --noEmit
npm run build

# Run Rust test suite
cargo test --manifest-path src-tauri/Cargo.toml

# Build production NSIS installer (Noir-Lyrics_1.0.0_x64-setup.exe)
npx tauri build --bundles nsis
```

---

## FAQ

**Why do I see "Waiting for Apple Music"?**
Launch **Apple Music for Windows** and start playing a song. Noir-Lyrics filters out browser tabs and other players intentionally so background videos never hijack your lyrics.

**What if lyrics appear slightly early or late for a song?**
Press `[` or `]` during playback to shift timing by `±50 ms`. The offset saves automatically for that track, and you can also adjust global audio output latency (for Bluetooth speakers/headphones) in Settings.

**Can I use a different lyric version if a song is a live/radio edit?**
Click **Search Lyrics** in the dock or context menu to pick a different synced or word-synced candidate manually.

---

## License & Acknowledgments

MIT License — see [LICENSE](LICENSE).

Built with Tauri, React, Three.js / React Three Fiber, Framer Motion, Lucide, `reqwest`, `rusqlite` (bundled SQLite), and `windows-rs`. Lyric lookups use public endpoints from LRCLIB, LyricsPlus, Karalyr, and NetEase.

