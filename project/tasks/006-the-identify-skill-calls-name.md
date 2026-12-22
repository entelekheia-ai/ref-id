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

# Task: The `identify` skill calls `name()`

| Field | Value |
|---|---|
| Status | Done |
| Created | 2026-12-17 |
| Author | Danilo Borges |
| Issue | pending |
| Plan | [Plan-009](../plans/009-name-and-describe.md), Track 7 — The identify skill |

## Context

`mint` in `.agents/skills/identify/scripts/identify.ts` (about lines 494-710) decides package versus folder
and assembles the locator itself. `name()` now holds that rule in the library (`packages/ref-id/src/naming.ts`,
exported from `packages/ref-id/src/index.ts`, which the script already loads at `identify.ts:26-27`). This
track makes the skill gather facts and call `name()`, without changing a single identifier it mints.

## Work items

| # | Priority | Item | Effort |
|---|---|---|---|
| 1 | P0 | Golden outputs recorded from the unchanged script, asserted by exact equality | M |
| 2 | P0 | `mint` calls `name()`; the duplicated assembly is deleted | M |
| 3 | P1 | Step 3 refusal table of `.agents/skills/identify/SKILL.md` matches the new mapping | S |

### 1. Golden outputs, first, in their own commit

Before touching `mint`, extend `.agents/skills/identify/scripts/identify.test.ts` so that, for every existing
fixture plus new fixtures for the package branch (an npm manifest whose `npm pack --dry-run` lists the file)
and for `--corpus`, it asserts by exact equality the fields `ref`, `variants.private`, `variants.public`,
`nameFrom` and `originOmitted` (whichever the output carries). Record the values from the unchanged script.
Stop after this item and report: the caller commits it before item 2 starts. If the package branch cannot be
made to run in a test (npm unavailable offline, say), say so and record what you could.

### 2. The switch

`mint` keeps everything that touches IO or derives a fact: manifest lookup, `npm pack --dry-run`
(`publishedAs`), the `git` remote and visibility, and the folder-name derivation (`normaliseOrigin`,
`rewriteOriginCandidate`, `lastSegmentName`, `locationBasis`, roughly `identify.ts:303-490`). The assembly at
about `identify.ts:545-575` and `folderCorpus` are replaced by a `name()` call built from those facts: the
package block with `published` from `publishedAs`, the folder block with the normalised origin, the
top-level `subpath`, and `use` stating the choice the script already makes today. The private and public
variants are two `name()` calls, `use.origin` on and off. The caller adds `corpus=`, the fragment and every
other part to `name()`'s `parts` and calls `build()` as before. Map `name()`'s refusals onto the skill's
refusal codes; keep the IO refusals (`no-such-path`, `manifest-not-purl-mappable`, `no-corpus`) in the skill.
Acceptance: the golden outputs from item 1 pass unchanged.

### 3. SKILL.md

Update the Step 3 refusal table (`.agents/skills/identify/SKILL.md`, around lines 204-223) for any code whose
meaning or source changed. Keep its form.

### Files this track owns

`.agents/skills/identify/scripts/identify.ts`, `.agents/skills/identify/scripts/identify.test.ts`, test
fixtures it creates beside them, `.agents/skills/identify/SKILL.md`.

### Gate

`npm run test:identify` from the repository root, plus `npm test` (the reference must stay green). Editing a
golden value to make item 2 pass is not allowed; a mismatch is reported.

## Implementation order

- [x] P0 — golden outputs (stop, report, caller commits)
- [x] P0 — switch to `name()`
- [x] P1 — SKILL.md table

## Follow-up after review (decided)

The review of 5fe3614..310a8ed found that a path character the locator refuses (`#`, and space and `;`
since before) now reports `corpus-name-unusable`, and that no test covers a refusal of the new code.

- `folderParts` (`identify.ts:211-226`) checks the resolved name alone against `dispatch.folder.pattern`
  (read from the spec) before calling `name()`. Only that test failing is `corpus-name-unusable`; a `name()`
  refusal after it passes is `build-refused`.
- On `out-of-format` (both branches), call `build(parts)` once to recover `part` and the message, so
  `build-refused` carries `part: "locator"` and the reserved-character reason as it did at 0f350d3.
- Two golden refusal fixtures asserting `refusal`, `part` and `because`: a git repository holding
  `docs/a#b.md` (folder branch) and an npm package with `files: ["lib"]` shipping `lib/a#b.js` (package
  branch). Expected values are recorded from 0f350d3's script (`git show 0f350d3:<path>` into the scratchpad
  and `IDENTIFY_SCRIPT=<copy>`), so the fix restores the old output.
- SKILL.md Step 3: the `corpus-name-unusable` row names only the name not fitting the pattern; `build-refused`
  names a path segment the locator refuses, with the remedy to rename the file or pass `--fragment`.



- Ruling (superseded by the follow-up below): any `name()` refusal in the folder branch mapped to
  `corpus-name-unusable`; in the package branch to `build-refused` with `because: "name() refused: <code>"`. — the golden outputs are unchanged — cost if
  wrong: the evidence omits the refusal code.
- Ruling: the `--corpus` branch keeps `corpus.locator` as is; it assembles nothing.
- Observation: the old `folderCorpus` tested `parse()`, `name()` tests `build()`; 41 golden tests show no
  difference, and no probe covered a locator where the two verdicts differ.

- Ruling (follow-up): only the name failing `dispatch.folder.pattern` is `corpus-name-unusable`; an
  `out-of-format` after it is `build-refused` with `part` recovered by one `build()` call on the parts rebuilt
  from the same inputs (a small restatement of the locator composition in the script, since `name()` returns
  no parts on refusal); any other `name()` code is `build-refused` with `because`. — restores 0f350d3's `#`
  output, proven by running the old script from a scratch mirror.
- Observation: a space or `;` in a folder path moves from `corpus-name-unusable` (0f350d3) to `build-refused`
  with `part: "locator"`, which is the accurate cause; an empty path is `build-refused` with
  `name() refused: flag-without-datum`.

## Closure

- [x] Run `/vibe-ops:close-task` — do not just delete this file. Stays unchecked until closure actually
      runs.
