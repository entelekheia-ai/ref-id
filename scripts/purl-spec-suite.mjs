#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The purl-spec suite, pinned under spec/conformance/purl-spec/, held against the `packageUrl` rule.
 *
 * The rule departs from the standard on purpose (`packageUrl.departures`), so the suite is not expected to pass
 * whole. Every case that answers differently is listed with its reason in
 * spec/conformance/purl-spec-deviations.json. An unlisted deviation fails, and so does a listed one that no longer
 * happens. It runs the TypeScript reference alone: the differential runs the same inputs through every implementation
 * and holds them to one answer.
 *
 *   node scripts/purl-spec-suite.mjs
 */
import { execFileSync } from "node:child_process"
import { globSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SUITE = join(ROOT, "spec/conformance/purl-spec/tests")
const literal = new Set(JSON.parse(readFileSync(join(ROOT, "spec/ref-id.json"), "utf8")).packageUrl.literal)

const encode = (text) =>
  [...Buffer.from(text)].map((byte) => (literal.has(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)).join("")
const path = (text) => (text ?? "").split("/").filter(Boolean).map(encode).join("/")

/** A Package URL from a case's decoded components, by the standard's own build order. */
function compose({ type, namespace, name, version, qualifiers, subpath }) {
  let out = `pkg:${type ?? ""}/${namespace ? `${path(namespace)}/` : ""}${encode(name ?? "")}`
  if (version) out += `@${encode(version)}`
  const pairs = Object.entries(qualifiers ?? {}).filter(([, value]) => value)
  if (pairs.length > 0) out += `?${pairs.sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}=${encode(value)}`).join("&")}`
  return subpath ? `${out}#${path(subpath)}` : out
}

/** The same Package URL as an identifier: the subpath follows a / and is raw. Null when it has no spelling here. */
function asIdentifier(purl) {
  if (!purl.startsWith("pkg:")) return `ref:${purl}`
  const [head, ...rest] = purl.split("#")
  if (rest.length === 0) return `ref:${head}`
  // Without a version nothing separates the name from a path (dispatch.pkg.corpus).
  if (!/[^/]@/.test(head)) return null
  return `ref:${head}/${decodeURIComponent(rest.join("#"))}`
}

const cases = globSync("**/*-test.json", { cwd: SUITE }).sort().flatMap((file) =>
  JSON.parse(readFileSync(join(SUITE, file), "utf8")).tests.map((test) => {
    const purl = typeof test.input === "string" ? test.input : compose(test.input)
    const { expected_output: output } = test
    const expected = test.expected_failure ? "malformed" : typeof output === "string" ? output : compose(output)
    return { id: test.test_case_id, input: asIdentifier(purl), purl, expected }
  }),
)

/** Every input of the suite that has a spelling as an identifier. */
export const purlSpecInputs = () => cases.flatMap(({ input }) => (input === null ? [] : [input]))

export function deviations() {
  const written = cases.filter(({ input }) => input !== null)
  const answers = execFileSync("node", ["--experimental-strip-types", "packages/ref-id/parse-lines.ts", "--canonical"], {
    cwd: ROOT,
    input: `${written.map(({ input }) => input).join("\n")}\n`,
    encoding: "utf8",
  }).trim().split("\n").map((line) => JSON.parse(line))
  if (answers.length !== written.length) throw new Error(`${answers.length} answers for ${written.length} cases`)
  const answer = new Map(written.map((one, i) => [one, answers[i].canonical ?? answers[i].status]))
  return cases.flatMap((one) => {
    const got = answer.get(one) ?? "no spelling"
    return got === one.expected ? [] : [{ id: one.id, purl: one.purl, expected: one.expected, got }]
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const listed = JSON.parse(readFileSync(join(ROOT, "spec/conformance/purl-spec-deviations.json"), "utf8"))
  const known = new Map(Object.values(listed).flatMap((group) => Object.entries(group.cases)))
  const found = deviations()
  let failures = 0
  for (const { id, purl, expected, got } of found) {
    if (known.get(id) === got) continue
    failures += 1
    console.error(`${id}: ${purl}\n  expected ${expected}, got ${got}${known.has(id) ? `, listed as ${known.get(id)}` : ""}`)
  }
  const now = new Set(found.map(({ id }) => id))
  for (const id of known.keys()) {
    if (now.has(id)) continue
    failures += 1
    console.error(`${id}: listed as a deviation and no longer one`)
  }
  console.log(`purl-spec: ${cases.length} cases, ${found.length} deviations, ${failures} unlisted or stale`)
  process.exitCode = failures === 0 ? 0 : 1
}
