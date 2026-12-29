# LogForge Guide

LogForge (FORGE brand) is a native Ubuntu/Linux journal and log viewer.

## Install and start

- AppImage: `chmod +x LogForge-1.0.14-linux-x86_64.AppImage`, then run it.
- Debian package: `sudo apt install ./LogForge-1.0.14-linux-amd64.deb`, then launch LogForge from the applications menu.
- Verify checksums with `sha256sum -c SHA256SUMS` before installing.
- Packages are unsigned in this release; your system may warn about that. Verify the checksum instead.

## Journal

Query the systemd journal with scope (all accessible, system, or user), priority limit (emerg to debug), unit name, time range (current boot, last hour, today, all time, or a custom range), maximum lines, and case-insensitive text search with highlighting, in literal or safe-regex mode. Queries are always bounded: at most 5,000 lines, with a timeout and an output cap. **Cancel** stops a running query immediately. Select an entry for detail, or use its **Copy** button. Rendering shows 300 entries at a time; use **Show more entries** for the rest. The wrap toggle switches between wrapped and single-line rendering.

## Saved presets

Four built-in presets are always available: errors this boot, warnings and above in the last hour, authentication failures today (a safe-regex preset), and kernel errors this boot. Save the current query as your own preset with a name (saving the same name again updates it), apply a preset to fill the controls and run it, or delete your own presets. Built-in presets cannot be deleted. Up to 50 saved presets are stored on this device only.

## Safe regex search

Switch Search mode to Regex in the journal or follow view to match with a regular expression, for example `failed|denied` or `error.*timeout`. Patterns are safety-checked before use: backreferences, lookahead/lookbehind, nested quantifiers such as `(a+)+`, quantified alternations (including nested forms such as `((a|aa))+b`), adjacent variable-length quantifiers — including bounded forms such as `a{0,20}a{0,20}b` — quantifiers separated only by text they can also match, and more than one variable-length wildcard (such as `a.*a.*b` or `.{0,20}` segments; one wildcard, as in `error.*timeout`, is fine) are refused with an explanation, because they can hang on long log lines. The pattern is never sent to journalctl; LogForge fetches the bounded result set (at most the Max lines value, newest first) and filters it locally under a time budget. If the budget stops the scan, or the fetched set hit the Max lines cap, the status line says so and that results may be partial. Matches are highlighted in the entries.

## Bookmarks

Use the star button on any entry (journal, follow, or log file) to bookmark it, and the Bookmarks panel under the journal entries to reopen or remove bookmarks. Up to 200 bookmarks persist on this device.

## Permissions

LogForge shows only what your account may read and never asks for administrator rights. System journal access normally requires membership in the `systemd-journal` or `adm` group. If entries are missing, the app says so plainly instead of failing silently. User-scope entries are available without those groups on most systems.

## Follow (live tail)

Streams new journal entries as they arrive, with the same scope, priority, unit, and search filters. The buffer is capped at 5,000 entries; the oldest are dropped and the dropped count is shown. **Pause** stops screen updates while entries keep collecting into the bounded buffer; alert rules still evaluate and can notify while paused. **Stop** ends the follow process; leaving the view or closing the app also stops it. No follow process is left running.

## Alert rules

In the follow view, add alert rules that match new entries by pattern (literal or safe regex), optional priority limit, and optional unit substring. When a rule matches, the alert appears in the Recent alerts list and, unless you turn desktop notifications off, as a desktop notification. Notifications are rate-limited so a log storm cannot flood you: each rule has a cooldown (none to 1 hour), and at most 5 alerts fire per minute overall. Matches suppressed by the cooldown or the cap are counted in the alert panel. Rules apply to entries that pass the follow filters, edits take effect on a running follow immediately, and up to 50 rules are stored on this device.

## Kernel messages

The kernel view is the journal query restricted to kernel messages, with the same filters, search, wrap toggle, and export.

## Failed units and boot list

Failed units lists system and user units currently in a failed state; select one to open its journal entries. The boot list shows recorded boots with first and last entry times; select a boot to view its entries.

## Log files

Only allowlisted plain-text files in `/var/log` that your account can read are listed. Reading is tail-bounded: the last 2 MiB and at most 5,000 lines. Symbolic links pointing outside the allowlist are refused. Filter lines with the search box, and use **Back to files** to return to the file list.

## Statistics

Statistics describe the last journal query result: totals, errors, warnings, search matches, counts by priority, top units, entries by hour of day, and an error-spike timeline: errors (err and above) per time bucket, with buckets at or above the spike threshold highlighted and listed with their start time and error count. Large result sets are counted by a measured Rust helper when present, with a JavaScript fallback (see `docs/RUST_ASSESSMENT.md`).

## Export

Export the current filtered entries as plain text, JSON, or CSV through the system save dialog, or as a Markdown incident summary with totals, priority and unit breakdowns, the most repeated messages (numbers normalized), error spikes, and the first and last error. CSV cells are quoted to the CSV standard and guarded so log text starting with =, +, -, or @ cannot act as a spreadsheet formula. Exports are capped at 20,000 entries and contain sanitized plain text only.

## Safety of log content

Log content is untrusted. Terminal escape sequences and control characters are stripped, messages are length-capped, and entries are rendered as text only, never as HTML or code. Literal search matches text exactly; regex search uses only safety-checked patterns filtered locally (see Safe regex search). The renderer is sandboxed with context isolation, a narrow validated IPC surface, no shell anywhere, and a content security policy that forbids network connections.

## Settings and accessibility

Log font size, default line limit, default scope, line wrap, reduced motion, and follow auto-scroll are saved on this device only. Navigation is via the hamburger menu with a Back button; all controls are keyboard reachable with visible focus; type is sized for readability; the system reduced-motion preference is respected.

## Data safety

LogForge is fully offline. It reads the journal and allowlisted log files locally, stores only your settings, saved presets, alert rules, and bookmarks, and sends no data over the network. On close, queries and follow processes are terminated; no zombie or orphaned processes remain.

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
