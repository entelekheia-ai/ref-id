---
vibe-ops-template: adr@2
---

<!--
 Copyright (c) 2026 Danilo Borges (https://github.com/daniloborges)

 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at

 https://www.apache.org/licenses/LICENSE-2.0
-->

# ADR-0008: Content differs only between comparable states

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-25 |
| Deciders | Danilo Borges |

---

## Context

`verdict` reports on two axes, and the content axis reads `state=`. ADR-0006 decided it by equality: two equal
values are the `same` content, two unequal values are `different`, and `unknown` is left for a `state=` on one
side only or on neither.

Unequal values are not always different content. A commit and its own abbreviation were `different`, and so
were a SWHID and a `git:` name for one revision, and a `sha256:` and a `blake3:` hash of one file. Equal
values are not always the same content either: `none` records that nobody captured the state, and two of them
were `same`.

`unknown` already exists for what two identifiers cannot settle. git's SHA-256 object format makes the case
common: one commit can carry a 40-digit name and a 64-digit one.

## Decision

We will answer `different` only when the two values are comparable, which means the same text up to the last
colon and the same length. A value that `spec/ref-id.json` lists in the qualifier's `verdict.uncaptured` makes
the pair `unknown`, equal or not. Every other unequal pair is `unknown`.

This refines the content axis of ADR-0006. Its identity axis, and its decision that location is a hint and
never identity, stand as decided.

`none` stays a declared value on the identity axis. It is a declaration that nobody captured the state, which
is not the same as leaving `state=` out. Two local paths that differ are `distinct` when neither side declares
`origin=` or `state=`, and `undetermined` when one of them declares `state=none`.

The rule assumes that both names come from one object format. Two names of 40 digits or fewer can in principle
come from two formats of one repository, and the rule still answers `different`.

## Options considered

- **Option A — keep equality** — the shortest rule; it states a difference nobody observed. Rejected.
- **Option B — `unknown` only when one name opens on the other** — keeps `different` for a full name beside an
  abbreviation that does not match it; it stays wrong across object formats, notations and hash functions, and
  needs a rule per form. Rejected.
- **Option C — translate between notations**, so that `swh:1:rev:` equals `git:` for one SHA-1 commit — says
  `same` where it is true; it gives the specification a table of equivalences to keep, and it can be added
  later without contradicting this decision. Not taken.
- **Option D (chosen) — one test for every form** — no table per form; it answers `unknown` for some pairs a
  repository could settle.
- **Read `none` as an absent `state=` on the identity axis too** — one meaning on both axes; it would erase the
  difference between a declared null and an omission, and answer `distinct` where nobody can know. Rejected.

## Consequences

- `different` is a claim the two values support, in the four implementations alike.
- A consumer that needs an answer for a short commit name resolves it in the repository first, and compares
  whole names.
- Answers change between releases: a consumer that read `same` for two `state=none`, or `different` for an
  abbreviation, now reads `unknown`.
- A new form for `state=` gets this rule with no work, provided that its digest follows the last colon.
