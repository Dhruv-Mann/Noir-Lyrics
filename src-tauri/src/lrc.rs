use crate::models::{LyricLine, LyricWord};

/// Parsed LRC document including optional metadata tags and timed lines.
#[derive(Debug, Clone, Default)]
pub struct ParsedLrc {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub offset_ms: i64,
    pub lines: Vec<LyricLine>,
}

/// Parses an LRC string into timed `LyricLine`s with word-level timings
/// (native enhanced `<mm:ss.xx>` timings when present, or proportional estimates).
pub fn parse_lrc(input: &str, total_duration_ms: Option<u64>) -> Vec<LyricLine> {
    parse_lrc_document(input, total_duration_ms).lines
}

/// Parses an LRC string into metadata tags plus timed `LyricLine`s.
pub fn parse_lrc_document(input: &str, total_duration_ms: Option<u64>) -> ParsedLrc {
    let mut doc = ParsedLrc::default();

    struct RawLine {
        raw_time_ms: u64,
        content: String,
    }

    let mut raw_lines: Vec<RawLine> = Vec::new();
    let cleaned = input.trim_start_matches('\u{feff}');

    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut rest = trimmed;
        let mut line_timestamps: Vec<u64> = Vec::new();
        let mut consumed_meta = false;

        while rest.starts_with('[') {
            let Some(close_idx) = rest.find(']') else {
                break;
            };
            let tag = &rest[1..close_idx];
            if let Some(ts_ms) = parse_timestamp_ms(tag) {
                line_timestamps.push(ts_ms);
                rest = &rest[close_idx + 1..];
            } else if line_timestamps.is_empty() && parse_metadata_tag(tag, &mut doc) {
                consumed_meta = true;
                rest = rest[close_idx + 1..].trim_start();
            } else {
                break;
            }
        }

        if line_timestamps.is_empty() {
            // Line had only metadata tags or plain unrecognized text without timestamp; skip for synced lines.
            let _ = consumed_meta;
            continue;
        }

        let content = rest.trim();
        for ts in line_timestamps {
            raw_lines.push(RawLine {
                raw_time_ms: ts,
                content: content.to_string(),
            });
        }
    }

    // Apply [offset:±ms] to line timestamps and sort chronologically.
    let offset_ms = doc.offset_ms;
    let mut timed: Vec<(u64, String)> = raw_lines
        .into_iter()
        .map(|r| (apply_offset(r.raw_time_ms, offset_ms), r.content))
        .collect();

    timed.sort_by_key(|(ts, _)| *ts);

    let count = timed.len();
    let mut lines: Vec<LyricLine> = Vec::with_capacity(count);

    for i in 0..count {
        let (time_ms, ref raw_content) = timed[i];
        let next_time = if i + 1 < count {
            Some(timed[i + 1].0)
        } else {
            None
        };

        let end_ms = match next_time {
            Some(next) if next > time_ms => next,
            Some(_) => time_ms.saturating_add(250),
            None => match total_duration_ms {
                Some(dur) if dur > time_ms => dur,
                _ => time_ms.saturating_add(4000),
            },
        };

        let (text, words) = parse_line_words(raw_content, time_ms, end_ms, offset_ms);

        lines.push(LyricLine {
            index: i,
            time_ms,
            end_ms,
            text,
            words,
        });
    }

    doc.lines = lines;
    doc
}

/// Parses `[mm:ss.xx]`, `[mm:ss.xxx]`, or `[mm:ss]` into milliseconds.
fn parse_timestamp_ms(tag: &str) -> Option<u64> {
    let tag = tag.trim();
    let (min_str, sec_part) = tag.split_once(':')?;
    if min_str.is_empty() || !min_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let minutes: u64 = min_str.parse().ok()?;

    let (sec_str, frac_ms) = if let Some((s, f)) = sec_part.split_once('.') {
        if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        if f.is_empty() || !f.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let frac = parse_fractional_ms(f)?;
        (s, frac)
    } else {
        if sec_part.is_empty() || !sec_part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        (sec_part, 0)
    };

    let seconds: u64 = sec_str.parse().ok()?;
    Some(
        minutes
            .saturating_mul(60_000)
            .saturating_add(seconds.saturating_mul(1000))
            .saturating_add(frac_ms),
    )
}

