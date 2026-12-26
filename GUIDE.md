# LogForge Guide

LogForge by A.R.J (FORGE brand) is a native Ubuntu/Linux journal and log viewer.

## Install and start

- AppImage: `chmod +x LogForge-1.0.3-linux-x86_64.AppImage`, then run it.
- Debian package: `sudo apt install ./LogForge-1.0.3-linux-amd64.deb`, then launch LogForge from the applications menu.
- Verify checksums with `sha256sum -c SHA256SUMS` before installing.
- Packages are unsigned in this release; your system may warn about that. Verify the checksum instead.

## Journal

Query the systemd journal with scope (all accessible, system, or user), priority limit (emerg to debug), unit name, time range (current boot, last hour, today, all time, or a custom range), maximum lines, and literal case-insensitive text search with highlighting. Queries are always bounded: at most 5,000 lines, with a timeout and an output cap. **Cancel** stops a running query immediately. Select an entry for detail, or use its **Copy** button. Rendering shows 300 entries at a time; use **Show more entries** for the rest. The wrap toggle switches between wrapped and single-line rendering.

## Permissions

LogForge shows only what your account may read and never asks for administrator rights. System journal access normally requires membership in the `systemd-journal` or `adm` group. If entries are missing, the app says so plainly instead of failing silently. User-scope entries are available without those groups on most systems.

## Follow (live tail)

Streams new journal entries as they arrive, with the same scope, priority, unit, and search filters. The buffer is capped at 5,000 entries; the oldest are dropped and the dropped count is shown. **Pause** stops screen updates while entries keep collecting into the bounded buffer. **Stop** ends the follow process; leaving the view or closing the app also stops it. No follow process is left running.

## Kernel messages

The kernel view is the journal query restricted to kernel messages, with the same filters, search, wrap toggle, and export.

## Failed units and boot list

Failed units lists system and user units currently in a failed state; select one to open its journal entries. The boot list shows recorded boots with first and last entry times; select a boot to view its entries.

## Log files

Only allowlisted plain-text files in `/var/log` that your account can read are listed. Reading is tail-bounded: the last 2 MiB and at most 5,000 lines. Symbolic links pointing outside the allowlist are refused. Filter lines with the search box, and use **Back to files** to return to the file list.

## Statistics

Statistics describe the last journal query result: totals, errors, warnings, search matches, counts by priority, top units, and entries by hour of day. Large result sets are counted by a measured Rust helper when present, with an identical JavaScript fallback (see `docs/RUST_ASSESSMENT.md`).

## Export

Export the current filtered entries as plain text or JSON through the system save dialog. Exports are capped at 20,000 entries and contain sanitized plain text only.

## Safety of log content

Log content is untrusted. Terminal escape sequences and control characters are stripped, messages are length-capped, and entries are rendered as text only, never as HTML or code. Search text is matched literally, not as a pattern language. The renderer is sandboxed with context isolation, a narrow validated IPC surface, no shell anywhere, and a content security policy that forbids network connections.

## Settings and accessibility

Log font size, default line limit, default scope, line wrap, reduced motion, and follow auto-scroll are saved on this device only. Navigation is via the hamburger menu with a Back button; all controls are keyboard reachable with visible focus; type is sized for readability; the system reduced-motion preference is respected.

## Data safety

LogForge is fully offline. It reads the journal and allowlisted log files locally, stores only your settings, and sends no data over the network. On close, queries and follow processes are terminated; no zombie or orphaned processes remain.

## Pro and sponsorship

A Pro tier is planned architecture only in this release: no Pro checkout or license activation is active, and no paid feature is required. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Troubleshooting

- No entries: widen the time range, raise the priority limit, clear the unit and search fields, and check the permission note.
- A unit name must use only letters, digits, and `. _ @ : -` characters.
- Custom ranges need a start before the end and are limited to 366 days.
- If a log file is listed as not readable, your account lacks permission for it.
- Kernel view empty: virtual machines and containers often expose few or no kernel journal entries.

## Contributors

Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors. A.R.J remains the owner. No credit is added without verification and explicit consent.

## License

Proprietary A.R.J License. See `LICENSE`.

## Closing the app and unsaved changes

Closing the LogForge window always asks Stay or Exit first, so the app never closes by accident from its main screen. The question is stronger when there are unsaved changes or work is running, and choosing Stay leaves everything untouched. Leaving live follow mode while it is running asks whether to stop following or stay. Leaving Settings with unsaved changes asks whether to discard them or keep editing. Other navigation is immediate. After you confirm Exit, LogForge stops its own helper processes and waits for cleanup, so no zombie or orphaned processes are left behind. Your saved data and settings are preserved.
