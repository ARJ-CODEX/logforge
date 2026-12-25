// LogForge statistics helper (A.R.J). Reads journal JSON lines on stdin and
// prints one JSON object with the same shape as core.computeStats().
// Usage: logforge-scan [search-literal] [tz-offset-minutes-east]
// Read-only: it never touches the journal, files, or the network.
// Field extraction is zero-copy where possible; only unit names are owned.
use std::collections::HashMap;
use std::io::{self, Read, Write};

/// Raw (still JSON-escaped) string value for `key`, borrowed from the line.
fn raw_field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let pat_len = key.len() + 3; // key":"
    let mut search_from = 0;
    loop {
        let idx = line[search_from..].find(key)? + search_from;
        // require exact "key":" framing
        if idx >= 1 && line.as_bytes()[idx - 1] == b'"'
            && line[idx + key.len()..].starts_with("\":\"") {
            let start = idx + pat_len;
            let bytes = line.as_bytes();
            let mut i = start;
            while i < bytes.len() {
                match bytes[i] {
                    b'\\' => i += 2,
                    b'"' => return Some(&line[start..i]),
                    _ => i += 1,
                }
            }
            return Some(&line[start..]);
        }
        search_from = idx + key.len();
    }
}

/// Unescape a JSON string value only when it actually contains escapes.
fn unescape(raw: &str) -> std::borrow::Cow<'_, str> {
    if !raw.contains('\\') { return std::borrow::Cow::Borrowed(raw); }
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c != '\\' { out.push(c); continue; }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('u') => {
                let hex: String = chars.by_ref().take(4).collect();
                if let Ok(n) = u32::from_str_radix(&hex, 16) {
                    if (0xD800..0xDC00).contains(&n) {
                        // High surrogate: combine with a following \uXXXX low
                        // surrogate (JSON encodes astral characters this way).
                        let mut peek = chars.clone();
                        if peek.next() == Some('\\') && peek.next() == Some('u') {
                            let hex2: String = peek.by_ref().take(4).collect();
                            if let Ok(m) = u32::from_str_radix(&hex2, 16) {
                                if (0xDC00..0xE000).contains(&m) {
                                    chars = peek;
                                    let cp = 0x10000 + ((n - 0xD800) << 10) + (m - 0xDC00);
                                    if let Some(ch) = char::from_u32(cp) { out.push(ch); }
                                    continue;
                                }
                            }
                        }
                    } else if let Some(ch) = char::from_u32(n) { out.push(ch); }
                }
            }
            Some(other) => out.push(other),
            None => {}
        }
    }
    std::borrow::Cow::Owned(out)
}

