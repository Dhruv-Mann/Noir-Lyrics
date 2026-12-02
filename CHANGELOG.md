# Changelog

All notable changes to **Noir-Lyrics** will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-02

### Added
- Rebranded desktop companion cleanly to **Noir-Lyrics** (`com.noirlyrics.app`, Obsidian `#0A0A0B`, Warm Ivory `#F2EDE4`, Champagne Gold `#C9A96A` palette, SVG monogram + icon kit + custom NSIS installer bitmaps).
- Hidden startup with no-flash first-frame reveal, `1280×720` default window (`960×540` min), multi-monitor/DPI validated window state restore, single-instance focus handoff, and automated WebView2 bootstrapper handling.
- Bounded SQLite lyrics cache (max 250 entries, 30-day TTL), bounded 100 MB in-memory LRU artwork cache, visible cache metrics, "Clear Cache" & "Reset App Data" controls, optional "Start with Windows" toggle (OFF by default), and clean NSIS uninstall AppData/Run-key cleanup.
- First-run 4-step keyboard-friendly onboarding overlay, re-openable via **Settings → Show Guide**, actionable empty/offline/paused/WebGL-fallback states, and an **About & Privacy** dialog.
- Production hardening: rotating bounded app log (`noir-lyrics.log`, max 2 MB) with panic crash capture, **Open Logs Folder** button, tightened CSP & least-privilege Tauri capabilities, symmetric median-residual SMTC slewing clock, global playback bar offset slider, `±2.5s` lyric duration confidence checks, MIT `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
