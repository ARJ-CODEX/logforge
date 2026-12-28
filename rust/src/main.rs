// LogForge statistics helper (A.R.J). Reads journal JSON lines on stdin and
// prints one JSON object with the same shape as core.computeStats().
// Usage: logforge-scan [search-literal] [tz-offset-minutes-east]
// Read-only: it never touches the journal, files, or the network.
//
// This is a real (small) JSON parser, not a substring search: the previous
// raw_field() scan diverged from core.parseEntry on duplicate keys (first
// won here, last wins in JSON.parse), field-looking text inside MESSAGE
// ("PRIORITY":0 embedded in a message was read as the priority), numeric
// or boolean field values, array lines, and the message cap (counted in
// chars here, UTF-16 code units in core.sanitizeText). Statistics must
// not depend on which engine happens to run.
use std::collections::HashMap;
use std::io::{self, Read, Write};

#[derive(Clone, Debug)]
enum Value {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
    Arr(Vec<Value>),
    Obj,
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
    // Total values/keys budget for one line: a single journal line is
    // capped (see main), but nested arrays/objects inside it could
    // still allocate far beyond the line size. Exceeding the budget
    // sets `over` and main exits nonzero so the caller falls back to
    // the JavaScript engine instead of silently diverging.
    budget: usize,
    over: bool,
}

impl<'a> Parser<'a> {
    fn ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\n' | b'\r')
        {
            self.pos += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }
    fn expect(&mut self, b: u8) -> Option<()> {
        self.ws();
        if self.peek() == Some(b) {
            self.pos += 1;
            Some(())
        } else {
            None
        }
    }
    fn string(&mut self) -> Option<String> {
        self.ws();
        if self.peek() != Some(b'"') {
            return None;
        }
        self.pos += 1;
        let mut out = String::new();
        loop {
            let b = self.peek()?;
            match b {
                b'"' => {
                    self.pos += 1;
                    return Some(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let e = self.peek()?;
                    self.pos += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hex = |p: &mut Parser<'a>| -> Option<u32> {
                                let s = std::str::from_utf8(
                                    p.bytes.get(p.pos..p.pos + 4)?,
                                )
                                .ok()?;
                                if !s.bytes().all(|c| c.is_ascii_hexdigit()) {
                                    return None;
                                }
                                p.pos += 4;
                                u32::from_str_radix(s, 16).ok()
                            };
                            let n = hex(self)?;
                            if (0xD800..0xDC00).contains(&n) {
                                // High surrogate: combine a following
                                // \uXXXX low surrogate; a lone surrogate
                                // becomes U+FFFD (JSON.parse keeps it as a
                                // lone code unit, which sanitize/rendering
                                // also surfaces as a replacement glyph).
                                let save = self.pos;
                                let mut combined = None;
                                if self.bytes.get(self.pos..self.pos + 2)
                                    == Some(b"\\u".as_slice())
                                {
                                    self.pos += 2;
                                    if let Some(m) = hex(self) {
                                        if (0xDC00..0xE000).contains(&m) {
                                            combined = char::from_u32(
                                                0x10000
                                                    + ((n - 0xD800) << 10)
                                                    + (m - 0xDC00),
                                            );
                                        }
                                    }
                                }
                                match combined {
                                    Some(ch) => out.push(ch),
                                    None => {
                                        self.pos = save;
                                        out.push('\u{fffd}');
                                    }
                                }
                            } else if let Some(ch) = char::from_u32(n) {
                                out.push(ch);
                            } else {
                                out.push('\u{fffd}');
                            }
                        }
                        _ => return None,
                    }
                }
                0x00..=0x1f => return None, // raw control char: invalid JSON
                _ => {
                    // Copy one UTF-8 scalar.
                    let rest = std::str::from_utf8(&self.bytes[self.pos..]).ok()?;
                    let ch = rest.chars().next()?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
    }
    fn number(&mut self) -> Option<Value> {
        self.ws();
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek()? {
            b'0' => self.pos += 1,
            b'1'..=b'9' => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        text.parse::<f64>().ok().map(Value::Num)
    }
    fn value(&mut self, depth: usize) -> Option<Value> {
        if depth > 100 {
            return None;
        }
        if self.budget == 0 {
            self.over = true;
            return None;
        }
        self.budget -= 1;
        self.ws();
        match self.peek()? {
            b'"' => self.string().map(Value::Str),
            b'{' => {
                self.pos += 1;
                self.ws();
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                    return Some(Value::Obj);
                }
                loop {
                    self.string()?;
                    self.expect(b':')?;
                    self.value(depth + 1)?;
                    self.ws();
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b'}' => {
                            self.pos += 1;
                            return Some(Value::Obj);
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                let mut items = Vec::new();
                self.ws();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                    return Some(Value::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    if items.len() > 200_000 {
                        return None;
                    }
                    self.ws();
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b']' => {
                            self.pos += 1;
                            return Some(Value::Arr(items));
                        }
                        _ => return None,
                    }
                }
            }
            b't' => self.literal("true", Value::Bool(true)),
            b'f' => self.literal("false", Value::Bool(false)),
            b'n' => self.literal("null", Value::Null),
            _ => self.number(),
        }
    }
    fn literal(&mut self, text: &str, value: Value) -> Option<Value> {
        if self.bytes.get(self.pos..self.pos + text.len())
            == Some(text.as_bytes())
        {
            self.pos += text.len();
            Some(value)
        } else {
            None
        }
    }
    /// Top-level object as a last-key-wins map, like JSON.parse.
    fn top_object(&mut self) -> Option<HashMap<String, Value>> {
        self.expect(b'{')?;
        let mut map = HashMap::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Some(map);
        }
        loop {
            if self.budget == 0 {
                self.over = true;
                return None;
            }
            self.budget -= 1;
            let key = self.string()?;
            self.expect(b':')?;
            let value = self.value(0)?;
            map.insert(key, value); // duplicate keys: last wins
            self.ws();
            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => {
                    self.pos += 1;
                    return Some(map);
                }
                _ => return None,
            }
        }
    }
    fn at_end(&mut self) -> bool {
        self.ws();
        self.pos >= self.bytes.len()
    }
}

