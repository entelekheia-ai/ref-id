// SPDX-License-Identifier: Apache-2.0
//
// The one registry that maps a NAME the spec uses to behaviour: the owning validators (by
// `dispatch.<type>.validator`), the ways a delegated string is formed (by `dispatch.<type>.delegate`),
// the refinement range constraints (by `refinements.<key>.range`), the Package URL operations (by
// `packageUrl.types.<type>.<part>.op`), and the policies this package implements (`unknownKey`,
// `repeatedKey`). A validator or delegate name the spec uses and this file
// does not know degrades to `uncovered`; a range, operation or policy name it does not know is a
// version mismatch and is refused loudly, because silently skipping a constraint is the drift the guardrail
// forbids.

import { versionCut } from "./cut.ts"
import { FIELD, PAIR, pattern } from "./grammar.ts"
import { SpecVersionError, type PackageUrlStep, type RefIdSpec } from "./spec.ts"

export type Validation = { ok: true; canonical?: string } | { ok: false }

type DispatchEntry = RefIdSpec["dispatch"][string]

const validators: Record<string, (spec: RefIdSpec, entry: DispatchEntry, delegated: string) => Validation> = {
  "package-url": (spec, _entry, delegated) => {
    const canonical = readPackageUrl(spec, delegated)
    return canonical === undefined ? { ok: false } : { ok: true, canonical }
  },
  "declared-name": (spec, entry, delegated) => ({ ok: pattern(spec, entry.pattern ?? "").test(delegated) }),
  // A number whose shape is right and whose check digit is wrong is a typo, not an identifier — and it
  // is the one error a pattern cannot see. Both registered schemes reduce to the same weighted sum, so
  // one function serves them; neither adds a dependency, which the portability guardrail requires.
  "check-digit": (spec, entry, delegated) => ({
    ok: pattern(spec, entry.pattern ?? "").test(delegated) && checkDigitHolds(delegated),
  }),
}

/** `packageUrl.operations`, by the name `packageUrl.types` uses. */
const operations: Record<string, (value: string, step: PackageUrlStep) => string> = {
  lowercase: (value) => asciiLowercase(value),
  collapse: (value, step) => {
    const characters = new Set(step.characters)
    let out = ""
    let inRun = false
    for (const character of value) {
      const collapses = characters.has(character)
      if (!collapses) out += character
      else if (!inRun) out += step.to ?? ""
      inRun = collapses
    }
    return out
  },
}

/** A to Z only: the runtimes ship different Unicode tables, so the language's own folding is not the rule. */
function asciiLowercase(value: string): string {
  return value.replace(/[A-Z]+/g, (run) => run.toLowerCase())
}

/** A locator holding one of these has no UTF-8 encoding. */
const LONE_SURROGATE = /\p{Surrogate}/u

const encoder = new TextEncoder()

/** A character of `literal` stays; every other octet of the UTF-8 is written `%XX`. */
function percentEncode(literal: ReadonlySet<string>, value: string): string {
  let out = ""
  for (const octet of encoder.encode(value)) {
    const character = String.fromCharCode(octet)
    out += literal.has(character) ? character : `%${octet.toString(16).toUpperCase().padStart(2, "0")}`
  }
  return out
}

/** A segment a path reader would take for a move rather than a name. */
function isDotSegment(segment: string): boolean {
  return segment === "." || segment === ".."
}

/**
 * The canonical spelling of a Package URL under `spec.packageUrl`, or `undefined` when the locator cannot
 * be read. The steps are the specification's, in its order; every table and pattern is read from it.
 */
