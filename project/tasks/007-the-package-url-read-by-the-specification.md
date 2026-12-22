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

# Task: The Package URL, read by the specification in four implementations

| Field | Value |
|---|---|
| Status | In Progress |
| Created | 2026-12-22 |
| Author | Danilo Borges |
| Issue | https://github.com/entelekheia-ai/ref-id/issues/64 and https://github.com/entelekheia-ai/ref-id/issues/54 |
| Plan | [Plan-010](../plans/010-the-specification-decides-the-package-url.md), Tracks 1–5 |

## Context

`spec/ref-id.json` 1.8.0 states, under `packageUrl`, when a `pkg` locator is valid and how its `canonical`
is spelled. Each implementation stops asking its Package URL library and reads the locator itself.

## The contract

`packageUrl.steps` is the algorithm, in order; `failure`, `departures` and `readBack` complete it. Read them
in the specification before writing code: this file does not restate them. What holds for every port:

- The validator keeps its name, `package-url`, and its place: `dispatch.pkg.validator` selects it, and it
  answers ok with a canonical spelling, or not ok. Callers, `delegated` and error parts do not change.
- **Read every table from the loaded specification**: `type`, `qualifierKey`, `literal`, `types`. Compile the
  two patterns through the same path as every other pattern of the file, so the dialect adaptation applies.
  A character list, a type name or a pattern written into code is a defect.
- The operations are code, by name, in one registry beside the validators, as refinement ranges are. An
  operation name `types` uses and the code lacks is refused where an unknown range is refused, with the
  same error kind.
- The first cut is the one comparison and `describe()` already make. Reuse that function when the port has
  one; never write a second reading of it.
- **Linear time.** Every step is a single pass over its piece. No repeated slicing from the front, no
  search restarted per character, no quadratic uniqueness check on qualifier keys.
- Work over UTF-8 bytes or Unicode scalars, never grapheme clusters or UTF-16 halves. `lowercase` folds A–Z
  only; the language's own lowercase function is wrong here.
- Decoding is strict UTF-8: overlong forms, encoded surrogates and truncated sequences fail.
- Never raise: any failure is a malformed identifier, on any input.
- The library import leaves the source. Patches and comments that existed only for a library leave with it.

## Items

1. **TypeScript** — `packages/ref-id/src/`. Both builds share the reader; no Node builtin and no dependency.
   A lone surrogate anywhere in the locator is malformed; a unit test binds it (name, version, namespace,
   qualifier value), because a vector cannot carry one. `package.json` is the caller's.
2. **Rust** — `crates/ref-id/src/`. `Cargo.toml` and `Cargo.lock` are the caller's: leave the dependency
   declared and unused.
3. **Python** — `python/`. Remove `packageurl-python` from `pyproject.toml` and refresh `uv.lock`. A unit test
   binds the lone surrogate, as in item 1.
4. **Swift** — `Sources/RefId/Validators.swift`. The in-house grammar already there is replaced, not
   extended. The Package URL checks pinned in `Sources/RefIdConformance/main.swift` outside the vectors
   follow the new rule or leave when a vector now covers them.

Existing tests that pin what a library answered are updated to the rule, each named in the report.

## Implementation order

- [x] Track 1 — the specification, its vectors, the seal, the embedded copies (main loop)
- [x] Item 3 — Python, committed together with the specification
- [x] Items 1, 2, 4
- [x] Manifests: the three libraries leave (main loop)

## Surprises & Discoveries

- Ruling: Tracks 1–5 share this dossier instead of one file each — the contract is one, and four copies of
  it would drift — cost if wrong: one longer file to close.
- Ruling: `version.mints` is reworded inside its first entry, not by a new key — no implementation reads
  it — cost if wrong: a consumer matching the exact string sees it change.
- Ruling: question 13 was answered B; `packageUrl.neverRaw` names the characters by range, zero-width joiner
  included — a category differs per runtime — cost if wrong: one range and its vectors.
- Reviewed: aa08d62..f06a261 and 24798f0. Seven findings accepted and fixed.
- Observation: a port that split the qualifiers after decoding passed every gate.
  Evidence: no vector and no generated locator held `%26`; both do now.
- Deferred minor: an unreadable `packageUrl.neverRaw` is refused loudly in Rust alone; the sealed
  specification makes it unreachable.

## Closure

- [ ] Run `/vibe-ops:close-task` — do not just delete this file. Stays unchecked until closure actually
      runs; a dossier that looks otherwise finished but has this box open is not done.
