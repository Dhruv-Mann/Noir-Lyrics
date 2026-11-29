use crate::lrc;
use crate::models::{
    unix_timestamp_ms, LyricsResult, LyricsStatus, PlaybackPlayState, PlaybackSource,
    PlaybackState, SharedStr,
};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

struct DemoTrack {
    id: &'static str,
    title: &'static str,
    artist: &'static str,
    album: &'static str,
    duration_ms: u64,
    lrc: &'static str,
    palette: (&'static str, &'static str, &'static str),
}

pub const DEMO_TRACK_COUNT: usize = DEMO_TRACKS.len();

const DEMO_TRACKS: &[DemoTrack] = &[
    DemoTrack {
        id: "demo-midnight-telemetry",
        title: "Midnight Telemetry",
        artist: "Kaelen Vance",
        album: "Signal & Silence",
        duration_ms: 198_000,
        palette: ("#07101f", "#1d4ed8", "#38bdf8"),
        lrc: "\
[ti:Midnight Telemetry]
[ar:Kaelen Vance]
[al:Signal & Silence]
[00:00.50]Telemetry humming through the glass at two a.m.
[00:06.20]Streetlights fracture on the wet obsidian lane
[00:12.40]Every distant tower sends a pulse across the dark
[00:18.80]Counting quiet heartbeats in the static and the rain
[00:25.50]Hold the frequency until the horizon clears
[00:32.00]We were weightless shadows drifting out between the spheres
[00:39.00]Trace the silver wire back to where the night began
[00:46.20]Nothing disappears inside the quiet scan
[00:53.50]
[00:58.00]Low orbit whispers over empty avenues
[01:04.50]Blue reflections shimmer on the dashboard glass
[01:11.00]Every mile behind us turns to amber dust and echoes
[01:17.80]Time slows down whenever midnight signals pass
[01:25.00]Hold the frequency until the horizon clears
[01:31.80]We were weightless shadows drifting out between the spheres
[01:38.80]Trace the silver wire back to where the night began
[01:46.00]Nothing disappears inside the quiet scan
[01:54.00]
[02:04.00]Turn the dial down low and let the city breathe
[02:11.50]Every sleeping window hides a constellation glow
[02:19.00]If the morning finds us still awake beneath the static
[02:26.50]Let the final signal carry everything we know
[02:35.00]Carry everything we know
[02:44.00]Through the static and the glow
[02:54.00]Until the silver signals slow
",
    },
    DemoTrack {
        id: "demo-glass-cathedral",
        title: "Glass Cathedral",
        artist: "Sable & Echo",
        album: "Nocturne Architecture",
        duration_ms: 212_000,
        palette: ("#14091d", "#9333ea", "#f472b6"),
        lrc: "\
[ti:Glass Cathedral]
[ar:Sable & Echo]
[al:Nocturne Architecture]
[00:00.80]<00:00.80>Arches <00:01.60>made <00:02.10>of <00:02.70>vapor <00:03.60>and <00:04.10>violet <00:05.00>light
[00:07.20]<00:07.20>Footsteps <00:08.30>ringing <00:09.10>softly <00:10.10>on <00:10.60>the <00:11.20>marble <00:12.10>floor
[00:14.00]Raindrops trace a lattice on the vaulted skylight dome
[00:21.20]Every breath becomes a choir behind the heavy door
[00:28.50]Stand inside the echo where the shadows learn to sing
[00:35.80]Let the glass cathedral hold the weight of everything
[00:43.20]Fragile spires rising through the cobalt winter air
[00:50.50]Even broken silence sounds like music rising there
[00:58.00]
[01:05.00]Candles flicker steady in the draft of passing trains
[01:12.40]Velvet dust suspended in a narrow shaft of gold
[01:19.80]Half-remembered melodies return in slow refrain
[01:27.00]Warm against the quiet of the stone and winter cold
[01:34.50]<01:34.50>Stand <01:35.30>inside <01:36.20>the <01:36.80>echo <01:37.90>where <01:38.50>the <01:39.20>shadows <01:40.20>learn <01:41.00>to <01:41.50>sing
[01:43.00]Let the glass cathedral hold the weight of everything
[01:50.50]Fragile spires rising through the cobalt winter air
[01:58.00]Even broken silence sounds like music rising there
[02:07.00]
[02:18.00]When the panes turn silver at the edge of early dawn
[02:26.00]All the frozen harmonies dissolve into the sky
[02:34.00]Only resonance remains when every note is gone
[02:42.50]Suspended in the stillness like a quiet lullaby
[02:54.00]Suspended in the stillness
[03:04.00]Like a quiet lullaby
",
    },
    DemoTrack {
        id: "demo-static-after-rain",
        title: "Static After Rain",
        artist: "Nora Solis",
        album: "Amber Frequency",
        duration_ms: 186_000,
        palette: ("#071815", "#0f766e", "#f59e0b"),
        lrc: "\
[ti:Static After Rain]
[ar:Nora Solis]
[al:Amber Frequency]
[00:00.60]Warm asphalt steaming under sodium glow
[00:06.80]Radio drifting on a coastal bend
[00:13.20]Leaves shake drops onto the quiet hood
[00:19.50]Waiting for the midnight storm to end
[00:26.00]Listen to the static after rain
[00:32.20]Washing every heavy thought away
[00:38.80]Neon puddles mirror half the sky
[00:45.20]Brighter than the middle of the day
[00:52.00]
[00:57.50]Amber needles trembling on the vintage gauge
[01:04.00]Vinyl crackle rising through the speaker wire
[01:10.50]Every mile is lighter when the clouds divide
[01:17.20]Breathing in the cedar and the distant fire
[01:24.00]Listen to the static after rain
[01:30.40]Washing every heavy thought away
[01:36.80]Neon puddles mirror half the sky
[01:43.20]Brighter than the middle of the day
[01:50.50]
[02:00.00]Keep the windows cracked to let the night air in
[02:07.50]Let the tape roll softly to the final hiss
[02:15.00]Nothing needs an answer in the quiet dark
[02:22.50]Every storm resolves into a calm like this
[02:32.00]Into a calm like this
[02:42.00]Static after rain
",
    },
];

struct DemoClock {
    track_index: usize,
    is_playing: bool,
    base_position_ms: u64,
    started_at: Option<Instant>,
}

/// Offline Demo Mode playback engine with wall-clock progression and lazy-encoded SVG artwork.
pub struct DemoPlayer {
    clock: Mutex<DemoClock>,
    artworks: [OnceLock<SharedStr>; DEMO_TRACK_COUNT],
}

impl DemoPlayer {
    pub fn new() -> Self {
        Self {
            clock: Mutex::new(DemoClock {
                track_index: 0,
                is_playing: true,
                base_position_ms: 0,
                started_at: Some(Instant::now()),
            }),
            artworks: Default::default(),
        }
    }

