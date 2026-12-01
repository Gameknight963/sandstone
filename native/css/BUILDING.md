# Native rewriting runtime

The application enables C++ / WASM CSS processing for strings of at least 4,096
UTF-16 units. Short operations keep the existing JS implementation. Final
resolved-resource assembly additionally requires at least 64 resource references.

The native paths scan CSS references, prepare synchronous placeholders (including
conditional imports), restore placeholders, preserve CSS text-node boundaries,
and assemble fetched stylesheet resources in one pass. Async requests, redirects,
encodings, cookies, referrer policies, DOM operations, and CSS.supports decisions
remain with the existing browser/JS code.
Large responsive-image `srcset` lists use the same scanner/assembly instance,
with the same size and resource-count thresholds. The C++ tokenizer preserves
data-URL commas and descriptors; URL resolution and fetching remain in JS.

The same embedded module also runs JavaScript scope construction, implemented in
`native/javascript/scopes.cpp`. It handles parameter/body environments, binding
patterns, strict mode, classes and static blocks, catch/loop/switch scopes,
`with`, import bindings, and Annex B function declarations. Meriyah/Acorn still
parse source; JS serializes ESTree edges and hydrates the returned scope graph.
Scope construction uses C++ whenever the instance is ready, including short
scripts. Performance comparisons measure the complete rewriting pipeline,
including AST serialization and rebuilding JS scope objects. Browser operations
and the source rewrite visitor remain JS. The original JS scope pass is retained
for initialization, unavailable WASM, reentrancy, and runtime failure.

Function-source discovery shares that AST traversal. C++ returns the original
function/class/method ranges and source-marker insertion positions, including
ECMAScript whitespace and comments after a static method modifier. JS retains
the source registry, nonce generation, and browser function-identity hooks.

`native/javascript/edits.cpp` orders and applies source edits, preserving stable
priority ties, insertions, overlapping ranges, and UTF-16 code units. The same
renderer handles the final script, nested eval arguments, and Annex B loop
initializers. Unsupported custom edit values retain JS coercion behavior through
the fallback. Returned strings and tables are copied before shared scratch memory
is reused; bridge views are acquired after native calls that can grow memory.
ABI 2 added source positions to the AST records and function-source output rows.
ABI 3 adds owned source/edit sessions. Function-source discovery and rendering
share one source upload; later eval and initializer renders send only edit
updates. New replacement text goes directly into a retained UTF-16 arena, with
offsets that survive growth. Unchanged fragments return source spans and use
JS slicing without decoding an output copy. Sessions close in a `finally` block,
including registration/resolution exceptions. Nested rewrites and CSS work use
separate owned buffers. `native_css_status().javascript_buffers` exposes upload
counts and active-session counts for regression checks.
Performance results are in `native/javascript/PERFORMANCE.md`; older prototype
results describe their own historical builds.

ABI 4 also returns a reusable child index and conservative eval-preparation,
direct-eval, and worker-transport candidate lists from native AST analysis. The rewrite
visitor follows those indexed edges, and preparation/discovery process only the
candidates. This removes repeated `Object.entries` scans while retaining the JS
scope, option, `with`, and binding checks that decide whether to rewrite a call.
All child names/order, including parser fallback and future unknown edge names,
are retained. Returned arrays own their memory so nested rewrites and WASM
growth cannot invalidate an earlier index. The JS backend keeps its tree walks.
Worker-loader matching also reuses this index and parent links retained by the
bridge, and visits only method/Promise
constructor candidates; its lexical binding and transport-shape checks stay JS.

AST records are written directly into a growing C++ vector, rather than a
temporary JS number array followed by a full upload. The bridge resets reused
records and refreshes its view after allocation or analysis can grow memory.
Scope lookups reuse the node index and copied native scope IDs; a small JS map
handles synthetic visitor nodes. This avoids a second per-node WeakMap and
per-node child-walker closures. The native vector may retain spare capacity.
See [SCOPE_STORAGE_PERFORMANCE.md](../javascript/SCOPE_STORAGE_PERFORMANCE.md)
for complete-rewrite comparisons and the large-bundle reproduction command.

ABI 5 generates direct-eval replacements in C++ from retained argument spans.
Only the runtime expression, callee expression, and serialized metadata cross
into WASM; nested argument text is rendered and reused inside native memory.
JavaScript keeps lazy recovery recipes so a later native failure can reconstruct
the same edits without reading disposed buffers or serializing metadata again.
Ordinary scripts retain the simpler renderer. The `javascriptEval` dispatch count
and `generated_evals`/`generated_units` buffer counters expose this path;
`replacement_units` counts uploaded text, excluding text generated in C++.

ABI 6 adds a shared ASCII source-upload path in `native/text.cpp`. For ASCII
strings of at least 65,536 UTF-16 units, browser `TextEncoder.encodeInto` writes
one byte per unit and C++ widens those bytes into the owned UTF-16 buffer. This
avoids a JS `charCodeAt` call for every unit. Smaller strings, Unicode, lone
surrogates, and browsers without `encodeInto` keep the original UTF-16 copy.
The temporary byte buffer is reused and adds about one byte per source unit
(plus vector capacity). Views are acquired after calls that may grow memory.
`native_css_status().text_uploads` reports ASCII and UTF-16 operation/unit counts.
The benchmark's `source-upload` operation includes allocation, upload, release,
and UTF-8 consumption of the original source; it excludes parsing and rewriting.
Widening uses WASM SIMD for 16 units per iteration and a scalar tail. The module
requires SIMD support; browsers that cannot compile it retain the JS backend.
SIMD is enabled on the widening function with a Clang target attribute, rather
than a module-wide flag, so unrelated scope/CSS code retains its scalar target.
The size and timing comparison for that compiler change is recorded separately
in [SIMD_TARGET_PERFORMANCE.md](../javascript/SIMD_TARGET_PERFORMANCE.md).

