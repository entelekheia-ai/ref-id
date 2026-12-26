---
"@entelekheia/ref-id": minor
---

`verdict` answers `content: "unknown"` when two `state=` values cannot be compared, in the TypeScript, Rust, Python and Swift packages. Before, any two different values were `"different"`, and two `state=none` were `"same"`.

`"different"` now needs the same text up to the last colon and the same length. These pairs move to `"unknown"`, decided by `qualifiers.state`:

- a commit beside its abbreviation, or two commits named at different lengths;
- two notations or two hash functions: `swh:` beside `git:`, `sha256:` beside `blake3:`, a SWHID of one kind beside one of another;
- `state=none` on either side, or on both: it records that nobody captured the state.

The identity axis, `relate`, `covers`, `samePackage` and `sameIdentifier` do not change. A consumer that treats `"different"` as *the content changed* gets fewer false changes; one that branches on `"same"` for `state=none` stops matching. The specification holds the rule in `comparison.verdict`, with the new `verdict.uncaptured` list on `state`.
