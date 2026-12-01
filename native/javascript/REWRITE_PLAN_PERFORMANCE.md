# Native rewrite program performance

Measured 2026-12-01T09:53:05.531Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
v25.9.0; Firefox 159.0; Chromium 159.0.8154.6.

Compared the working-tree rewrite planner with commit `702275c`. The raw report
records native binary and compiled browser-bundle hashes plus working-tree source
snapshots. All variants produced identical complete output before timing.

## Complete browser rewrites

Includes parsing, source registration, bridge conversion, planning, rewriting,
output decoding and UTF-8 output consumption. Excludes page execution, network
traffic and rendering. Two independent browser launches per engine, 15 warmups,
seven rotated samples, 100 ms target batches. Ratios are geometric means of
within-launch previous/current median ratios. Times are medians of trial medians.

| Input | Firefox previous to current (ms) | Ratio | Chromium previous to current (ms) | Ratio |
| --- | ---: | ---: | ---: | ---: |
| axios-min | 30.500 to 26.250 | 1.16x | 21.730 to 17.700 | 1.23x |
| dexie-min | 43.500 to 36.500 | 1.19x | 28.483 to 22.742 | 1.25x |
| dexie-debug | 50.750 to 41.333 | 1.23x | 32.233 to 27.700 | 1.16x |
| acorn-module | 48.750 to 40.667 | 1.19x | 30.450 to 25.762 | 1.18x |
| small-handler | 0.051 to 0.049 | 1.05x | 0.030 to 0.028 | 1.07x |
| dense-globals | 10.028 to 9.149 | 1.10x | 5.352 to 4.605 | 1.16x |
| local-bindings | 9.991 to 8.027 | 1.25x | 5.330 to 4.472 | 1.19x |
| direct-eval | 1.041 to 1.047 | 1.00x | 0.846 to 0.793 | 1.07x |
| large-eval | 6.829 to 7.018 | 0.97x | 7.340 to 7.005 | 1.05x |

Across the four library bundles the geometric means are **1.19x in Firefox** and
**1.21x in Chromium**. This is a rewriting result, not a page-load speedup.
The WASM binary grows from 89,363 to 91,837 bytes (2,474 bytes, 2.8%).

Direct-eval workloads are mixed. The large nested-eval synthetic case remains
faster in the pure JS backend; the raw report retains those baseline timings.
This change does not fix that existing limitation.

## Cold large bundle

The cached public GeoGebra script has 7,941,698 UTF-16 units. Four fresh-process
runs (two per variant, reversed order in the second pair) produced identical
output hashes. Previous median: 9,592 ms. Current median: 9,989 ms (0.96x).
These cold runs do not establish a speedup. CPU profiles show several seconds
of garbage collection; neither a single profiled run nor the warm library
results should be substituted for this result.

The compact program adds about 2.3 MB of JS-side native-result buffers on this
bundle. The profiled native heap stayed at 362,283,008 bytes in both variants.
These are post-rewrite snapshots, not peak-memory measurements. The initial
dense-table prototype used substantially more result memory and was discarded.

## Reproduction

PowerShell, after building the committed WASM binary:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH=Join-Path $PWD '.temp/windows-test/browsers'
$env:NATIVE_JS_BENCH_PREVIOUS='702275c'
$env:NATIVE_JS_BENCH_TRIALS='2'
$env:NATIVE_JS_BENCH_OPERATIONS='rewrite'
$env:NATIVE_JS_BENCH_BATCH_MS='100'
npm run bench:native-js
node bench/large-javascript-runtime.mjs <local-geogebra-source> 702275c
```

[Browser samples](REWRITE_PLAN_PERFORMANCE.json),
[cold-process results](REWRITE_PLAN_LARGE.json). Larger migration findings are
in [PORTING.md](PORTING.md).