fn parse_fractional_ms(frac: &str) -> Option<u64> {
    match frac.len() {
        1 => frac.parse::<u64>().ok().map(|v| v * 100),
        2 => frac.parse::<u64>().ok().map(|v| v * 10),
        _ => frac[..3].parse::<u64>().ok(),
    }
}

fn parse_metadata_tag(tag: &str, doc: &mut ParsedLrc) -> bool {
    let Some((key, val)) = tag.split_once(':') else {
        return false;
    };
    let key_lower = key.trim().to_ascii_lowercase();
    let val_trimmed = val.trim();

    match key_lower.as_str() {
        "ti" => {
            if !val_trimmed.is_empty() {
                doc.title = Some(val_trimmed.to_string());
            }
            true
        }
        "ar" => {
            if !val_trimmed.is_empty() {
                doc.artist = Some(val_trimmed.to_string());
            }
            true
        }
        "al" => {
            if !val_trimmed.is_empty() {
                doc.album = Some(val_trimmed.to_string());
            }
            true
        }
        "offset" => {
            if let Ok(ms) = val_trimmed.parse::<i64>() {
                doc.offset_ms = ms;
            } else {
                let compact: String = val_trimmed.chars().filter(|c| !c.is_whitespace()).collect();
                if let Ok(ms) = compact.parse::<i64>() {
                    doc.offset_ms = ms;
                }
            }
            true
        }
        "by" | "length" | "re" | "ve" | "tool" | "au" | "lr" => true,
        _ => false,
    }
}

fn apply_offset(ts_ms: u64, offset_ms: i64) -> u64 {
    if offset_ms >= 0 {
        ts_ms.saturating_add(offset_ms as u64)
    } else {
        ts_ms.saturating_sub(offset_ms.unsigned_abs())
    }
}

/// Parses enhanced `<mm:ss.xx>` word tags if present; otherwise synthesizes proportional word timings.
fn parse_line_words(
    raw_content: &str,
    line_time_ms: u64,
    line_end_ms: u64,
    offset_ms: i64,
) -> (String, Vec<LyricWord>) {
    if let Some((clean_text, enhanced_words)) =
        try_parse_enhanced_words(raw_content, line_time_ms, line_end_ms, offset_ms)
    {
        return (clean_text, enhanced_words);
    }

    let normalized = normalize_whitespace(raw_content);
    if normalized.is_empty() {
        return (String::new(), Vec::new());
    }

    let words = synthesize_proportional_words(&normalized, line_time_ms, line_end_ms);
    (normalized, words)
}

fn try_parse_enhanced_words(
    raw_content: &str,
    line_time_ms: u64,
    line_end_ms: u64,
    offset_ms: i64,
) -> Option<(String, Vec<LyricWord>)> {
    let mut segments: Vec<(u64, String)> = Vec::new();
    let mut current_ts = line_time_ms;
    let mut cursor = 0usize;
    let mut found_tag = false;

    while let Some(rel_open) = raw_content[cursor..].find('<') {
        let open_idx = cursor + rel_open;
        let Some(rel_close) = raw_content[open_idx..].find('>') else {
            break;
        };
        let close_idx = open_idx + rel_close;
        let inner = &raw_content[open_idx + 1..close_idx];

        if let Some(raw_ts) = parse_timestamp_ms(inner) {
            found_tag = true;
            let text_before = &raw_content[cursor..open_idx];
            if !text_before.is_empty() {
                segments.push((current_ts, text_before.to_string()));
            }
            current_ts = apply_offset(raw_ts, offset_ms);
            cursor = close_idx + 1;
        } else {
            // Not a timestamp tag; advance past '<' and continue scanning.
            let next_char_len = raw_content[open_idx..]
                .chars()
                .next()
                .map(|c| c.len_utf8())
                .unwrap_or(1);
            let end = open_idx + next_char_len;
            let text_before = &raw_content[cursor..end];
            if !text_before.is_empty() {
                if let Some(last) = segments.last_mut() {
                    last.1.push_str(text_before);
                } else {
                    segments.push((current_ts, text_before.to_string()));
                }
            }
            cursor = end;
        }
    }

    if !found_tag {
        return None;
    }

    if cursor < raw_content.len() {
        let tail = &raw_content[cursor..];
        if !tail.is_empty() {
            segments.push((current_ts, tail.to_string()));
        }
    }

    // Trim leading whitespace on first segment and trailing whitespace on last segment.
    while let Some(first) = segments.first_mut() {
        let trimmed = first.1.trim_start().to_string();
        if trimmed.is_empty() {
            segments.remove(0);
        } else {
            first.1 = trimmed;
            break;
        }
    }
    while let Some(last) = segments.last_mut() {
        let trimmed = last.1.trim_end().to_string();
        if trimmed.is_empty() {
            segments.pop();
        } else {
            last.1 = trimmed;
            break;
        }
    }

    if segments.is_empty() {
        return Some((String::new(), Vec::new()));
    }

    let clean_text: String = segments.iter().map(|(_, t)| t.as_str()).collect();
    let count = segments.len();
    let mut words = Vec::with_capacity(count);

    for i in 0..count {
        let (ts, ref text) = segments[i];
        let next_ts = if i + 1 < count {
            segments[i + 1].0
        } else {
            line_end_ms
        };
        let word_end = next_ts.max(ts);
        words.push(LyricWord {
            time_ms: ts,
            end_ms: word_end,
            text: text.clone(),
            is_estimated: false,
        });
    }

    Some((clean_text, words))
}

