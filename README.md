# VERSE — Cinematic 3D Lyrics Desktop Companion

**VERSE** is a lightweight desktop visual companion for the music you already play on **Spotify**, **Apple Music**, or other system media players. It detects playback, fetches synchronized LRC lyrics via **LRCLIB**, and renders kinetic typography across six distinct shader & kinetic visual stages.

---

## Visual Modes (6 Unique Kinetic Stages)
1. **KINETIC UNIVERSE** (`1`, Default): Living 3D typography universe (Three.js + React Three Fiber) with directed camera choreography, chorus expansion & anticipation, ghost afterimages, volumetric nebula shader, and restrained semantic word events (`ember`, `ascend`, `descend`, `fracture`, `gravitate`, `eclipse`) + 2.5D CSS fallback if WebGL is unavailable.
2. **NEURAL SYNAPSES** (`2`): Words themselves are living neurons (zero circular nodes) spawned organically—pressed/held words render huge with thick glowing Bézier axon cables, fast words render crisp and small on hairline threads, with traveling action-potential sparks and click-to-seek.
3. **ORBITAL GRAVITY** (`3`): Celestial typography orbiting an album-colored gravity core along tilted 3D elliptical rings scaled by word weight.
4. **ACOUSTIC INK** (`4`): Cadence-driven harmonic sonic ribbons where words stretch, lift, or compress along live wave crests.
5. **CHROMATIC PRISM** (`5`): Anamorphic optical glass layers with cursor parallax and velocity-driven RGB spectral dispersion.
6. **SATURN & SHADERS** (`6`): Revolving 3D GLSL planet Saturn (procedural storm bands, Fresnel rim halo, Cassini ring shader with planetary shadow) with lyrics curved around its sunlit rings, plus a live GPU **ASCII Art** post-processing shader & **Solar Eclipse** lens (`A` key cycles lenses).

Use `[` / `]` or the top Stage Gallery popover to browse or cycle all 6 stages. See [HOW-IT-WORKS.md](HOW-IT-WORKS.md) for a plain-English breakdown of Rust, Tauri 2, React, Three.js, and GLSL shaders.

---

## Playback Sources & Platform Limitations
- **Demo Mode (Built-in, Offline):** Clearly labelled `DEMO MODE` with 3 curated atmospheric tracks, interactive timeline seeking, and instant synced lyrics.
- **Windows System Media & Apple Music (Native GSMTC):** On Windows 10/11, VERSE reads `GlobalSystemMediaTransportControlsSessionManager` automatically—no API keys required. Spotify Desktop, Apple Music for Windows, Tidal, and browser players appear seamlessly. Apple Music sessions are identified specifically as `APPLE MUSIC`.
  - *Limitation:* Some media apps update GSMTC timeline timestamps only on play/pause/seek events; VERSE interpolates smoothly between ticks.
- **macOS Apple Music:** When compiled on macOS, VERSE queries `Music.app` via read-only `osascript` when running.
- **Spotify PKCE OAuth (Optional):** Uses standard Authorization Code Flow with PKCE (`S256`)—**never hardcodes a client secret**.
  1. Create an app in the Spotify Developer Dashboard.
  2. Add Redirect URI: `http://127.0.0.1:43821/callback`
  3. Open **Settings (`S`)** in VERSE (or set `SPOTIFY_CLIENT_ID` in your environment) and click **Connect Spotify**.
  - *Limitation:* Spotify Web API rate limits and developer-mode user allowlists apply per Spotify's terms.

---

## Lyrics Source
- Powered by the open **[LRCLIB](https://lrclib.net)** API (`/api/get` with `/api/search` fallback) and cached locally in SQLite (`verse.db` inside your OS app data directory).
- Supports `[mm:ss.xx]` synced LRC, `[offset:±ms]`, multi-timestamp chorus lines, enhanced `<mm:ss.xx>` word timings, and proportional word timing synthesis when only line-level LRC exists.
- Gracefully handles plain-text-only lyrics, instrumental tracks, and missing lyrics.

---

## Keyboard Shortcuts
| Key | Action |
| :--- | :--- |
| `1` – `6` | Switch across the 6 Kinetic Stages |
| `A` | Cycle Shader Lens in Saturn mode (`Orbital` / `GPU ASCII` / `Eclipse`) |
| `[` / `]` | Previous / Next Kinetic Stage |
| `Space` | Play / Pause (Demo Mode) |
| `N` / `P` or `←` / `→` | Next / Previous Demo Track |
| `F` | Toggle Fullscreen |
| `T` | Toggle Always-on-Top |
| `M` | Toggle Compact Floating Window (`460×280`) |
| `L` | Toggle Dark / Light Theme |
| `S` | Open / Close Settings |
| `Esc` | Close Settings or Exit Fullscreen |

---

## Setup & Build Instructions

### Prerequisites
- **Node.js** 20+ (24.x verified) and **npm**
- **Rust** 1.90+ (`rustc` + `cargo`)
- **Windows:** Visual Studio Build Tools (MSVC C++ + Windows 10/11 SDK) and WebView2 Runtime

### Development
```powershell
npm.cmd install
npm.cmd run tauri dev
```
*(Note: On Windows with restricted PowerShell script execution policies, invoke `npm.cmd` instead of `npm`.)*

### Production Build
```powershell
npm.cmd run build
npm.cmd run tauri build
```

---

## Multi-Agent Team Gate
This workspace includes the 5-agent team configuration in [`team.md`](team.md) and runner in [`.team/`](.team/README.md). Verify the full stack in one command:
```powershell
python .team/run_team.py --check
```