    pub fn track_count(&self) -> usize {
        DEMO_TRACKS.len()
    }

    /// Returns the current wall-clock Demo `PlaybackState` without resetting `started_at`,
    /// avoiding sub-millisecond truncation drift over long sessions.
    pub fn current_state(&self) -> PlaybackState {
        let mut clock = self.clock.lock().expect("DemoPlayer clock lock poisoned");
        let (track_index, pos) = Self::peek_position(&clock);
        if track_index != clock.track_index {
            // Track wrapped around automatically at track end; re-anchor once cleanly.
            clock.track_index = track_index;
            clock.base_position_ms = pos;
            if clock.is_playing {
                clock.started_at = Some(Instant::now());
            }
        }
        self.build_state_at(&clock, pos)
    }

    /// Applies a playback control action (`toggle`, `play`, `pause`, `seek`, `next`, `prev`, `select`).
    pub fn control(
        &self,
        action: &str,
        value_ms: Option<u64>,
        track_index: Option<usize>,
    ) -> Result<PlaybackState, String> {
        let mut clock = self.clock.lock().expect("DemoPlayer clock lock poisoned");
        Self::sync_clock(&mut clock);

        match action.trim().to_ascii_lowercase().as_str() {
            "toggle" => {
                if clock.is_playing {
                    clock.is_playing = false;
                    clock.started_at = None;
                } else {
                    clock.is_playing = true;
                    clock.started_at = Some(Instant::now());
                }
            }
            "play" => {
                if !clock.is_playing {
                    clock.is_playing = true;
                    clock.started_at = Some(Instant::now());
                }
            }
            "pause" => {
                if clock.is_playing {
                    clock.is_playing = false;
                    clock.started_at = None;
                }
            }
            "seek" => {
                let target = value_ms.unwrap_or(0);
                let dur = DEMO_TRACKS[clock.track_index].duration_ms;
                clock.base_position_ms = target.min(dur);
                if clock.is_playing {
                    clock.started_at = Some(Instant::now());
                }
            }
            "next" => {
                clock.track_index = (clock.track_index + 1) % DEMO_TRACKS.len();
                clock.base_position_ms = 0;
                clock.started_at = if clock.is_playing {
                    Some(Instant::now())
                } else {
                    None
                };
            }
            "prev" => {
                // If more than 3 seconds into the track, restart current track; else go to previous.
                if clock.base_position_ms > 3_000 {
                    clock.base_position_ms = 0;
                } else {
                    clock.track_index = if clock.track_index == 0 {
                        DEMO_TRACKS.len() - 1
                    } else {
                        clock.track_index - 1
                    };
                    clock.base_position_ms = 0;
                }
                clock.started_at = if clock.is_playing {
                    Some(Instant::now())
                } else {
                    None
                };
            }
            "select" => {
                let idx = track_index.ok_or_else(|| "Missing trackIndex for select action".to_string())?;
                if idx >= DEMO_TRACKS.len() {
                    return Err(format!("Demo track index {idx} out of range"));
                }
                clock.track_index = idx;
                clock.base_position_ms = 0;
                clock.is_playing = true;
                clock.started_at = Some(Instant::now());
            }
            other => {
                return Err(format!("Unsupported demo playback action: {other}"));
            }
        }

        Ok(self.build_state(&clock))
    }