function readPackageUrl(spec: RefIdSpec, delegated: string): string | undefined {
  const rules = spec.packageUrl
  const typePattern = pattern(spec, rules.type)
  const keyPattern = pattern(spec, rules.qualifierKey)
  if (LONE_SURROGATE.test(delegated)) return undefined
  const neverRaw = rules.neverRaw.map(([first, last]) => [Number.parseInt(first, 16), Number.parseInt(last, 16)] as const)
  for (const character of delegated) {
    const code = character.codePointAt(0) ?? 0
    if (neverRaw.some(([first, last]) => first <= code && code <= last)) return undefined
  }
  // The delegated string is the type-prefixed one; the rule reads what follows the prefix.
  const start = delegated.indexOf(FIELD) + 1
  const locator = delegated.slice(start)

  const cut = versionCut(locator)
  const end = cut !== undefined && cut.slash >= 0 ? cut.slash : locator.length
  const body = locator.slice(0, end)
  const question = body.indexOf("?")
  const pathEnd = question < 0 ? body.length : question
  if (cut !== undefined && cut.at > pathEnd) return undefined
  const rawVersion = cut === undefined ? undefined : body.slice(cut.at + 1, pathEnd)
  if (rawVersion !== undefined && (rawVersion === "" || rawVersion.includes("@"))) return undefined

  const remainder = body.slice(0, cut === undefined ? pathEnd : cut.at)
  let from = 0
  while (remainder[from] === "/") from += 1
  const pieces = remainder.slice(from).split("/")
  const rawType = pieces[0] ?? ""
  const rawName = pieces.length < 2 ? "" : (pieces.at(-1) ?? "")
  if (!typePattern.test(rawType) || rawName === "" || rawName.startsWith("@")) return undefined

  try {
    // `decodeURIComponent` is the strict reading: it throws on a `%` without two hexadecimal digits and on
    // octets that are not well-formed UTF-8, overlong forms and encoded surrogates included.
    let namespace = pieces.slice(1, -1).filter((segment) => segment !== "").map(decodeURIComponent)
    let name = decodeURIComponent(rawName)
    let version = rawVersion === undefined ? undefined : decodeURIComponent(rawVersion)
    if (namespace.some((segment) => segment.includes("/") || isDotSegment(segment)) || isDotSegment(name)) return undefined

    const qualifiers = new Map<string, string>()
    for (const piece of question < 0 ? [] : body.slice(question + 1).split("&")) {
      if (piece === "") continue
      const equals = piece.indexOf(PAIR)
      if (equals < 0 || !keyPattern.test(piece.slice(0, equals))) return undefined
      const key = asciiLowercase(piece.slice(0, equals))
      const value = decodeURIComponent(piece.slice(equals + 1))
      if (value === "") continue
      if (qualifiers.has(key)) return undefined
      qualifiers.set(key, value)
    }

    const subpath = locator.slice(end + 1).split("/").filter((segment) => segment !== "")
    if (subpath.some(isDotSegment)) return undefined

    const type = asciiLowercase(rawType)
    const row = Object.hasOwn(rules.types, type) ? rules.types[type] : undefined
    const apply = (steps: PackageUrlStep[] | undefined, value: string): string =>
      (steps ?? []).reduce((result, step) => operations[step.op]?.(result, step) ?? result, value)
    namespace = namespace.map((segment) => apply(row?.namespace, segment))
    name = apply(row?.name, name)
    if (version !== undefined) version = apply(row?.version, version)

    const literal = new Set(rules.literal)
    const encode = (value: string): string => percentEncode(literal, value)
    let out = `${delegated.slice(0, start)}${type}/${namespace.map((segment) => `${encode(segment)}/`).join("")}${encode(name)}`
    if (version !== undefined) out += `@${encode(version)}`
    if (qualifiers.size > 0) {
      // The keys are ASCII, so the default order is their byte order.
      out += `?${[...qualifiers.keys()].sort().map((key) => `${key}${PAIR}${encode(qualifiers.get(key) ?? "")}`).join("&")}`
    }
    if (subpath.length > 0) out += `#${subpath.map(encode).join("/")}`
    return out
  } catch {
    return undefined
  }
}

/**
 * The check digit of a registered article number.
 *
 * A ten-character book number weights its digits 10..1 and is correct when the sum is divisible by
 * eleven, which is why its last character may be `X` for the value ten. Every other length is a GS1
 * trade item number: the digits before the last are weighted 3 and 1 alternately from the right, and the
 * last is whatever brings the total up to a multiple of ten.
 */
function checkDigitHolds(value: string): boolean {
  if (value.length === 10) {
    const weighted = [...value].reduce((sum, char, index) => sum + (char === "X" ? 10 : Number(char)) * (10 - index), 0)
    return weighted % 11 === 0
  }
  const digits = [...value].map(Number)
  const declared = digits.at(-1)
  const weighted = digits
    .slice(0, -1)
    .reverse()
    .reduce((sum, digit, index) => sum + digit * (index % 2 === 0 ? 3 : 1), 0)
  return (10 - (weighted % 10)) % 10 === declared
}

/** How `dispatch.<type>.delegate` forms the delegated string, and whether a producer may pass the format's own scheme back in. */
const delegators: Record<string, { form: (type: string, locator: string) => string; foldsType: boolean }> = {
  "type-prefixed": { form: (type, locator) => `${type}${FIELD}${locator}`, foldsType: true },
  verbatim: { form: (_type, locator) => locator, foldsType: false },
}

/** The constraints a refinement may declare beyond its pattern, by the name `refinements.<key>.range` uses. */
const ranges: Record<string, (value: string, boundSeparator: string) => boolean> = {
  ascending: (value, boundSeparator) => {
    const bounds = value.split(boundSeparator).map(Number)
    return bounds.length < 2 || (bounds[0] ?? 0) <= (bounds[1] ?? 0)
  },
}

/** The policies this package implements, by the name the spec declares them under. */
const policies = { unknownKey: "carry-through", repeatedKey: "malformed" } as const

