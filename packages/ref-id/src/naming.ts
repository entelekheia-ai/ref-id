// SPDX-License-Identifier: Apache-2.0
//
// `name()` composes an identifier's type, locator and origin from facts the caller gathered and a choice
// the caller states; `describe()` reads them back. Both are pure — no disk, no network, no verification of
// a fact — and every table they consult (the blocks, their types, their flags, the refusal and observation
// order) is `spec.naming`, read here rather than restated.

import { build } from "./build.ts"
import { RefIdError } from "./errors.ts"
import { parse } from "./parse.ts"
import { loadSpec, status } from "./spec.ts"
import type { BuildParts, Description, NameInput, NameResult } from "./types.ts"

type Bag = Record<string, unknown>

function own(bag: unknown, key: string): unknown {
  return typeof bag === "object" && bag !== null && Object.hasOwn(bag, key) ? (bag as Bag)[key] : undefined
}

/** A datum is a non-empty string; an empty string is absent. */
function datum(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

const isObject = (value: unknown): value is Bag => typeof value === "object" && value !== null && !Array.isArray(value)

/** Checks `value` against `spec.openRPC.components.schemas.NameInput`'s shape: a required member missing, an unknown
 * member, or any member of the wrong type, is a caller error. */
function assertNameInput(value: unknown): void {
  const bad = (): never => {
    throw new TypeError("not a NameInput")
  }
  const members = (bag: unknown, required: string[], types: Record<string, "string" | "boolean" | "object">): Bag => {
    if (!isObject(bag)) return bad()
    for (const key of required) if (!Object.hasOwn(bag, key)) bad()
    for (const key of Object.keys(bag)) if (!required.includes(key) && !Object.hasOwn(types, key)) bad()
    for (const [key, type] of Object.entries(types)) {
      if (Object.hasOwn(bag, key) && (type === "object" ? !isObject(bag[key]) : typeof bag[key] !== type)) bad()
    }
    return bag
  }
  const input = members(value, ["use"], { package: "object", folder: "object", subpath: "string" })
  const use = members(input.use, ["type"], { type: "string", version: "boolean", subpath: "boolean", origin: "boolean" })
  if (use.type !== "package" && use.type !== "folder") bad()
  if (Object.hasOwn(input, "package")) {
    members(input.package, ["ecosystem", "name", "published"], {
      ecosystem: "string",
      name: "string",
      version: "string",
      published: "boolean",
    })
  }
  if (Object.hasOwn(input, "folder")) members(input.folder, ["name"], { name: "string", origin: "string" })
}

/** Composes the parts of an identifier; a refusal is a returned value, never an exception. An argument
 * outside the `NameInput` schema is a caller error: it throws a `TypeError` whose message starts
 * `not a NameInput`. */
export function name(input: NameInput): NameResult {
  assertNameInput(input)
  const spec = loadSpec()
  const naming = spec.naming
  const use = own(input, "use")
  const blockName = own(use, "type")
  const blockKey = typeof blockName === "string" && Object.hasOwn(naming.blocks, blockName) ? blockName : undefined
  const block = blockKey === undefined ? undefined : naming.blocks[blockKey]!
  const chosen = blockKey === undefined ? undefined : own(input, blockKey)
  if (blockKey === undefined || block === undefined || typeof chosen !== "object" || chosen === null) {
    return { refusal: "block-missing" }
  }

  // The datum each flag reads: the chosen block's own field, or the input's top-level subpath.
  const data: Record<string, string | undefined> = {
    version: datum(own(chosen, "version")),
    subpath: datum(own(input, "subpath")),
    origin: datum(own(chosen, "origin")),
  }
  const on = (flag: string): boolean => own(use, flag) === true
  const listed = (flag: string): boolean => block.flags.includes(flag)
  const datumOf = (flag: string): string | undefined => (listed(flag) ? data[flag] : undefined)

  for (const flag of Object.keys(naming.flags)) {
    if (on(flag) && datumOf(flag) === undefined) return { refusal: "flag-without-datum" }
  }
  if (blockKey === "package" && on("subpath") && !on("version")) return { refusal: "subpath-without-version" }

  let locator: string
  const qualifiers: [string, string][] = []
  if (blockKey === "package") {
    locator = `${String(own(chosen, "ecosystem"))}/${String(own(chosen, "name"))}`
    if (on("version")) locator += `@${datumOf("version")}`
    if (on("subpath")) locator += `/${datumOf("subpath")}`
  } else {
    locator = String(own(chosen, "name"))
    if (on("subpath")) locator += `/${datumOf("subpath")}`
    if (on("origin")) qualifiers.push(["origin", datumOf("origin")!])
  }
  const parts: BuildParts = { type: block.type, locator }
  if (qualifiers.length > 0) parts.qualifiers = qualifiers
  try {
    build(parts)
  } catch (error) {
    if (error instanceof RefIdError) return { refusal: "out-of-format" }
    throw error
  }

  const applies: Record<string, boolean> = {
    "package-unpublished": blockKey === "package" && own(chosen, "published") === false,
    "package-declared": blockKey === "folder" && typeof own(input, "package") === "object" && own(input, "package") !== null,
    "folder-without-origin": blockKey === "folder" && datum(own(chosen, "origin")) !== undefined && !on("origin"),
  }
  return { parts, observations: naming.observations.map((o) => o.code).filter((code) => applies[code] === true) }
}

/** Reads the block an identifier was named through back from it, as verbatim substrings; `null` when it
 * was not named through one. */
export function describe(identifier: string): Description | null {
  const spec = loadSpec()
  const parsed = parse(identifier)
  if (parsed.status !== status(spec, "ok")) return null
  const blockKey = Object.keys(spec.naming.blocks).find((key) => spec.naming.blocks[key]!.type === parsed.type)
  if (blockKey === undefined) return null
  const block = spec.naming.blocks[blockKey]!
  const locator = parsed.locator
  const result: Description = { type: blockKey as Description["type"] }

  let head = locator
  let version: string | undefined
  let subpath: string | undefined
  const versioned = Object.hasOwn(spec.dispatch, parsed.type) && spec.dispatch[parsed.type]!.versionTail === true
  if (versioned) {
    let at = -1
    for (let index = 1; index < locator.length; index += 1) {
      if (locator[index] === "@" && locator[index - 1] !== "/") {
        at = index
        break
      }
    }
    if (at >= 0) {
      head = locator.slice(0, at)
      const tail = locator.slice(at + 1)
      const slash = tail.indexOf("/")
      version = slash < 0 ? tail : tail.slice(0, slash)
      subpath = slash < 0 ? undefined : tail.slice(slash + 1)
      if (version === "" || subpath === "") return null
    }
  }

  let ecosystem: string | undefined
  let nameText = head
  if (blockKey === "package") {
    const slash = head.indexOf("/")
    if (slash < 0) return null
    ecosystem = head.slice(0, slash)
    nameText = head.slice(slash + 1)
    if (ecosystem === "") return null
  }
  if (nameText === "") return null

  const piece: Bag = {}
  if (ecosystem !== undefined) piece.ecosystem = ecosystem
  piece.name = nameText
  if (version !== undefined) piece.version = version
  if ("origin" in block.fields) {
    const origin = parsed.qualifiers.find(([key]) => key === "origin")
    if (origin !== undefined) {
      if (origin[1] === "") return null
      piece.origin = origin[1]
    }
  }
  ;(result as unknown as Bag)[blockKey] = piece
  if (subpath !== undefined) result.subpath = subpath
  return result
}
