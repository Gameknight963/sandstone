# Retained eval generation performance

Measured 2026-11-29T08:06:45.732Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

This compares native AST indexing (0a551d2) with C++ eval replacement
generation (350f517). A third variant runs the current JS fallback
without initializing WASM. Timing includes parsing, source registries, rewriting,
JS/WASM conversion, and UTF-8 consumption of the output. It excludes execution,
networking, rendering, and page-load time.

## Eval workloads

| Workload | Browser | Previous (ms) | Native generation (ms) | JS fallback (ms) | Previous / current |
| --- | --- | ---: | ---: | ---: | ---: |
| direct-eval | firefox | 1.33 | 1.17 | 1.36 | 1.14x |
| direct-eval | chromium | 1.09 | 0.94 | 0.92 | 1.17x |
| large-eval | firefox | 9.61 | 7.46 | 5.60 | 1.29x |
| large-eval | chromium | 10.62 | 7.89 | 3.40 | 1.35x |

Both workloads are synthetic. The first has 24 functions with two nested eval
calls each. The second has 16 wrappers with nested eval and large string-literal
arguments, resembling the source wrappers used in development bundles. It is
not a captured webpack bundle. Full rewritten output must match the JS backend
before any variant is timed.

For large eval arguments, native rewriting is 1.33x slower than the JS fallback
in Firefox and 2.32x slower than the JS fallback in Chromium. Improving the
previous native pipeline does not imply it beats JS on every input. This port
does not eliminate source-upload or AST-serialization costs.

## Other complete rewrites

| Workload | Firefox previous / current | Chromium previous / current |
| --- | ---: | ---: |
| axios-min | 0.99x | 1.06x |
| dexie-min | 1.00x | 1.04x |
| dexie-debug | 0.97x | 1.02x |
| acorn-module | 1.01x | 1.03x |
| small-handler | 1.04x | 1.00x |
| dense-globals | 1.01x | 1.01x |
| local-bindings | 0.99x | 1.01x |

A ratio below 1 indicates a slowdown. These ordinary workloads do not exercise
the new eval generator; their variation is reported rather than counted as an
eval speedup. Across the four library inputs, geometric means relative to the
previous pipeline are 0.99x in Firefox and
1.04x in Chromium. The JS fallback,
individual launch ratios, and all raw samples are retained in the JSON.

The separate one-shot marker-assembly operation remains slower than JS. This
change targets retained eval arguments and does not claim a universal C++ gain.

## Data crossing the bridge

C++ renders eval arguments from retained source/edit buffers and assembles the
replacement directly into owned native storage. Nested rendered arguments no
longer need to be decoded into JS and uploaded again as replacement text. Only
runtime/callee expressions and serialized metadata are uploaded for each call.
The final script still returns to JS once. Ordinary scripts use the simpler
renderer; unavailable WASM retains the existing JS path.

JS retains lazy recovery recipes for nested and sibling edits. If native work
fails later, it reconstructs the same output without reading disposed buffers
or re-running metadata serialization. Sessions close in a finally block.

| Workload | Source uploaded (UTF-16 units) | Previous replacement uploads | Current replacement uploads | Native eval replacements |
| --- | ---: | ---: | ---: | ---: |
| direct-eval | 1526 | 77817 | 38711 | 48 |
| large-eval | 151206 | 952351 | 25461 | 32 |

These counts measure bridge traffic, not total allocations or peak memory.

## Verification and reproduction

- All 1,008 unit tests passed, plus 989 existing execution tests with native
  code enabled at startup. Added cases cover UTF-16, spread/no-argument calls,
  memory growth, disposal, coercion order, and recovery after native failures.
- Firefox and Chromium native-enabled and compilation-blocked browser suites
  passed from the standalone file, including eval and worker loading.
- The CSS/srcset browser matrix and live JSPaint, Vue, and PDF.js checks passed.
- The benchmark verifies full output equality, browser-side input hashes,
  native dispatch, one source upload, balanced open/close counts, and continued
  native readiness.

Run `npm run bench:native-js` with locked dependencies, Playwright Firefox and
Chromium, and revision `0a551d2` in local Git history.
`NATIVE_JS_BENCH_PREVIOUS` selects a baseline; `NATIVE_JS_BENCH_TRIALS` selects
independent launches (default 2). Fresh results go under
`.temp/native-javascript-runtime/` without overwriting this archive.

Historical JS modules and WASM come from Git; unchanged dependencies use the
locked checkout. The production-minified variants receive 15 warmup calls,
calibrated ~200 ms batches, seven rotated samples, and two launches per engine.
This uses longer batches and more warmup than the previous archive to reduce
noise when measuring a smaller change. Speed ratios are geometric means of
within-launch median ratios; time columns are medians of launch medians.
Source, binary and bundle hashes, versions, initialization times, upload probes,
and dispatch counters are in `PERFORMANCE.json`.

Earlier AST-indexing results remain in commit `2ec6bea`; retention-only results
remain in `5619c38`. Those are separate runs, not interchangeable baselines.
