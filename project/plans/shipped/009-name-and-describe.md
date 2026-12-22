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

# Plan-009: Name and describe

| Field | Value |
|---|---|
| Status | Shipped |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Related | Plan-006 and ADR-0006 (location is a hint, never identity — a vocabulary neighbour of `name()`), Plan-008 (template for a change carried into every port) |

---

## Summary

The rule that decides how a project is named — a published package, or a declared folder — lives today
inside the `identify` skill's script, `.agents/skills/identify/scripts/identify.ts`, where it is
interleaved with disk reads, `git` and `npm pack`. A consumer written in another language cannot reuse
it without copying it, and a copied rule drifts. This plan moves the choice-and-assembly half of that
rule into the library as two pure functions, `name()` and `describe`, declared in `spec/ref-id.json` and
implemented in all four implementations. `name()` takes facts the caller already gathered plus an
explicit choice, and returns the pieces `build()` needs, or a refusal. `describe` reads an identifier
back into those same facts. No function in this plan touches the disk, the network, `git` or a
toolchain. The first consumer is a Rust program that must name the project it executes and waits for
the crate release carrying `name()`.

## Goals

- `name()` and `describe` are declared in `spec/ref-id.json`'s `openRPC` document, with their refusal and
  observation codes as data and a vector group each, and the surface generators emit them for every port.
- The TypeScript reference, the Rust crate, the Python package and the Swift package each implement both
  functions and pass every new vector behind their own gate.
- Round-trip cases prove that `name()` applied to the facts `describe` returns reproduces the identifier's
  pieces byte for byte, encoded and scoped names included, in every implementation.
- The `identify` skill gathers facts and calls `name()`; the functions that duplicate `name()` are deleted
  from the script (listed in Design), and the minted identifiers match golden outputs recorded before the
  switch.
- A changeset ships the new operations in the next release of the npm package, the crate, the Python
  package and the Swift tag.

## Scope

### In scope

- New spec data: two `openRPC` methods, a refusal-code table, an observation-code table, and the vector
  groups that bind them.
- `name()` and `describe` in `packages/ref-id/`, `crates/ref-id/`, `python/src/ref_id/` and
  `Sources/RefId/`, plus the surface files, the conformance runners and the differential line protocol.
- The `identify` skill switched to `name()`, `.agents/skills/identify/SKILL.md` updated with it, and
  `npm run test:identify` extended to the branches it never exercised (the package branch, `--corpus`).
- Docs: `docs/reference/`, `docs/how-to/mint-an-identifier.md`, `docs/how-to/identify-a-file.md`.

### Out of scope

- **Resolution with IO, or verified fact gathering.** Detecting the package and the folder, asking a
  registry whether a version is published, preferring a package over a folder: none of these enter the
  library. They belong to a separate resolver project, to be explored later.
- **Folder-name derivation.** Choosing the folder name from a `git` remote, an origin or a manifest
  (`normaliseOrigin`, `rewriteOriginCandidate`, `lastSegmentName`, `locationBasis` in
  `.agents/skills/identify/scripts/identify.ts:303-490`) is fact gathering and stays in the skill.
- **Every part `name()` does not decide.** `origin` on a package (the purl already covers hosted
  sources), `corpus=`, `state=`, `path=`, `fragment`, `by=` and `when=` are passed by the caller straight
  to the existing `build()`.
- **Changes to `build`, `parse` or `serialise`.** Their behaviour and signatures stay as they are.

## Design

### `name()` — facts plus an explicit choice

`name()` has no default and no precedence. The caller states the facts it has and the block it chose:

```text
input = {
  package?: { ecosystem, name, version?, published },   // published is required inside package
  folder?:  { name, origin? },
  subpath?,
  use: { type: "package" | "folder", version?, subpath?, origin? }   // every flag off by default
}
output = { parts, observations } | { refusal }
```

`published` is a fact the caller asserts: the file is shipped in the package as released. The library
never verifies it; the `identify` skill derives it today from `npm pack --dry-run` listing the file
(`identify.ts:180-191`).