    fn peek_position(clock: &DemoClock) -> (usize, u64) {
        if !clock.is_playing {
            return (clock.track_index, clock.base_position_ms);
        }
        let Some(started) = clock.started_at else {
            return (clock.track_index, clock.base_position_ms);
        };

        let elapsed = started.elapsed().as_millis() as u64;
        let mut idx = clock.track_index;
        let mut pos = clock.base_position_ms.saturating_add(elapsed);

        while pos >= DEMO_TRACKS[idx].duration_ms {
            pos -= DEMO_TRACKS[idx].duration_ms;
            idx = (idx + 1) % DEMO_TRACKS.len();
        }
        (idx, pos)
    }

    fn sync_clock(clock: &mut DemoClock) {
        if !clock.is_playing {
            return;
        }
        if clock.started_at.is_none() {
            clock.started_at = Some(Instant::now());
            return;
        }

        let (idx, pos) = Self::peek_position(clock);
        clock.track_index = idx;
        clock.base_position_ms = pos;
        clock.started_at = Some(Instant::now());
    }

    fn build_state(&self, clock: &DemoClock) -> PlaybackState {
        self.build_state_at(clock, clock.base_position_ms)
    }

    fn build_state_at(&self, clock: &DemoClock, position_ms: u64) -> PlaybackState {
        let track = &DEMO_TRACKS[clock.track_index];
        let artwork = self.artworks[clock.track_index]
            .get_or_init(|| SharedStr::from(render_svg_data_uri(track)))
            .clone();
        PlaybackState {
            source: PlaybackSource::Demo,
            is_playing: clock.is_playing,
            playback_status: if clock.is_playing {
                PlaybackPlayState::Playing
            } else {
                PlaybackPlayState::Paused
            },
            track_id: track.id.to_string(),
            title: track.title.to_string(),
            artist: track.artist.to_string(),
            album: Some(track.album.to_string()),
            duration_ms: track.duration_ms,
            position_ms,
            sample_age_ms: 0,
            artwork_url: None,
            artwork_base64: Some(artwork),
            timestamp_unix_ms: unix_timestamp_ms(),
            source_app: Some("VERSE Demo".to_string()),
            status_message: Some(
                "Demo Mode — Play Spotify, Apple Music, or system media to auto-switch"
                    .to_string(),
            ),
            demo_track_index: Some(clock.track_index),
            demo_track_count: DEMO_TRACKS.len(),
        }
    }
}

/// Offline lookup for Demo Mode tracks so demo lyrics resolve instantaneously without network.
pub fn lookup_demo_lyrics(title: &str, artist: &str) -> Option<LyricsResult> {
    let title_norm = title.trim().to_ascii_lowercase();
    let artist_norm = artist.trim().to_ascii_lowercase();

    let track = DEMO_TRACKS.iter().find(|t| {
        t.title.to_ascii_lowercase() == title_norm
            && (artist_norm.is_empty() || t.artist.to_ascii_lowercase() == artist_norm)
    })?;

    let synced_lines = lrc::parse_lrc(track.lrc, Some(track.duration_ms));
    let plain_lines = synced_lines
        .iter()
        .map(|l| l.text.clone())
        .filter(|t| !t.is_empty())
        .collect();

    Some(LyricsResult {
        status: LyricsStatus::Synced,
        source_name: "VERSE Demo".to_string(),
        track_title: track.title.to_string(),
        artist_name: track.artist.to_string(),
        synced_lines,
        plain_lines,
        message: Some("Offline Demo Mode synced lyrics".to_string()),
        from_cache: false,
    })
}

fn render_svg_data_uri(track: &DemoTrack) -> String {
    let (bg, mid, accent) = track.palette;
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
  <defs>
    <linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="{bg}"/>
      <stop offset="55%" stop-color="{mid}" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#05060a"/>
    </linearGradient>
    <radialGradient id="g2" cx="65%" cy="35%" r="55%">
      <stop offset="0%" stop-color="{accent}" stop-opacity="0.85"/>
      <stop offset="60%" stop-color="{mid}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="{bg}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="600" height="600" fill="url(#g1)"/>
  <rect width="600" height="600" fill="url(#g2)"/>
  <circle cx="300" cy="300" r="210" fill="none" stroke="{accent}" stroke-opacity="0.28" stroke-width="1.5"/>
  <circle cx="300" cy="300" r="152" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="1"/>
  <circle cx="300" cy="300" r="92" fill="{bg}" fill-opacity="0.65" stroke="{accent}" stroke-opacity="0.55" stroke-width="2"/>
  <circle cx="300" cy="300" r="18" fill="{accent}" fill-opacity="0.9"/>
  <path d="M70 430 Q 190 360 300 410 T 530 375" fill="none" stroke="{accent}" stroke-opacity="0.45" stroke-width="2.5"/>
  <path d="M70 455 Q 210 390 320 435 T 530 405" fill="none" stroke="#ffffff" stroke-opacity="0.2" stroke-width="1.5"/>
</svg>"##
    );
    let encoded = BASE64_STANDARD.encode(svg.as_bytes());
    format!("data:image/svg+xml;base64,{encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_tracks_have_valid_synced_lyrics() {
        for track in DEMO_TRACKS {
            let res = lookup_demo_lyrics(track.title, track.artist).expect("demo track found");
            assert_eq!(res.status, LyricsStatus::Synced);
            assert!(!res.synced_lines.is_empty());
        }
    }

    #[test]
    fn demo_player_controls_switch_and_seek_cleanly() {
        let player = DemoPlayer::new();
        let initial = player.current_state();
        assert_eq!(initial.source, PlaybackSource::Demo);
        assert_eq!(initial.demo_track_index, Some(0));

        let paused = player.control("pause", None, None).expect("pause");
        assert!(!paused.is_playing);

        let seeked = player.control("seek", Some(45_000), None).expect("seek");
        assert_eq!(seeked.position_ms, 45_000);

        let next = player.control("next", None, None).expect("next");
        assert_eq!(next.demo_track_index, Some(1));
        assert_eq!(next.title, "Glass Cathedral");

        let selected = player.control("select", None, Some(2)).expect("select");
        assert_eq!(selected.demo_track_index, Some(2));
        assert_eq!(selected.title, "Static After Rain");
        assert!(selected.is_playing);
    }

    #[test]
    fn repeated_state_reads_never_regress_or_reset_clock_anchor() {
        let player = DemoPlayer::new();
        let first = player.current_state();
        std::thread::sleep(std::time::Duration::from_millis(12));
        let second = player.current_state();
        assert!(second.position_ms >= first.position_ms + 8);
    }
}