fn normalize_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for (idx, token) in s.split_whitespace().enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        out.push_str(token);
    }
    out
}

pub(crate) fn synthesize_proportional_words(
    normalized_text: &str,
    line_time_ms: u64,
    line_end_ms: u64,
) -> Vec<LyricWord> {
    let tokens: Vec<&str> = normalized_text.split(' ').filter(|t| !t.is_empty()).collect();
    if tokens.is_empty() {
        return Vec::new();
    }

    // Natural singing cadence (~280ms/word, clamped 850ms–3.2s) so words in line-synced LRC tracks
    // align tightly with vocals instead of trailing seconds behind the playback time bar.
    let estimated_sung_span = (tokens.len() as u64).saturating_mul(280).clamp(850, 3_200);
    let synth_end_ms = line_end_ms.min(line_time_ms.saturating_add(estimated_sung_span));
    let total_span = synth_end_ms.saturating_sub(line_time_ms);

    let total_weight: usize = tokens
        .iter()
        .map(|t| t.chars().count().max(1))
        .sum::<usize>()
        .max(1);

    let mut words = Vec::with_capacity(tokens.len());
    let mut accum_weight = 0usize;
    let count = tokens.len();

    for (idx, token) in tokens.iter().enumerate() {
        let weight = token.chars().count().max(1);
        let start_offset = (total_span as u128 * accum_weight as u128 / total_weight as u128) as u64;
        accum_weight += weight;
        let end_offset = if idx + 1 == count {
            total_span
        } else {
            (total_span as u128 * accum_weight as u128 / total_weight as u128) as u64
        };

        let mut text = String::with_capacity(token.len() + 1);
        text.push_str(token);
        if idx + 1 < count {
            text.push(' ');
        }

        let start_ms = line_time_ms.saturating_add(start_offset);
        let end_ms = line_time_ms.saturating_add(end_offset).max(start_ms);

        words.push(LyricWord {
            time_ms: start_ms,
            end_ms,
            text,
            is_estimated: true,
        });
    }

    words
}

