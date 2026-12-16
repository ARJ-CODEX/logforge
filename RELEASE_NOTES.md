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
text only. Follow/query child processes are terminated on stop, view change,
and app close.

## Known limits

- Queries return at most 5,000 entries; narrow the filters for older history.
- Log-file reading is limited to an allowlist in `/var/log`, last 2 MiB,
  at most 5,000 lines.
- Statistics hour buckets from the Rust helper use the current local UTC
  offset (see `docs/RUST_ASSESSMENT.md`).
- Kernel view may be empty in containers and some virtual machines.

## License

Proprietary A.R.J License. See `LICENSE`.
