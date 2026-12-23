// SPDX-License-Identifier: Apache-2.0
//
// What `spec.packageUrl` states and no vector can bind: a lone surrogate (a JSON vector cannot carry one),
// an operation name the package does not implement, the `readBack` property over the vector corpus, and the
// orderings and size bounds an implementation can get wrong while every vector passes.

import assert from "node:assert/strict"
import { test } from "node:test"
import { loadSpec, parse, SpecVersionError } from "../src/index.ts"
import { assertImplemented } from "../src/validators.ts"

const spec = loadSpec()

for (const [where, input] of [
  ["name", "ref:pkg:npm/a\uD800@1"],
  ["version", "ref:pkg:npm/a@1\uDC00"],
  ["namespace", "ref:pkg:npm/\uD800/a@1"],
  ["qualifier value", "ref:pkg:npm/a@1?x=\uD800"],
  ["subpath", "ref:pkg:npm/a@1/b\uD800"],
  ["name, unversioned", "ref:pkg:npm/\uDFFF"],
] as const) {
  test(`package-url: a lone surrogate in the ${where} is malformed`, () => {
    const result = parse(input)
    assert.equal(result.status, "malformed")
    assert.equal(result.part, "locator")
  })
}

test("package-url: a paired surrogate is one character, not two lone ones", () => {
  assert.equal(parse("ref:pkg:npm/\u{1F600}@1").canonical, "pkg:npm/%F0%9F%98%80@1")
})

test("package-url: an operation the package does not implement is refused as a version mismatch", () => {
  const altered = structuredClone(spec)
  altered.packageUrl.types = { npm: { name: [{ op: "constructor" }] } }
  assert.throws(() => assertImplemented(altered), SpecVersionError)
})

for (const [name, input, canonical] of [
  ["an encoded byte order mark is kept", "ref:pkg:npm/%EF%BB%BFa@1", "pkg:npm/%EF%BB%BFa@1"],
  ["qualifiers sort by key, not by the joined pair", "ref:pkg:npm/a@1?a-b=1&a=2", "pkg:npm/a@1?a=2&a-b=1"],
  ["a ? inside the subpath is raw text", "ref:pkg:npm/a@1/b?c=d", "pkg:npm/a@1#b%3Fc%3Dd"],
  ["an encoded dot segment in the subpath is a file name", "ref:pkg:npm/a@1/%2e%2e", "pkg:npm/a@1#%252e%252e"],
  ["a type named like a member of Object has no row", "ref:pkg:constructor/A@1", "pkg:constructor/A@1"],
] as const) {
  test(`package-url: ${name}`, () => {
    assert.equal(parse(input).canonical, canonical)
  })
}

test("package-url: every canonical form in the vectors reads back as itself", () => {
  let checked = 0
  for (const vector of spec.vectors.parse as { input: string }[]) {
    const { type, canonical } = parse(vector.input)
    if (type !== "pkg" || canonical === undefined) continue
    const [head = "", subpath] = canonical.slice("pkg:".length).split("#")
    const locator = subpath === undefined ? head : `${head}/${subpath.split("/").map(decodeURIComponent).join("/")}`
    assert.equal(parse(`ref:pkg:${locator}`).canonical, canonical, vector.input)
    checked += 1
  }
  assert.ok(checked > 0)
})

// The exact status is asserted per shape: the reader turns any thrown error into `malformed`, so an overflow
// would hide behind a looser check. Time is measured, because a test timeout cannot stop a synchronous call.
test("package-url: a very long locator of each shape is read in linear time", () => {
  const size = 200_000
  const keys = Array.from({ length: size / 4 }, (_, index) => `k${index}=v`).join("&")
  for (const [shape, input, expected] of [
    ["leading slashes", `ref:pkg:${"/".repeat(size)}npm/a@1`, "ok"],
    ["namespace segments", `ref:pkg:npm/${"a/".repeat(size)}a@1`, "ok"],
    ["raw @ in the version", `ref:pkg:npm/a@1${"@".repeat(size)}`, "malformed"],
    ["segments opening on @", `ref:pkg:npm/a${"/@".repeat(size)}`, "malformed"],
    ["qualifier keys", `ref:pkg:npm/a@1?${keys}`, "ok"],
    ["escapes", `ref:pkg:npm/${"%41".repeat(size)}@1`, "ok"],
    ["collapsed runs", `ref:pkg:pypi/${"-_.".repeat(size)}a@1`, "ok"],
    ["subpath segments", `ref:pkg:npm/a@1${"/b".repeat(size)}`, "ok"],
  ] as const) {
    const began = performance.now()
    assert.equal(parse(input).status, expected, shape)
    const elapsed = performance.now() - began
    assert.ok(elapsed < 2_000, `${shape} took ${Math.round(elapsed)} ms`)
  }
})
