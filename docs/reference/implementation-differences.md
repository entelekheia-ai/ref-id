# Known differences between implementations

The four implementations — TypeScript (`@entelekheia/ref-id`), Rust (`ref-id`), Swift (`RefId`) and Python
(`ref-id`) — give the same answer on every input tested. A differential test runs all of them, and the browser
build, over every input the specification names, a corpus of measured Package URLs, the purl-spec test suite and
thousands of generated locators, on every change. It fails on the first field that differs.

No difference in an answer is known. **An identifier that one implementation accepts and another refuses is a
defect: report it.**

What a string can hold differs by language. A lone UTF-16 surrogate, half of a character pair, fits in a
TypeScript or Python string, and both read a `pkg` locator holding one as `malformed`. A Rust string
cannot hold it. A Swift string puts U+FFFD, the replacement character, in its place before this library sees it,
so Swift reads the identifier with that character in it.

## Across releases

**A 64-digit commit** — `state=git:` with the name a SHA-256 repository uses — is `ok` since `specVersion` 1.9.0.
A release that carries an earlier specification reads it as `malformed` at `state`, in every language. Upgrade
the reader; the identifier is right.

**The content axis of `verdict`** answers `unknown` for more pairs since `specVersion` 1.9.0. An earlier release
answers `different` for a commit beside its abbreviation, for two notations or two hash functions, and for
`state=none` beside a captured state, and `same` for two `state=none`. No identifier is refused, so two stores
on different releases disagree without a warning. Recompute a stored verdict after upgrading.

The rule for Package URLs has been in the specification since `specVersion` 1.8.0. A release that carries an
earlier specification asks a library instead, and that answer depends on the language. When releases on both
sides of 1.8.0 exchange identifiers:

- **Store the identifier as written**, or its `canonical_identifier`. The `canonical` field is informational, and
  an earlier release can spell it in another way.
- **A `malformed` at `locator` that an earlier release accepted** is one of the shapes that
  [the Package URL rule](the-ref-scheme.md#the-package-url) refuses. Encode the character that is out of place,
  or remove the empty piece.
