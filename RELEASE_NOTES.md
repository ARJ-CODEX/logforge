# LogForge 1.0.4

Credit-text update. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Removed the "By A.R.J" credit text from the interface. The three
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

A.R.J links update by A.R.J. Native Linux desktop application: AppImage and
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

Hardening release by A.R.J (2026-12-25). Native Linux desktop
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

Back-law release by A.R.J. Native Linux desktop application: AppImage and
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
