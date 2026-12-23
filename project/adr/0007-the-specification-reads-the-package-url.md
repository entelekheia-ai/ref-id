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

# ADR-0007: The specification reads the Package URL

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-22 |
| Deciders | Danilo Borges |

---

## Context

The scheme's rule was that no part of it re-implements a grammar another specification defines: each
captured part goes to the validator that owns the format. For a `pkg` locator, a Package URL without its
`pkg:` prefix, that meant `packageurl-js` in TypeScript, the `packageurl` crate in Rust and
`packageurl-python` in Python. Swift has no maintained, permissively licensed library, so it already read
the format in-house.

The libraries disagree with each other. Of 171 identifiers measured on 2026-12-22, 109 got more than one
answer from the four implementations, either in whether the identifier is `ok` or in how its informational
`canonical` field is spelled. An identifier stored through one language was refused in another. The
libraries also carry rules of single registries, which change from one release to the next.

`pkg` is the only locator type whose validator was delegated. Every other type is held by a pattern or a
check digit that the specification declares.

## Decision

We will declare in `spec/ref-id.json` when a `pkg` locator is valid and how its canonical form is spelled,
and each implementation will read the locator itself under that rule. The three libraries leave the
runtime dependencies. The rule follows ECMA-427, Clause 5, and states each point where it departs from it.
`ok` means the scheme can read the locator; it claims nothing about a registry's own rules.

This replaces the delegation rule for locators. ADR-0002 stands as decided: the SWHID core form stays a
pattern in the specification. It is no longer an exception, because no locator format is delegated now.

## Options considered

- **Option A — normalise after each library** — keeps the owner of the format in charge; it repairs
  spelling only, because a library that refuses a locator returns nothing to repair, and the Rust crate has
  no public way to turn its type checks off. Rejected.
- **Option B — fork the three libraries and correct the forks** — starts from tested code; the parts to
  change are the cuts, the refusals and the spelling, which is what a fork would keep. Swift has nothing to
  fork, and three more packages would need publishing and syncing. Rejected.
- **Option C — keep the libraries and document the differences** — no work; an identifier keeps being valid
  in one language and invalid in another, which defeats an identifier meant to cross them. Rejected.
- **Option D (chosen) — one rule in the specification, read in-house four times** — one answer everywhere,
  bound by vectors; four small readers to maintain.

## Consequences

Easier: the four implementations give one answer, three runtime dependencies leave, and a library release
can no longer change what an identifier means.

Harder: fixes made upstream no longer arrive by themselves. The purl-spec test suite, pinned in this
repository with every expected deviation listed, is what shows a drift from the standard. Some identifiers
that one or more implementations accepted become `malformed`; Plan-010 lists them, and so does the
changeset that ships the change.

## Related

- Plan-010 — the rule, the measurements and the twelve answers behind it.
- ADR-0001 — why the rule is data in the specification.
- ADR-0002 — the SWHID core form.
