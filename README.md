# LogForge

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/logforge

LogForge is a native Ubuntu/Linux journal and log viewer (A.R.J), published under the FORGE brand.

It reads the systemd journal with scope, priority, unit, time-range, and literal and safe-regex text-search filters with saved presets; follows new entries live with pause, a bounded buffer, and rate-limited alert rules; lists failed units and recorded boots; shows kernel messages; browses allowlisted `/var/log` files with tail-bounded reading; computes statistics with an error-spike timeline; bookmarks entries; and exports filtered entries to text, JSON, CSV, or a Markdown incident summary.

## Install

Downloadable native packages only (no web/PWA release):

- **AppImage:** make executable (`chmod +x LogForge-*.AppImage`) and run it.
- **Debian package:** `sudo apt install ./LogForge-*.deb`

Packages are unsigned in this release. Verify downloads against `SHA256SUMS` in the release folder: `sha256sum -c SHA256SUMS`.

## Features

- Journal queries: system/user/all scope, priority emerg–debug, unit filter with suggestions, boot/hour/today/custom time ranges, literal or safe-regex search with highlighting, 100–5,000 line bounds, cancel
- Saved query presets: four built-in presets (errors this boot, warnings last hour, authentication failures today, kernel errors) plus up to 50 of your own, stored on this device
- Follow alert rules: pattern (literal or safe regex), priority and unit gates, per-rule cooldown and a global cap of 5 alerts per minute, desktop notifications (can be turned off), in-app alert history with suppressed-match count
- Safe regex search in journal and follow: safety-checked patterns (no backreferences, lookaround, nested or adjacent unbounded quantifiers), filtered locally under a time budget with honest partial-result reporting; the pattern is never sent to journalctl
- CSV export (spreadsheet formula-injection guarded) and a Markdown incident summary: totals, priority and unit breakdowns, most repeated messages, error spikes, first/last error
- Bookmarks: star any entry (journal, follow, or log file), persisted on this device, up to 200
- Error-spike timeline in Statistics: errors per time bucket with a spike threshold and a list of spike buckets
- Follow mode: live tail with pause/resume, 5,000-entry bounded buffer with dropped count, auto-scroll, guaranteed child cleanup
- Failed units (system + user) and boot list, both click-through to filtered journal views
- Kernel messages view; allowlisted log-file browser (tail read 2 MiB / 5,000 lines, symlink-escape refusal)
- Statistics: totals, errors, warnings, search matches, by priority, top units, by hour of day, error-spike timeline
- Export filtered entries (.txt/.json/.csv, Markdown incident summary), copy line, entry detail, bookmarks, wrap toggle, capped rendering with Show more
- Hostile log content treated as inert text: ANSI/control stripping, length caps, text-node-only rendering
- Sandboxed renderer, context isolation, narrow validated IPC, no shell, CSP `connect-src 'none'`, fully offline
- Rust statistics helper with measured benefit and a JavaScript fallback (see `docs/RUST_ASSESSMENT.md`)
- Hamburger navigation, Back/Close controls, keyboard access, visible focus, reduced-motion support, readable monospace type
- Honest permission limits: shows only what your account may read, never requests administrator rights

## Documentation

See `GUIDE.md` for the full user guide (also available inside the app), `docs/LESSONS.md` for engineering lessons, `docs/RUST_ASSESSMENT.md` for the Rust measurement, and `RELEASE_NOTES.md` for release details.

## Pro and sponsor

The free version is complete and no feature is locked. A Pro path is
planned in the architecture, but no Pro checkout or license activation is
active in this release. You can support A.R.J voluntarily through the
coffee icon in the app, which opens the official donate page:
https://arj-donate.pages.dev. No feature is locked behind a donation.

## License

Proprietary A.R.J License. See `LICENSE`. Owner: A.R.J. Official home: https://github.com/ARJ-CODEX

## Version 1.0.14 — Linux install permissions fix

The `.deb` now installs with directories 755, files 644 and executables 755, so normal users can launch LogForge without "Permission denied" or manual `chmod`.

## Version 1.0.13 — sound regex overlap detection

Ambiguous-alternation detection no longer samples characters:
character-class and escape-class branches such as `(\w|[b])` or
`([ab]|[bc])` are checked by exact set membership (conservatively
when a set cannot be enumerated), so repeated groups that overlap
only on an unsampled character are refused instead of freezing
search and highlighting. Provably disjoint pairs such as
`(\d|[a-f])` still work. Existing settings and user data are
preserved.

## Version 1.0.12 — regex branch-multiplicity fix

