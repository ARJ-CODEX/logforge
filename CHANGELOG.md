# Changelog — LogForge

## 1.0.1

- Back law: closing the LogForge window now asks Stay / Exit first, with
  stronger wording when unsaved changes or a running operation would be
  lost. Internal Back/navigation stays immediate unless unsaved data or a
  running operation is at stake, then it asks with clear options.
- Confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data/config preserved.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.


Owner: A.R.J.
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