/// JavaScript Number(value) for the shapes journal JSON can carry.
fn js_number(value: &Value) -> f64 {
    match value {
        Value::Num(n) => *n,
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Null => 0.0,
        Value::Obj => f64::NAN,
        Value::Arr(items) => {
            // Number(array) is Number(array.join(',')); nested arrays
            // flatten the same way, null/undefined become empty strings.
            let joined = items
                .iter()
                .map(|v| match v {
                    Value::Null => String::new(),
                    other => js_string(other),
                })
                .collect::<Vec<_>>()
                .join(",");
            js_number_str(&joined)
        }
        Value::Str(s) => js_number_str(s),
    }
}

fn js_number_str(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let lower = t.to_ascii_lowercase();
    for (prefix, radix) in [("0x", 16), ("0b", 2), ("0o", 8)] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            return i64::from_str_radix(rest, radix)
                .map(|n| n as f64)
                .unwrap_or(f64::NAN);
        }
    }
    // Rust's parser also accepts 'inf'/'NaN'/underscores in some forms;
    // JavaScript Number() does not.
    if t.bytes().any(|b| !(b.is_ascii_digit()
        || matches!(b, b'+' | b'-' | b'.' | b'e' | b'E')))
    {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// JavaScript String(value) for the shapes journal JSON can carry.
fn js_string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        Value::Obj => "[object Object]".to_string(),
        Value::Arr(items) => items
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Num(n) => {
            if n.is_nan() {
                "NaN".to_string()
            } else if n.is_infinite() {
                if *n > 0.0 { "Infinity" } else { "-Infinity" }.to_string()
            } else if *n == n.trunc() && n.abs() < 1e21 {
                format!("{}", *n as i64)
            } else {
                format!("{}", n)
            }
        }
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Str(s) => !s.is_empty(),
        Value::Num(n) => *n != 0.0 && !n.is_nan(),
        Value::Bool(b) => *b,
        Value::Null => false,
        Value::Arr(_) | Value::Obj => true,
    }
}