const policiesChecked = new WeakSet<RefIdSpec>()

/** Refuses a spec whose declared policies, range names or operation names are ones this package does not implement. */
export function assertImplemented(spec: RefIdSpec): void {
  if (policiesChecked.has(spec)) {
    return
  }
  const declared: [string, string | undefined][] = [
    ["grammar.state.unknownKey", spec.grammar.state.unknownKey],
    ["unknownRefinement", spec.unknownRefinement],
    ["grammar.state.repeatedKey", spec.grammar.state.repeatedKey],
    ["grammar.fragment.repeatedKey", spec.grammar.fragment.repeatedKey],
  ]
  for (const [field, value] of declared) {
    const implemented = field.endsWith("repeatedKey") ? policies.repeatedKey : policies.unknownKey
    if (value !== implemented) {
      throw new SpecVersionError(`spec.${field} declares ${JSON.stringify(value)}; this package implements only ${JSON.stringify(implemented)}`)
    }
  }
  for (const [key, refinement] of Object.entries(spec.refinements)) {
    if (refinement.range !== undefined && !Object.hasOwn(ranges, refinement.range)) {
      throw new SpecVersionError(`spec.refinements.${key}.range declares ${JSON.stringify(refinement.range)}, which this package does not implement`)
    }
    if (refinement.maximum !== undefined) {
      resolveMaximum(spec, refinement.maximum, key)
    }
  }
  for (const [type, row] of Object.entries(spec.packageUrl.types)) {
    for (const [field, steps] of Object.entries(row)) {
      for (const { op } of steps) {
        if (!Object.hasOwn(operations, op)) {
          throw new SpecVersionError(`spec.packageUrl.types.${type}.${field} declares the operation ${JSON.stringify(op)}, which this package does not implement`)
        }
      }
    }
  }
  policiesChecked.add(spec)
}

/** The string handed to the validator, or undefined when the type is not dispatched or its delegate mode is unknown here. */
export function delegatedString(spec: RefIdSpec, type: string, locator: string): string | undefined {
  const entry = Object.hasOwn(spec.dispatch, type) ? spec.dispatch[type] : undefined
  const delegator = entry ? delegators[entry.delegate] : undefined
  return delegator ? delegator.form(type, locator) : undefined
}

/** True when a producer may pass the intact format string (`pkg:npm/x`) as the locator of this type. */
export function foldsType(spec: RefIdSpec, type: string): boolean {
  const entry = Object.hasOwn(spec.dispatch, type) ? spec.dispatch[type] : undefined
  return entry ? (delegators[entry.delegate]?.foldsType ?? false) : false
}

/** Runs the owning validator, or undefined when the spec names one this package does not implement. */
export function validateLocator(spec: RefIdSpec, entry: DispatchEntry, delegated: string): Validation | undefined {
  const validator = validators[entry.validator]
  return validator ? validator(spec, entry, delegated) : undefined
}

/** True when the value satisfies the refinement's declared range constraint (or it declares none). */
export function rangeHolds(refinement: RefIdSpec["refinements"][string], value: string): boolean {
  if (refinement.range === undefined) {
    return true
  }
  const check = ranges[refinement.range]
  return check ? check(value, refinement.boundSeparator ?? "") : true
}

/**
 * Resolves a refinement's `maximum` — a JSON Pointer such as `/version/maximum` into the spec itself —
 * to the number it names. A pointer that does not resolve to a number is the specification declaring a
 * bound this package cannot back, refused loudly rather than silently treated as no bound at all.
 */
function resolveMaximum(spec: RefIdSpec, pointer: string, key: string): bigint {
  const segments = pointer.split("/").filter((segment) => segment.length > 0)
  let node: unknown = spec
  for (const segment of segments) {
    node = typeof node === "object" && node !== null ? (node as Record<string, unknown>)[segment] : undefined
  }
  if (typeof node !== "number") {
    throw new SpecVersionError(`spec.refinements.${key}.maximum points at ${JSON.stringify(pointer)}, which is not a number`)
  }
  return BigInt(node)
}

/**
 * True when every digit run inside the value is at most the refinement's declared `maximum` (or it
 * declares none). `refinements.lines`, `.item` and `.para` each point the same key, `/version/maximum`,
 * but the pointer is read generically rather than assuming that — the value is compared by `BigInt`
 * rather than `Number`, so a digit run many times longer than the bound never rounds into agreement
 * with it.
 */
export function withinMaximum(spec: RefIdSpec, key: string, refinement: RefIdSpec["refinements"][string], value: string): boolean {
  if (refinement.maximum === undefined) {
    return true
  }
  const bound = resolveMaximum(spec, refinement.maximum, key)
  const digitRuns = value.match(/[0-9]+/g) ?? []
  return digitRuns.every((run) => BigInt(run) <= bound)
}
