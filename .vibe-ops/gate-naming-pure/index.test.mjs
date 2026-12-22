// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import gate from "./index.mjs"

const REPO_ROOT = new URL("../..", import.meta.url).pathname
const REAL = {
  "naming.ts": "packages/ref-id/src/naming.ts",
  "name.rs": "crates/ref-id/src/name.rs",
  "naming.py": "python/src/ref_id/naming.py",
  "Naming.swift": "Sources/RefId/Naming.swift",
}

/** Runs the gate over one real module with `added` appended after its last line: a decoy only the addition can fail. */
async function withDecoy(name, added) {
  const root = await mkdtemp(path.join(tmpdir(), "gate-naming-pure-"))
  try {
    const real = await readFile(path.join(REPO_ROOT, REAL[name]), "utf8")
    await writeFile(path.join(root, name), `${real}\n${added}\n`)
    const { findings } = await gate.run({ repoRoot: root, files: [], options: { modules: [name] } })
    return { findings, line: real.split("\n").length + 1 }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test("the four modules of this worktree produce zero findings", async () => {
  assert.deepEqual(await gate.run({ repoRoot: REPO_ROOT, files: [], options: {} }), { findings: [], examined: 4 })
})

const DECOYS = {
  "naming.ts": [
    'import { readFileSync } from "node:fs"',
    'import "node:child_process"',
    'export { get } from "https"',
    'const later = await import("./x.ts")',
    'const reply = fetch("https://example.com")',
    "const home = process.env.HOME",
  ],
  "name.rs": ["use std::fs;", "use std::{collections::HashMap, net::TcpStream};", 'fn f() { std::process::Command::new("git"); }', "use reqwest::Client;", 'const T: &str = include_str!("x");'],
  "naming.py": ["import subprocess", "import typing, os", "from pathlib import Path", "    import socket", 'text = open("x").read()', '__import__("os")'],
  "Naming.swift": ["import Network", "let files = FileManager.default", 'let text = try String(contentsOf: url)', "let session = URLSession.shared", "let run = Process()"],
}
for (const [name, decoys] of Object.entries(DECOYS)) {
  for (const decoy of decoys) {
    test(`fires naming-reaches-io on ${name} with: ${decoy.trim()}`, async () => {
      const { findings, line } = await withDecoy(name, decoy)
      assert.ok(findings.length >= 1, "the decoy passed")
      for (const finding of findings) assert.deepEqual([finding.rule, finding.file, finding.line], ["naming-reaches-io", name, line])
    })
  }
}

const NEAR_MISSES = {
  "naming.ts": ['// import { readFileSync } from "node:fs"', '/* fetch("x") and\n process.env */', 'const url = "https://example.com/fetch"', 'import { parse as again } from "./parse.ts"', "const processed = 1"],
  "name.rs": ["// use std::fs;", 'const S: &str = "std::fs::read";', "use std::collections::HashMap;", "fn quote() -> char { '\"' }"],
  "naming.py": ["# import os", '"""open(x) and\nimport os"""', "from .types import Named as N", "reopen(1)"],
  "Naming.swift": ["// FileManager.default", 'let s = "URLSession"', "list.append(contentsOf: other)", "let processed = 1"],
}
for (const [name, misses] of Object.entries(NEAR_MISSES)) {
  for (const miss of misses) {
    test(`near-miss: ${name} passes with: ${miss.split("\n")[0]}`, async () => {
      assert.deepEqual((await withDecoy(name, miss)).findings, [])
    })
  }
}

test("near-miss: code after a string holding // is still read", async () => {
  assert.equal((await withDecoy("naming.ts", 'const u = "https://a"; fetch(u)')).findings.length, 1)
})

test("near-miss: a module the gate names and the tree lacks is a finding, never a skip", async () => {
  const outcome = await gate.run({ repoRoot: REPO_ROOT, files: [], options: { modules: ["gone.ts"] } })
  assert.match(outcome.findings[0].evidence, /absent from the tree/)
  assert.equal(outcome.skipped, undefined)
})