ABI 7 adds the sparse rewrite program in `native/javascript/rewrite_plan.cpp`.
C++ classifies reference positions, call receivers, shorthand properties,
inferred-name assignments, ASI boundaries, module syntax and eval/with entry
points. It links each relevant node to its nearest relevant ancestor, retaining
the original parent and property key. The JS visitor runs these instructions
instead of traversing inert expressions and declarations. An asm body without
eval remains untouched. Adapted worker callback transports retain the complete
child traversal so their dynamically selected exclusion nodes are observed.
Scope discovery and other consumers still receive the complete AST child index.
Both indexes and action flags are copied before returning from WASM so nested
rewrites and memory growth cannot overwrite an active caller's program.

The frame initializes the embedded bytes alongside document preparation. There
is no additional request or file beside `example/bundled.html`, including when
opened with `file://`. Workers do not initialize the CSS module. If compilation
fails or WASM is unavailable, the JS implementation remains active. A native
runtime failure retires that instance and falls back to JS. Reentrant CSS work
from a supports callback uses JS; callback exceptions propagate once without
being retried. Tiny CSS declarations and normal short `srcset` values remain JS.
JavaScript source-edit assembly uses the shared native renderer when available.

Each document owns its instance. Initial linear memory is 2 MiB with a 256 KiB
stack; it grows on demand for large sheets. Growth is tested while retaining
previously returned JS values and processing split text nodes.
Linked-runtime notices are retained in `vendor/native/LICENSES.txt` and embedded
in the frame bundle, so the downloadable single HTML carries them too.

## Rebuild

The normal npm build uses `vendor/native/css.wasm`; no native compiler is needed.
Editing C++ requires an activated Emscripten SDK (the recorded build uses 3.1.72),
Node, and a POSIX shell such as WSL:

```sh
bash native/css/build.sh
npm run build:prod
npm run build:prod --prefix example
```

`EMXX` can point to an alternate `em++` executable; `NATIVE_CSS_NODE` can select
Node when it is not on the shell's PATH. The script writes both the
binary and `vendor/native/css.manifest.json`. The normal webpack build verifies
source and binary hashes, with normalized source line endings, so a changed C++
file cannot silently ship an old binary. Commit the binary and manifest with
their source changes. Source and build helpers are included in the package.

## Verify

```sh
npm test
npm run test:browser:native-css
npm run test:browser:native-js
node bench/native-css-runtime.mjs
```

The unit tests compare the native scanner, supported/unsupported imports,
placeholder maps, returned edits, resolved-resource assembly, and split text
nodes with the JS implementation on the existing corpus and generated malformed
inputs. They also check callback reentrancy, callback exceptions, small-input
routing, invalid binaries, and real runtime dispatch.
They also compare native `srcset` tokenization and assembly with the JS path,
including commas, future descriptor syntax, malformed inputs, and UTF-16.
Scope tests compare complete rewritten source against the JS backend on the
existing Annex B, global-function and direct-eval corpora, contextual eval,
modules, destructuring, and large scripts that grow WASM memory. The focused JS
browser runner executes existing scope, function-constructor, function-source,
worker, and direct-eval suites from the standalone file in Firefox and Chromium,
with native code enabled and deliberately blocked. Set `NATIVE_JS_BROWSER` to
run only one engine. These tests assert actual native dispatch as well as results.
The separate global-function browser fixture runs in Chromium because its native
comparison uses CDP after replacing `window.eval`; the unit corpus and other
global/Annex B browser cases cover both backends without that restriction.
The full constructor fixture also runs only in Chromium: its import-attribute
getter-order comparison differs in Firefox. The shared Annex B matrix tests
authored and `Function`-constructed code in both engines.

The browser runner opens the actual standalone artifact in Firefox and Chromium,
with normal and denied storage, and both native-enabled and compilation-blocked
contexts. It verifies imports, relayed SVGs, live text mutations, cloning, native
dispatch counters, and absence of direct HTTP requests. The existing CSS suites
also run against the enabled runtime. Their CSSOM fixture is Chromium-specific
because it asserts native exception names. CI runs the focused Chromium matrix
before the broader browser suite.
Large responsive-image lists are exercised as real image elements as well.

The runtime benchmark compares independent copies of the actual CSS API: JS,
native scanning/preparation/restoration with JS final assembly, and the full
native implementation. This isolates the new C++ resource assembly gain from
the earlier scanner gain. Correctness precedes timing. The benchmark includes
async response handling, native routing, conversion costs, and UTF-8 consumption
of the final output; it does not measure complete page-load or rendering time.
Seven timing samples, input hashes, browser versions, CPU model, binary hash,
and actual dispatch counters are recorded in `PERFORMANCE.json` (the archived
CSS/srcset build before the scope port). Inputs and
fresh results are cached under `.temp/native-css-runtime/`.

The large synthetic gains include replacing repeated JS string concatenation
with one-pass construction. They are not solely a language comparison. Earlier
experiments in `bench/wasm-core/RESULTS.md` also compare improved JS algorithms
and document the ports that did not produce a useful gain.
Keep C++ semantics aligned with the JavaScript fallbacks and extend the parity
corpus when changing either grammar.
