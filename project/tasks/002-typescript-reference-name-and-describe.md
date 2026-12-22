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

# Task: TypeScript reference — `name()` and `describe()`

| Field | Value |
|---|---|
| Status | Done |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Issue | pending |
| Plan | [Plan-009](../plans/009-name-and-describe.md), Track 2 — TypeScript reference |

## Context

Plan-009 adds two pure functions to every implementation: `name()` composes an identifier's type, locator
and origin from facts and an explicit choice, and `describe()` reads them back. This dossier carries the
TypeScript reference half. The specification half landed in Track 1 ([001](001-the-specification-for-name-and-describe.md)).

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
| 1 | P0 | `name()` and `describe()` with their types, exported | M |
| 2 | P0 | the `name` and `describe` vector groups executed, round trip included | S |
| 3 | P1 | `--name` and `--describe` line-protocol modes | S |

### Files this track owns

`packages/ref-id/src/` (a new module, e.g. `naming.ts`, plus exports in `index.ts` and `index.browser.ts`, and the types in `types.ts`), `packages/ref-id/test/` (a vectors test for the two groups), `packages/ref-id/parse-lines.ts`. Nothing else: another track owns every other port, the specification and the generated surface
files.

### Gate

`npm test`, `npm run test:surface`, `npm run build` (the browser graph walk) — run from the repository root. A refusal to go green is an acceptable outcome; editing a vector, the specification or a generated
surface file to make the gate pass is not.

### Notes for this port

Both builds (Node and browser) share the module; nothing Node-only may enter it. `surface.generated.ts` already imports `name`, `describe`, `NameInput`, `Named`, `Refusal`, `NameResult`, `Description` from `../src/index.ts`. The TypeScript runner detects a group by matching `spec.vectors.<group>` in its test files (`packages/ref-id/test/surface.test.ts:29-44`), so the new test must reference `spec.vectors.name` and `spec.vectors.describe`. `NameResult` is a union `Named | Refusal`.

## Follow-up after review (decided; implement as written)

The specification gained three `name` vectors for empty data (commit 996b605); your suite must run them
green. Common to every port:

- An argument outside the `NameInput` schema — a required member missing, or any member of the wrong type
  (strings must be strings, `published` and the flags must be booleans; `1` or `"true"` are not) — is a
  caller error, never a refusal and never a guess. The `--name` line protocol prints
  `{"threw":"not a NameInput"}` for such a line, keeps going, and exits 1 at the end of the run, as the parse
  mode does for its own `threw` lines.
- TypeScript: `name()` receives unvalidated values at run time. Before step 1, check the argument against
  the schema and throw a `TypeError` whose message starts `not a NameInput` for anything outside it
  (`packages/ref-id/src/naming.ts:56,60` today turn a missing name into the locator `undefined`). Add tests:
  `{"folder":{},"use":{"type":"folder"}}`, `{"folder":{"name":null},...}`, a package without `name`, a flag
  `"yes"`, all throwing; and the `--name` threw line.

## Follow-up 2 (decided; the differential's outside-schema pass is the gate)

The `NameInput` schema is applied whole: an unknown member at any level (top, `package`, `folder`, `use`),
and `use.type` outside `["package","folder"]`, are `not a NameInput` exactly like a missing member. A line
that is not a JSON object (`null`, `[]`) is also `{"threw":"not a NameInput"}`. Check:
`npm run test:differential` reports 0 disagreements on the `outside-schema` line for your row.

## Follow-up 3 (decided; one rule for the class)

The review of 5fe3614..310a8ed found the `NameInput` schema still written into code, and the readers
differing on lines that are not JSON. One structural rule removes the class:

- The reader walks `openRPC.components.schemas.NameInput` from the embedded spec — `properties`, `required`,
  `type` and `enum` at each level — and writes no member name, type or enum value in code. A schema it cannot
  find is a broken install: stop loudly (throw / panic / raise an error that is **not** a `ValueError` /
  `preconditionFailure`), never fall back to accepting.
- `--name`: any line the port cannot turn into a `NameInput` — not JSON, not an object, nested past the
  decoder's limit, outside the schema — prints `{"threw":"not a NameInput"}`, and the run continues and exits
  1 at the end. Only a broken install stops the run.
- One test over the class: a wrong type for every member of every level (`package.name: ["x"]`,
  `package.ecosystem: 1`, `use.version: "yes"`, `use: 1`, `folder: "x"`, …) is a caller error.
- TypeScript: `assertNameInput` (`packages/ref-id/src/naming.ts:29-54`) hardcodes all of it; `parse-lines.ts:85-86` rethrows a `SyntaxError` and drops every later line.

## Implementation order

- [ ] P0 — types and `name()`
- [ ] P0 — `describe()`
- [ ] P0 — runner executes both groups
- [ ] P1 — line-protocol modes

## Surprises & Discoveries

## Closure

- [x] Run `/vibe-ops:close-task` — do not just delete this file. Stays unchecked until closure actually
      runs.