`parts` has the shape of `BuildParts` (`packages/ref-id/src/types.ts:86-94`): `type`, `locator`, and
`qualifiers` holding `origin` only when `use.origin` is on. The locator is the concatenation of the
supplied strings, without encoding or decoding; each package field is checked against its pattern in
`naming.blocks.package.patterns` first. The caller adds everything else and calls `build()`
itself: `const loc = name(...)` then `build({ ...loc.parts, qualifiers: [...] })`. Composing
`build(name(...))` directly is the misuse this split exists to prevent, because it drops the parts
`name()` deliberately leaves to the caller. The skill's private and public variants are two `name()`
calls, one with `use.origin` on and one with it off.

A refusal is a returned value, never an exception; in Rust it is a `Result`. The four refusals are:
`use.type` names a block the input did not supply; a `use` flag is on and its datum is missing; a
`subpath` is asked for on a package without a version (the specification routes that case through the
folder); a value outside the format of its type. The fourth refusal checks the **assembled** locator
against its locator type's pattern, and the origin against the `origin-url` form — never the name
alone. The `origin-url` pattern is read from the specification. Normalising an origin — case, a `.git` suffix,
an SSH alias, which needs IO to resolve — is the caller's duty. `build()` validates the assembled
locator and the origin, so a check on the name alone would let
`name()` return parts `build()` throws on (`x/my file.md` as a folder locator, and
`git@github.com:a/b.git` as an origin, are both refused by `build()`). Observations never block. Their
stable codes are `package-unpublished`, `package-declared` (the folder was chosen while a package was
supplied) and `folder-without-origin` (an origin was supplied, the flag is off).

```mermaid
flowchart TD
  I[input] --> U{use.type block supplied?}
  U -- no --> R1[refusal: block missing]
  U -- yes --> F{every flag on has its datum?}
  F -- no --> R2[refusal: flag without datum]
  F -- yes --> T{use.type}
  T -- package --> S{subpath asked and no version?}
  S -- yes --> R3[refusal: subpath needs a version]
  S -- no --> A[assemble locator and origin]
  T -- folder --> A
  A --> N{locator fits its type, origin fits origin-url?}
  N -- no --> R4[refusal: value out of format]
  N -- yes --> P[parts + observations]
```

The order of the checks in that diagram is part of the contract: one input that breaks two rules returns
the first refusal, and the vectors pin which one. Track 1 settles, with a vector each, the combinations
the diagram leaves open: `use.version` with a folder, `use.origin` with a package, whether refusal 3
reads `package.version` or `use.version`, and how the top-level `subpath` datum relates to `use.subpath`.

### `describe` — the pure inverse

`describe(id)` returns data only and takes no flags; the presence of a field is the choice:
`{ type, package?: { ecosystem, name, version? }, folder?: { name, origin? }, subpath? }`. It carries no
`published`, because the string does not hold it. An absent field is absent in each language's idiom
(`undefined` with the key omitted, `None`, `nil`), never an empty string.

`describe` returns **verbatim substrings** of the locator, split by the specification's own `versionTail`
rule — the split `packages/ref-id/src/relations.ts:30-39` and `packages/ref-id/src/validators.ts:52-59`
already perform privately. It never reads fields from a purl library. A purl reader returns decoded
fields, and two identifiers that differ only in encoding are distinct identifiers: `ref:pkg:npm/x@1.0.0+b`
and `ref:pkg:npm/x@1.0.0%2Bb` share a purl canonical form yet compare `sameIdentifier: false`, and
`npm/@entelekheia/ref-id` against `npm/%40entelekheia/ref-id` compares `samePackage: false`. A decoded
`describe` would make `name(describe(id))` produce a different identifier. Taking substrings also
removes any need for a per-port purl seam, which the Swift port, with only a private parser
(`Sources/RefId/Validators.swift:159-162`), could not offer on equal terms. A purl namespace stays inside `name`,
verbatim (`@scope/x`); the round-trip cases pin that with encoded and scoped names.

### Where the rule is held

The data comes first, the code follows, as for every change to the scheme. The refusal and observation
codes become tables in `spec/ref-id.json`; today the specification has only `statuses`
(ok, malformed, uncovered, unsupported) and the error table `components.errors` (`spec/ref-id.json:1346`),
neither of which fits a returned refusal. Two `openRPC` methods declare the operations with `x-rule` and
`x-vectors`, following `build` (`spec/ref-id.json:552-577`).

