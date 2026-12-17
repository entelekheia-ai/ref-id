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

# Plan-009: Locate and describe

| Field | Value |
|---|---|
| Status | Backlog |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Related | Plan-006 and ADR-0006 (location is a hint, never identity — a vocabulary neighbour of `locate`), Plan-008 (template for a change carried into every port) |

---

## Summary

The rule that decides how a project is named — a published package, or a declared folder — lives today
only inside the `identify` skill's script, `.agents/skills/identify/scripts/identify.ts`, where it is
interleaved with disk reads, `git` and `npm pack`. A consumer written in another language cannot reuse
it without copying it, and a copied rule drifts. This plan moves the rule into the library as two pure
functions, `locate` and `describe`, declared in `spec/ref-id.json` and implemented in all four
implementations. `locate` takes facts the caller already gathered plus an explicit choice, and returns
the pieces `build()` needs, or a refusal. `describe` reads an identifier back into those same facts. No
function in this plan touches the disk, the network, `git` or a toolchain. The first consumer is a Rust
program that must name the project it executes and waits for the crate release carrying `locate`.

## Goals

- `locate` and `describe` are declared in `spec/ref-id.json`'s `openRPC` document, with their refusal and
  observation codes as data and a vector group each, and the surface generators emit them for every port.
- The TypeScript reference, the Rust crate, the Python package and the Swift package each implement both
  functions and pass every new vector behind their own gate.
- A round-trip vector group proves that `locate` applied to the facts `describe` returns reproduces the
  identifier's pieces, in every implementation.
- The `identify` skill gathers facts and calls `locate`; its own copy of the rule is deleted.
- A changeset ships the new operations in the next release of the npm package, the crate, the Python
  package and the Swift tag.

## Scope

### In scope

- New spec data: two `openRPC` methods, a refusal-code table, an observation-code table, and the vector
  groups that bind them.
- `locate` and `describe` in `packages/ref-id/`, `crates/ref-id/`, `python/src/ref_id/` and
  `Sources/RefId/`, plus the surface files, the conformance runners and the differential line protocol.
- The `identify` skill switched to `locate`, with `npm run test:identify` extended to the branches it
  never exercised (the package branch, `--corpus`).
- Docs: `docs/reference/`, `docs/how-to/mint-an-identifier.md`, `docs/how-to/identify-a-file.md`.

### Out of scope

- **Resolution with IO, or verified fact gathering.** Detecting the package and the folder, asking a
  registry whether a version is published, preferring a package over a folder: none of these enter the
  library. They belong to a separate resolver project, to be explored later.
- **Every part `locate` does not decide.** `origin` on a package (the purl already covers hosted
  sources), `corpus=`, `state=`, `path=`, `fragment`, `by=` and `when=` are passed by the caller straight
  to the existing `build()`.
- **Changes to `build`, `parse` or `serialise`.** Their behaviour and signatures stay as they are.

## Design

### `locate` — facts plus an explicit choice

`locate` has no default and no precedence. The caller states the facts it has and the block it chose:

```text
input = {
  package?: { ecosystem, name, version?, published },   // published is required inside package
  folder?:  { name, origin? },
  subpath?,
  use: { type: "package" | "folder", version?, subpath?, origin? }   // every flag off by default
}
output = { parts, observations } | { refusal }
```

`parts` has the shape of `BuildParts` (`packages/ref-id/src/types.ts:86-94`): `type`, `locator`, and
`qualifiers` holding `origin` only when `use.origin` is on. The caller adds everything else and calls
`build()` itself: `const loc = locate(...)` then `build({ ...loc.parts, qualifiers: [...] })`. Composing
`build(locate(...))` directly is the misuse this split exists to prevent, because it drops the parts
`locate` deliberately leaves to the caller.

A refusal is a returned value, never an exception; in Rust it is a `Result`. The four refusals are:
`use.type` names a block the input did not supply; a `use` flag is on and its datum is missing; a
`subpath` is asked for on a package without a version (the specification routes that case through the
folder); a name outside the format of its locator type. Observations never block. Their stable codes are
`package-unpublished`, `package-declared` (the folder was chosen while a package was supplied) and
`folder-without-origin` (an origin was supplied, the flag is off).