/// Returns `true` when at least one word carries authentic non-estimated vocal timing.
pub fn has_native_word_sync(lines: &[LyricLine]) -> bool {
    lines
        .iter()
        .any(|line| line.words.iter().any(|w| !w.is_estimated))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_lrc_formats_and_synthesizes_words() {
        let sample = "\
[ti:Midnight Telemetry]
[ar:Kaelen Vance]
[al:Signal & Silence]
[00:01.50]First line here
[00:05.250]Second line
[00:10]Third line exact seconds
";
        let doc = parse_lrc_document(sample, Some(15_000));
        assert_eq!(doc.title.as_deref(), Some("Midnight Telemetry"));
        assert_eq!(doc.artist.as_deref(), Some("Kaelen Vance"));
        assert_eq!(doc.album.as_deref(), Some("Signal & Silence"));
        assert_eq!(doc.lines.len(), 3);

        assert_eq!(doc.lines[0].time_ms, 1_500);
        assert_eq!(doc.lines[0].end_ms, 5_250);
        assert_eq!(doc.lines[0].text, "First line here");
        assert_eq!(doc.lines[0].words.len(), 3);
        assert!(doc.lines[0].words.iter().all(|w| w.is_estimated));
        let reconstructed: String = doc.lines[0].words.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(reconstructed, "First line here");
        assert_eq!(doc.lines[0].words[0].text, "First ");
        assert_eq!(doc.lines[0].words[2].text, "here");

        assert_eq!(doc.lines[1].time_ms, 5_250);
        assert_eq!(doc.lines[1].end_ms, 10_000);
        assert_eq!(doc.lines[2].time_ms, 10_000);
        assert_eq!(doc.lines[2].end_ms, 15_000);
    }

    #[test]
    fn expands_multi_timestamp_chorus_lines_in_chronological_order() {
        let sample = "\
[00:02.00]Verse one
[00:10.00][00:30.00]Echoes in the glass
[00:20.00]Verse two
";
        let lines = parse_lrc(sample, Some(40_000));
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].time_ms, 2_000);
        assert_eq!(lines[0].text, "Verse one");
        assert_eq!(lines[1].time_ms, 10_000);
        assert_eq!(lines[1].text, "Echoes in the glass");
        assert_eq!(lines[2].time_ms, 20_000);
        assert_eq!(lines[2].text, "Verse two");
        assert_eq!(lines[3].time_ms, 30_000);
        assert_eq!(lines[3].text, "Echoes in the glass");
        assert_eq!(lines[3].end_ms, 40_000);
        for (i, line) in lines.iter().enumerate() {
            assert_eq!(line.index, i);
        }
    }

    #[test]
    fn applies_positive_and_negative_offset_with_clamp() {
        let pos = "[offset:+500]\n[00:01.00]Shifted forward";
        let pos_lines = parse_lrc(pos, None);
        assert_eq!(pos_lines[0].time_ms, 1_500);

        let neg = "[offset:-1500]\n[00:01.00]Clamped zero\n[00:03.00]Shifted back";
        let neg_lines = parse_lrc(neg, None);
        assert_eq!(neg_lines[0].time_ms, 0);
        assert_eq!(neg_lines[1].time_ms, 1_500);
    }

    #[test]
    fn parses_enhanced_word_lrc_and_preserves_word_boundaries() {
        let sample = "\
[offset:+100]
[00:12.00]<00:12.00>Neon <00:12.40>rain <00:12.90>falls
[00:15.00]Leading <00:15.50>word
";
        let lines = parse_lrc(sample, Some(18_000));
        assert_eq!(lines.len(), 2);

        let first = &lines[0];
        assert_eq!(first.time_ms, 12_100);
        assert_eq!(first.text, "Neon rain falls");
        assert_eq!(first.words.len(), 3);
        assert!(first.words.iter().all(|w| !w.is_estimated));
        assert_eq!(first.words[0].time_ms, 12_100);
        assert_eq!(first.words[0].end_ms, 12_500);
        assert_eq!(first.words[0].text, "Neon ");
        assert_eq!(first.words[1].time_ms, 12_500);
        assert_eq!(first.words[1].end_ms, 13_000);
        assert_eq!(first.words[1].text, "rain ");
        assert_eq!(first.words[2].time_ms, 13_000);
        assert_eq!(first.words[2].end_ms, 15_100);
        assert_eq!(first.words[2].text, "falls");

        let second = &lines[1];
        assert_eq!(second.text, "Leading word");
        assert_eq!(second.words.len(), 2);
        assert_eq!(second.words[0].time_ms, 15_100);
        assert_eq!(second.words[0].text, "Leading ");
        assert_eq!(second.words[1].time_ms, 15_600);
        assert_eq!(second.words[1].text, "word");
    }

    #[test]
    fn handles_empty_instrumental_break_lines() {
        let sample = "\
[00:05.00]First verse
[00:10.00]
[00:25.00]Second verse
";
        let lines = parse_lrc(sample, Some(30_000));
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].end_ms, 10_000);
        assert_eq!(lines[1].text, "");
        assert!(lines[1].words.is_empty());
        assert_eq!(lines[2].time_ms, 25_000);
    }
}
