// SPDX-License-Identifier: Apache-2.0
//
// `name()` composes an identifier's type, locator and origin from facts the caller gathered and a choice
// the caller states; `describe()` reads them back. Both are pure — no disk, no network, no verification of
// a fact — and every table they consult (the blocks, their types, their flags, the refusal and observation
// order) is `spec.naming`, read here rather than restated.

import { build } from "./build.ts"
import { RefIdError } from "./errors.ts"
import { pattern } from "./grammar.ts"
import { parse } from "./parse.ts"
import { loadSpec, SpecIntegrityError, status } from "./spec.ts"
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

interface SchemaNode {
  type?: string
  enum?: unknown[]
  required?: string[]
  properties?: Record<string, SchemaNode>
  additionalProperties?: boolean
}

/** The `NameInput` schema as the loaded spec declares it. A spec without it is a broken install, so this
 * throws a `SpecIntegrityError` (not a `TypeError`): it is never read as a caller error, never accepted. */
function nameInputSchema(): SchemaNode {
  const schema = (loadSpec() as unknown as { openRPC?: { components?: { schemas?: { NameInput?: unknown } } } }).openRPC
    ?.components?.schemas?.NameInput
  if (!isObject(schema) || !isObject(schema.properties)) {
    throw new SpecIntegrityError("spec.openRPC.components.schemas.NameInput is missing")
  }
  return schema as SchemaNode
}

/** Reads `value` against `spec.openRPC.components.schemas.NameInput`, walking `type`, `enum`, `required`,
 * `properties` and `additionalProperties` at each level: a required member missing, an unknown member, or any
 * member of the wrong type or outside its enum, is a caller error.
 *
 * Returns a copy, and reads each declared member once to make it. `name()` composes from the copy alone, so a
 * getter that changes its answer cannot pass this check with one value and be composed with another. */
function readNameInput(value: unknown): NameInput {
  const walk = (node: SchemaNode, at: unknown): unknown => {
    const bad = (): never => {
      throw new TypeError("not a NameInput")
    }
    let taken = at
    if (node.type === "object") {
      if (!isObject(at)) return bad()
      const properties = node.properties ?? {}
      if (node.additionalProperties === false && Object.keys(at).some((key) => !Object.hasOwn(properties, key))) bad()
      const copy: Bag = {}
      for (const [key, member] of Object.entries(properties)) if (Object.hasOwn(at, key)) copy[key] = walk(member, at[key])
      for (const key of node.required ?? []) if (!Object.hasOwn(copy, key)) bad()
      taken = copy
    } else if (node.type === "string" || node.type === "boolean") {
      if (typeof at !== node.type) return bad()
    } else {
      throw new SpecIntegrityError(`NameInput schema declares a type this reader does not know: ${String(node.type)}`)
    }
    if (node.enum !== undefined && !node.enum.includes(taken)) bad()
    return taken
  }
  return walk(nameInputSchema(), value) as NameInput
}

/** Composes the parts of an identifier; a refusal is a returned value, never an exception. An argument
 * outside the `NameInput` schema is a caller error: it throws a `TypeError` whose message starts
 * `not a NameInput`. */
export function name(input: NameInput): NameResult {
  input = readNameInput(input)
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

  // Each field is checked before the pieces are joined: the joined locator no longer says which field a
  // separator came from, so `build()` cannot.
  const composed: Record<string, string | undefined> = {
    ecosystem: blockKey === "package" ? String(own(chosen, "ecosystem")) : undefined,
    name: String(own(chosen, "name")),
    version: on("version") ? datumOf("version") : undefined,
    subpath: on("subpath") ? datumOf("subpath") : undefined,
  }
  for (const [field, value] of Object.entries(composed)) {
    const declared = block.patterns?.[field]
    if (value !== undefined && declared !== undefined && !pattern(spec, declared).test(value)) return { refusal: "out-of-format" }
  }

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

/** The input a `describe()` result stands for (`naming.describe.roundtrip`): each flag on exactly when its datum
 * is present. */
function standsFor(described: Description): NameInput {
  const { type, package: pkg, folder, subpath } = described as { type: string; package?: Bag; folder?: Bag; subpath?: string }
  const use: Bag = { type }
  if (pkg?.version !== undefined) use.version = true
  if (subpath !== undefined) use.subpath = true
  if (folder?.origin !== undefined) use.origin = true
  const input: Bag = { use }
  if (pkg !== undefined) input.package = { ...pkg, published: true }
  if (folder !== undefined) input.folder = folder
  if (subpath !== undefined) input.subpath = subpath
  return input as unknown as NameInput
}

/** Reads the block an identifier was named through back from it, as verbatim substrings; `null` when it was not
 * named through one, or when `name()` would refuse the result, so whatever this returns, `name()` composes back. */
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
  return "refusal" in name(standsFor(result)) ? null : result
}
