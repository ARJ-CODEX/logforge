# LogForge 1.0.13

Sound regex overlap detection. Native Linux desktop application:
AppImage and .deb (x64), unsigned; verify downloads against
SHA256SUMS.

- Character-class and escape-class alternation branches are checked
  for overlap exactly (conservatively when a set cannot be
  enumerated); repeated groups overlapping only on an unsampled
  character, which could freeze search and highlighting on long log
  lines, are refused.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.13-linux-x86_64.AppImage`
- `LogForge-1.0.13-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.12

Regex branch-multiplicity safety fix. Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads
against SHA256SUMS.

- Ambiguous alternation regex groups are bounded by the product of
  their overlapping branch counts; many-branch repetitions that
  could freeze search and highlighting on long log lines are refused.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.12-linux-x86_64.AppImage`
- `LogForge-1.0.12-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.11

Regex safety and bounded-input fixes. Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads
against SHA256SUMS.

- Repeated ambiguous alternation regex groups and quantifiers hidden
  behind an alternation branch are refused; both could freeze search
  and highlighting on one long log line.
- Settings and user-data files are read with a hard byte cap, and
  journal/plain-log parsing no longer materializes the whole text.
- The Rust statistics helper caps its input, line length, and parsed
  values, falling back to the JavaScript engine beyond those caps.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.11-linux-x86_64.AppImage`
- `LogForge-1.0.11-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.10

Follow, search, and buffering fixes. Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads
against SHA256SUMS.

- Follow mode reports honestly when its journal process ends instead
  of claiming to follow a dead process.
- Literal search matches non-ASCII case variants (`café` finds
  `CAFÉ`).
- Large follow bursts keep every parseable entry, and discarded or
  unreadable lines are counted in the dropped total.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.10-linux-x86_64.AppImage`
- `LogForge-1.0.10-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.9

Highlight, statistics, follow, and keyboard fixes. Native Linux
desktop application: AppImage and .deb (x64), unsigned; verify
downloads against SHA256SUMS.

- Regex safety refuses quantified groups separated by their own text
  (`(?:ab)+ab(?:ab)+c`); useful patterns still work.
- Highlighting never duplicates line text and marks the right
  characters for every case fold.
- Statistics agree between the Rust helper and the JavaScript
  fallback, including across DST changes.
- Follow sessions cannot leak entries or alerts into each other.
- Full keyboard operation for entries, tables, drawer, and dialogs.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.9-linux-x86_64.AppImage`
- `LogForge-1.0.9-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.8

Regex-safety root fix and backup honesty. Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads
against SHA256SUMS.

- Regex safety refuses quantifiers separated by a group, alternation,
  or encoded literal (`a+(a)a+(a)b`, `a+\u0061a+b`) and named
  backreferences; useful patterns (`error.*timeout`, `a+(b|c)d+`,
  IP addresses, dates) still work.
- Corrupt-record backups never overwrite an existing backup, and
  restoring one never overwrites a newer record.
- Duplicate alert rule names are refused on save.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.8-linux-x86_64.AppImage`
- `LogForge-1.0.8-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.7

Bounded-quantifier regex safety and honest preset status. Native Linux
desktop application: AppImage and .deb (x64), unsigned; verify
downloads against SHA256SUMS.

- Regex safety refuses variable-length bounded quantifiers
  (`a{0,20}a{0,20}b`, `.{0,20}` segments) that could hang on long log
  lines; useful patterns (`error.*timeout`, `\d+\.\d+`, IP
  addresses, dates) still work.
- Salvaged presets, alert rules, and bookmarks are persisted
  immediately at load instead of living only in memory.
- Preset apply/save status reports only what actually happened.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.7-linux-x86_64.AppImage`
- `LogForge-1.0.7-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.6

Safety and honesty fixes. Native Linux desktop application: AppImage
and .deb (x64), unsigned; verify downloads against SHA256SUMS.

- Regex safety refuses nested quantified alternations (`((a|aa))+b`)
  and two unbounded wildcards (`a.*a.*b`), which could hang on long
  log lines; one wildcard (`error.*timeout`) still works.
- Error-spike timeline covers long spans correctly; one invalid
  stored preset/rule/bookmark no longer wipes the rest.
- Atomic, single-flight exports; honest cancel/preset/bookmark
  status; serialized saves so overlapping updates cannot be lost.
- Non-regular log files (for example a FIFO) are refused instead of
  hanging; non-ASCII literal search works.
- Existing settings, presets, alert rules, and bookmarks preserved.
  No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.6-linux-x86_64.AppImage`
- `LogForge-1.0.6-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.5

Presets, alerts, regex, CSV, and bookmarks update. Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads against
SHA256SUMS.

- Saved query presets: four built-ins (errors this boot, warnings last
  hour, authentication failures today, kernel errors) plus up to 50 of
  your own, stored on this device.
- Follow alert rules with per-rule cooldown and a global cap of 5 alerts
  per minute, desktop notifications, and an in-app history that counts
  suppressed matches.
