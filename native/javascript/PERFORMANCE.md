# Retained-source rewriting performance

Measured 2026-11-29T06:39:53.228Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

The previous pipeline (dfc0ed2) copied the complete source and
all replacement text for every fragment render. The retained-source pipeline
(6d6dd26) uploads the source once, shares it with function-source
discovery, and sends only edit updates between renders. The third variant is the
current JavaScript fallback with WASM left uninitialized. These measurements
cover rewriting and output consumption; they exclude page execution, rendering,
networking, and complete page-load time.

## Nested eval

The synthetic case contains 24 functions with nested eval calls.
Times are milliseconds per complete rewrite.

| Browser | Copying pipeline | Retained source | JS fallback | Improvement over copying | Remaining slowdown vs JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Firefox | 5.12 | 1.67 | 1.30 | 3.05x faster | 1.29x slower |
| Chromium | 5.36 | 1.33 | 0.86 | 4.03x faster | 1.54x slower |

The reuse probe records **one 1526-unit source upload across 49 renders**,
with 77817 UTF-16 units of newly added replacement text. It checks one
session opened and closed, and zero active sessions afterward. The same
once-per-rewrite checks pass for every measured input and both browsers.

The repeated-transfer regression is substantially reduced, but the native eval
path still trails the JS fallback. Retention does not remove AST serialization,
edit-update interop, or decoding changed output fragments. This benchmark does
not isolate the remaining costs, so it does not assign them individual timings.

## Real library bundles

Across Axios, Dexie minified/debug, and Acorn, the geometric-mean speedups over
the copying pipeline are 1.00x in Firefox and
1.02x in Chromium. Against the current JS
fallback they are 1.11x and 1.07x. Treat small
differences as workload-specific point measurements, not universal gains.

| Bundle | Firefox copying → retained (ms) | Speedup | Chromium copying → retained (ms) | Speedup |
| --- | ---: | ---: | ---: | ---: |
| axios-min | 80.00 → 81.50 | 0.98x | 67.90 → 66.25 | 1.03x |
| dexie-min | 110.50 → 109.00 | 1.01x | 91.35 → 90.25 | 1.01x |
| dexie-debug | 119.50 → 123.00 | 0.97x | 101.35 → 101.30 | 1.00x |
| acorn-module | 93.50 → 90.00 | 1.04x | 74.80 → 71.45 | 1.05x |

Isolated one-shot marker assembly remains 2.8–6.0x slower than JS.
That measurement opens a new session per complete assembly and does not reuse
it across fragments. It is separate from the retained pipeline's repeated-render
measurement. All synthetic workloads and per-launch results are kept in the JSON.

## Reproduction and method

Run `npm run bench:native-js` with locked dependencies, Playwright Firefox and
Chromium, and Git revision `dfc0ed2` available locally. Optional variables:

- `NATIVE_JS_BENCH_TRIALS`: independent launches per browser (default 2).
- `NATIVE_JS_BENCH_PREVIOUS`: historical pipeline to compare (default `dfc0ed2`).

Temporary bundles and fresh results go to `.temp/native-javascript-runtime/`.
The benchmark does not overwrite this archive.

- Independent production-minified bundles for current JS, historical native,
  and retained-source native pipelines. The five changed historical JS modules
  and WASM binary come from Git; unchanged dependencies use the locked checkout.
- Four real library bundles and four synthetic workloads.
- Complete output equality before timing. Browser-side input SHA-256 values are
  calculated before timing and validated during result collection.
- Source-upload and session-lifetime probes outside timed batches. Native
  readiness and dispatch checks reject silent fallback.
- Complete timings include parsing, scopes, function-source registration, edit
  generation, interop, rendering, and UTF-8 output consumption. The separate
  marker-assembly measurement precomputes edits outside timing.
- Three warmups, calibrated ~40 ms batches, seven rotated samples per variant
  and workload, two independent launches per browser.
- Speed ratios are geometric means of within-launch median ratios. Time columns
  are medians of launch medians; small rounding/aggregation differences are expected.
- Raw samples, iterations, hashes, versions, initialization times, dispatch and
  transfer counters, and summary data are retained in `PERFORMANCE.json`.

The earlier pre-retention measurements are preserved in commit `c083833`.
Their scope-only comparison is a different experiment and should not be mixed
with this run when calculating gains.
