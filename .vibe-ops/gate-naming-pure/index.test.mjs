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
    "const { env } = process", 'const home = process?.env', 'const home = process["env"]', 'const s = `a ${fetch("x")} b`', 'const s = `https://${1}`; fetch(s)', 'import {\n  get,\n} from "node:http"', "export const settings = { ...process.env }", "const args = [...process.argv]", 'const r = window.fetch("x")', 'import "node:fs"' ],
  "name.rs": ["use std::fs;", "use std::{collections::HashMap, net::TcpStream};", 'fn f() { std::process::Command::new("git"); }', "use reqwest::Client;", 'const T: &str = include_str!("x");', "use std::{collections::{HashMap, HashSet}, fs, path::Path};", 'fn f() { reqwest::blocking::get("u"); }', "pub(crate) use reqwest::Client;", 'fn f() { fs::read_to_string("x"); }', "fn f(p: &std::path::Path) -> bool { p.exists() }", "use {reqwest::Client, std::fmt};", 'fn f() { ::reqwest::blocking::get("u"); }', 'const H: &str = env!("HOME");', '/* a /* " */ */ use reqwest::Client;' ],
  "naming.py": ["import subprocess", "import typing, os", "from pathlib import Path", "    import socket", 'text = open("x").read()', '__import__("os")', 'text = f"{open(p).read()}"', "if True: import os", "x = 1; import os", 's = f"{n:#x}"; open(p)', `s = f"{x:'>10}"; open(p)`, 's = f"{x:{open(p).read()}}"', 's = f"\\{open(p).read()}"', 's = f"{x[1:2]}"; open(p)' ],
  "Naming.swift": ["import Network", "let files = FileManager.default", 'let text = try String(contentsOf: url)', "let session = URLSession.shared", "let run = Process()", "let home = NSHomeDirectory()", "let text = try String.init(contentsOf: url)", 'let s = "\\(FileManager.default.currentDirectoryPath)"', "internal import Network", "let a = CommandLine.arguments", "import Foundation; import Network", '/* a /* """ */ */ let f = FileManager.default' ],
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
  "naming.ts": ['// import { readFileSync } from "node:fs"', '/* fetch("x") and\n process.env */', 'const url = "https://example.com/fetch"', 'import { parse as again } from "./parse.ts"', "const processed = 1", 'const l = Array.from("abc")', "const s = `cannot fetch ${1} from 'x'`", `const s = "read from 'x'"`, 'export const kind = "folder"', 'export interface X { type: "package" }', 'export const kind: "folder" = "folder"', "const x = spec.process" ],
  "name.rs": ["// use std::fs;", 'const S: &str = "std::fs::read";', "use std::collections::HashMap;", "fn quote() -> char { '\"' }", "use std::{collections::{HashMap, HashSet}, fmt};", "fn f<'a>(s: &'a str) -> usize { str::len(s) + usize::MAX }", "fn f() { Vec::<u8>::new(); }", "use std::fmt; impl fmt::Display for X {}", "use std::collections::hash_map; fn f() { hash_map::Entry::x; }", "use std::mem; fn f() { mem::take(x); }"],
  "naming.py": ["# import os", '"""open(x) and\nimport os"""', "from .types import Named as N", "reopen(1)", 's = f"{{open(x)}} {1}"', 's = "{open(x)}"', 's = f"{x:open(y)}"', 's = f"{x!r:>{w}} {{open(x)}}"' ],
  "Naming.swift": ["// FileManager.default", 'let s = "URLSession"', "list.append(contentsOf: other)", "let processed = 1", 'let s = "no Process here \\(1)"' ],
}
for (const [name, misses] of Object.entries(NEAR_MISSES)) {
  for (const miss of misses) {
    test(`near-miss: ${name} passes with: ${miss.split("\n")[0]}`, async () => {
      assert.deepEqual((await withDecoy(name, miss)).findings, [])
    })
  }
}

test("the line of a finding inside a multi-line import is the line the import opens on", async () => {
  const { findings, line } = await withDecoy("naming.ts", '\n\nimport {\n  get,\n} from "node:http"')
  assert.deepEqual(findings.map((finding) => finding.line), [line + 2])
})

test("code after a triple-quoted f-string with a format spec is still read", async () => {
  const { findings, line } = await withDecoy("naming.py", 'text = f"""\n{n:#x}\n"""\nimport subprocess\nx = open(p)')
  assert.deepEqual(findings.map((finding) => finding.line), [line + 3, line + 4])
})

test("near-miss: code after a string holding // is still read", async () => {
  assert.equal((await withDecoy("naming.ts", 'const u = "https://a"; fetch(u)')).findings.length, 1)
})

test("near-miss: a module the gate names and the tree lacks is a finding, never a skip", async () => {
  const outcome = await gate.run({ repoRoot: REPO_ROOT, files: [], options: { modules: ["gone.ts"] } })
  assert.match(outcome.findings[0].evidence, /absent from the tree/)
  assert.equal(outcome.skipped, undefined)
})
