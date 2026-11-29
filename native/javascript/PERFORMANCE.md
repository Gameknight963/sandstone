# Native AST analysis performance

Measured 2026-11-29T07:05:57.372Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

This compares retained-source rewriting (6d6dd26) with native
AST indexing and candidate analysis (0a551d2). A third variant runs the
current JavaScript fallback without initializing WASM. All comparisons include
parsing, source registries, rewriting, JS/WASM conversion, and UTF-8 consumption
of the output. They exclude page execution, rendering, networking, and page-load time.

## Complete rewriting

Across four real bundles, the geometric-mean speedups over the previous pipeline
are **1.71x in Firefox** and **1.98x in Chromium**.
Against the current JS fallback, they are 1.95x and 2.12x.
These are three libraries, with Dexie represented by minified and debug builds.

| Bundle | Firefox previous → indexed (ms) | Speedup | Chromium previous → indexed (ms) | Speedup |
| --- | ---: | ---: | ---: | ---: |
| axios-min | 79.50 → 45.00 | 1.77x | 70.85 → 35.00 | 2.02x |
| dexie-min | 105.00 → 57.00 | 1.84x | 92.20 → 41.40 | 2.23x |
| dexie-debug | 125.00 → 71.50 | 1.75x | 102.40 → 52.80 | 1.94x |
| acorn-module | 99.50 → 66.50 | 1.50x | 78.15 → 44.00 | 1.78x |

Every measured complete-rewrite workload improved over the previous build in
both launches. All synthetic cases and individual samples remain in the JSON.

## Nested eval and remaining limits

| Browser | Previous (ms) | Indexed (ms) | JS fallback (ms) | Improvement over previous | Relative to JS fallback |
| --- | ---: | ---: | ---: | ---: | ---: |
| Firefox | 1.77 | 1.39 | 1.50 | 1.28x | 1.08x faster |
| Chromium | 1.49 | 1.12 | 0.92 | 1.34x | 1.21x slower |

Chromium's nested-eval case still trails the JS fallback. The separate one-shot
marker-assembly measurement also remains 2.6–6.0x slower than JS. This change
targets AST analysis; it does not replace that renderer or claim a universal
native speedup. The complete pipeline measurements include its cost.

## What changed

A diagnostic Chromium CPU sample highlighted repeated child-property scanning
(44.3% of self samples across child-traversal routines in a non-minified diagnostic
build). The actual timing comparison uses production-minified bundles.

The existing packed C++ AST pass now emits a compact child index and conservative
candidate lists for eval preparation, direct eval, and worker transports. JS
retains AST object identity and parent links, follows indexed edges, and applies
its scope, option, lexical-binding and transport-shape checks to the candidates.
This removes repeated whole-tree scans and the worker matcher's redundant
parent-map build. Arbitrary edge names, ordering, and unknown AST types retain
their traversal behavior; the JS fallback keeps its original walks.

The speedups include fewer scans, allocations, and map constructions. This is
a measured dataflow/algorithm improvement using C++, not an isolated comparison
of language execution speed. No extra per-node JS/WASM calls are introduced.

The retained source still uploads once per rewrite. Probes check one source
upload, one open/close pair, and zero remaining sessions for each measured input.
The nested-eval probe still performs 49 renders from one 1,526-unit source upload.

## Verification and reproduction

- All 1,005 unit tests passed, plus existing execution tests with native code
  enabled at startup. The new tests compare child keys/order and conservative
  eval/worker candidate lists with JS, including real loader shapes.
- Firefox/Chromium native and compilation-blocked browser suites passed, with
  added callback, Promise, and lexical Promise worker-loader cases.
- Native/fallback CSS/srcset checks and live JSPaint, Vue, and PDF.js interactions passed.
- Full output equality, browser-side input hashes, actual native AST-index
  dispatch, and continued readiness are checked by the benchmark.

Run `npm run bench:native-js` with the locked dependencies, Playwright Firefox
and Chromium installed, and revision `6d6dd26` available in local Git history.
`NATIVE_JS_BENCH_PREVIOUS` selects a historical baseline;
`NATIVE_JS_BENCH_TRIALS` sets independent launches per browser (default 2).
Generated bundles and fresh results go under `.temp/native-javascript-runtime/`
without overwriting this archive.

The comparison extracts the six changed historical JS modules and historical
WASM from Git, while unchanged dependencies use the locked checkout. There are
three warmups, calibrated ~40 ms batches, seven rotated samples per input and
variant, and two independent launches per engine. Speed ratios are geometric
means of within-launch median ratios; time columns summarize launch medians.
Raw samples, iterations, source/binary/bundle hashes, versions, initialization
times, upload probes and dispatch counters are in `PERFORMANCE.json`.

Earlier retention-only results are preserved in commit `5619c38`; the older
pre-retention experiment is preserved in `c083833`. Those are separate runs
and should not be mixed with this run when calculating speedups.
