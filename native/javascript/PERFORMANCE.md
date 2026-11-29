# JavaScript rewriting performance

Measured 2026-11-29T06:12:51.110Z on AMD Ryzen 9 3900X 12-Core Processor             (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

This compares the previous C++ scope-only pipeline (345d298)
with the expanded native pipeline (dfc0ed2). A third
variant runs the current JavaScript fallback without initializing WASM.
The benchmark does not measure page loading, execution, rendering, or networking.

## Complete rewriting of real library bundles

The latest port has a geometric-mean speedup over the previous build of
**1.10x in Firefox** and
**1.10x in Chromium** across these four bundles.
Against the current all-JS fallback, the means are
1.13x and 1.04x respectively.
These are workload-specific results from three libraries (Dexie appears in two builds).

Times are milliseconds per complete rewrite, including UTF-8 output consumption.

| Bundle | Firefox previous → current | Speedup | Chromium previous → current | Speedup |
| --- | ---: | ---: | ---: | ---: |
| axios-min | 85.5 → 76.0 | 1.13x | 73.9 → 67.1 | 1.10x |
| dexie-min | 121.0 → 113.5 | 1.07x | 95.4 → 89.9 | 1.06x |
| dexie-debug | 131.0 → 124.5 | 1.05x | 112.5 → 101.2 | 1.11x |
| acorn-module | 99.5 → 86.5 | 1.15x | 85.8 → 75.6 | 1.14x |

## Regressions and limits

- **Firefox nested eval:** 1.33 → 4.94 ms, **3.72x slower** than the previous build.
- **Chromium nested eval:** 0.98 → 5.41 ms, **5.54x slower** than the previous build.

Isolated function-marker edit assembly is **2.7–5.8x slower**
through the native bridge than through JS. Complete rewriting can still improve
even though this stage regresses. The benchmark does not isolate function-range
discovery from scope construction, so it does not assign a speedup to either
individually. Repeated full-source/edit transfers for nested range renders are a
likely cause of the eval regression; that attribution is an inference from the
bridge code, not a profiler measurement.

Small-handler results and all other synthetic workloads are retained in the JSON.
Do not interpret the library average as a universal speedup or average site-load gain.

## Method and reproduction

Run `npm run bench:native-js` with the locked npm dependencies and Playwright
Firefox/Chromium installed. The benchmark needs Git revision `345d298` available
locally. Override the default two independent launches per browser with
`NATIVE_JS_BENCH_TRIALS`. Generated harnesses and fresh results live under
`.temp/native-javascript-runtime/`.

- Production-minified, independent webpack bundles for the three variants.
- Historical versions of the four changed JS modules and the previous WASM are
  extracted from Git; unchanged dependencies use the current locked checkout.
- Four real bundles plus small-handler, dense-global, local-binding, and nested-eval cases.
- Complete output equality is checked before timing. Browser-side input SHA-256
  values are computed before timing and validated when collecting each result.
- Actual native dispatch and continued readiness are checked to reject silent fallback.
- Actual parsing, scope construction, source registries, rewriting, interop, and
  UTF-8 output consumption run inside complete-rewrite timings.
- The marker-assembly measurement precomputes real function-source insertion
  edits outside timing, then times assembly and output consumption only.
- Three warmups, calibrated ~40 ms batches, seven rotated samples per variant
  and input, two independent browser launches per engine.
- Summaries use the geometric mean of speed ratios from each launch's medians.
  This keeps variants paired within a launch rather than pooling samples across
  launches with different runtime conditions. Time columns summarize trial medians.
- Full samples, iteration counts, initialization times, source/binary/bundle
  hashes, lockfile hash, versions, and dispatch counters are in `PERFORMANCE.json`.

The archived JSON records this run. Re-running writes fresh temporary results
without overwriting the archive. The older CSS benchmarks describe a separate
workload and remain unchanged.