/// Remove terminal escape sequences / control chars (matches core.sanitizeText
/// for the purpose of search matching and unit names).
fn strip_escapes(s: &str) -> std::borrow::Cow<'_, str> {
    let hostile = |c: char| (c as u32) < 0x20 && c != '\t' && c != '\n'
        || ('\u{7f}'..='\u{9f}').contains(&c)
        || ('\u{202a}'..='\u{202e}').contains(&c)
        || ('\u{2066}'..='\u{2069}').contains(&c) || c == '\u{feff}';
    if !s.chars().any(hostile) {
        return std::borrow::Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.peek() {
                Some('[') => { chars.next(); for n in chars.by_ref() { if ('@'..='~').contains(&n) { break; } } }
                Some(']') => { chars.next(); for n in chars.by_ref() { if n == '\u{7}' { break; } } }
                _ => { chars.next(); }
            }
        } else if !hostile(c) {
            out.push(c);
        }
    }
    std::borrow::Cow::Owned(out)
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// journal JSON encodes a non-UTF8 MESSAGE as a byte array: "MESSAGE":[104,105].
/// Decode it (lossy) so search matching agrees with core.parseEntry.
fn byte_array_message(line: &str) -> Option<String> {
    let idx = line.find("\"MESSAGE\":[")?;
    let rest = &line[idx + 11..];
    let end = rest.find(']')?;
    let bytes: Vec<u8> = rest[..end].split(',')
        .filter_map(|t| t.trim().parse::<u8>().ok()).collect();
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let search = args.get(1).cloned().unwrap_or_default().to_lowercase();
    let tz_offset_min: i64 = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut input = String::new();
    if io::stdin().read_to_string(&mut input).is_err() { return; }
    let mut by_priority = [0u64; 8];
    let mut by_hour = [0u64; 24];
    let mut units: HashMap<String, u64> = HashMap::new();
    let (mut total, mut errors, mut matches) = (0u64, 0u64, 0u64);
    for line in input.lines() {
        let trimmed = line.trim();
        // Match core.parseJournalJson: unparseable / non-object lines are
        // counted as bad there, never as entries in the statistics.
        if trimmed.is_empty() || !trimmed.starts_with('{') || !trimmed.ends_with('}') { continue; }
        total += 1;
        let priority: i64 = raw_field(line, "PRIORITY")
            .and_then(|v| v.parse().ok()).unwrap_or(6);
        let priority = if (0..=7).contains(&priority) { priority } else { 6 };
        by_priority[priority as usize] += 1;
        if priority <= 3 { errors += 1; }
        let unit_raw = raw_field(line, "_SYSTEMD_UNIT")
            .or_else(|| raw_field(line, "UNIT"))
            .or_else(|| raw_field(line, "SYSLOG_IDENTIFIER"))
            .or_else(|| raw_field(line, "_COMM"))
            .unwrap_or("");
        let unit_un = unescape(unit_raw);
        // core.sanitizeText caps unit names at 128 characters + marker.
        let unit_clean = strip_escapes(&unit_un);
        let unit: String = if unit_clean.chars().count() > 128 {
            format!("{} \u{2026}[truncated]", unit_clean.chars().take(128).collect::<String>())
        } else { unit_clean.into_owned() };
        if !unit.is_empty() { *units.entry(unit.clone()).or_insert(0) += 1; }
        if let Some(usec) = raw_field(line, "__REALTIME_TIMESTAMP")
            .and_then(|v| v.parse::<i64>().ok()) {
            if usec > 0 {
                let local_sec = usec / 1_000_000 + tz_offset_min * 60;
                let hour = ((local_sec.div_euclid(3600)) % 24 + 24) % 24;
                by_hour[hour as usize] += 1;
            }
        }
        if !search.is_empty() {
            let owned;
            let message = match raw_field(line, "MESSAGE") {
                Some(m) => m,
                None => { owned = byte_array_message(line).unwrap_or_default(); &owned }
            };
            let msg_un = unescape(message);
            // core.sanitizeText caps messages at 4000 characters before
            // search matching; do the same so both engines agree.
            let msg_clean = strip_escapes(&msg_un);
            let clean: String = if msg_clean.chars().count() > 4000 {
                format!("{} \u{2026}[truncated]", msg_clean.chars().take(4000).collect::<String>())
            } else { msg_clean.into_owned() };
            // Case-insensitive literal match over "message unit", as in core.js.
            let mut hay = String::with_capacity(clean.len() + unit.len() + 1);
            hay.push_str(&clean); hay.push(' '); hay.push_str(&unit);
            if hay.to_lowercase().contains(&search) { matches += 1; }
        }
    }
    let mut top: Vec<(String, u64)> = units.into_iter().collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    top.truncate(10);
    let top_json: Vec<String> = top.iter()
        .map(|(u, c)| format!("{{\"unit\":\"{}\",\"count\":{}}}", json_escape(u), c)).collect();
    let out = format!(
        "{{\"total\":{},\"errors\":{},\"matches\":{},\"byPriority\":{:?},\"byHour\":{:?},\"topUnits\":[{}]}}\n",
        total, errors, matches, by_priority, by_hour, top_json.join(","));
    let _ = io::stdout().write_all(out.as_bytes());
}
