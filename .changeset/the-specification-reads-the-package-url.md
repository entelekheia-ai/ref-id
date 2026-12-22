---
"@entelekheia/ref-id": minor
---

The specification now decides when a `pkg` locator is valid and how its `canonical` is spelled, so the TypeScript, Rust, Swift and Python packages give the same answer. Before, each asked a different Package URL library, and an identifier accepted in one language could be refused in another. `packageurl-js`, the `packageurl` crate and `packageurl-python` leave the dependencies. The specification moves to `specVersion` 1.8.0, with the new `packageUrl` key.

**Some identifiers that were accepted, in every language or in some, are now `malformed`,** at `locator`, or at the qualifier key when the locator belongs to a nested identifier (`by=`). Look for these shapes in stored identifiers:

- an empty version: `npm/x@`, `npm/x@/a`;
- a second raw `@` in the version, or a raw `@` in the qualifiers of an unversioned package, unless it follows a `/`: `npm/x@1@2`, `npm/x?a=b@c`. Write it as `%40`;
- an empty name, or a name that opens on a raw `@`: `npm/x/`, `npm/acme/@1`, `npm/@x@1.0.0`;
- a type that holds a character outside letters, digits, `.` and `-`, that does not open on a letter, or that follows a space: `n_m/x@1`, `n+m/x@1`;
- a percent-escape that does not decode to UTF-8 before the subpath: `npm/a@1%zz`, `npm/a@1%C3`. In a subpath a `%` stays plain text;
- an encoded `/` in a namespace segment: `generic/a%2Fb/c@1`;
- a segment that is exactly `.` or `..`, in the namespace, the name or the subpath: `npm/a/%2E%2E/x`, `npm/x@1/../b`;
- a qualifier with no `=`, with a key that is not letters, digits, `.`, `-` and `_` after a first letter, or repeated: `npm/x@1?a`, `npm/x@1?a=1&a=2`;
- a raw control character, or a raw character that shows nothing or reorders the text around it (a tab, U+202E, a zero-width space or joiner, a Hangul filler; the list is `packageUrl.neverRaw`), anywhere in the locator. Before the subpath, write it encoded: `npm/a%E2%80%AEb@1`. In a subpath it has no spelling, so a file name holding one, such as an emoji built with a zero-width joiner, can no longer be named;
- in TypeScript, a lone surrogate in the namespace, the name, the version or a qualifier value.

A `malformed` identifier compares with nothing, itself included, and `describe()` returns null for it. `name()` refuses the same shapes as `out-of-format`, so a name such as `a/../x` or a version such as `1%zz` no longer composes.

**A raw `/` in a qualifier value after a version opens the subpath**, as it did before in the implementations that accepted it: `npm/x@1?repository_url=https://e.com/a` is `ok` and reads as the value `https:` with the subpath `e.com/a`. Write the `/` as `%2F`.

Other identifiers go the other way and are now `ok` in every language, because the rules of a single registry are no longer checked (`maven/x@1.0.0`, `cargo/a/x@1.0.0`) and an empty subpath segment is dropped (`npm/x@1/a//b`).

The `canonical` field changes for some locators: npm keeps its case (`pkg:npm/%40AcMe/X@2.0.0`), a `+` is written `%2B`, and the lowercase rules cover `bitbucket`, `composer`, `github`, `hex`, `huggingface` (version), `pypi` and `qpkg` (namespace). A run of `-`, `_` and `.` in a `pypi` name becomes one `-` (`pypi/x.y` is spelled `pkg:pypi/x-y`). Comparison reads the identifier as written, so no two identifiers that both stay `ok` compare differently.
