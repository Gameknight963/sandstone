# SIMD source-upload performance

Measured 2026-11-29T21:15:49.889Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

This compares retained eval generation (350f517) with ASCII source
uploads using browser encoding and C++ SIMD widening (77d46cd).
The current module is 9d42288308afe3b2c89ca18b53b0f8bbf15e328c6c00cd4d42ce60b02227fb20; it is embedded in the single HTML.

## Source-upload operation

This operation allocates a retained source session, copies the source, closes
the session, and consumes the original source with UTF-8 encoding. It excludes
parsing, AST serialization, rewriting, output decoding, and page execution.
The previous implementation uploads UTF-16 through a JS charCodeAt loop.

| Input | Path | Firefox previous -> SIMD (ms) | Ratio | Chromium previous -> SIMD (ms) | Ratio |
| --- | --- | ---: | ---: | ---: | ---: |
| axios-min | ASCII / SIMD | 0.155 -> 0.119 | 1.31x | 0.271 -> 0.261 | 1.03x |
| dexie-min | ASCII / SIMD | 0.188 -> 0.145 | 1.30x | 0.337 -> 0.301 | 1.12x |
| dexie-debug | ASCII / SIMD | 0.515 -> 0.405 | 1.28x | 0.949 -> 0.903 | 1.05x |
| acorn-module | UTF-16 control | 0.617 -> 0.632 | 0.98x | 1.168 -> 1.065 | 1.10x |
| large-eval | ASCII / SIMD | 0.308 -> 0.235 | 1.32x | 0.621 -> 0.473 | 1.31x |

Ratios below 1 indicate a slowdown. Acorn contains non-ASCII text and retains
the UTF-16 path; its measurement includes the ASCII eligibility check. These
are measured transfer operations, not equivalent page-load or application gains.

## Complete rewriting

These measurements include parsing, source registries, rewriting, JS/WASM
conversion, and UTF-8 consumption of the final output. They exclude execution,
networking, rendering, and page-load time.

| Input | Firefox previous / current | Chromium previous / current |
| --- | ---: | ---: |
| axios-min | 1.01x | 0.97x |
| dexie-min | 0.95x | 1.06x |
| dexie-debug | 0.99x | 0.98x |
| acorn-module | 0.94x | 0.98x |
| small-handler | 1.02x | 0.98x |
| dense-globals | 1.03x | 0.99x |
| local-bindings | 1.04x | 1.01x |
| direct-eval | 1.03x | 1.00x |
| large-eval | 1.04x | 0.97x |

Across the four library inputs, geometric means relative to the previous native
pipeline are 0.97x in Firefox and 1.00x in Chromium.
Small transfer improvements need not produce a measurable full-rewrite gain:
AST parsing, flattening, and JS traversal remain substantial costs. Individual
launch ratios and all raw samples are preserved in the JSON.

The full JS fallback is also timed for complete rewrites. The large-eval case
remains 1.32x slower than JS in Firefox and
2.44x slower in Chromium. The separate
one-shot marker-assembly operation also remains slower than JS. This is not a
claim that WASM or C++ wins on every input.

## Implementation and tradeoffs

For ASCII sources of at least 65,536 UTF-16 units, TextEncoder.encodeInto writes
one byte per unit into shared native scratch storage. C++ loads 16 bytes,
rejects high-bit bytes, widens them into two eight-lane UTF-16 vectors, and
stores them into the owned source buffer. A scalar tail handles remaining units.
It still copies the source; it does not borrow JS string storage. The gain
includes native browser encoding and avoiding per-character JS calls, rather
than isolating language execution speed.

Small strings, Unicode, lone surrogates, and missing encodeInto retain the
existing UTF-16 copy. A scalar UTF-8 prototype regressed on Unicode-heavy text;
the initial scalar ASCII path also lost to Firefox's JS loop. The shipped path
uses SIMD and the larger threshold. The reused byte scratch allocation adds
roughly one byte per source unit plus vector capacity. WASM SIMD is required;
browsers that cannot compile the module keep the JS backend.

## Verification and reproduction

- All 1,015 unit tests and 996 tests with native code enabled at startup passed.
- Widening tests cover every ASCII byte, zero-length input, every position
  around SIMD/tail boundaries, invalid bytes, output sentinels, memory growth,
  Unicode, BOM/NUL, lone surrogates, and missing TextEncoder.
- Firefox/Chromium native and blocked-native text fixtures passed from file://;
  the broader native/fallback suites passed before the SIMD refinement, and
  scope/eval smoke checks and the CSS/srcset matrix passed with SIMD.
- New xUnit background-precache workflows passed in both engines with normal
  and denied storage. The generic Cache.addAll fix is separate from the measured
  rewriting pipeline. VS Code's Chromium JSON-formatting workflow passed during
  testing; subsequent public-site checks exposed a stale-picker race in the
  workflow and upstream CDN failures in the native baseline. The workflow now
  refreshes the picker while awaiting language registration; that unavailable
  native rerun is not counted as a proxy pass. Scratch, Svelte, Angular, and
  Mermaid interaction checks passed.
- Benchmark checks include complete rewrite/marker output equality, browser-side
  input hashes, actual ASCII/UTF-16 dispatch, one source upload, balanced session
  lifetimes, and continued native readiness. Source-upload correctness is
  checked separately by the unit/browser tests, which render from native memory.

Run `npm run bench:native-js` with locked dependencies, Playwright Firefox and
Chromium, and revision `350f517` available in local Git history.
`NATIVE_JS_BENCH_PREVIOUS` selects a baseline; `NATIVE_JS_BENCH_TRIALS` controls
independent launches (default 2). Fresh results go under
`.temp/native-javascript-runtime/` without overwriting this archive.

Historical JS modules and WASM come from Git; unchanged dependencies use the
locked checkout. Production-minified variants receive 15 warmup calls, calibrated
~200 ms batches, seven rotated samples, and two launches per engine. Speed ratios
are geometric means of within-launch median ratios; time columns are medians of
launch medians. Hashes, versions, initialization times, upload probes, dispatch
counters, and all samples are in PERFORMANCE.json.

The previous eval-generation results remain in commit `8e29984`; native AST
indexing results remain in `2ec6bea`. Those are separate measurements.