`x-vectors` names exactly one group per method, and the `openrpc-valid` gate fails any group no method
claims (`.vibe-ops/gate-openrpc-valid/index.mjs:185-191`). So the specification gains **two** groups, one
per method, and the round-trip cases live inside the `describe` group as a case kind: each such case
carries an identifier, and the runner checks that `name()` over the facts `describe` returns reproduces
its parts. The helper that derives `use` flags from the presence of `describe`'s fields lives only in
each runner's test code; it is never a public function. Group names are JavaScript identifiers, because
the TypeScript surface check finds a group by matching `spec.vectors.<group>` in the test files
(`packages/ref-id/test/surface.test.ts:35-38`). `describe` of a malformed string, an uncovered type or a
type that is neither `pkg` nor the folder type gets a declared result and vectors in Track 1; throwing
would require declaring `errors`, which turns the Rust and Swift signatures into throwing ones.

The Rust, Python and Swift runners hardcode the groups they execute and refuse any other (Rust
`conformance.rs:44-50`, Python `test_conformance.py:21-38`, Swift `main.swift:152-157`); the TypeScript
check reads its test files instead (`surface.test.ts:29-44`). The result of each operation is one named
`$ref` schema. The TypeScript, Rust and Python generators pass a named `$ref` through as a type name
(`scripts/gen-surface-ts.mjs:50-54`, `gen-surface-rust.mjs:68`, `gen-surface-python.mjs:42`); each port
defines that name — in Rust as `pub type <Name> = Result<…>`, in Python as an alias over its union.
Only the Swift generator rejects an unknown `$ref`, so its `REF_TYPE` table (`gen-surface-swift.mjs:62-70`)
gains the new names. A non-nullable `oneOf` result makes the Rust and Python generators exit with an
error, which is why the result stays a single named schema. The methods declare no `errors`, so the
Rust and Swift signatures do not throw.

### Landing order

Regenerating the surface files in Track 1 binds functions that do not exist yet: `crates/ref-id/tests/surface.rs`,
`Sources/RefIdConformance/Surface.generated.swift`, `python/tests/test_surface.py` and the TypeScript
`surface.generated.ts` all reference `name()` and `describe`. The `python-conformance` gate runs pytest
at every commit through `.githooks/pre-commit`. So Tracks 1–5 land on one branch and merge together;
Track 1's commit is accepted on the gates it owns, and the port suites are expected red until their
tracks land. Intermediate commits on that branch pass the pre-commit hook only with all four ports green,
so Track 1 is committed together with the first port that satisfies the Python gate, or the branch
commits Track 1 with the Python port stubbed. Track 1 decides which and writes it in the Decision Log.

### The `identify` skill

`mint` (`.agents/skills/identify/scripts/identify.ts:494-710`) keeps its fact gathering — manifest
lookup, `npm pack --dry-run`, `git` remote and visibility, and folder-name derivation
(`identify.ts:303-490`). The assembly at `identify.ts:545-575` and `folderCorpus` are deleted and
replaced by a call to `name()`. The script already loads the library through
`packages/ref-id/src/index.ts` (`identify.ts:26-27`), so no new dependency edge appears. Its refusal
codes that concern IO (`no-such-path`, `manifest-not-purl-mappable`, `no-corpus`) stay in the skill; the
ones that concern the rule map onto `name()`'s refusals, and the Step 3 refusal table of
`.agents/skills/identify/SKILL.md` changes with that mapping.

## Tracks

Every port track is carried out by the repository's `ref-id-port-implementer` agent, one language per
run, briefed with the track's task dossier; every track is reviewed by `ref-id-reviewer` before merge.
The caller reruns each gate and compares counts with the report.

