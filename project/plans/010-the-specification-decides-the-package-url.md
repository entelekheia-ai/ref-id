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
| Status | Backlog |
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
- No comparison changes its answer between two identifiers that stay valid.

## Scope

### In scope

- The validity rule, the canonical form and the per-type normalisation table in `spec/ref-id.json`.
- The Package URL reader in `packages/ref-id/`, `crates/ref-id/`, `python/` and `Sources/RefId/`.
- The differential, the hostile-input skill, the affected docs and a changeset.

### Out of scope

- **Identity.** The identifier as written stays the identity, and `canonical` stays informational.
  `canonicalIdentifier`, `sameIdentifier`, `samePackage`, `covers`, `relate` and `verdict` never read
  the Package URL canonical form. Changing that needs a new major version of the scheme.
- **Where the inline subpath is cut.** The version runs from the first `@` inside a segment to the next
  `/`, so a raw `/` in a qualifier value after a version starts the subpath:
  `ref:pkg:npm/x@1?a=1/2` is `pkg:npm/x@1?a=1#2` in all four today. `samePackage` and `describe()` use
  the same cut, so moving it would change identity. The rule is documented: write that `/` as `%2F`.
- **Percent-escapes in a subpath.** A subpath is raw text, never decoded, and the four agree on it. The
  `name` vectors already accept `a%` and `a/%2`.
- **Asking a registry anything.** Whether a package exists stays unverified.

## Design

### What was measured

On 2026-12-22, 164 identifiers went through the line protocol of the four implementations with
`--canonical`; 105 of them got more than one answer. The published table lists 16 validity rows and 10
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
validate cases without a `#`). It agrees on 339. Of the 44 others, 26 carry a raw `/` in a qualifier
value, which the inline subpath cut above explains. The rest are per-type rules, uppercase qualifier
keys, one self-contradictory `git` case, and `brew/node@20@20.10.0`, where the scheme reads the first `@`.

### The rule, as recommended

The source is ECMA-427, Clause 5 and Annex C, read in the purl-spec repository. Every choice marked with
a question number is open and is settled by the answers to *Open questions*.

```mermaid
flowchart TD
  L[pkg locator] --> C[cut the subpath: first @ inside a segment, then the next /]
  C --> Q[cut qualifiers at the first ?]
  Q --> T{type matches the type pattern?}
  T -- no --> M[malformed at locator]
  T -- yes --> N{last segment non-empty and not opening on a raw @?}
  N -- no --> M
  N -- yes --> E{every escape decodes to UTF-8, no / inside a namespace segment?}
  E -- no --> M
  E -- yes --> K{qualifier keys well formed and unique?}
  K -- no --> M
  K -- yes --> S{subpath free of . and .. segments?}
  S -- no --> M
  S -- yes --> D[drop empty pieces, apply the type's normalisation, encode]
  D --> OK[ok + canonical]
```

Encoding uses one set for every component, from Clause 5.4: ASCII letters, digits, `.`, `-`, `_`, `~`
and `:` stay literal, and every other octet becomes an uppercase `%XX`. So `+` is `%2B`, `&` is `%26` and
`/` inside a version is `%2F`. Qualifiers are sorted by key, and a qualifier with an empty value is left
out. A subpath is encoded from its raw text.

The specification gains a `packageUrl` key holding the type pattern, the qualifier key pattern, the
literal character set and a `types` table. Each row of that table lists operations per component from a
closed set of two: `lowercase`, and `replace` with a pattern and its substitute. A type without a row is
spelled as written. An operation name an implementation does not know is a version mismatch, refused
loudly, as an unknown refinement range is today.

`lowercase` folds ASCII letters only. Clause 5.5 asks for the full Unicode mapping, but the four
runtimes ship different Unicode tables, which would bring the disagreement back. The deviation is
stated in the specification.

### Why a step after the library is insufficient

The decision of 2026-09-28 had each implementation normalise after its library. That repairs spelling
only. A library that refused `ref:pkg:cargo/a/x@1.0.0` (Rust) or `ref:pkg:maven/x@1.0.0` (TypeScript)
returns nothing to repair, and the Rust crate has no public way to turn its type checks off
(`src/purl.rs:83-262` of version 0.7.0). Results also move with the installed version: the crate's 0.7.1,
which the manifest's `"0.7"` already admits, changes `&` in a qualifier value.

### What else follows the rule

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

- [ ] **Track 1 — The specification.** The `packageUrl` key, the definition of `canonical`, the vectors
  (every measured class, both removed `describe` vectors, `name` vectors), the version bump, the reseal,
  the embedded copies and the ADR if question 1 calls for one. Main loop. Acceptance: `spec-sealed`,
  `openrpc-valid` and `surface-generated` pass; the port suites are red on the new vectors. Dossier: 007.
- [ ] **Track 2 — TypeScript.** Both builds. `ref-id-port-implementer`. Acceptance: `npm test`,
  `npm run build` and `npm run test:surface` green. Dossier: 008.
