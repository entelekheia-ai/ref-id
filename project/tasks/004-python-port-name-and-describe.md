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

# Task: Python port — `name()` and `describe()`

| Field | Value |
|---|---|
| Status | Done |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Issue | pending |
| Plan | [Plan-009](../plans/009-name-and-describe.md), Track 4 — Python port |

## Context

Plan-009 adds two pure functions to every implementation: `name()` composes an identifier's type, locator
and origin from facts and an explicit choice, and `describe()` reads them back. This dossier carries the
Python port half. The specification half landed in Track 1 ([001](001-the-specification-for-name-and-describe.md)).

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

`python/src/ref_id/` (a new module plus exports in `__init__.py`, types beside the existing dataclasses), `python/tests/test_conformance.py` (add `name` and `describe` to `EXECUTED` and run them), `python/tools/parse_lines.py`. Nothing else: another track owns every other port, the specification and the generated surface
files.

### Gate

`uv run pytest`, `uv run mypy --strict`, `uv run ruff check` — from `python/`. A refusal to go green is an acceptable outcome; editing a vector, the specification or a generated
surface file to make the gate pass is not.

### Notes for this port

`python/tests/test_surface.py` is generated and already expects `ref_id.name: Callable[[ref_id.NameInput], ref_id.NameResult]` and `ref_id.describe: Callable[[str], ref_id.Description | None]`, each taking one parameter. `NameResult` is a type alias over the union of `Named` and `Refusal`. This port's commit carries Track 1's specification commit with it: the commit hook runs this suite, which stays red until this track lands.

## Follow-up after review (decided; implement as written)

The specification gained three `name` vectors for empty data (commit 996b605); your suite must run them
green. Common to every port:

- An argument outside the `NameInput` schema — a required member missing, or any member of the wrong type
  (strings must be strings, `published` and the flags must be booleans; `1` or `"true"` are not) — is a
  caller error, never a refusal and never a guess. The `--name` line protocol prints
  `{"threw":"not a NameInput"}` for such a line, keeps going, and exits 1 at the end of the run, as the parse
  mode does for its own `threw` lines.
- Python: `naming.py` binds codes by list position (`refusals[0..3]`, `observations[0..2]`, lines 63, 70,
  72, 90, 93-95). Key each condition by its code string, as the TypeScript reference does, and add a test
  asserting the set of codes the module emits equals the codes in `naming.refusals` and
  `naming.observations`. `NameInput.from_json` raises `ValueError("not a NameInput: …")` for a missing or
  wrongly typed member (today: `KeyError`/`TypeError`, or silent acceptance of `"yes"`); `tools/parse_lines.py`
  catches it and prints the threw line instead of stopping the run.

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
- Python: `types.py:328,370,381` fail open when the schema is missing; `tools/parse_lines.py:60` crashes on `RecursionError` and its `except ValueError` also catches `SpecIntegrityError`.

## Implementation order

- [ ] P0 — types and `name()`
- [ ] P0 — `describe()`
- [ ] P0 — runner executes both groups
- [ ] P1 — line-protocol modes

## Surprises & Discoveries

## Closure

- [ ] Run `/vibe-ops:close-task` — do not just delete this file. Stays unchecked until closure actually
      runs.