```mermaid
flowchart TD
  I[input] --> U{use.type block supplied?}
  U -- no --> R1[refusal: block missing]
  U -- yes --> F{every flag on has its datum?}
  F -- no --> R2[refusal: flag without datum]
  F -- yes --> T{use.type}
  T -- package --> S{subpath asked and no version?}
  S -- yes --> R3[refusal: subpath needs a version]
  S -- no --> N1{name fits the package format?}
  T -- folder --> N2{name fits declared-corpus-name?}
  N1 -- no --> R4[refusal: name out of format]
  N2 -- no --> R4
  N1 -- yes --> P[parts + observations]
  N2 -- yes --> P
```

The order of the checks in that diagram is part of the contract: one input that breaks two rules returns
the first refusal, and the vectors pin which one.

### `describe` — the pure inverse

`describe(id)` returns data only and takes no flags; the presence of a field is the choice:
`{ type, package?: { ecosystem, name, version? }, folder?: { name, origin? }, subpath? }`. It carries no
`published`, because the string does not hold it. An absent field is absent in each language's idiom
(`undefined` with the key omitted, `None`, `nil`), never an empty string.

`describe` is the first public operation that decomposes a locator. Today no `ParseResult` exposes the
purl ecosystem, name or version, the folder name or the subpath (`packages/ref-id/src/types.ts:17-37`);
the subpath split exists only inside the TypeScript validator (`packages/ref-id/src/validators.ts:52-59`)
and the version split is a private copy in `packages/ref-id/src/relations.ts:30-39`. Each port therefore
needs a seam that returns the delegated purl library's fields: `packageurl-js` and `packageurl-python`
expose them; the Rust `packageurl` 0.7.0 accessors are unverified; Swift has only its private parser
(`Sources/RefId/Validators.swift:159`), whose namespace is `[String]`. A field where the four purl
readers disagree goes to `docs/reference/implementation-differences.md`.

### Where the rule is held

The data comes first, the code follows, as for every change to the scheme. The refusal and observation
codes become tables in `spec/ref-id.json`; today the specification has only `statuses`
(ok, malformed, uncovered, unsupported) and the error table `components.errors` (`spec/ref-id.json:1346`),
neither of which fits a returned refusal. Two `openRPC` methods declare the operations with `x-rule` and
`x-vectors`, following `build` (`spec/ref-id.json:553-589`). Three vector groups bind them: one for
`locate`, one for `describe`, and one round trip. The existing `roundtrip` group belongs to `serialise`,
so the new one takes a distinct name. In the round-trip group, the helper that derives `use` flags from
the presence of `describe`'s fields lives only in the test code of each runner; it is never a public
function.

Every runner hardcodes the groups it executes and refuses any other (Rust `conformance.rs:43-50`, Python
`test_conformance.py:21-38`, Swift `main.swift:152-157`, TypeScript `surface.test.ts:29-44`), so the
spec track breaks every runner until the port tracks land — that is the intended forcing function. Each
surface generator maps schemas through a fixed table and throws on an unknown one
(`scripts/gen-surface-ts.mjs:49-74`, `-rust.mjs:65-87`, `-swift.mjs:62-70`, `-python.mjs:40-61`), so the
new input and result schemas need entries there. A method declared with no `errors` gives a non-throwing
signature in Rust and Swift (`gen-surface-rust.mjs:109`, `gen-surface-swift.mjs:117`), which matches a
refusal returned as a value; the Rust `Result` then comes from the declared result type, and the spec
track settles how the generator spells it. The differential (`npm run test:differential`) gains a
`locate` and a `describe` mode in all five line-protocol entry points.

### The `identify` skill

`mint` (`.agents/skills/identify/scripts/identify.ts:494-710`) keeps its fact gathering — manifest
lookup, `npm pack --dry-run`, `git` remote and visibility — and hands the facts to `locate` instead of
deciding inline. Its refusal codes that concern IO (`no-such-path`, `manifest-not-purl-mappable`,
`no-corpus`) stay in the skill; the ones that concern the rule map onto `locate`'s refusals. The script
imports only Node builtins today, so this track adds the dependency edge on `@entelekheia/ref-id`.

