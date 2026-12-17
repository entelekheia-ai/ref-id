---
"@entelekheia/ref-id": minor
---

Adds `name()` and `describe()`. `name()` turns facts about a package or a folder into the parts `build()` takes, refusing with a code (`block-missing`, `flag-without-datum`, `subpath-without-version`, `out-of-format`) and reporting observations; `describe()` reads a `pkg` or `folder` identifier back into those facts. The specification moves to `specVersion` 1.7.0, with the `naming` key and the `name` and `describe` vector groups. The origin is taken as given: normalise it to the `origin-url` form before calling `name()`.
