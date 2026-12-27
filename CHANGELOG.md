# Changelog — LogForge

## 1.0.4

- Removed the "By A.R.J" credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar.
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
