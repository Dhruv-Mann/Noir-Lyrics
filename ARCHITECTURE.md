# Noir-Lyrics — Architecture & IPC Contract

## Overview
**Noir-Lyrics** is an **Apple Music-exclusive** desktop visual lyrics companion built on **Tauri 2 (Rust)** + **React 19 / TypeScript / Tailwind CSS v4 / Framer Motion / Three.js (R3F v9)**.

## Process Split
- **Rust (`src-tauri/src/`)**: Dedicated Apple Music detection (Windows GSMTC + `AMPLibraryAgent` WASAPI `IAudioMeterInformation` hardware audio gate, macOS `Music.app`, Linux Cider/Apple Music MPRIS2), `"Artist — Album"` metadata normalizer, multi-provider lyrics engine prioritizing native Apple word-sync (LyricsPlus, Karalyr, LRCLIB, NetEase), LRC + enhanced word-level parser, and per-install versioned SQLite local cache & settings.
- **React (`src/`)**: Pure vsync 60fps local playback clock interpolator, debounced single-fetch lyrics loader, borderless floating/fullscreen desktop chrome, and the balanced-view 3D **Neural Constellation** visualizer.

## Tauri IPC Commands
| Command | Arguments | Returns | Purpose |
| :--- | :--- | :--- | :--- |
| `get_playback_state` | none | `PlaybackState` | Returns active Apple Music track, position, sample age, artwork, and `syncSeq` |
| `fetch_lyrics` | `title`, `artist`, `album?`, `durationMs?`, `forceRefresh?` | `LyricsResult` | Reads duration-validated SQLite cache or queries LyricsPlus / Karalyr / LRCLIB / NetEase |
| `search_lyrics` | `query`, `durationMs?` | `Vec<LyricsCandidate>` | Searches LRCLIB & NetEase candidates for manual lyric re-matching |
| `apply_lyrics_candidate` | `trackTitle`, `trackArtist`, `candidate` | `LyricsResult` | Applies selected candidate lyrics and updates SQLite cache |
| `get_settings` | none | `AppSettings` | Loads persisted user preferences |
| `save_settings` | `settings: AppSettings` | `AppSettings` | Persists settings to SQLite |
| `get_platform_capabilities` | none | `PlatformCapabilities` | Reports OS, Apple Music support, and local app data directory |

## Platform-Specific Architecture
1. **Windows Apple Music (`GlobalSystemMediaTransportControls` + `WASAPI`):**
   - Exclusively monitors `AppleInc.AppleMusicWin` (`is_apple_music_app_id`), ignoring browsers/other players.
   - Splits Windows Apple Music's `"<Artist> — <Album>"` SMTC string into clean `artist` and `album` metadata.
   - Pairs WinRT SMTC events with per-session WASAPI `IAudioMeterInformation` peak checks on `AMPLibraryAgent.exe` / `AppleMusic` so silent Wi-Fi stalls hold cleanly at `0:00` (`Buffering`) even while Apple Music is minimized (`MainWindowHandle = 0`).
2. **macOS (`Music.app`) & Linux (`Cider` / Apple Music MPRIS2):**
   - Queries Apple Music playback metadata and position natively via AppleScript (`osascript`) on macOS and MPRIS2 (`playerctl` / `gdbus`) on Linux.
3. **Lyrics Engine (`LyricsPlus`, `Karalyr`, `LRCLIB`, `NetEase`):**
   - Prioritizes native word-synced `LyricsPlus (apple)` (`rank = 110`) over secondary word-synced and line-synced sources; stores duration-validated results in per-install versioned SQLite cache.
