# VERSE — Architecture & IPC Contract

## Overview
**VERSE** is a lightweight desktop visual lyrics companion built on **Tauri 2 (Rust)** + **React 19 / TypeScript / Tailwind CSS v4 / Framer Motion / Three.js (R3F v9)**.

## Process Split
- **Rust (`src-tauri/src/`)**: System media detection (Windows GSMTC), Spotify Authorization Code + PKCE OAuth & polling, LRCLIB HTTP client, LRC + enhanced word-level parser, SQLite local cache & settings, Demo Mode clock.
- **React (`src/`)**: Smooth 60fps local playback interpolation, album-art dynamic color extraction, borderless floating/fullscreen desktop chrome, and 3 visual modes (`CINEMATIC`, `MINIMAL`, `IMMERSIVE`).

## Tauri IPC Commands
| Command | Arguments | Returns | Purpose |
| :--- | :--- | :--- | :--- |
| `get_playback_state` | none | `PlaybackState` | Returns active track, source (`Demo`/`SystemMedia`/`Spotify`/`AppleMusic`), position, artwork |
| `control_demo_playback` | `action`, `valueMs?`, `trackIndex?` | `PlaybackState` | Controls Demo Mode (`toggle`, `play`, `pause`, `seek`, `next`, `prev`, `select`) |
| `set_playback_source` | `source` (`auto`/`demo`/`system`/`spotify`/`apple_music`) | `PlaybackState` | Switches preferred detection source |
| `fetch_lyrics` | `title`, `artist`, `album?`, `durationMs?` | `LyricsResult` | Reads SQLite cache or queries LRCLIB `/api/get` + `/api/search` |
| `get_settings` | none | `AppSettings` | Loads persisted user preferences |
| `save_settings` | `settings: AppSettings` | `AppSettings` | Persists settings to SQLite |
| `get_spotify_status` | none | `SpotifyStatus` | Returns PKCE config/connection state |
| `start_spotify_auth` | `clientId: String` | `SpotifyStatus` | Starts local callback listener on `127.0.0.1:43821` & opens Spotify OAuth |
| `disconnect_spotify` | none | `SpotifyStatus` | Clears stored Spotify tokens |
| `get_platform_capabilities` | none | `PlatformCapabilities` | Reports OS, GSMTC availability, and data directory |

## Platform-Specific Limitations
1. **Windows GSMTC (`GlobalSystemMediaTransportControlsSessionManager`)**:
   - Works out of the box with Spotify Desktop, Apple Music (Windows), browsers, etc.
   - Some players update GSMTC `Position` lazily (only on seek/pause/track change) rather than every second; VERSE interpolates smoothly locally and reconciles on state changes.
   - Artwork thumbnails may not be provided by all media apps; VERSE falls back to a refined procedural vinyl/typography backdrop.
2. **Spotify PKCE OAuth**:
   - Requires the user's own Spotify Developer App **Client ID** (never a hardcoded secret) with redirect URI `http://127.0.0.1:43821/callback`.
   - Spotify's `/v1/me/player/currently-playing` endpoint works for both Free and Premium accounts for read-only playback state, subject to Spotify app dev-mode user allowlist rules.
3. **LRCLIB**:
   - Community-maintained open lyrics database; obscure or brand-new tracks may only have `plainLyrics` or return `NotFound`. VERSE handles both gracefully.