- Safe regex search: catastrophic patterns are refused with an
  explanation, filtering runs locally under a time budget, and partial
  results are reported honestly.
- CSV export (formula-injection guarded) and a Markdown incident
  summary with repeated messages, error spikes, and first/last error.
- Persistent bookmarks and an error-spike timeline in Statistics.
- Existing settings preserved; presets, rules, and bookmarks stay on
  this device. No feature is locked.
- You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.5-linux-x86_64.AppImage`
- `LogForge-1.0.5-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.4

Credit-text update. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Removed the former credit text from the interface. The three
  circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee
  donate icon) and © A.R.J remain in the menu footer, with no bottom
  footer bar. Existing settings and user data are preserved.
- You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.4-linux-x86_64.AppImage`
- `LogForge-1.0.4-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.3

A.R.J links update. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Three circular A.R.J link icons (GitHub, A.R.J apps home, and the
  coffee donate icon) now sit in the menu footer above © A.R.J,
  with no bottom footer bar. Existing settings and user data are
  preserved.
- You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `LogForge-1.0.3-linux-x86_64.AppImage`
- `LogForge-1.0.3-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# LogForge 1.0.2

Hardening release (A.R.J) (2026-12-25). Native Linux desktop
application: AppImage and .deb (x64), unsigned; verify downloads
against SHA256SUMS.

- Boot-list queries are labelled with their boot and only run after
  navigation to the journal view succeeds; renderer queries cannot
  double-fire.
- Kernel view re-queries on entry, and returning to Journal after Kernel
  re-queries instead of showing stale kernel results.
- Entering Files always resets to the file list panel.
- Wrap toggle persists, stays in sync with Settings, and reverts with an
  honest error if saving fails.
- Documented Rust-helper/JavaScript statistics divergences verified
  against the shipped helper.

Downloads:
- `LogForge-1.0.2-linux-x86_64.AppImage` — `chmod +x` and run.
- `LogForge-1.0.2-linux-amd64.deb` — `sudo apt install ./LogForge-1.0.2-linux-amd64.deb`.
- Verify with `sha256sum -c SHA256SUMS` before installing.

---

# LogForge 1.0.1

Back-law release (A.R.J). Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Closing the window now asks Stay / Exit first, with stronger wording when
  unsaved changes or a running operation would be lost.
- Internal Back/navigation is immediate unless unsaved data or a running
  operation is at stake, then it asks with clear Keep/Discard options.
- A confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data and settings are
  preserved.

- Journal query and follow processes run in their own process group
  and are killed as a group on timeout, cancel, stop, and exit; no
  grandchild can hang a query or be left orphaned.

- Permanent-test audit: journal queries take a main-process claim, settings saves use unique exclusive temp files, and dropped/truncated lines are reported.

---

# LogForge 1.0.0 — Release Notes

Owner: A.R.J · Brand: FORGE · Platform: Ubuntu/Linux (x64)

LogForge is a native journal and log viewer for Ubuntu/Linux: systemd journal
queries with scope, priority, unit, time-range, and literal text-search
filters; live follow mode with pause and a bounded buffer; kernel messages;
failed units; boot list; allowlisted `/var/log` file browsing with
tail-bounded reading; statistics; and text/JSON export.

## Assets

- `LogForge-1.0.0-linux-x86_64.AppImage` — portable AppImage. Make executable
  (`chmod +x`) and run.
- `LogForge-1.0.0-linux-amd64.deb` — Debian package for Ubuntu/Debian.
  Install with `sudo apt install ./LogForge-1.0.0-linux-amd64.deb`.
- `SHA256SUMS.txt` — verify with `sha256sum -c SHA256SUMS.txt`.
- `GUIDE.md`, `LICENSE` — user guide and the proprietary A.R.J license.

No web or PWA release is provided; these downloadable native packages are the
only release assets.

## Signing status

Packages are **unsigned** in this release. Your system may warn that the
publisher cannot be verified. Verify the SHA-256 checksums before installing.

## Permissions

LogForge shows only what your account may read and never requests
administrator rights. System journal access normally requires membership in
the `systemd-journal` or `adm` group; the app explains this in plain language
when entries are limited.

## Safety and privacy

Fully offline (CSP `connect-src 'none'`, no telemetry). Sandboxed renderer
with context isolation and a narrow validated IPC surface. No shell is used
anywhere; journal queries run with fixed argument arrays, bounded lines,
timeouts, and output caps. Log content is sanitized and rendered as inert
text only. Follow child processes are terminated on stop, view change, and
app close; a running query is terminated on cancel and app close (it is not
stopped by a view change).

## Known limits

- Queries return at most 5,000 entries; narrow the filters for older history.
- Log-file reading is limited to an allowlist in `/var/log`, last 2 MiB,
  at most 5,000 lines.
- Statistics hour buckets from the Rust helper use the current local UTC
  offset (see `docs/RUST_ASSESSMENT.md`).
- Kernel view may be empty in containers and some virtual machines.

## License

Proprietary A.R.J License. See `LICENSE`.
