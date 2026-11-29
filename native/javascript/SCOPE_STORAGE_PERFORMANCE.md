# Direct native scope storage

Measured 2026-11-29T22:42:43.848Z on AMD Ryzen 9 3900X 12-Core Processor (win32 10.0.19045).
Runtime comparison: 73468bf → 8ee06d3.
Firefox 159.0; Chromium 159.0.8154.6.

## Change

AST metadata is written directly into the C++ vector instead of building a JS
number array and copying it into WASM. Child traversal avoids temporary entry
arrays and per-node closures. Scope lookup reuses the node index and copied
native IDs, with an overlay for synthetic visitor nodes, instead of populating
a second WeakMap for every AST node. The WASM binary and ABI are unchanged.

## Complete browser rewrites

Includes parsing, source registries, conversion, rewriting, output decoding,
and UTF-8 output consumption. Excludes page execution, networking and rendering.
Two independent browser launches per engine; 15 warmups; seven rotated samples;
100 ms target batches. Same [harness](../../bench/native-javascript-runtime.mjs),
restricted to the seven inputs below and complete rewriting. Ratios are the
geometric mean of within-launch previous/current median ratios. Time columns
are medians of launch medians. Below 1 means slower.

| Input | Firefox previous → current (ms) | Ratio | Chromium previous → current (ms) | Ratio |
| --- | ---: | ---: | ---: | ---: |
| axios-min | 47.750 → 36.667 | 1.30x | 26.600 → 21.840 | 1.22x |
| dexie-min | 57.500 → 50.000 | 1.15x | 36.567 → 31.383 | 1.17x |
| dexie-debug | 72.000 → 56.000 | 1.29x | 42.217 → 35.783 | 1.18x |
| acorn-module | 67.500 → 49.750 | 1.36x | 39.483 → 29.767 | 1.33x |
| small-handler | 0.066 → 0.053 | 1.24x | 0.032 → 0.030 | 1.06x |
| direct-eval | 1.237 → 1.088 | 1.13x | 0.864 → 0.885 | 0.98x |
| large-eval | 7.387 → 7.695 | 0.96x | 7.150 → 7.184 | 0.99x |

Across the four library bundles, geometric means are
1.27x in Firefox and
1.22x in Chromium. The large nested-eval case
remains slower than the pure JS fallback, whose timings are retained in the raw
[browser results](SCOPE_STORAGE_PERFORMANCE.json). This change does not fix that
workload or establish an equivalent page-load gain.

## Large bundle

GeoGebra's public bundle contains 7,941,698 UTF-16 units.
Source SHA-256: bc03423445422ac07cf0b766bdff41dd55baf2a20542e40f0befef247efc1d3f.
The live Firefox calculation/undo/redo workflow previously timed out waiting
for its editor; it passed with the updated standalone HTML. Source-specific
rewriting rules were not added.

The [cold-process benchmark](../../bench/large-javascript-runtime.mjs) starts two
fresh Node processes per variant, reversing their order in the second trial.
Each performs one rewrite and consumes its complete output with UTF-8 hashing.
Imports, source reads and native initialization are outside the timed region.
There are no warmups or concurrent browser tests. Node v25.9.0.

| Trial | Previous (ms) | Current (ms) | Ratio |
| --- | ---: | ---: | ---: |
| 1 | 22379.488 | 8736.468 | 2.56x |
| 2 | 22955.195 | 9139.432 | 2.51x |

Median times: 22667.341 → 8937.950 ms; geometric mean ratio 2.54x.
Every output has the same SHA-256: 3b7bdcb72f03a570fa03aaa3fda967ba902a5e768cc2967d0a93967ce3f6a528.
These are Node rewrite measurements, not browser execution or site-load timings.
All samples and memory snapshots are in [the large-bundle results](SCOPE_STORAGE_LARGE.json).
Growing native vectors can retain more WASM capacity than the old exact-count
upload. Memory fields are snapshots after rewriting, not peak-memory measures.

Reproduce after obtaining the linked [public source bundle](https://www.geogebra.org/apps/latest/web3d/7D9002C6083B02A1597D9031673AE53A.cache.js)
and verifying its hash:

```sh
npm run bench:native-js:large -- path/to/bundle.js 73468bf
```

Both harnesses snapshot the six rewrite/bridge modules and the previous WASM;
other dependencies use the current checkout. The snapshots and lockfile hash
are included where applicable, so these are comparisons of this change, not
general reconstruction of arbitrary historical repository environments.