## Tracks

Every port track is carried out by the repository's `ref-id-port-implementer` agent, one language per
run, briefed with the track's task dossier; every track is reviewed by `ref-id-reviewer` before merge.
The caller reruns each gate and compares counts with the report.

- [ ] **Track 1 — The specification.** Add the two `openRPC` methods, the refusal and observation code
  tables, the input and result schemas, and the three vector groups to `spec/ref-id.json`; reseal with
  `node scripts/seal-spec.mjs`; extend the four surface generators' schema tables and regenerate. Main
  loop, because the code names and the check order are judgements this plan owns. Acceptance: the
  `.vibe-ops/` gates (seal, `openrpc-valid`, `surface-generated`) pass, and each port's runner fails by
  naming the new groups it does not run.
- [ ] **Track 2 — TypeScript reference.** `locate` and `describe` in `packages/ref-id/src/`, shared by the
  Node and browser builds, plus the `parse-lines.ts` modes. `ref-id-port-implementer`. Acceptance:
  `npm test`, `npm run test:surface`, `npm run build` (browser graph walk) green.
- [ ] **Track 3 — Rust port.** `crates/ref-id/`, `Result` for the refusal, typed bindings in
  `crates/ref-id/tests/surface.rs`, `examples/parse_lines.rs` modes. `ref-id-port-implementer`.
  Acceptance: `cargo test --workspace` green.
- [ ] **Track 4 — Python port.** `python/src/ref_id/`, `tools/parse_lines.py` modes.
  `ref-id-port-implementer`. Acceptance: `uv run pytest`, `mypy --strict`, `ruff` green.
- [ ] **Track 5 — Swift port.** `Sources/RefId/`, the conformance runner and its `--parse` modes.
  `ref-id-port-implementer`. Acceptance: `swift run ref-id-conformance` green.
- [ ] **Track 6 — Agreement.** New `locate` and `describe` modes in `differential.mjs`; run
  `npm run test:differential` over five implementations; run the `verify-hostile-input` skill, since
  `locate` reads caller input. Main loop. Acceptance: zero disagreements; any purl edge recorded in
  `docs/reference/implementation-differences.md`.
- [ ] **Track 7 — The `identify` skill.** `mint` gathers facts and calls `locate`; extend
  `npm run test:identify` to the package branch and `--corpus`. `ref-id-port-implementer` (TypeScript).
  Acceptance: `npm run test:identify` green, with the identifiers the skill mints before and after the
  switch byte-identical on the existing fixtures.
- [ ] **Track 8 — Docs and release.** Update `docs/reference/`, `docs/how-to/mint-an-identifier.md` and
  `docs/how-to/identify-a-file.md`; add the `.changeset/*.md`. Main loop.
- [ ] Run `/vibe-ops:close-plan` — retrospective against the goals, the demotion check, the tracking
      issue closed. The plan file itself is kept. Stays unchecked until the plan is actually closed; a
      track list that is otherwise complete but has this box open is not finished.

Tracks 2–5 depend on Track 1 and are independent of each other; they can run in parallel in one worktree
on disjoint files. Track 6 depends on 2–5; Track 7 on 2; Track 8 on all.

## Success criteria

- `vibe-ops check` passes at commit with the new spec, including `spec-sealed`, `openrpc-valid` and
  `surface-generated`.
- `npm test`, `cargo test --workspace`, `uv run pytest` and `swift run ref-id-conformance` each report the
  three new vector groups as executed, with zero failures.
- `npm run test:differential` reports no disagreement over the `locate` and `describe` modes.
- `npm run test:identify` passes, and the identifiers minted for the existing fixtures are unchanged.
- `grep -n "npm pack\|publishedAs" packages/ crates/ python/src Sources/` finds nothing: no IO entered the
  library.

---

## Decision Log