Ambiguous alternation groups are now bounded by the product of their
overlapping branch counts, not just the group count: a pattern such
as `(a|aa|aaa|aaaa|aaaaa|aaaaaa)` repeated six times could freeze
search and highlighting on long log lines and is refused. Bounded
patterns and disjoint alternation such as `(GET|POST) (200|404)`
still work. Existing settings and user data are preserved.

## Version 1.0.11 — regex safety and bounded-input fixes

Repeated ambiguous alternation groups such as `(a|aa)(a|aa)...` and
quantifiers hidden behind an alternation branch such as `(a+|aa)a+`
are refused; both could freeze search and highlighting on one long
log line. Settings and user-data files are read with a hard byte cap
even if the file grows while being read, journal and plain-log
parsing no longer materializes the whole text as line strings, and
the Rust statistics helper caps its input, line length, and total
parsed values, falling back to the JavaScript engine beyond those
caps instead of allocating without bound. Existing settings and
user data are preserved.

## Version 1.0.10 — follow, search, and buffering fixes

Follow mode now notices when its journal process ends instead of
claiming to follow a dead process. Literal search matches non-ASCII
case variants (`café` finds `CAFÉ`). Large follow bursts keep every
parseable entry, and discarded or unreadable lines are counted in
the dropped total. Existing settings and user data are preserved.

## Version 1.0.9 — highlight, statistics, follow, and keyboard fixes

Search highlighting no longer duplicates text for zero-length regex
matches or length-changing case folds. The Rust statistics helper now
parses journal JSON properly, so its numbers agree with the JavaScript
fallback on duplicate keys, embedded field text, and non-string
fields. Follow sessions are id-tagged so stale batches cannot leak
into a new session, and entry rows, tables, the drawer, and dialogs
are fully keyboard-operable. Existing settings and user data are
preserved.

## Version 1.0.8 — regex-safety root fix

Quantifiers separated by a group, alternation, or encoded literal
(`a+(a)a+(a)b`, `a+\u0061a+b`) are now refused; they bypassed the
separator check and could hang on long log lines. Corrupt-record
backups never overwrite an existing backup, duplicate alert rule
names are refused, and Electron is updated to 45. Existing settings
and user data are preserved.

## Version 1.0.7 — bounded-quantifier regex safety

Variable-length bounded quantifiers such as `a{0,20}a{0,20}b` and
`.{0,20}` segments are now refused like unbounded ones, because they
could hang on long log lines; useful patterns (`error.*timeout`,
`\d+\.\d+`, IP addresses, dates) still work. Salvaged presets, alert
rules, and bookmarks are persisted immediately at load, and preset
apply/save status reports only what actually happened. Existing
settings and user data are preserved.

## Version 1.0.6 — safety and honesty fixes

Regex safety now refuses nested quantified alternations such as
`((a|aa))+b` and patterns with two unbounded wildcards such as
`a.*a.*b`, which could hang on long log lines; one wildcard
(`error.*timeout`) still works. The error-spike timeline covers long
spans without lumping late entries into the last bucket, one invalid
stored preset/rule/bookmark no longer wipes the rest, exports write
atomically and cannot double-fire, a log-file name replaced by a FIFO
is refused instead of hanging, non-ASCII literal search works, and
cancel/preset/bookmark status reporting is honest. Existing settings,
presets, alert rules, and bookmarks are preserved.

## Version 1.0.5 — presets, alerts, regex, CSV, bookmarks

Saved query presets with four built-ins, follow alert rules with cooldown and a 5-per-minute notification cap, safety-checked regex search filtered locally under a time budget, CSV export and Markdown incident summary, persistent bookmarks, and an error-spike timeline in Statistics. All of it is free; no feature is locked. Existing settings are preserved; presets, alert rules, and bookmarks are stored on this device only.

## Version 1.0.4 — credit-text update

Removed the former credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar. Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.3 — A.R.J links update

Three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee
donate icon) now sit in the menu footer above © A.R.J, with no bottom
footer bar. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.2 — closing, unsaved changes, and navigation fixes

Closing the LogForge window always asks **Stay** or **Exit** first, so the
app never closes by accident from its main screen. The question is
stronger when there are unsaved changes or work is running, and choosing
Stay leaves everything untouched. Internal Back/navigation is immediate
unless unsaved data or a running operation would be lost. Leaving live follow mode while it is running asks whether to stop following or stay. Leaving Settings with unsaved changes asks whether to discard them or keep editing.
After you confirm Exit, LogForge stops its own helper processes and waits
for cleanup, so no zombie or orphaned processes are left behind. Saved
data and settings are preserved.

Download LogForge 1.0.14 (AppImage or .deb, Linux x86_64, unsigned) from
the official releases page:
https://github.com/ARJ-CODEX/logforge/releases — verify your download
against the published `SHA256SUMS` before installing.
