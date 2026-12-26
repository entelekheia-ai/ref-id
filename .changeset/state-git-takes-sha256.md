---
"@entelekheia/ref-id": minor
---

`state=git:` takes the 64-digit commit name of a repository in git's SHA-256 object format, in the TypeScript, Rust, Python and Swift packages. Before, such an identifier was `malformed`. Git has two object formats, SHA-1 and SHA-256, so the form now covers both: 7 to 40 lowercase hexadecimal digits, as before, or exactly 64. From 41 to 63 digits stays `malformed`: a SHA-256 repository would resolve it as an abbreviation, but git writes none that long by default, and refusing it catches a name that lost digits when it was copied.

Every identifier that was `ok` keeps its reading. The specification moves to `specVersion` 1.9.0.
