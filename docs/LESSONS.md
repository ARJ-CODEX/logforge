# Lessons — LogForge

Owner: A.R.J. Recorded during the 1.0.0 build and reused in later apps.

1. **Real output beats assumed format.** The first boot-list parser required
   two spaces between the first- and last-entry dates; real
   `journalctl --list-boots` output on Ubuntu uses one space. The simulation
   against the real journal caught it. Always parse against captured real
   output, and keep a permissive fallback pattern.
2. **Search must be literal, not a pattern.** Passing user search text to
   `journalctl --grep` unescaped would turn it into a regex (surprises and
   denial-of-service shapes). Escaping every non-alphanumeric character makes
   it a literal match; a hostile-pattern simulation (`.*|$(reboot)`) verifies
   zero false matches.
3. **Log content is hostile input.** Entries can contain ANSI/OSC escape
   sequences, bidi overrides, HTML, and megabyte-long lines. Strip escapes and
   controls in the core, cap message length, and render with text nodes only —
   the renderer contains no `innerHTML` at all, enforced by a static test.
4. **Bound everything.** Line caps (5,000), output caps (32 MiB), timeouts,
   render caps (300 + Show more), follow buffer cap (5,000 with dropped
   count), tail-read cap (2 MiB), export cap (20,000). A log viewer must never
   be the thing that exhausts memory on a sick machine.
5. **Follow mode needs an owner.** One tracked child process, batched IPC
   (4 messages/second, 500 entries each), pause that keeps collecting into
   the bounded buffer, and kill on stop, view change, window close, and quit.
   Simulation verifies the PID is gone after stop.
6. **Permissions are a feature to explain, not hide.** Without
   `systemd-journal`/`adm` membership the system journal is limited; the app
   detects group membership, shows a plain-language note, and never escalates.
7. **Allowlist files, verify the real path.** Log-file browsing uses a fixed
   name allowlist plus a `realpath` check, so a symlink escaping `/var/log`
   or the allowlist is refused even if its name looks innocent.
8. **Measure Rust, then optimize, then decide.** First Rust version: 1.15x
   (not worth shipping on its own). Zero-copy field extraction: 1.73–2.74x
   with byte-identical output, verified on synthetic and real journal data.
   Ship only after the second measurement.
9. **Icon framing:** frame inset to ~75% of a transparent canvas, verified
   under circle/squircle/rounded masks and at 96/64/48/32 px, no white or
   off-white pixels (checked programmatically).