- [ ] **Track 3 — Rust.** `ref-id-port-implementer`. Acceptance: `cargo test --workspace` green.
  Dossier: 009.
- [ ] **Track 4 — Python.** `ref-id-port-implementer`. Acceptance: `uv run pytest`, `mypy --strict` and
  `ruff` green. Dossier: 010.
- [ ] **Track 5 — Swift.** `ref-id-port-implementer`. Acceptance: `swift run ref-id-conformance` green.
  Dossier: 011.
- [ ] **Track 6 — Agreement.** Remove the exemptions, run the differential and the
  `verify-hostile-input` skill, and re-measure the 164 inputs. Main loop. Acceptance: zero
  disagreements with no Package URL exemption left. Dossier: 012.
- [ ] **Track 7 — Docs and release.** `docs/reference/implementation-differences.md`,
  `docs/reference/the-ref-scheme.md`, the package READMEs, `AGENTS.md`,
  `.agents/rules/repo-guardrails.md`, and one changeset naming every identifier shape that becomes
  `malformed`. Main loop.
- [ ] Run `/vibe-ops:close-plan` — retrospective against the goals, the demotion check, the tracking
      issues closed. The plan file itself is kept.

Tracks 2–5 depend on Track 1, run in parallel on disjoint files and merge together with it, because the
`python-conformance` gate runs at every commit. Track 6 depends on 2–5, and Track 7 on 6.

## Success criteria

- `vibe-ops check` passes, and `npm test`, `cargo test --workspace`, `uv run pytest` and
  `swift run ref-id-conformance` report zero failures with the new vectors executed.
- `npm run test:differential` reports zero disagreements, and neither `scripts/differential.mjs` nor
  `compare.mjs` contains a condition on `pkg` locators.
- Every identifier in the *Validity* and *The canonical form* tables of
  `docs/reference/implementation-differences.md`, as they stood on 2026-12-22, is a vector.
- Every `pkg` vector present before this plan keeps its expected value.

---

## Decision Log

- Decision: The Package URL canonical spelling is declared by the specification, per type, and bound by
  vectors.
  Rationale: four libraries give up to four spellings, and a consumer may store the field.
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

## Outcomes & Retrospective

*Nothing yet — the plan has not started.*

---

## Open questions

Each question lists what changes for an identifier already stored. The recommendation is option A.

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
   canonical form.
5. **A name that is missing or opens on a raw `@`, a namespace segment holding `%2F`, and a malformed
   type** (`npm/acme/@1`, `npm/@x@1.0.0`, `npm/@ac`, `npm/x/`, `generic/a%2Fb/c@1`, ` npm/x@1`,
   `n+m/x@1`, `n_m/x@1`). A: `malformed`, and write `%40x` for a name that starts with `@`; each shape
   breaks one to three implementations. This also settles the nested
   `by=ref:pkg:npm/@ac%23me/profiles@0.1.0`, whose decoded locator is `npm/@ac`. B: accept each with one
   declared reading.
6. **Empty pieces** (`x@`, `x@1/`, `x@1/a//b`, `x@1?`). A: `ok`, dropped from `canonical`; nothing
   breaks. B: `malformed`, as Annex C reads; breaks the three implementations that accept each one.
   `describe()` returns null for `ref:pkg:npm/x@` under both.
7. **A `.` or `..` segment in the subpath** (`x@1/../b`). A: `malformed`, as `folder` and `name()` already
   do; breaks TypeScript, Swift and Python. B: drop it, so `a/../b` canonicalises to `a/b`, a different
   file.
8. **Qualifiers: a repeated key, a key without `=`, a malformed key** (`?a=1&a=2`, `?a`, `?1a=x`).
   A: `malformed`, as the scheme's own state keys are; a repeated key breaks all four, `?a` breaks
   TypeScript and Rust, `?1a=x` breaks Swift. B: the last value wins and a key without `=` is dropped.
9. **Which types normalise.** A: every type whose purl-spec v1.1.1 definition declares
   `case_sensitive: false`, plus the replacements of `pypi` (`[-_.]+` to `-`) and `pub`
   (`[^a-z0-9_]` to `_`); golang, git, cpan, mlflow, hackage and alpm versions, whose rules are prose or
   contradict themselves, are spelled as written there. B: only `pypi`, `github`, `bitbucket` and `composer`.
10. **Version number.** A: `specVersion` 1.8.0, a minor. The `version.mints` clause on "normalisation or
    percent-encoding" protects identity, and `canonical` is outside identity; Plan-008 tightened validity
    inside a minor too. B: a new major, `ref:2:`, which every existing reader reports as `unsupported`.

## Related

- [purl-spec](https://github.com/package-url/purl-spec), MIT, read at commit `70765e8`; ECMA-427.
- `docs/reference/implementation-differences.md`
- `project/plans/009-name-and-describe.md`, first open question
- `project/adr/0002-the-swhid-core-form-is-validated-in-house.md`