- [x] **Track 1 — The specification.** Task: 001 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/001-the-specification-for-name-and-describe.md`). Add the two `openRPC` methods, the refusal and observation code
  tables, the input and result schemas, and the two vector groups (the `describe` group carrying the
  round-trip cases) to `spec/ref-id.json`; settle the open branches of the decision tree and `describe`
  on non-`pkg`/non-folder input with vectors; reseal with `node scripts/seal-spec.mjs`; copy the spec into
  the three embedded copies; extend Swift's `REF_TYPE` and regenerate the four surface files. Main loop,
  because the code names and the check order are judgements this plan owns. Acceptance: the seal,
  `openrpc-valid`, `surface-generated` and spec-bytes gates pass; the port suites are expected red, as
  described in Landing order.
- [x] **Track 2 — TypeScript reference.** Task: 002 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/002-typescript-reference-name-and-describe.md`). `name()` and `describe` in `packages/ref-id/src/`, shared by the
  Node and browser builds, plus the `parse-lines.ts` modes. `ref-id-port-implementer`. Acceptance:
  `npm test`, `npm run test:surface`, `npm run build` (browser graph walk) green.
- [x] **Track 3 — Rust port.** Task: 003 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/003-rust-port-name-and-describe.md`). `crates/ref-id/`, `Result` for the refusal, typed bindings in
  `crates/ref-id/tests/surface.rs`, `examples/parse_lines.rs` modes. `ref-id-port-implementer`.
  Acceptance: `cargo test --workspace` green.
- [x] **Track 4 — Python port.** Task: 004 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/004-python-port-name-and-describe.md`). `python/src/ref_id/`, `tools/parse_lines.py` modes.
  `ref-id-port-implementer`. Acceptance: `uv run pytest`, `mypy --strict`, `ruff` green.
