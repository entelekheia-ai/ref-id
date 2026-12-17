// SPDX-License-Identifier: Apache-2.0
//
// One subtest per entry of spec.vectors.name and spec.vectors.describe. A describe vector that carries
// `roundtrip` also feeds the NameInput derived from its result back through name(); that derivation is
// test code only (`naming.describe.roundtrip`).

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { describe, loadSpec, name } from "../src/index.ts"
import type { Description, NameInput } from "../src/index.ts"
import { installSpecSource } from "../src/spec.ts"

interface NameVector {
  name: string
  input: NameInput
  expect: { parts: unknown; observations: string[] } | { refusal: string }
}
interface DescribeVector {
  name: string
  identifier: string
  expect: Description | null
  roundtrip?: unknown
}

const spec = loadSpec()
const vectors = (spec as unknown as { vectors: { name: NameVector[]; describe: DescribeVector[] } }).vectors

function derive(d: Description): NameInput {
  const block = d.type === "package" ? d.package! : d.folder!
  const origin = d.type === "folder" ? d.folder!.origin : undefined
  const version = d.type === "package" ? d.package!.version : undefined
  const input: NameInput = {
    use: {
      type: d.type,
      version: version !== undefined,
      subpath: d.subpath !== undefined,
      origin: origin !== undefined,
    },
  }
  if (d.type === "package") input.package = { ...(block as { ecosystem: string; name: string }), ...(version !== undefined ? { version } : {}), published: true }
  else input.folder = block as { name: string; origin?: string }
  if (d.subpath !== undefined) input.subpath = d.subpath
  return input
}

test("name: every vector's result holds", async (t) => {
  for (const vector of vectors.name) {
    await t.test(vector.name, () => {
      assert.deepEqual(name(vector.input), vector.expect)
    })
  }
})

test("describe: every vector's result and round trip hold", async (t) => {
  for (const vector of vectors.describe) {
    await t.test(vector.name, () => {
      assert.deepEqual(describe(vector.identifier), vector.expect)
      if (vector.roundtrip !== undefined && vector.expect !== null) {
        const named = name(derive(vector.expect))
        assert.ok("parts" in named, `round trip refused: ${JSON.stringify(named)}`)
        assert.deepEqual(named.parts, vector.roundtrip)
      }
    })
  }
})

test("name: an argument outside the NameInput schema throws, never refuses", () => {
  const outside: unknown[] = [
    { folder: {}, use: { type: "folder" } },
    { folder: { name: null }, use: { type: "folder" } },
    { package: { ecosystem: "npm", published: true }, use: { type: "package" } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: { type: "package", version: "yes" } },
    { package: { ecosystem: "npm", name: "x", published: "true" }, use: { type: "package" } },
    { folder: { name: "x" } },
    null,
    [],
    { folder: { name: "x" }, use: { type: "folder" }, extra: 1 },
    { folder: { name: "x", extra: 1 }, use: { type: "folder" } },
    { package: { ecosystem: "npm", name: "x", published: true, extra: 1 }, use: { type: "package" } },
    { folder: { name: "x" }, use: { type: "folder", extra: true } },
    { folder: { name: "x" }, use: { type: "other" } },
    { package: { ecosystem: "npm", name: ["x"], published: true }, use: { type: "package" } },
    { package: { ecosystem: 1, name: "x", published: true }, use: { type: "package" } },
    { package: { ecosystem: "npm", name: "x", version: 1, published: true }, use: { type: "package" } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: { type: "package", version: "yes" } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: { type: "package", subpath: 1 } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: { type: "package", origin: "yes" } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: { type: 1 } },
    { package: { ecosystem: "npm", name: "x", published: true }, use: 1 },
    { package: "x", use: { type: "package" } },
    { folder: "x", use: { type: "folder" } },
    { folder: { name: "x", origin: 1 }, use: { type: "folder" } },
    { folder: { name: "x" }, subpath: 1, use: { type: "folder" } },
  ]
  for (const input of outside) {
    assert.throws(
      () => name(input as NameInput),
      (error) => error instanceof TypeError && error.message.startsWith("not a NameInput"),
      JSON.stringify(input),
    )
  }
})

test("parse-lines --name: a line outside the schema prints the threw line, goes on, and exits 1", () => {
  const lines = [
    JSON.stringify({ folder: {}, use: { type: "folder" } }),
    JSON.stringify({ folder: { name: "docs" }, use: { type: "folder" } }),
  ]
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "parse-lines.ts", "--name"], {
    input: lines.join("\n") + "\n",
    encoding: "utf8",
    cwd: new URL("..", import.meta.url),
  })
  const out = run.stdout.trim().split("\n")
  assert.equal(out[0], '{"threw":"not a NameInput"}')
  assert.match(out[1]!, /^\{"observations":\[\],"parts":/)
  assert.equal(run.status, 1)
})

test("parse-lines --name: a line that is not JSON, not an object or nested too deep prints the threw line and goes on", () => {
  const lines = ["not json", "null", "[]", "[".repeat(200000), JSON.stringify({ folder: { name: "docs" }, use: { type: "folder" } })]
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "parse-lines.ts", "--name"], {
    input: lines.join("\n") + "\n",
    encoding: "utf8",
    cwd: new URL("..", import.meta.url),
    maxBuffer: 1 << 26,
  })
  const out = run.stdout.trim().split("\n")
  assert.deepEqual(out.slice(0, 4), Array(4).fill('{"threw":"not a NameInput"}'))
  assert.match(out[4]!, /^\{"observations":\[\],"parts":/)
  assert.equal(run.status, 1)
})

test("name: a spec without the NameInput schema is a broken install, not a caller error", () => {
  const real = loadSpec()
  const broken = { ...real, openRPC: { ...(real as unknown as { openRPC: object }).openRPC, components: { schemas: {} } } }
  installSpecSource(() => broken as unknown as typeof real)
  try {
    assert.throws(
      () => name({ folder: { name: "x" }, use: { type: "folder" } }),
      (error) => !(error instanceof TypeError) && error instanceof Error,
    )
  } finally {
    installSpecSource(() => real)
  }
})
