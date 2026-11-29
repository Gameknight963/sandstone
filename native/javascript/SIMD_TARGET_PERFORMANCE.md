# Function-local SIMD compilation

Measured 2026-11-29T22:00:15.303Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Firefox 159.0; Chromium 159.0.8154.6.

Compares module-wide SIMD compilation (6e505c4) with SIMD enabled
only on C++ ASCII widening (a8c5fa5). The algorithm and
65,536-unit dispatch threshold are unchanged. WASM shrinks from 91,892 to
86,922 bytes (5.4%).
Current binary SHA-256: e5dbd761076d81c1633d084014167eec278918aebff50cb74cfc8644cbd0ec43.

The benchmark uses the production rewrite pipeline and consumes output with UTF-8
encoding. Two independent launches per engine, 15 warmup calls, seven rotated
samples, and 100 ms target batches. Inputs are the four library bundles, the
small handler, and the large eval workload from
[the benchmark harness](../../bench/native-javascript-runtime.mjs). Marker assembly
is omitted. All raw samples, input hashes, path probes, and JS fallback timings
are retained in the JSON. Source upload excludes parsing and rewriting; complete
rewriting excludes networking, page execution, and rendering.

| Operation / input | Firefox previous → current (ms) | Ratio | Chromium previous → current (ms) | Ratio |
| --- | ---: | ---: | ---: | ---: |
| rewrite / axios-min | 42.250 → 43.500 | 0.97x | 30.229 → 30.250 | 1.00x |
| source-upload / axios-min | 0.105 → 0.110 | 0.95x | 0.234 → 0.235 | 1.00x |
| rewrite / dexie-min | 60.750 → 59.500 | 1.02x | 42.333 → 41.325 | 1.02x |
| source-upload / dexie-min | 0.128 → 0.127 | 1.01x | 0.292 → 0.297 | 0.98x |
| rewrite / dexie-debug | 76.500 → 70.500 | 1.09x | 49.450 → 46.975 | 1.05x |
| source-upload / dexie-debug | 0.378 → 0.375 | 1.00x | 0.805 → 0.819 | 0.98x |
| rewrite / acorn-module | 68.500 → 67.500 | 1.01x | 39.567 → 39.733 | 0.99x |
| source-upload / acorn-module | 0.590 → 0.587 | 1.01x | 1.009 → 1.013 | 1.00x |
| rewrite / small-handler | 0.064 → 0.065 | 0.98x | 0.036 → 0.036 | 1.00x |
| rewrite / large-eval | 7.269 → 7.192 | 1.01x | 7.850 → 7.432 | 1.05x |
| source-upload / large-eval | 0.197 → 0.198 | 0.99x | 0.467 → 0.480 | 0.97x |

Ratios are previous/current; below 1 means slower. Across the four library
rewrites, geometric means are 1.02x in Firefox and
1.02x in Chromium. Individual launch ratios
remain available in the JSON. The reliable change is the smaller binary and
limiting the compiler target to the function that uses SIMD. These timings
do not establish a general page-load improvement or a universal C++ advantage.