/// core.sanitizeText: strip terminal escapes / controls / bidi, then cap
/// by UTF-16 code units (never splitting a surrogate pair) with a marker.
fn sanitize(input: &str, cap: usize) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\u{1b}' {
            // OSC: ESC ] ... BEL or ESC \  (only when terminated)
            if chars.get(i + 1) == Some(&']') {
                let mut j = i + 2;
                let mut terminated = None;
                while j < chars.len() {
                    if chars[j] == '\u{7}' {
                        terminated = Some(j + 1);
                        break;
                    }
                    if chars[j] == '\u{1b}' {
                        if chars.get(j + 1) == Some(&'\\') {
                            terminated = Some(j + 2);
                        }
                        break;
                    }
                    j += 1;
                }
                if let Some(end) = terminated {
                    i = end;
                    continue;
                }
                // Unterminated: core's other-ESC rule removes ESC and ']'.
                i += 2;
                continue;
            }
            // CSI: ESC [ [0-9;:]* [ -/]* [@-~]
            if chars.get(i + 1) == Some(&'[') {
                let mut j = i + 2;
                while j < chars.len()
                    && (chars[j].is_ascii_digit() || matches!(chars[j], ';' | ':'))
                {
                    j += 1;
                }
                while j < chars.len() && (' '..='/').contains(&chars[j]) {
                    j += 1;
                }
                if j < chars.len() && ('@'..='~').contains(&chars[j]) {
                    i = j + 1;
                    continue;
                }
                i += 2; // not a CSI: ESC and '[' are removed, rest stays
                continue;
            }
            // Other ESC sequences: ESC + one char in @-Z or \-_
            if let Some(&next) = chars.get(i + 1) {
                if ('@'..='Z').contains(&next) || ('\\'..='_').contains(&next) {
                    i += 2;
                    continue;
                }
            }
            i += 1; // lone ESC is a C0 control: removed, next char stays
            continue;
        }
        let hostile = (c as u32) < 0x20 && c != '\t' && c != '\n'
            || ('\u{7f}'..='\u{9f}').contains(&c)
            || ('\u{202a}'..='\u{202e}').contains(&c)
            || ('\u{2066}'..='\u{2069}').contains(&c)
            || c == '\u{feff}';
        if !hostile {
            out.push(c);
        }
        i += 1;
    }
    // Cap in UTF-16 code units like String.length / slice in core.
    let units: usize = out.chars().map(|c| c.len_utf16()).sum();
    if units > cap {
        let mut used = 0;
        let mut cut = String::new();
        for c in out.chars() {
            if used + c.len_utf16() > cap {
                break;
            }
            used += c.len_utf16();
            cut.push(c);
        }
        // core cuts one more unit rather than splitting a surrogate pair;
        // the loop above already stops before a pair that would not fit.
        format!("{} \u{2026}[truncated]", cut)
    } else {
        out
    }
}

