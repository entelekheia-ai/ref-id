---
vibe-ops-template: plan@3
---

<!--
 Copyright (c) 2026 Danilo Borges (https://github.com/daniloborges)

 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at

 https://www.apache.org/licenses/LICENSE-2.0
-->

# Plan-010: The specification decides the Package URL

| Field | Value |
|---|---|
| Status | In Progress |
| Created | 2026-12-22 |
| Author | Danilo Borges |
| Depends on | Plan-009 (its branch carries specification 1.7.0; implementation starts after it reaches `main`) |
| Tracking issue | [entelekheia-ai/ref-id#64](https://github.com/entelekheia-ai/ref-id/issues/64) (validity) and [entelekheia-ai/ref-id#54](https://github.com/entelekheia-ai/ref-id/issues/54) (canonical form) |
| Related | Plan-008 (Decision Log, 2026-09-28), ADR-0002 (the declared exception to delegation) |

---

## Summary

A `pkg` locator is a Package URL (purl) without its `pkg:` prefix. Today each of the four
implementations hands it to a different Package URL library, and that library decides two things: whether
the identifier is `ok` or `malformed`, and how its informational `canonical` field is spelled. The
libraries disagree, so one language stores an identifier another refuses. This plan moves both answers
into `spec/ref-id.json`, bound by vectors, and makes the four implementations follow them.

## Goals

- `spec/ref-id.json` states when a `pkg` locator is valid and how its canonical form is spelled, as data
  where the rule is a table or a pattern, with a vector for every class of input measured below.
- The four implementations agree on every row of `docs/reference/implementation-differences.md`, and the
  resolved rows leave that file.
- The two `describe` vectors removed in commit `996b605` (`ref:pkg:npm/x@1.0.0%2Bb` and `ref:pkg:npm/x@`)
  are back.
- The Package URL exemptions leave `scripts/differential.mjs` and the `verify-hostile-input` skill.
- No comparison changes its answer between two identifiers that stay valid. An identifier that becomes
  `malformed` stops comparing, even with itself, so every such shape is listed under *What breaks*.

## Scope

### In scope

- The validity rule, the canonical form and the per-type normalisation table in `spec/ref-id.json`.
- The Package URL reader in `packages/ref-id/`, `crates/ref-id/`, `python/` and `Sources/RefId/`.
- The differential, the hostile-input skill, the affected docs and a changeset.

### Out of scope

- **The identity rule.** The identifier as written stays the identity, and `canonical` stays informational:
  no comparison reads it. Two identifiers may share a canonical form and still be different, such as
  `ref:pkg:pypi/Ref_ID@1` and `ref:pkg:pypi/ref-id@1`. Changing that needs a new major version.
- **Where the inline subpath is cut.** The version runs from the first `@` inside a segment to the next
  `/`, so a raw `/` in a qualifier value after a version starts the subpath:
  `ref:pkg:npm/x@1?a=1/2` is `pkg:npm/x@1?a=1#2` in all four today. `samePackage` and `describe()` use
  the same cut, so moving it would change identity. This misreads an unencoded URL in a qualifier with
  status `ok`; the docs and the changeset say to write that `/` as `%2F`.
- **Percent-escapes in a subpath.** A subpath is raw text, never decoded, and the four agree on it. The
  `name` vectors already accept `a%` and `a/%2`.
- **Asking a registry anything.** Whether a package exists stays unverified.

## Design

### What was measured

On 2026-12-22, 171 identifiers went through the line protocol of the four implementations with
`--canonical`; 109 of them got more than one answer. The published table lists 16 validity rows and 10
canonical rows. The new classes include:

| Identifier | TypeScript | Rust | Swift | Python |
|---|---|---|---|---|
| `ref:pkg:golang/github.com/AcMe/Repo@v1` | malformed | `…/acme/Repo@v1` | `…/AcMe/Repo@v1` | `…/AcMe/Repo@v1` |
| `ref:pkg:conan/a/x@1` | malformed | ok | ok | ok |
| `ref:pkg:julia/x@1` | ok | malformed | ok | ok |
| `ref:pkg:generic/a%2Fb/c@1` | `a/b/c` | malformed | `a%2Fb/c` | `a/b/c` |
| `ref:pkg:npm/x@1/../b` | `#/b` | malformed | `#b` | `#b` |
| `ref:pkg:npm/x@1?a=x+y` | `a=x%20y` | `a=x%2By` | `a=x+y` | `a=x%2By` |
| `ref:pkg:npm/x@1@2` | `x%401@2` | `x%401@2` | `x@1%402` | `x%401@2` |

A prototype of the rule below was run over the same corpus. None of the 58 `pkg` identifiers in the
current vectors changes status or canonical form. None of the 45 distinct `pkg` identifiers found stored
in the maintainer's own working copies does either. That second scan says nothing about other users of
the published packages.

The prototype also ran over 383 cases of the purl-spec suite (`tests/`, commit `70765e8`; parse and
validate cases without a `#`) and agrees on 337. Of the 46 others, 26 carry a raw `/` in a qualifier
value. The rest are per-type rules the plan leaves out, uppercase qualifier keys, one self-contradictory
`git` case, and `brew/node@20@20.10.0`, refused under question 11. The suite's `build` cases and its
inputs with a `#` were not run.

### The rule

The source is ECMA-427, Clause 5 and Annex C, read in the purl-spec repository. Every choice is settled by
the answers of 2026-12-22 in the Decision Log, cited below by question number.

```mermaid
flowchart TD
  L[pkg locator] --> C[1. cut the subpath: first @ inside a segment, then the next /]
  C --> Q[2. cut the qualifiers at the first ?]
  Q --> V[3. cut the version at the first @ inside a segment]
  V --> A{both cuts agree on the @, one @ only, version non-empty?}
  A -- no --> M[malformed at locator]
  A -- yes --> T{type matches the type pattern?}
  T -- no --> M
  T -- yes --> N{last segment non-empty and not opening on a raw @?}
  N -- no --> M
  N -- yes --> E{escapes decode to UTF-8; no / in a decoded namespace segment; no . or .. segment?}
  E -- no --> M
  E -- yes --> K{qualifier keys well formed, and unique once empty values are dropped?}
  K -- no --> M
  K -- yes --> D[normalise the decoded value, then encode]
  D --> OK[ok + canonical]
```

The specification states these steps as an ordered algorithm, because four implementers would settle the
following points differently. Each one gets a vector, except the last.

- Slashes before the type are dropped, and so are empty namespace segments, empty subpath segments and
  empty qualifier pairs (`npm//x@1`, `x@1/a//b`, `x@1?&a=1`).
- Decoding happens once, before normalisation; a subpath is never decoded.
- Qualifier keys are lowercased, then pairs with an empty value are dropped, then uniqueness is checked:
  `?a=&a=1` is `ok`, and `?A=1&a=2` is `malformed`.
- Qualifiers are sorted by the bytes of their key.
- Reading a canonical form back, with its subpath decoded, gives the same canonical form.
- A locator that does not encode as UTF-8 is `malformed`. TypeScript and Python unit tests bind this one, not
  a vector: a lone surrogate in the specification file stops the Rust crate from loading it.

Encoding uses one set for every component, from Clause 5.4: ASCII letters, digits, `.`, `-`, `_`, `~`
and `:` stay literal, and every other octet becomes an uppercase `%XX`. So `+` is `%2B`, `&` is `%26` and
`/` inside a version is `%2F`. Qualifiers are sorted by key, and a qualifier with an empty value is left
out. A subpath is encoded from its raw text.

The specification gains a `packageUrl` key holding the type pattern, the qualifier key pattern, the
literal character set and a `types` table. Each row lists operations per component, applied in list
order, from a closed set of two: `lowercase`, and `collapse`, which replaces each run of the listed
characters with one character. Neither takes a regular expression, because the four regex engines
disagree on characters outside the Basic Multilingual Plane. A type without a row is spelled as written.
An operation name an implementation does not know is refused loudly as a version mismatch.

`lowercase` folds ASCII letters only. Clause 5.5 asks for the full Unicode mapping, but the four
runtimes ship different Unicode tables. The specification states this deviation. It also states that `ok`
means the scheme can read the locator, and claims nothing about a type's own registry rules.

### Why a step after the library is insufficient

The decision of 2026-09-28 had each implementation normalise after its library. That repairs spelling
only. A library that refused `ref:pkg:cargo/a/x@1.0.0` (Rust) or `ref:pkg:maven/x@1.0.0` (TypeScript)
returns nothing to repair, and the Rust crate has no public way to turn its type checks off
(`src/purl.rs:83-262` of version 0.7.0). Results also move with the installed version: the crate's 0.7.1,
which the manifest's `"0.7"` already admits, changes `&` in a qualifier value.

### What breaks

These shapes, `ok` in the implementations named as published in 0.8.0 (specification 1.7.0), become
`malformed`. The parse and `describe()` answers of the four were compared with that release: `describe()`
goes from facts to null on these shapes alone.
The changeset lists them.

| Shape | Example | Breaks |
|---|---|---|
| repeated qualifier key | `npm/x@1?a=1&a=2` | all four |
| a raw control, invisible or text-reordering character, anywhere in the locator | U+202E in a name | all four |
| of which, in ordinary file names: U+200D joins a composed emoji and U+200C or U+200D is part of Persian and Hindi spelling. In the subpath such a file has no spelling left | `npm/x@1/👨‍👩‍👧.png`, `npm/x@1/می‌خواهم.txt` | all four |
| a second raw `@` in the version, or a raw `@` in the qualifiers of an unversioned package | `npm/x@1@2`, `npm/x?a=b@c` | all four |
| `.` or `..` as a namespace segment or name | `npm/a/%2E%2E/x@1` | all four |
| `.` or `..` in the subpath | `npm/x@1/../b` | TypeScript, Swift, Python |
| empty version | `npm/x@` | TypeScript, Rust, Python |
| undecodable escape | `npm/a@1%zz` | Rust, Swift, Python |
| truncated UTF-8 | `npm/a@1%C3` | Swift, Python |
| a lone surrogate before the subpath | name `a\ud800` | TypeScript |
| `%2F` in a namespace segment | `generic/a%2Fb/c@1` | TypeScript, Swift, Python |
| `+` in the type | `n+m/x@1` | TypeScript, Rust, Swift |
| whitespace before the type | ` npm/x@1` | TypeScript, Python |
| `_` in the type; a name ending in `/` | `n_m/x@1`, `npm/x/` | Python |
| name opening on a raw `@` | `npm/@x@1.0.0`, `npm/acme/@1`, `npm/@ac` | TypeScript and Rust; TypeScript and Python; TypeScript |
| qualifier without `=` | `npm/x@1?a` | TypeScript, Rust |
| malformed qualifier key | `npm/x@1?1a=x`, `npm/x@1?a%62=x` | Swift; TypeScript and Swift |

### What else follows the rule

- **`version.mints`** and the matching line of `AGENTS.md` say that normalisation or percent-encoding
  mints a major, without saying of what. Both are reworded to name the identifier, never the `canonical`
  field; otherwise a minor contradicts the written rule.
- **The embedded file.** Parsing reads the specification a package ships, in every release, so a newer file
  never reaches an older reader.
- **The delegation rule.** `pkg` is the only type whose validator is delegated, so after answer 1
  nothing is delegated for a locator. ADR-0007 replaces the rule instead of adding a second exception to ADR-0002.

- **`name()` and `build()`.** `name()` must never return parts `build()` refuses. Its field patterns are
  checked against the new rule, with vectors for each class that tightens.
- **`ParseResult.canonical`** has no definition in the specification today; it gets one. The text saying
  the validator receives the locator "verbatim" (`dispatch.pkg` and `encoding.locator`) is corrected,
  because every implementation cuts the subpath first.
- **Vectors declare both `status` and `canonical`.** The runners check only the fields a vector
  declares, and only seven `parse` vectors declare `canonical` today, which is how the divergence stayed
  hidden.
- **The exemptions.** The `parse` exemption in `scripts/differential.mjs:135-137` never takes effect:
  the run passes `--canonical`, so a verdict split also differs in `canonical` and counts as a failure.
  It leaves together with the `describe` and `name` exemptions and those in
  `.agents/skills/verify-hostile-input/scripts/compare.mjs:65-84`.

## Tracks

- [x] **Track 1 — The specification.** The `packageUrl` key, the definition of `canonical`, the vectors
  (every point listed in the rule, every shape under *What breaks*, which
  includes `x?a=b@c`, `x@1@2` and a refused subpath, held only by the differential until then, both removed `describe` vectors, `name`
  vectors), the `version.mints` wording, the version bump, the reseal, the embedded copies and ADR-0007 as answer 1 requires. Main loop. Acceptance: `spec-sealed`,
  `openrpc-valid` and `surface-generated` pass. Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 2 — TypeScript.** Both builds. `ref-id-port-implementer`. Acceptance: `npm test`,
  `npm run build` and `npm run test:surface` green. Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 3 — Rust.** `ref-id-port-implementer`. Acceptance: `cargo test --workspace` green.
  Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 4 — Python.** `ref-id-port-implementer`. Acceptance: `uv run pytest`, `mypy --strict` and
  `ruff` green. Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 5 — Swift.** `ref-id-port-implementer`. Acceptance: `swift run ref-id-conformance` green.
  Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 6 — Agreement.** Commit the measured inputs as a corpus the differential reads beside the
  vectors, and extend it with generated locators. Commit the purl-spec suite, pinned and with its MIT
  licence, as a check whose expected deviations are listed one by one; it replaces what the libraries
  tracked upstream. Remove the exemptions, delete the fixed list of edges that
  Plan-009's closing work adds in `scripts/differential-edges.json`, and run the `verify-hostile-input` skill. Main loop. Acceptance: zero
  disagreements with no Package URL exemption left. Dossier: 007 (closed dossier — `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`).
- [x] **Track 7 — Docs and release.** `docs/reference/implementation-differences.md`,
  `docs/reference/the-ref-scheme.md`, the package READMEs, `AGENTS.md`,
  `.agents/rules/repo-guardrails.md`, and one changeset naming every identifier shape that becomes
  `malformed`. Main loop.
- [ ] Run `/vibe-ops:close-plan` — retrospective against the goals, the demotion check, the tracking
      issues closed. The plan file itself is kept.

Tracks 2–5 depend on Track 1 and run in parallel on disjoint files. The `python-conformance` gate runs at
every commit, so the specification stays uncommitted in the shared worktree until Track 4 is green, and
Tracks 1 and 4 land in one commit; no commit skips the hook. The other ports follow, one commit each, and
the branch merges only with all four green. Track 6 depends on 2–5, and Track 7 on 6.

## Success criteria

- `vibe-ops check` passes, and `npm test`, `cargo test --workspace`, `uv run pytest` and
  `swift run ref-id-conformance` report zero failures with the new vectors executed.
- `npm run test:differential` reports zero disagreements, and neither `scripts/differential.mjs` nor
  `compare.mjs` contains a condition on `pkg` locators.
- The differential runs the committed corpus and the generated locators. It has no count of known edges: any
  Package URL disagreement fails it. Two decoys prove it: one implementation that changes one rule, and one
  that refuses every `pypi` locator, which today only raises the count from 32 to 41 and stays green.
- Every deviation from the purl-spec suite is listed, and an unlisted one fails the check.
- Every identifier in the *Validity* and *The canonical form* tables of
  `docs/reference/implementation-differences.md`, as they stood on 2026-12-22, is a vector.
- Every `pkg` vector present before this plan keeps its expected value.

---

## Decision Log

- Decision: The Package URL canonical spelling is declared by the specification, per type, and bound by
  vectors.
  Rationale: four libraries give up to four spellings of one locator.
  Date / Author: 2026-09-28 / Danilo Borges (Plan-008), carried here

- Decision: Validity and canonical form are resolved together, in this plan, with nothing left pending.
  Rationale: both answers come from the same layer.
  Date / Author: 2026-12-22 / Danilo Borges

- Decision: Tracks 2–5 go to `ref-id-port-implementer`, one language per run, and review goes to
  `ref-id-reviewer`. The specification, the agreement track, the docs and the triage of findings stay in
  the main loop.
  Rationale: a port under a closed specification is cheap to delegate; a judgement about the
  specification must agree with this plan.
  Date / Author: 2026-12-22 / Danilo Borges

- Decision: `version.mints` and `AGENTS.md` say that the clause speaks of the
  identifier, not of `canonical`.
  Rationale: without it the minor contradicts the written rule.
  Date / Author: 2026-12-22 / the coordinating session, reversible by Danilo Borges

- Decision: The draft was revised after an adversarial review of commit `bd59762`: the order of the cuts,
  regex-free operations, dot segments, the list of breakages and the committed corpus come from it.
  Rationale: the first rule let four implementers diverge on inputs no vector named.
  Date / Author: 2026-12-22 / review requested by Danilo Borges

- Decision: All twelve questions raised by this plan are answered A, the recommendation. Answers 1, 2 and 4
  replace what was decided on 2026-09-28 about them ("after its library", "npm lowercases namespace and
  name", undecodable escapes as "known edges rather than specification rules"). The questions as asked, with
  the option refused:

  1. **Who reads the Package URL.** *Reopens "after its library" (2026-09-28) and the delegation rule.*
     A: each implementation reads it in-house under the specification's rule, as Swift already does, and the
     three libraries leave the runtime dependencies; a new ADR records the exception. B: keep the
     libraries, applying the rule around them; Rust and TypeScript keep refusing what their libraries refuse,
     so the *Validity* table cannot be emptied.
  2. **Case of `npm` names.** *Reopens "npm lowercases namespace and name" (2026-09-28).*
     `types/npm-definition.json` declares both `case_sensitive: true`, since old packages keep mixed case.
     A: as written, `pkg:npm/%40AcMe/X@2.0.0` (today's Swift answer). B: `pkg:npm/%40acme/x@2.0.0` (today's
     TypeScript answer).
  3. **Rules of one package type** — a namespace required or prohibited, julia's `uuid`, conan's `channel`.
     Clause 5.7 calls a violation invalid. A: accept; nothing stored breaks. B: refuse; `github/x@1`,
     `golang/x@1` and `deb/x@1` are `ok` in all four today and become `malformed`, and a later registry
     edit could turn more stored identifiers `malformed`.
  4. **An escape that does not decode** (`a@1%zz`, `a@1%C3`). *Reopens "known edges rather than
     specification rules" (2026-09-28).* A: `malformed`; breaks Rust, Swift and Python for `%zz`, and Swift
     and Python for `%C3`. B: read it as literal text (`%25zz`); two different locators then share one
     canonical form. Under either answer a lone surrogate is `malformed`, as in Python: only TypeScript accepts
     it, and distinct surrogates share the canonical `%EF%BF%BD`. Rust and Swift strings cannot hold one.
  5. **A name that is missing or opens on a raw `@`, a namespace segment holding `%2F`, and a malformed
     type** (`npm/acme/@1`, `npm/@x@1.0.0`, `npm/@ac`, `npm/x/`, `generic/a%2Fb/c@1`, ` npm/x@1`,
     `n+m/x@1`, `n_m/x@1`), **or a `.` or `..` segment before the version** (`npm/a/%2E%2E/x@1`, whose
     canonical form today is `pkg:npm/a/../x@1` in all four, a path that climbs a directory). A: `malformed`,
     and write `%40x` for a name that starts with `@`. This also settles the nested
     `by=ref:pkg:npm/@ac%23me/profiles@0.1.0`, whose decoded locator is `npm/@ac`. B: accept each with one
     declared reading. Under both, a raw `@` opening a **namespace** segment stays `ok` for every type
     (`github/@a/x`, `github/b/@a/x`): the scheme's cut already gives that `@` to the namespace. Only Python
     changes; today it refuses the first and reads the second as version `a/x`.
  6. **Empty pieces.** A: refuse only the empty version (`x@`), and drop the others (`x@1/`, `x@1/a//b`,
     `x@1?`), which breaks nothing. Today `x@` has three readings: `describe()` gives null, `relate` calls its
     version different from that of `x`, and `canonical` is `pkg:npm/x`. B: accept and drop every one,
     `x@` included. Under both, `describe()` returns null for `ref:pkg:npm/x@`.
  7. **A `.` or `..` segment in the subpath** (`x@1/../b`). A: `malformed`, as `folder` and `name()` already
     do; breaks TypeScript, Swift and Python. B: drop it, so `a/../b` canonicalises to `a/b`, a different
     file.
  8. **Qualifiers: a repeated key, a key without `=`, a malformed key** (`?a=1&a=2`, `?a`, `?1a=x`).
     A: `malformed`, as the scheme's own state keys are; a repeated key breaks all four, `?a` breaks
     TypeScript and Rust, `?1a=x` breaks Swift. B: the last value wins and a key without `=` is dropped.
  9. **Which types normalise.** A: the seven rows on which TypeScript, Rust and Python already agree:
     lowercase namespace and name for `github`, `bitbucket`, `composer` and `hex`, namespace for `qpkg`, version
     for `huggingface`; and for the `pypi` name, `lowercase` then a collapse of `-`, `_` and `.` into `-`, as its
     definition says. B: every type purl-spec marks `case_sensitive: false`, about 20 rows of a registry
     edited upstream. C: no rows. A row added later is a minor, because `canonical` is not to be stored.
  10. **Version number.** A: `specVersion` 1.8.0, a minor. The `version.mints` clause on "normalisation or
      percent-encoding" protects identity, and `canonical` is outside identity; Plan-008 tightened validity
      inside a minor too. B: a new major, `ref:2:`, which every existing reader reports as `unsupported`.
  11. **A raw `@` that two readings place differently** (`x@1@2`, `x?a=b@c`). The scheme's identity reads the
      first `@` inside a segment; the libraries read `x@1@2` as name `x@1`, version `2`, and the `@` of
      `x?a=b@c` as part of the qualifier. A: `malformed`, and the writer encodes it as `%40`, which the Package
      URL standard already requires; breaks all four. B: keep the identity reading, so `x@1@2` is version
      `1@2` and `x?a=b@c/d` has a subpath and no version.
  12. **`describe()` on a locator with qualifiers.** For `ref:pkg:npm/x@1?a=b` it returns version `1?a=b`, which
      `name()` refuses as `out-of-format`, so the round trip Plan-009 promises fails. No vector covers it.
      A: `describe()` returns null whenever `name()` would refuse a piece, as it already does for an empty
      piece. B: keep it and document it. Both are cheap only while 1.7.0 is unreleased.

  Rationale: one rule read the same way in four languages, at the cost of the shapes under *What breaks*.
  A fork of the three libraries was considered and rejected: the parts to change are the ones a fork would
  keep, Swift has no library to fork, and three more packages would need publishing.
  Date / Author: 2026-12-22 / Danilo Borges

- Decision: Answer 12 (`describe()` returns null when `name()` would refuse a piece) is carried out by the
  session closing Plan-009, not by a track here, and ships in the release before this plan's.
  Rationale: the maintainer decided that Plan-009 publishes before Plan-010, so the correction has to be in
  that release. Track 1 waits for it, since it edits `spec/ref-id.json` and its copies.
  Date / Author: 2026-12-22 / Danilo Borges, relayed by the coordinating session

- Decision: Question 13. A raw control, invisible or text-reordering character in a `pkg` locator is
  malformed, the subpath included; percent-encoded it is read. A: keep accepting it raw, encoded in
  `canonical`. B: refuse it.
  Rationale: B, "refuse it when it comes raw, let us move closer to purl". The standard admits such a
  character only encoded, and raw it can disguise a name.
  Date / Author: 2026-12-22 / Danilo Borges

- Decision: The characters of question 13 are listed in `packageUrl.neverRaw` as code point ranges: the
  control characters, the line and paragraph separators, and every character Unicode marks as ignorable
  when displayed except the variation selectors. A space, a letter outside ASCII, a combining mark and a variation selector
  stay accepted raw.
  Rationale: a Unicode category would give a different answer per runtime; the ones left out take up space or
  are part of ordinary spelling.
  Date / Author: 2026-12-22 / the plan's session, reversible by Danilo Borges

- Decision: U+200C and U+200D stay in `packageUrl.neverRaw` for the whole locator, the subpath included.
  Rationale: the standard has every subpath segment percent-encoded, so it never admits them raw either
  (Clause 5, subpath); the direction is the one of question 13. What the standard has and this scheme does
  not is the encoded spelling: a subpath here is raw text, so a file whose name holds one of them cannot be
  named. Decoding a subpath would be a separate decision, because `%` in one is a plain character today.
  Date / Author: 2026-12-22 / Danilo Borges

---

## Outcomes & Retrospective

Closed on 2026-12-22, implemented on the plan's branch and not yet merged. Specification 1.8.0 ships in the
minor after 0.8.0.

**Goals**

- *The specification states validity and the canonical form.* Met: `packageUrl` holds the steps, the
  tables, the refused characters and the points where it departs from the standard, and every class
  measured has a vector.
- *The four implementations agree, and the resolved rows leave the differences page.* Met. All four stopped
  using a Package URL library and read the locator themselves.
- *The two removed `describe` vectors are back.* Met; the one with an empty version now expects null.
- *The exemptions leave the differential and the hostile-input skill.* Met, together with the fixed list of
  edges.
- *No comparison changes between two identifiers that stay valid.* Met on 645 identifiers, every ordered
  pair, before and after, in the four ports. The shapes that stopped being valid are under *What breaks*.

**Success criteria**

- The suites report zero failures: TypeScript 712, Python 1155, Swift 2278, Rust, and the grammar 366/366.
  Two timing tests, one in Python and one in Rust, failed once under heavy machine load and passed alone.
- The differential reports zero disagreements over 514 inputs, 264196 pairs and 8901 further inputs. The
  decoys were caught: an implementation that accepts an empty version, and one that refuses every `pypi`.
- 89 of the 596 purl-spec cases deviate, each listed with its reason; an unlisted one fails.
- Every identifier of the two former tables is a vector, and the 134 `pkg` vectors present in 0.8.0 keep
  their expected value.

**What changed on the way**

- Question 13 was opened during implementation and answered after it: a raw control or invisible character
  is refused, which the first version of the rule accepted.
- The review found a gap the plan did not foresee: nothing held an encoded `&` in a qualifier value, so a
  port that split after decoding passed every gate. Vectors and generated locators hold it now.
- One dossier served Tracks 1 to 5 instead of one per track.
- The hostile-input comparison answered *agree* for an empty corpus. It now refuses one.

**Open**

- A subpath is raw text, so a file whose name holds a zero-width joiner cannot be named in a `pkg` locator.
  Decoding a subpath would lift that and needs its own decision.
- The corrections made after the review passed the gates and had no second review.

---

## Related

- [purl-spec](https://github.com/package-url/purl-spec), MIT, read at commit `70765e8`; ECMA-427.
- `docs/reference/implementation-differences.md`
- Plan-009 (`name()` and `describe()`), first open question
- `project/adr/0002-the-swhid-core-form-is-validated-in-house.md`

- Task dossiers closed and removed per the task lifecycle (`Planned → In Progress → Done → file removed, git history is the archive`):
  - `git show c38750991e7e6b404d20a35fc8ae0c5b04d7e2c2:project/tasks/007-the-package-url-read-by-the-specification.md`
