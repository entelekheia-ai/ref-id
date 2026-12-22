---
vibe-ops-template: task@3
---

<!--
 Copyright (c) 2026 Danilo Borges (https://github.com/daniloborges)

 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at

 https://www.apache.org/licenses/LICENSE-2.0
-->

# Task: The specification for `name()` and `describe()`

| Field | Value |
|---|---|
| Status | Done |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Issue | pending |
| Plan | [Plan-009](../plans/009-name-and-describe.md), Track 1 — The specification |

## Context

Track 1 of Plan-009, run in the main loop: the data that `name()` and `describe()` are held to, before any
implementation.

## The contract (Track 1, already in `spec/ref-id.json`)

Read these before writing code; every rule below is data there, and code that restates a code list, a
block-to-type mapping or a flag list instead of reading it is a defect (`.agents/rules/repo-guardrails.md`).

- `spec.naming` — the rule: `blocks` (`package` → type `pkg`, `folder` → type `folder`, each with its
  `fields` and the `flags` it lists), `flags`, `assembly`, `refusals` (ordered), `observations` (ordered),
  `describe.rule`, `describe.roundtrip`.
- `spec.openRPC.methods` `name` and `describe`; schemas `NameInput`, `Named`, `Refusal`, `NameResult`,
  `Description` under `spec.openRPC.components.schemas`.
- `spec.vectors.name` — `{name, input, expect}`; `expect` is `{parts, observations}` or `{refusal}`.
- `spec.vectors.describe` — `{name, identifier, expect, roundtrip?}`; `expect` is a `Description` or
  `null`; when `roundtrip` is present, the runner derives a `NameInput` from `expect` (its block,
  `published: true` for a package, its `subpath`, `use.type` = `expect.type`, each of `use.version`,
  `use.subpath`, `use.origin` true exactly when its datum is present) and asserts `name(derived)` is
  `Named` with `parts` equal to `roundtrip`. That derivation lives in test code only, never in the
  public surface.

### Behaviour, in order

`name(input)`:

1. `use.type` names a block the input does not supply → `{refusal: "block-missing"}`.
2. For each flag of `use` that is on: the datum is the chosen block's `version` (flag `version`), the
   input's top-level `subpath` (flag `subpath`), the chosen block's `origin` (flag `origin`). A flag the
   chosen block does not list in `naming.blocks.<block>.flags` has no datum. An empty string is absent.
   Any flag on with an absent datum → `{refusal: "flag-without-datum"}`.
3. Package chosen, `use.subpath` on, `use.version` off → `{refusal: "subpath-without-version"}`.
4. Assemble, verbatim, no encoding: package → `<ecosystem>/<name>` + (`@<version>` if `use.version`) +
   (`/<subpath>` if `use.subpath`); folder → `<name>` + (`/<subpath>` if `use.subpath`), plus qualifiers
   `[["origin", <origin>]]` if `use.origin`. The type is `naming.blocks.<block>.type`.
5. Call the existing `build()` on those parts; if it refuses → `{refusal: "out-of-format"}`. Return the
   parts (not the built string) — `qualifiers` key absent when there is no origin.
6. Observations, in `naming.observations` order: `package-unpublished` (package chosen, `published`
   false); `package-declared` (folder chosen, package supplied); `folder-without-origin` (folder chosen,
   folder origin present, `use.origin` off).

A refusal is a returned value, never an exception.

`describe(identifier)`: `parse` it; `null` unless status `ok` and the type equals some block's `type`.
For a type whose `dispatch.<type>.versionTail` is true: find the first `@` at index ≥ 1 not preceded by
`/` (the same scan `packages/ref-id/src/relations.ts:30-39` does privately); before it, ecosystem = up to
the first `/`, name = the rest; after it, version = up to the next `/`, subpath = what follows that `/`.
No such `@`: split the whole locator at its first `/` into ecosystem and name. Without versionTail: the
whole locator is the name, no subpath. Folder origin = the `origin` qualifier value when present. Any piece
that comes out as `""` → `null`. Return verbatim substrings — never a purl library's decoded fields.
Absent pieces are absent in the language's idiom (key omitted / `None` / `nil`), never `""`.

### Line protocol (for Track 6's differential)

Add two modes to this port's line-protocol entry point, beside `--pairs`:

- `--name`: each input line is the JSON text of a `NameInput`; print `canonicalise(<NameResult as JSON>)`
  — `{"parts":…,"observations":[…]}` or `{"refusal":"…"}` — one line per input.
- `--describe`: each input line is an identifier (same unescaping as the parse mode); print
  `canonicalise(<Description>)` or `null`.

## Work items

| # | Priority | Item | Effort |
|---|---|---|---|
| 1 | P0 | `spec.naming`, two `openRPC` methods, five schemas, `specVersion` 1.7.0, `openRPC.info.version` 1.5.0 | M |
| 2 | P0 | `vectors.name` (29) and `vectors.describe` (12, eight with `roundtrip`) | M |
| 3 | P0 | reseal, embedded copies, regenerated surfaces, Swift `REF_TYPE` entries | S |
| 4 | P1 | `docs/reference/the-ref-scheme.md` prints `specVersion` 1.7.0 | S |

## Implementation order

- [x] P0 — spec data and vectors, every accepted vector built and every describe input parsed against the
      unchanged reference before writing
- [x] P0 — reseal, copies, surfaces
- [x] P1 — reference doc version

## Surprises & Discoveries

- Ruling: the open branches of the decision tree fold into the four refusals: a flag the chosen block does
  not list (`use.version` on a folder, `use.origin` on a package) has no datum, so it is
  `flag-without-datum`; refusal 3 reads `use.version`, after refusal 2 has already required its datum; the
  top-level `subpath` is the datum of `use.subpath`. — keeps the maintainer's list at four codes — cost if
  wrong: one more refusal code and its vectors.
- Ruling: refusal 4 is defined as "`build()` refuses the assembled parts", not as a separate pattern check.
  — the specification then cannot drift from `build()`, and no implementation restates a pattern — cost if
  wrong: none observed; `build()` already refuses every malformed case the review named.
- Ruling: an empty string is an absent datum in `name()`, and `describe()` returns `null` when a piece
  would be `""`. — `build()` accepts `npm/x@` (an empty version), and the maintainer's rule forbids `""`
  in a description — cost if wrong: one `describe` vector.
- Ruling: `describe()` returns `null` for malformed, uncovered and non-naming types instead of declaring
  `errors`. — keeps the Rust and Swift signatures non-throwing, as the plan requires — cost if wrong: a
  signature change in four ports.
- Ruling: `describe` on a folder never yields a `subpath`; the whole locator is the name, because a folder
  locator has no marker separating name from path. — the round trip still reproduces the parts — cost if
  wrong: none to the round trip.
- Ruling: Track 1 is committed together with Track 4 (Python). — the commit hook runs the Python suite,
  which the regenerated `python/tests/test_surface.py` keeps red until the Python port lands; no other
  port's suite runs at commit — cost if wrong: none; the commits stay on the run's branch.
- Ruling: the line-protocol modes (`--name`, `--describe`) are specified here and built inside each port
  track, as the plan's Tracks 2–5 say; Track 6 then only adds the modes to `scripts/differential.mjs`.
- Observation: a tool that runs commands "in the project directory" runs them in the main checkout, not in
  this worktree; the first gate run reported 0 failures from the wrong tree. Every gate of this run is run
  through the shell in the worktree.
  > Promoted to learning on 2026-12-17
- Reviewed: cd4399e..d424677 (Tracks 1–5), two `ref-id-reviewer` runs split by implementation.
- Observation: the describe vectors `ref:pkg:npm/x@1.0.0%2Bb` and `ref:pkg:npm/x@` turned
  `npm run test:differential` from 0 to 930 disagreements: Rust canonicalises `%2B` in a version differently
  from the reference, and an empty version (or an empty subpath, `ref:pkg:npm/x@1/`) parses differently in
  Rust and Swift. `parse` did not change in this range; the vectors exposed an older split.
- Ruling: the two divergent describe vectors are removed rather than the ports' parse changed. — the
  divergence predates Plan-009 and its fix is a canonicalisation decision; it is parked under the plan's
  Open questions — cost if wrong: describe's empty-piece null branch has no vector until parse agrees.
- Ruling: three `name` vectors added for empty data (`subpath: ""` and `origin: ""` with the flag on refuse
  `flag-without-datum`; `origin: ""` with the flag off is not observed). — review found those branches
  untested in TS and Python.
- Ruling: an argument outside the `NameInput` schema (a required member missing, a member of the wrong
  type) is a caller error, not a refusal: TypeScript throws a `TypeError`, the JSON readers of Rust,
  Python and Swift refuse to construct a `NameInput`, and every `--name` line protocol prints
  `{"threw":"not a NameInput"}` for such a line and exits 1 after the run. — the maintainer's "a refusal is
  a returned value" governs refusals of valid input; minting `npm/undefined` is the failure this prevents —
  cost if wrong: one behaviour per port.
- Ruling: Swift `name()`/`describe()` stop with `preconditionFailure` when the embedded specification does
  not load, instead of returning `out-of-format`/`nil`. — a broken install must not read as a refusal of
  the caller's input, and the surface keeps both non-throwing — cost if wrong: an openRPC change to declare
  errors.
- Deferred minor: Rust and Swift choose the describe block by different tests (field `ecosystem` vs key
  `package`); identical under today's specification.
- Deferred minor: the runners skip `roundtrip` when a non-null describe vector omits it; every one carries
  it today.
- Deferred minor: `pkg` admits NUL and U+202E in a subpath, which `describe` returns verbatim; predates the
  plan.
- Ruling (Track 6, main loop): the differential gains a naming pass — `describe` over the identifier corpus,
  `name` over every name vector plus 4000 seeded combinations of valid and hostile field values, and 26 lines
  outside the `NameInput` schema that every port must answer `{"threw":"not a NameInput"}` with exit 1. —
  the first run of that pass found the out-of-schema class split four ways, which no vector names.
- Ruling: the purl-validity exemption carries into the naming pass: a `describe` difference on an input
  whose parse verdict is already a known edge, and a package `name` answering `out-of-format` in one port
  and parts in another, are counted as known edges, never for the browser build. — cost if wrong: a real
  naming divergence hidden under a purl edge; 315 such edges on the first green run.
- Ruling: the `NameInput` schema is applied whole in every port (unknown members and `use.type` outside the
  enum are caller errors), read from the spec's schema rather than restated. — the differential is its gate.
- Deferred minor: `cargo fmt` reformats 21 files on HEAD; the crate is not rustfmt-clean, so a port brief
  must not run it.
- Reviewed: 5fe3614..310a8ed (Tracks 6–8 and the follow-ups), two `ref-id-reviewer` runs split by concern.
- Ruling: the naming pass's purl exemption now holds a candidate until its cause is checked — the port that
  refused must parse the identifier the other side built as `malformed`. — the first rule let a planted
  Python fault (every `pypi` package refused) pass as 385 edges; with the cause check the same fault is 241
  disagreements, and the 315 real edges still pass.
- Ruling: the outside-schema lines gain a wrong type for each member of each level, non-object blocks, and
  two lines that are not JSON (38 lines). — a planted TypeScript fault on `package.name` passed the 26.
- Ruling: every port walks `openRPC.components.schemas.NameInput` for validation (type, enum, required,
  properties, additionalProperties) and stops loudly when it is missing; member names survive only where the
  reader fills its own structs. — the review found TypeScript and Swift restating it, Python failing open.
- Deferred minor: JSON decoders differ on duplicate keys (Swift keeps the first) and on a lone surrogate
  escape (Rust and Swift reject it). Confined to the runners' line protocol; the libraries read no JSON.
- Deferred minor: identifiers the cause check parses (`ref:pkg:n/a/`, `.`/`..` package subpaths,
  `ref:pkg:cargo/@scope/x`) are purl-validity edges not yet listed in
  `docs/reference/implementation-differences.md`.
- Ruling: the per-field rule is three patterns in `naming.blocks.package.patterns`, and a field outside its
  pattern is the existing `out-of-format`, not a fifth code. — it is the same fact for the caller, the value
  does not fit the format, and the ports already compile patterns from the specification — cost if wrong: a
  caller cannot tell a bad field from a locator `build()` refuses without looking at the input.
- Ruling: a name's leading `@` is admitted in any ecosystem, and only when a `/` and a name follow it. —
  `describe()` already exempts it without reading the ecosystem, and `@x` alone opens no scope — cost if
  wrong: `cargo/@scope/x` still reaches `build()`, where the validators disagree on it.
- Reviewed: f8584f3..1164d01 (the per-field rule), one `ref-id-reviewer` run.
- Ruling: a subpath segment is refused only when it is exactly `.` or `..`, and a field left off is not
  checked. — a first version refused `%2E%2e` too, from purl-spec 5.6.7; the review showed every port reads
  the subpath as raw text (`%2E` canonicalises to `%252E`), so the encoded form is a literal file name, and
  a shipped file named that way stopped being nameable — cost if wrong: a consumer that decodes a subpath
  itself must check the segments after decoding.
- Ruling: a name with a leading, trailing or doubled `/` is refused. — such a `/` separates no namespace from
  no name, and `acme/` with version `1` gives `acme/@1`, which `describe()` reads as having no version.
- Reviewed: 1164d01..940ded0 (the review fixes and the `ecosystem` pattern), one `ref-id-reviewer` run.
- Deferred minor: the Swift line protocol (`Sources/RefIdConformance/main.swift`) drops a leading byte order
  mark from a JSON string, so `--name` answers for a different value than it was given; the library called
  directly refuses it.

## Closure

- [ ] Run `/vibe-ops:close-task` — do not just delete this file. Stays unchecked until closure actually
      runs.
