# LogForge

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/logforge

LogForge is a native Ubuntu/Linux journal and log viewer by A.R.J, published under the FORGE brand.

It reads the systemd journal with scope, priority, unit, time-range, and literal text-search filters; follows new entries live with pause and a bounded buffer; lists failed units and recorded boots; shows kernel messages; browses allowlisted `/var/log` files with tail-bounded reading; computes statistics; and exports filtered entries to text or JSON.

## Install

Downloadable native packages only (no web/PWA release):

- **AppImage:** make executable (`chmod +x LogForge-*.AppImage`) and run it.
- **Debian package:** `sudo apt install ./LogForge-*.deb`

Packages are unsigned in this release. Verify downloads against `SHA256SUMS` in the release folder: `sha256sum -c SHA256SUMS`.

## Features

- Journal queries: system/user/all scope, priority emerg–debug, unit filter with suggestions, boot/hour/today/custom time ranges, literal search with highlighting, 100–5,000 line bounds, cancel
- Follow mode: live tail with pause/resume, 5,000-entry bounded buffer with dropped count, auto-scroll, guaranteed child cleanup
- Failed units (system + user) and boot list, both click-through to filtered journal views
- Kernel messages view; allowlisted log-file browser (tail read 2 MiB / 5,000 lines, symlink-escape refusal)
- Statistics: totals, errors, warnings, search matches, by priority, top units, by hour of day
- Export filtered entries (.txt/.json), copy line, entry detail, wrap toggle, capped rendering with Show more
- Hostile log content treated as inert text: ANSI/control stripping, length caps, text-node-only rendering
- Sandboxed renderer, context isolation, narrow validated IPC, no shell, CSP `connect-src 'none'`, fully offline
- Rust statistics helper with measured benefit and identical JavaScript fallback (see `docs/RUST_ASSESSMENT.md`)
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

## Version 1.0.4 — credit-text update

Removed the "By A.R.J" credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar. Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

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

Download LogForge 1.0.4 (AppImage or .deb, Linux x86_64, unsigned) from
the official releases page:
https://github.com/ARJ-CODEX/logforge/releases — verify your download
against the published `SHA256SUMS` before installing.
