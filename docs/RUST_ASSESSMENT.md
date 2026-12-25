# Rust Assessment — LogForge

Owner: A.R.J. Rule: Rust only where a measured benefit exists, with a safe fallback.

## Hot path assessed

Statistics over a journal result set: parsing journal JSON lines and computing
counts by priority, unit, and hour plus literal search matches. Interactive
queries are capped at 5,000 lines, where both implementations finish in a few
milliseconds; the assessment therefore uses a large synthetic export to see
where the implementations diverge, and the helper also keeps bulk parsing
allocations out of the Electron main process.

## Measurement

`node tests/bench.mjs` — 200,000 synthetic journal entries (27.0 MiB JSON),
10 runs each, same machine (shared build load, so absolute times are
pessimistic and vary between runs):

| Run | JavaScript parse+stats+search | Rust helper (incl. spawn + stdin) | Speedup |
|---|---|---|---|
| 1 | 1298.5 ms | 748.5 ms | 1.73x |
| 2 | 2847.6 ms | 1040.1 ms | 2.74x |

Output was byte-identical between implementations in every measured run
above, and also identical on the real journal output of the build machine
(`tests/simulate.mjs`, "rust == js on real journal"), in both UTC and a
fixed-offset timezone. An earlier unoptimized Rust version measured only
1.15x; zero-copy field extraction (borrowing field slices, unescaping only
when escapes are present) produced the numbers above.

## Decision

Ship the Rust helper (`logforge-scan`) as an extra resource for statistics.
If it is missing or fails, the main process automatically falls back to the
equivalent JavaScript implementation. The UI shows which engine is active.
The helper only reads stdin and writes one JSON object; it never touches the
journal, files, or the network.

Known equivalence limits, stated honestly: hour buckets use the current
local UTC offset passed by the main process, so entries from before a
daylight-saving transition can land one hour off versus the JavaScript path.
Three further divergences exist outside the measured inputs: an OSC escape
terminated by ST (ESC \\) instead of BEL is stripped by JavaScript but can
swallow following text in the helper's search matching; a malformed
brace-delimited line (for example `{not json}`) is counted as an entry by the
helper where JavaScript counts it as unreadable; and topUnits ties break by
byte order in the helper versus `localeCompare` in JavaScript, so equal-count
units can be ordered differently. Non-UTF8 journal messages (byte-array form)
are decoded and search-matched by both implementations.