- Decision: Add two pure functions to the library, `locate` and `describe`, with no IO of any kind —
  no disk, no `git`, no network, no toolchain.
  Rationale: The naming rule must be reusable from any language without copying it; IO stays with the
  caller.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `locate` has no default and no precedence. Its input is facts plus an explicit `use` choice,
  as specified in Design; every `use` flag is off by default; `published` is required inside `package`.
  It returns `{ parts, observations }` or `{ refusal }`; a refusal is a return value, a `Result` in Rust.
  The four refusals and the three observation codes are those listed in Design.
  Rationale: Explicit input makes the rule auditable and keeps judgement with the caller.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `locate` decides only `type`, `locator` and an optional `origin` on a folder. `origin` on a
  package, `corpus=`, `state=`, `path=`, `fragment`, `by=` and `when=` are passed by the caller to the
  existing `build()`. The usage is `build({ ...loc.parts, qualifiers: [...] })`, never
  `build(locate(...))`. `build`, `parse` and `serialise` do not change.
  Rationale: The purl already covers hosted origins; the other parts are facts `locate` has no basis to
  decide.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `describe(id)` is the pure inverse and returns data only, without flags; the presence of a
  field is the choice. It omits `published`. An absent field is absent in the language's idiom, never `""`.
  Rationale: The identifier string carries no publication state; an empty string would be a false value.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: Refusal and observation codes enter the specification as data with vectors, plus a round-trip
  group (`locate(describe(id))` reproduces the parts); the flag-deriving helper exists only in test code.
  All four ports implement both functions.
  Rationale: Data first, then code — the scheme's own rule.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: The `identify` skill collects facts and calls `locate` instead of keeping its own rule.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: Resolution with IO and verified fact gathering are non-goals here; they go to a separate
  resolver project, to be explored later and possibly made public and multi-language.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: The first consumer waits for the crate release carrying `locate`; it does not copy the rule
  provisionally.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: Delegation split. Track 1 (spec data, code names, check order), Track 6 (differential and
  hostile input) and Track 8 (docs, changeset) run in the main loop, because they are judgements that must
  agree with this plan. Tracks 2–5 and 7 each go to `ref-id-port-implementer`, one language per run,
  briefed with a task dossier; review findings reach it already triaged by the caller. Every track is
  reviewed by `ref-id-reviewer`; the caller reruns each gate and checks the diff against the brief's
  write set.
  Rationale: The repository's own agents carry the fixed half of these delegations; a mechanical port
  under a closed spec is cheap to delegate, a spec judgement is not.
  Date / Author: 2026-12-17 / plan author, following the repository's agent conventions; pending the
  maintainer's confirmation

## Outcomes & Retrospective

*Nothing yet — the plan has not started.*

---

## Open questions

- **Final names.** Is `describe` the right name for the inverse? `locate` also sits next to ADR-0006's
  "location", which means a hint that never enters identity; the reader may conflate the two.
- **Idiomatic shape per port.** How each language spells the result: a TypeScript discriminated union,
  a Rust `Result<Located, Refusal>`, a Python dataclass or tagged union, a Swift enum. Also whether the
  surface generators can express a returned refusal through the existing `errors` mechanism or need a new
  schema form.
- **Version bump.** Is the spec change a minor bump of `specVersion` (currently 1.6.0)? By the repository's
  rule, a new operation and new tables are additions, which points to minor; `openRPC.info.version`
  (1.4.0) moves separately and needs its own call.
- **Changeset.** One changeset for the npm package with the ports following through `sync-versions.sh`,
  and whether its level is minor.
- **Name of the round-trip group,** since `roundtrip` is taken by `serialise`.
- **Rust `packageurl` 0.7.0 accessors** — whether they expose the fields `describe` needs, or whether the
  Rust port needs its own seam.

## Related

- `project/plans/shipped/006-location-hints-and-the-verdict.md`
- `project/plans/shipped/008-the-python-port.md`
- `project/adr/0006-location-enters-the-identifier-as-a-hint-never-as-identity.md`
- `.agents/skills/identify/SKILL.md`
