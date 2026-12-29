# Changelog — LogForge

## 1.0.14 — 2026-12-29

- Fixed Linux `.deb` install permissions: installed directories are now 755, files 644 and executables 755, so normal (non-root) users can launch LogForge without "Permission denied".

## 1.0.13

- Regex safety: ambiguous-alternation overlap detection is sound instead of sample-based. Class/escape branches overlapping only on an unsampled character (`(\w|[b])`, `([ab]|[bc])` repeated) were classified disjoint and could freeze search/highlighting on maximum-length log lines; enumerable character sets are now tested exactly and non-enumerable pairs are assumed to overlap unless provably disjoint, in both search and highlighting. Provably disjoint pairs (`(\d|[a-f])`, `(\d|\s)`) still work.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.12

- Regex safety: ambiguous alternation groups are bounded by the product of their overlapping branch counts (at most 64 combinations), not only by group count. Six 6-branch groups such as `(a|aa|aaa|aaaa|aaaaa|aaaaaa)` repeated could freeze search/highlighting on maximum-length log lines despite passing the group cap; they are now refused in both search and highlighting. Bounded patterns and disjoint alternation still work.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.11

- Regex safety: repeated ambiguous alternation groups (`(?:a|aa)` repeated, `(|a)` repeated, `([a-z]|a)` repeated) are refused; they froze search/highlighting for seconds on one maximum-length log line despite containing no quantified group. A quantified ambiguous group (`(a+|aa)`) may appear at most once.
- Regex safety: a quantifier separated from the next quantifier only by an alternation branch (`(a+|aa)a+b`) is refused; the separator scan mistook the branch bar for a safe separator and the pattern froze on long lines. Useful patterns (`error.*timeout`, `(\d+)\.(\d+)`, `(GET|POST) (200|404)`) still work.
- Bounded input: settings/user-data reads enforce their byte cap during the read (a file growing mid-read is no longer loaded whole), child stderr is hard-capped, and journal/plain-log parsing iterates lines without splitting the whole text into line strings.
- The Rust statistics helper caps stdin (32 MiB), single-line length (1 MiB), and total parsed values per line; beyond a cap it exits nonzero and statistics fall back to the JavaScript engine with identical results instead of allocating without bound.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.10

- Follow mode now notices when its journal process ends: the preload bridge dropped the session id from the end event, so the window ignored it and claimed to be following a dead process.
- Literal search is case-insensitive for non-ASCII text too (`café` matches `CAFÉ`); journalctl only folds ASCII case, so case variants are now matched explicitly.
- Follow buffering no longer discards parseable entries in a large burst, and every discarded or unreadable line is counted in the dropped total shown in the window.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.9

- Regex safety: a quantified multi-character group separated by its own text (`(?:ab)+ab(?:ab)+ab(?:ab)+c`) is refused; it bypassed the separator check and could hang on repeated-pattern log lines.
- Search highlighting no longer duplicates line text for zero-length regex matches (`x*` rendered `abc` as `aababc`) and marks the correct characters when case folding changes length (`İ`).
- The Rust statistics helper now parses journal JSON properly instead of substring-searching fields: duplicate keys, field-looking text inside messages, numeric/boolean fields, array lines, and the UTF-16 message cap now agree with the JavaScript fallback. Hour buckets use local time across DST changes.
- Follow mode sessions are id-tagged: batches, alerts, and end events from a previous session cannot leak into a new one, stopping a start in flight works, and leaving the view during start asks first.
- Keyboard: entry rows and clickable table rows open with Enter/Space, the navigation drawer manages focus, and the detail and confirmation dialogs trap Tab and restore focus.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.8

- Regex safety root fix: quantifiers separated by a group, alternation, or encoded literal (`a+(a)a+(a)b`, `a+(a|b)a+(a|b)b`, `a+\u0061a+b`) are refused; these bypassed the separator check and could hang for minutes on one long log line. Named backreferences are refused too. Useful patterns (`error.*timeout`, `a+(b|c)d+`, IP addresses, dates) still work.
- Corrupt settings/user-data backups are created exclusively with a unique name and never overwrite an existing backup; restoring a backup never overwrites a record saved meanwhile, and salvaged data is not written over the original if the backup could not be made.
- Duplicate alert rule names are refused on save (alert history stays unambiguous); salvage keeps the first rule of a duplicated name.
- Electron updated from 35 (end of life) to 45.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.7

