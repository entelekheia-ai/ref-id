---
"@entelekheia/ref-id": minor
---

Adds `name()` and `describe()`, in the TypeScript package and in the Rust crate, the Python package and the Swift package. `name()` turns facts about a package or a folder into the parts `build()` takes, refusing with a code (`block-missing`, `flag-without-datum`, `subpath-without-version`, `out-of-format`) and reporting observations; an argument outside the `NameInput` schema is a caller error, and TypeScript throws a `TypeError`. `describe()` reads a `pkg` or `folder` identifier back into those facts. The specification moves to `specVersion` 1.7.0, with the `naming` key and the `name` and `describe` vector groups. The origin is taken as given: normalise it to the `origin-url` form before calling `name()`. Package fields follow the Package URL specification: a raw separator inside a version or a name is refused as `out-of-format`, so percent-encode it first (`release%2F1.0`); a `.` or `..` subpath segment is refused the same way.
