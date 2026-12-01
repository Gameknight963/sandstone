# Larger C++ migration targets

The next substantial target is a native JavaScript compilation pipeline: parse,
analyze scopes, plan replacements and render output in the same WASM instance.
Moving more small string helpers does not remove the expensive AST boundary.

## Evidence from the current pipeline

A cold Node CPU profile of the cached 7,941,698-unit GeoGebra bundle placed
approximately 2.5 seconds in `scope_bridge.mjs`'s AST flattening function. Garbage
collection accounted for approximately 3 seconds. These are sampled CPU-profile
observations, not isolated stage timings or browser page-load measurements.
The compact native rewrite program removes the old complete JS visitor walk,
but the parser still creates JS objects that the bridge must walk and repack.

## Parser plus rewriter, with a retained native AST

[Hermes](https://github.com/meta/hermes/tree/static_h/tools/hermes-parser) is an
MIT-licensed C++ parser with an existing WASM build. It is worth evaluating as
a native library linked to the scope and rewrite passes. Its packaged JS parser
API is not a suitable immediate replacement:

- An isolated `hermes-parser@0.37.0` Node experiment measured its ESTree API at
  19.5 / 22.3 / 19.4 ms for Axios / Dexie / Acorn, compared with
  6.4 / 9.6 / 7.4 ms for the existing parser. Adding the `start`/`end` fields
  our consumers use increased the Hermes times to 26.2 / 30.9 / 27.4 ms.
- Its packaged parser rejected the tested top-level-await module.
- Strict `with` and duplicate-lexical validation differed from our current
  parser. Matching accepted syntax alone would not establish rewrite parity.

Those timings include the packaged AST conversion, exclude initial module
loading, and are medians of nine rotated runs after five warmups. They are
feasibility observations on Node, not evidence that a native pipeline is faster.
The isolated package is not a project dependency and is not shipped.

A useful implementation must keep the AST in C++, rather than reconstruct it
in JS and immediately upload it again. That would also move the remaining
declaration preparation, inferred-name generation and eval/with lowering into
C++, leaving callbacks for module resolution and browser integration.

Before enabling it, compare complete rewritten output and execution against
the existing backend. Cover UTF-8/UTF-16 offsets, escaped and private names,
lone surrogates, Annex B, directives, import attributes, top-level await,
direct eval and source labels. Unsupported syntax must retain the existing
rewriter; it must never execute unrewritten source. Measure cold and warm
complete rewrites, peak memory, startup time and added standalone HTML bytes.

## Further independent target

Streaming HTML tokenization and source rewriting could move to C++ while DOM
operations stay in JS. This needs an HTML5-compliant parser and parity for
malformed markup, raw-text elements, templates, SVG/MathML and incremental
chunks. A smaller noncompliant HTML parser would reduce site compatibility.

Browser API interception, asynchronous relay coordination and DOM operations
have a strong reason to remain in JS. Moving those merely to increase the
language percentage would add WASM crossings without removing browser work.