- Regex safety: variable-length bounded quantifiers (`a{0,20}a{0,20}b`, `.{0,20}` segments, repeated `a?`) are refused like unbounded ones; six adjacent `{0,20}` segments could hang on one long log line. Quantifiers separated only by text they can also match (`\w{0,20}a\w{0,20}a…`) are refused too. Useful patterns (`error.*timeout`, `\d+\.\d+`, IP addresses, dates) still work.
- Salvaged presets, alert rules, and bookmarks are written back to disk immediately at load; closing the app before the next save no longer loses them.
- Applying a preset claims success only when its query actually ran; saving a preset reports the stored name.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.6

- Regex safety: nested quantified alternations (`((a|aa))+b`) and two unbounded wildcards (`a.*a.*b`) are refused; both could hang on long log lines despite the scan time budget. One wildcard (`error.*timeout`) still works.
- Error-spike timeline covers spans longer than 48 days with wider buckets instead of lumping late entries into the last bucket.
- One invalid stored preset, alert rule, or bookmark no longer wipes the rest: the original file is backed up and valid items are kept. Duplicate ids and non-list fields are rejected on save.
- Exports write atomically (a failed export cannot truncate the chosen file), cannot double-fire, and keep the summary label from export start. Cancel, preset-apply, and bookmark status are reported honestly; overlapping saves are serialized so updates cannot be lost.
- A log-file name replaced by a FIFO or other non-regular file is refused instead of hanging; non-ASCII literal search (for example café) works; CSV formula guard also covers leading whitespace and `|`.
- Statistics fall back to JavaScript when the raw journal contains unreadable lines; the Rust helper now handles ST-terminated OSC escapes, numeric priority/timestamp fields, and empty-unit fallback.
- Existing settings, presets, alert rules, and bookmarks preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.5

- Saved query presets: four built-ins plus up to 50 user presets, stored on this device.
- Follow alert rules (literal or safe-regex pattern, priority/unit gates) with per-rule cooldown, a global cap of 5 alerts per minute, desktop notifications, and an in-app alert history with suppressed count.
- Safe regex search in journal and follow: catastrophic patterns refused, local filtering under a time budget with partial-result reporting, pattern never sent to journalctl.
- CSV export with formula-injection guard and a Markdown incident summary.
- Persistent bookmarks (up to 200) and an error-spike timeline in Statistics.
- Existing settings preserved. Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.4

- Removed the former credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar.
- Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.3

- A.R.J links update: three circular icons (GitHub, A.R.J apps home,
  and the coffee donate icon) now sit in the menu footer above
  © A.R.J, with no bottom footer bar. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.2

- Boot-list queries are labelled with their boot and only run after
  navigation to the journal view succeeds; renderer queries cannot
  double-fire.
- Kernel view re-queries on entry, and returning to Journal after Kernel
  re-queries instead of showing stale kernel results.
- Entering Files always resets to the file list panel, keeping its Back
  button to return from an open file.
- Wrap toggle persists, stays in sync with Settings, and reverts with an
  honest error if saving fails.
- Documented Rust-helper/JavaScript statistics divergences verified
  against the shipped helper.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.1

- Back law: closing the LogForge window now asks Stay / Exit first, with
  stronger wording when unsaved changes or a running operation would be
  lost. Internal Back/navigation stays immediate unless unsaved data or a
  running operation is at stake, then it asks with clear options.
- Confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data/config preserved.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

- Permanent-test audit: journal queries take a main-process claim, settings saves use unique exclusive temp files, and dropped/truncated lines are reported.

## 1.0.0

- Initial release: systemd journal viewer (scope, priority, unit, time range,
  literal search with highlighting), follow/live tail with pause and bounded
  buffer, kernel messages, failed units, boot list, allowlisted log-file
  browser with tail-bounded reading, statistics, text/JSON export, copy line,
  entry detail, wrap toggle.
- Hostile-content hardening: ANSI/control stripping, length caps, text-only
  rendering, sandboxed renderer, narrow validated IPC, no shell, offline CSP.
- Rust statistics helper with measured benefit and JavaScript fallback.
- Native Ubuntu/Linux packages: AppImage and .deb (unsigned, checksums provided).