- [x] **Track 5 — Swift port.** Task: 005 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/005-swift-port-name-and-describe.md`). `Sources/RefId/`, the conformance runner and its `--parse` modes.
  `ref-id-port-implementer`. Acceptance: `swift run ref-id-conformance` green.
- [x] **Track 6 — Agreement.** New `name()` and `describe` modes in `differential.mjs`, fed by a generated
  facts corpus beyond the vectors; the known purl-validity exemption, today keyed on inputs starting
  `ref:pkg:` (`differential.mjs:126-135`), is extended to the `name()` mode's package refusals, still
  excluding the browser build. Run `npm run test:differential` over five implementations; run the
  `verify-hostile-input` skill, since `name()` reads caller input. Main loop. Acceptance: zero
  disagreements outside the declared exemption; any purl edge recorded in
  `docs/reference/implementation-differences.md`.
- [x] **Track 7 — The `identify` skill.** Task: 006 (closed dossier — `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/006-the-identify-skill-calls-name.md`). First commit: record golden outputs from the unchanged script
  — `ref`, `variants.private`, `variants.public`, `nameFrom`, `originOmitted` — over the existing fixtures
  plus new package-branch and `--corpus` fixtures, asserted by exact equality. Second commit: `mint`
  calls `name()`, and the deleted functions are those named in Design. `ref-id-port-implementer`
  (TypeScript). Acceptance: `npm run test:identify` green on the golden outputs, unchanged between the
  two commits.
- [x] **Track 8 — Docs and release.** Update `docs/reference/` (including the caller's duty to normalise an origin), `docs/how-to/mint-an-identifier.md`,
  `docs/how-to/identify-a-file.md` and the Step 3 table of `.agents/skills/identify/SKILL.md`; add the
  `.changeset/*.md`. Main loop.
- [x] Run `/vibe-ops:close-plan` — retrospective against the goals, the demotion check, the tracking
      issue closed. The plan file itself is kept. Stays unchecked until the plan is actually closed; a
      track list that is otherwise complete but has this box open is not finished.

Tracks 2–5 depend on Track 1 and are independent of each other; they run in parallel in one worktree on
disjoint files, and Tracks 1–5 merge together. Track 6 depends on 2–5; Track 7 on 2; Track 8 on all.

## Success criteria

- `vibe-ops check` passes at the merge commit, including the seal, `openrpc-valid`, `surface-generated`,
  spec-bytes and `python-conformance` gates.
- `npm test`, `cargo test --workspace`, `uv run pytest` and `swift run ref-id-conformance` each report the
  two new vector groups as executed, round-trip cases included, with zero failures.
- `npm run test:differential` reports no disagreement over the `name()` and `describe` modes outside the
  declared purl-validity exemption.
- `npm run test:identify` passes on golden outputs recorded before the switch.
- No IO enters the library: an import-level check on the modules holding `name()` and `describe`, in the
  manner of `check-browser-purity.mjs`, finds no filesystem, process or network import in any of the four
  implementations, and a decoy module that imports one makes it fail.

---

## Decision Log

- Decision: Add two pure functions to the library, `name()` and `describe`, with no IO of any kind —
  no disk, no `git`, no network, no toolchain.
  Rationale: The naming rule must be reusable from any language without copying it; IO stays with the
  caller.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `name()` has no default and no precedence. Its input is facts plus an explicit `use` choice,
  as specified in Design; every `use` flag is off by default; `published` is required inside `package`.
  It returns `{ parts, observations }` or `{ refusal }`; a refusal is a return value, a `Result` in Rust.
  The four refusals and the three observation codes are those listed in Design.
  Rationale: Explicit input makes the rule auditable and keeps judgement with the caller.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `name()` decides only `type`, `locator` and an optional `origin` on a folder. `origin` on a
  package, `corpus=`, `state=`, `path=`, `fragment`, `by=` and `when=` are passed by the caller to the
  existing `build()`. The usage is `build({ ...loc.parts, qualifiers: [...] })`, never
  `build(name(...))`. `build`, `parse` and `serialise` do not change.
  Rationale: The purl already covers hosted origins; the other parts are facts `name()` has no basis to
  decide.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `describe(id)` is the pure inverse and returns data only, without flags; the presence of a
  field is the choice. It omits `published`. An absent field is absent in the language's idiom, never `""`.
  Rationale: The identifier string carries no publication state; an empty string would be a false value.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: Refusal and observation codes enter the specification as data with vectors, plus round-trip
  cases (`name(describe(id))` reproduces the parts); the flag-deriving helper exists only in test code.
  All four ports implement both functions.
  Rationale: Data first, then code — the scheme's own rule.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: The `identify` skill collects facts and calls `name()` instead of keeping its own rule.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: Resolution with IO and verified fact gathering are non-goals here; they go to a separate
  resolver project, to be explored later and possibly made public and multi-language.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: The first consumer waits for the crate release carrying `name()`; it does not copy the rule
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
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: The round-trip cases live inside the `describe` vector group as a case kind, not in a third
  group.
  Rationale: `x-vectors` names one group per method and the `openrpc-valid` gate fails an unclaimed group
  (`.vibe-ops/gate-openrpc-valid/index.mjs:185-191`); a third group would need gate and generator changes
  for no gain.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer), confirming the review's correction

- Decision: `describe` returns verbatim substrings split by the specification's `versionTail` rule, and
  `name()` concatenates without encoding; neither reads a purl library's decoded fields.
  Rationale: Decoded fields cannot reproduce an encoded identifier, so the round trip would fail on
  identifiers the scheme treats as distinct.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer), confirming the review's correction

- Decision: The fourth refusal checks the assembled locator against its type's pattern and the origin
  against `origin-url`, so `name()` never returns parts `build()` refuses.
  Rationale: `build()` validates the assembled locator and the origin; a name-only check let refused parts
  through.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer), confirming the review's correction

- Decision: Tracks 1–5 land on one branch and merge together.
  Rationale: The regenerated surface files bind functions the ports do not have yet, and the
  `python-conformance` gate runs pytest at every commit.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer), confirming the review's correction

- Decision: The function is called `name()`; the inverse stays `describe`.
  Rationale: `locate` collided with ADR-0006's "location", which means a hint that never enters identity.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `specVersion` takes a minor bump, 1.6.0 to 1.7.0; `openRPC.info.version` takes its own minor
  bump.
  Rationale: A new operation and new tables are additions under the repository's versioning rule.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: One minor changeset; the ports follow through `scripts/sync-versions.sh`.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: A purl namespace stays inside `name`, verbatim (`@scope/x`); the `package` block has no
  `namespace` field.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: `name()` refuses an origin outside the `origin-url` form, reading the pattern from the
  specification. Normalising the origin — resolving an SSH alias included, which needs IO — is the
  caller's duty, and the reference docs say so.
  Date / Author: 2026-12-17 / Danilo Borges (maintainer)

- Decision: For `use.type: "package"`, `name()` applies the Package URL specification's rule to each field
  before joining them. A `version` holding a raw `/ @ ? = & #` is refused; a `name` is refused on the same
  characters, except the `@` opening an npm scope and the `/` between a namespace and a name; a `subpath` with
  a `.` or `..` segment is refused. The caller percent-encodes (`release%2F1.0`). `parse()`, `build()` and
  `describe()` do not change.
  Rationale: `build()` receives the joined locator and cannot tell which field a `/` came from. Version
  `release/1.0` became `ref:pkg:github/acme/x@release/1.0`, which `describe()` reads as version `release` with
  subpath `1.0`; and name `x@1` with version `1` gave the same identifier as name `x` with version `1@1`.
  Source: purl-spec, Clause 5 (5.3, 5.6.4, 5.6.5, 5.6.7) and Annex C. This replaces the earlier
  recommendation to document the case as the caller's duty and refuse it in a later specification change.
  Date / Author: 2026-12-22 / Danilo Borges (maintainer)

- Decision: `ecosystem` gets the fourth pattern, `^[a-z][a-z0-9.-]*$`, with the same `out-of-format` refusal.
  Only the form is checked, never a list of ecosystems, so `xpto` is admitted; an uppercase one is refused,
  not lowercased, because `name()` does not adjust its input.
  Rationale: with the other three fields checked, `ecosystem: "npm/@acme"` with `name: "x"` still gave the
  identifier of `ecosystem: "npm"` with `name: "@acme/x"`, and an empty one with `name: "npm/x"` passed.
  Source: purl-spec, Clause 5, 5.6.2, in its lowercase form.
  Date / Author: 2026-12-22 / Danilo Borges (maintainer)

- Decision: Aligning what the four implementations accept as a Package URL, encoded and empty version pieces
  included, moves to Plan-010, with
  [entelekheia-ai/ref-id#64](https://github.com/entelekheia-ai/ref-id/issues/64) (validity) and
  [entelekheia-ai/ref-id#54](https://github.com/entelekheia-ai/ref-id/issues/54) (canonical form). It closes the
  question this plan parked in Track 6; the `describe` vectors removed for it return with that work.
  Rationale: the divergence predates this plan and is a rule about `parse()`, which this plan does not change.
  Date / Author: 2026-12-22 / Danilo Borges (maintainer)

- Decision: The import-level check becomes a permanent commit gate, `.vibe-ops/gate-naming-pure`, with decoys in each
  language run by `npm run test:gates`; and the `verify-hostile-input` run Track 6 owed is carried out on `e142b63`.
  Rationale: both were part of the plan the maintainer approved, who asked for no loose ends. A run made once at
  closure proves the modules of that day and guards nothing afterwards.
  Date / Author: 2026-12-22 / ruling of the coordinating session, reversible by Danilo Borges (maintainer)

- Decision: `describe()` returns null when `name()` would refuse one of the pieces, in both blocks. Each
  implementation asks its own `name()`, so the patterns are not read a second time, and the differential holds the
  round trip for every result over a corpus built from `name()`'s inputs.
  Rationale: `ref:pkg:npm/x@1?a=b` came back with version `1?a=b`, which `name()` refuses. `specVersion` stays 1.7.0,
  which had not been published. What `parse()` accepts is unchanged; Plan-010 decides that.
  Date / Author: 2026-12-22 / Danilo Borges (maintainer); carried out here, rather than in Plan-010, by ruling of the
  coordinating session

## Outcomes & Retrospective

Shipped in [entelekheia-ai/ref-id#63](https://github.com/entelekheia-ai/ref-id/pull/63), merged as `e142b63`.
Goal by goal:

- **Declared in the specification** — done. `spec/ref-id.json` 1.7.0 carries the `naming` key, two `openRPC`
  methods, the refusal and observation codes and one vector group per function; the generators emit both
  operations for every port.
- **Implemented in the four implementations** — done, each behind its own gate: 460 TypeScript tests, 825
  Python, 1270 Swift conformance checks and the Rust workspace, with no failure at the last commit.
- **Round trip** — done. Every non-null `describe` vector carries the parts `name()` must return. The last
  review also generated 80 000 inputs per implementation and found no two inputs sharing an identifier and
  no accepted input `describe()` failed to read back.
- **The `identify` skill calls `name()`** — done. `folderCorpus` and the assembly are gone, and the 41 golden
  outputs recorded before the switch did not change; three golden refusals were added.
- **A changeset ships the operations** — written and merged; the release itself had not been cut at closure.

Success criteria: `vibe-ops check`, the four suites, the identify goldens and the differential (311
identifiers, 96 721 pairs and 4 017 `name()` inputs, 0 disagreements) all passed. Two promises had been missed at
the merge, surfaced at closure, and were kept after it, on 2026-12-22:

- **The import-level check.** The criterion asked for a check, with a decoy, that no IO enters the modules holding
  both functions. No track owned it, so no track built it. It is now the `naming-pure` gate, run at every commit: the
  four modules pass, and 56 decoys, at least twelve per language, each fail it.
- **The `verify-hostile-input` run.** Track 6 had covered hostile input through the differential, the reviews and
  timings, without the skill, whose scripts did not call either function. Run on `e142b63` with a new
  `naming.mjs` probe and new cases in the crash batteries: no crash, hang or identity collision over 20 000 hostile
  inputs, no disagreement outside the known Package URL edges, and linear time to 1 MB per field. Three notes, none blocking: TypeScript admits a lone
  surrogate in a package name or version, and Swift and Python refuse a Package URL qualifier without `=`, both of
  which are `parse()`'s and predate this plan; and `name()` read a field more than once, so an object whose getter changed its
  answer could pass the check with one value and be composed with another. Python had the same defect in both of its
  readers, and composed a `(str, Enum)` member by its format rather than its text. Both ports now read each field
  once; Rust and Swift take plain values and needed no change.

**Added mid-plan:** the Package URL rule applied to each package field, `ecosystem` included. The plan had
left separators inside a value to the caller; the maintainer reversed that on 2026-12-22, because `build()`
cannot tell which field a `/` came from and two different inputs gave one identifier.

**Predictions that were wrong:** the plan expected agreement to follow from the shared vectors. The naming
pass of the differential found the ports split four ways on input outside the schema, and the first exemption
for Package URL differences was wide enough to hide a planted fault until it had to prove its cause.

**Open, and who inherits it:**

- Package URL agreement between the implementations — Plan-010.
- The two `parse()` notes above, and one more edge the probe showed: Rust and Python refuse an unversioned scoped name
  such as `ref:pkg:pypi/@a/x`, which TypeScript and Swift accept — Plan-010 inherits all three.
- Minors, none blocking, detailed in dossier 001: the conformance runners skip `roundtrip` when a vector omits
  it; JSON decoders of the line protocols differ on duplicate keys, lone surrogates and, in Swift, a leading
  byte order mark; `pkg` admits NUL and U+202E in a subpath.

---

## Open questions

None. The parse divergence moved to Plan-010 (Decision Log, 2026-12-22). The shape of the result in each
language was settled by its port: a discriminated union in TypeScript, `Result<Named, Refusal>` in Rust, a
union of two dataclasses in Python, an enum in Swift.

## Related

- `project/plans/shipped/006-location-hints-and-the-verdict.md`
- `project/plans/shipped/008-the-python-port.md`
- `project/adr/0006-location-enters-the-identifier-as-a-hint-never-as-identity.md`
- `.agents/skills/identify/SKILL.md`

- Task dossiers closed and removed per the task lifecycle (`Planned → In Progress → Done → file removed, git history is the archive`):
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/001-the-specification-for-name-and-describe.md`
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/002-typescript-reference-name-and-describe.md`
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/003-rust-port-name-and-describe.md`
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/004-python-port-name-and-describe.md`
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/005-swift-port-name-and-describe.md`
  - `git show d856f2d9c27a60af0e2f6b95284603edcd119003:project/tasks/006-the-identify-skill-calls-name.md`
