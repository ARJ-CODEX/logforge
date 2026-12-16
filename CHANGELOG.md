# Changelog — LogForge

Owner: A.R.J.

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