/// core.sanitizeText(value, cap): arrays are journal byte-array messages.
fn sanitize_value(value: &Value, cap: usize) -> String {
    match value {
        Value::Arr(items) => {
            let bytes: Vec<u8> = items
                .iter()
                .take((cap + 16) * 4)
                .filter_map(|v| match v {
                    Value::Num(n)
                        if n.fract() == 0.0 && *n >= 0.0 && *n <= 255.0 =>
                    {
                        Some(*n as u8)
                    }
                    _ => None,
                })
                .collect();
            sanitize(&String::from_utf8_lossy(&bytes), cap)
        }
        other => sanitize(&js_string(other), cap),
    }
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
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32))
            }
            c => out.push(c),
        }
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let search = args.get(1).cloned().unwrap_or_default().to_lowercase();
    let tz_offset_min: i64 = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(0);
    // Bounded input: never read stdin whole without a cap. The caller
    // sends at most 32 MiB of journal JSON; anything larger is refused
    // with a nonzero exit so the caller falls back to JavaScript.
    const MAX_INPUT: u64 = 32 * 1024 * 1024;
    const MAX_LINE: usize = 1024 * 1024;
    let mut input = String::new();
    if io::stdin()
        .take(MAX_INPUT + 1)
        .read_to_string(&mut input)
        .is_err()
    {
        std::process::exit(2);
    }
    if input.len() as u64 > MAX_INPUT {
        std::process::exit(2);
    }
    let mut by_priority = [0u64; 8];
    let mut by_hour = [0u64; 24];
    let mut units: HashMap<String, u64> = HashMap::new();
    let (mut total, mut errors, mut matches) = (0u64, 0u64, 0u64);
    for line in input.lines() {
        // core.parseJournalJson caps at MAX_LINES entries.
        if total >= 5000 {
            break;
        }
        if line.len() > MAX_LINE {
            // One giant line: refuse rather than allocate without
            // bound or skip it (skipping would diverge from JS).
            std::process::exit(2);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Match core.parseJournalJson + parseEntry: an unparseable line or
        // a non-object scalar is "bad" there (the caller then falls back
        // to JS), while a JSON array still produces a default entry.
        let mut parser = Parser {
            bytes: trimmed.as_bytes(),
            pos: 0,
            budget: 100_000,
            over: false,
        };
        let fields = if trimmed.starts_with('{') {
            match parser.top_object() {
                Some(map) if parser.at_end() => map,
                _ => {
                    if parser.over {
                        std::process::exit(2);
                    }
                    continue;
                }
            }
        } else if trimmed.starts_with('[') {
            match parser.value(0) {
                Some(Value::Arr(_)) if parser.at_end() => HashMap::new(),
                _ => {
                    if parser.over {
                        std::process::exit(2);
                    }
                    continue;
                }
            }
        } else {
            continue;
        };
        if parser.over {
            std::process::exit(2);
        }
        total += 1;
        let priority = fields
            .get("PRIORITY")
            .map(js_number)
            .filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= 7.0)
            .map(|n| n as usize)
            .unwrap_or(6);
        by_priority[priority] += 1;
        if priority <= 3 {
            errors += 1;
        }
        // core: obj._SYSTEMD_UNIT || obj.UNIT || ... (first truthy wins)
        let unit = ["_SYSTEMD_UNIT", "UNIT", "SYSLOG_IDENTIFIER", "_COMM"]
            .iter()
            .filter_map(|k| fields.get(*k))
            .find(|v| truthy(v))
            .map(|v| sanitize_value(v, 128))
            .unwrap_or_default();
        if !unit.is_empty() {
            *units.entry(unit.clone()).or_insert(0) += 1;
        }
        if let Some(usec) = fields.get("__REALTIME_TIMESTAMP").map(js_number) {
            // core: at = floor(usec/1000) when finite, > 0, within Date range
            if usec.is_finite() && usec > 0.0 && usec / 1000.0 <= 8_640_000_000_000_000.0 {
                let at_ms = (usec / 1000.0).floor() as i64;
                let local_ms = at_ms + tz_offset_min * 60_000;
                let hour = (local_ms.div_euclid(3_600_000) % 24 + 24) % 24;
                by_hour[hour as usize] += 1;
            }
        }
        if !search.is_empty() {
            let message = match fields.get("MESSAGE") {
                Some(Value::Null) | None => String::new(),
                Some(v) => sanitize_value(v, 4000),
            };
            let hay = format!("{} {}", message, unit).to_lowercase();
            if hay.contains(&search) {
                matches += 1;
            }
        }
    }
    let mut top: Vec<(String, u64)> = units.into_iter().collect();
    // core sorts ties by JS string comparison (UTF-16 code units).
    top.sort_by(|a, b| {
        b.1.cmp(&a.1).then_with(|| {
            a.0.encode_utf16().cmp(b.0.encode_utf16())
        })
    });
    top.truncate(10);
    let top_json: Vec<String> = top
        .iter()
        .map(|(u, c)| {
            format!(
                "{{\"unit\":\"{}\",\"count\":{}}}",
                json_escape(u),
                c
            )
        })
        .collect();
    let out = format!(
        "{{\"total\":{},\"errors\":{},\"matches\":{},\"byPriority\":{:?},\"byHour\":{:?},\"topUnits\":[{}]}}\n",
        total, errors, matches, by_priority, by_hour, top_json.join(",")
    );
    let _ = io::stdout().write_all(out.as_bytes());
}
