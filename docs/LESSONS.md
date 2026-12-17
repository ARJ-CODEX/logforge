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

## Back law (2026-12-17)

- **Lesson:** LogForge closed its window with no Stay/Exit question, so a stray
  close could discard unsaved work or stop a running operation silently, and
  child-process cleanup on quit was fire-and-forget.
- **Fix:** the main process intercepts window `close` (`back-law.js`),
  asks Stay / Exit (stronger wording when the renderer reports unsaved
  changes or running work, or the main process knows work is running), and
  after a confirmed Exit runs cleanup and awaits it (SIGTERM, bounded wait,
  then SIGKILL for survivors) so no zombie/orphaned processes remain.
  Internal Back/navigation is immediate unless unsaved data or a running
  operation would be lost. Smoke/simulation runs bypass the prompt.
- **Reuse:** keep the renderer dirty/running report honest whenever a new
  editor or long operation is added, and cover the guard with
  `tests/back-law.test.mjs`.

## GameBoost-pattern audit (2026-12-17)

- **Spawn settle/kill:** `run()` and the journal follow child settled
  only on `close`, and timeout/cancel/stop/quit signalled only the
  direct child, so a grandchild inheriting the pipe could hang a query
  and survive as an orphan. Fix: `detached: true` process groups,
  `killChildTree` group kill, `watchChildExit` exit-grace settle, hard
  settle after timeout. The follow-stop SIGKILL escalation timer no
  longer uses `unref()`, which could silently never fire while quitting.
- **Checked, not present:** no crash-recovery journal (settings are
  atomic tmp-file plus rename) and no auto-revert timer; CSP
  `style-src 'self'` was already respected (statistics bars use CSSOM
  `fill.style.width`, no inline style attributes); the `/var/log`
  allowlist already re-checks `realpath` dirname and basename before
  opening, which is the model the other apps now follow; no read-back
  verification sampling only the first item.
- `npm test` now runs every `tests/*.test.mjs`, including the back-law
  suite it previously skipped.

## Visual overflow audit (2026-12-17)
- **Bug:** a long log-file name in the file-view panel head overflowed the
  viewport at 800px (flex children keep automatic min-width; the heading
  had no overflow-wrap).
- **Fix:** `.panel-head>*,.row-gap>*{min-width:0}`, headings
  `overflow-wrap:anywhere`, wrapping rows, shrinkable control labels,
  `minmax(min(168px,100%),1fr)` stat cards, tabular stat numbers.
  Regression harness: `tools/ui-overflow.js` + `tools/ui-overflow-stub.js`
  (hostile long units/messages/counts), every view at
  800x600/1024x768/1280x800 plus 22px root font; failure screenshots under
  `desktop-overflow-audit-2026-12-17-shots/logforge/`.

## Permanent-test audit (2026-12-17, group C)

- **No main-process query claim:** a second journal query overwrote
  `queryChild` (first became uncancellable) and raced the statistics
  buffer. Fix: synchronous claim with honest busy error.
- **Fixed settings temp name** replaced with unique exclusive temp.
- **Silent drops:** follow-mode buffer trim now counts dropped lines;
  export cap (20000) returns `truncated` and the UI states it.
