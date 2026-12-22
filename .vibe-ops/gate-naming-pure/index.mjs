// SPDX-License-Identifier: Apache-2.0
/**
 * Hold the modules of `name()` and `describe()` to their promise: they reach no disk, network, process or
 * environment.
 *
 * Both functions are declared pure (`spec.naming.description`): they verify no fact, and gathering facts is the
 * caller's work. An import is how that promise breaks unnoticed, because every suite stays green with one.
 *
 * TWO CHECKS PER LANGUAGE, BECAUSE EITHER ALONE MISSES A HALF. Imports are held to a short list of what each module may
 * name, so a library nobody listed is refused without this file knowing it. Uses are held to a list of refused
 * names, because Rust reaches `std::fs` by path, Swift reaches `FileManager` through the Foundation it already
 * imports, and `fetch` and `open` need no import at all.
 *
 * It reads the named modules alone, not what they import: `load_spec` reads the bundled specification from disk
 * in Node and Python by design. `scripts/check-browser-purity.mjs` walks the whole graph of the browser build.
 *
 * It stops an accident, not an adversary: comments and plain strings are blanked before reading, so prose about
 * `node:fs` is not a finding, and code hidden in a string is not found.
 *
 * A module named here and absent from the tree is a finding, never a skip.
 *
 * Options: `modules` (paths relative to the repository; default the four implementations').
 */
import { readFileSync } from "node:fs"
import path from "node:path"

const RULE = "naming-reaches-io"
const DEFAULT_MODULES = [
  "packages/ref-id/src/naming.ts",
  "crates/ref-id/src/name.rs",
  "python/src/ref_id/naming.py",
  "Sources/RefId/Naming.swift",
]

const C_COMMENT = String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`
const DOUBLE = String.raw`"(?:\\[\s\S]|[^"\\])*"`
const SINGLE = String.raw`'(?:\\[\s\S]|[^'\\\n])*'`

// `noise`: what is blanked before uses are read. `imports`: each capture is a module the file names, read after
// the same blanking except in TypeScript, where an import names its module in a string (`importsInStrings`). `allowed`: the modules it may name.
const LANGUAGES = {
  ".ts": {
    comment: new RegExp(`(${DOUBLE}|${SINGLE})|${C_COMMENT}`, "g"),
    string: new RegExp(`${DOUBLE}|${SINGLE}`, "g"),
    imports: /\b(?:from|import)\s*\(?\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']/g,
    importsInStrings: true,
    allowed: /^\.\.?\//,
    refused: /\b(?:fetch|require|XMLHttpRequest|WebSocket|Deno|Bun|localStorage)\b|\bprocess\s*\.|\bimport\s*\(|\bimport\.meta\b|\bglobalThis\b/g,
  },
  ".rs": {
    comment: new RegExp(`(${DOUBLE}|'(?:\\\\.|[^'\\\\])')|${C_COMMENT}`, "g"),
    string: new RegExp(`${DOUBLE}|'(?:\\\\.|[^'\\\\])'`, "g"),
    imports: /^\s*(?:pub\s+)?(?:use|extern\s+crate)\s+(?:::)?(\w+)/gm,
    allowed: /^(?:crate|self|super|serde_json|std)$/,
    // `std` is admitted as a root for its data types; the grouped form `use std::{fs, …}` is refused by its members.
    refused: /\bstd\s*::\s*(?:fs|net|process|env|io|os|thread)\b|\bstd\s*::\s*\{[^}]*\b(?:fs|net|process|env|io|os|thread)\b|\binclude(?:_str|_bytes)?\s*!|\bunsafe\b/g,
  },
  ".py": {
    comment: new RegExp(`("""[\\s\\S]*?"""|'''[\\s\\S]*?'''|${DOUBLE}|${SINGLE})|#[^\\n]*`, "g"),
    string: new RegExp(`"""[\\s\\S]*?"""|'''[\\s\\S]*?'''|${DOUBLE}|${SINGLE}`, "g"),
    imports: /^\s*(?:from\s+(\S+)\s+import\b|import\s+([^\n]+))/gm,
    allowed: /^(?:\.\w*|__future__|typing|dataclasses|collections\.abc)$/,
    refused: /(?<![\w.])(?:open|exec|eval|input|__import__)\s*\(/g,
  },
  ".swift": {
    comment: new RegExp(`(${DOUBLE})|${C_COMMENT}`, "g"),
    string: new RegExp(DOUBLE, "g"),
    imports: /^\s*(?:@\w+\s+)*import\s+(?:(?:struct|class|enum|func|protocol|typealias|var|let)\s+)?(\w+)/gm,
    allowed: /^Foundation$/,
    refused: /\b(?:FileManager|FileHandle|InputStream|OutputStream|URLSession|URLRequest|Process|ProcessInfo|Pipe|Bundle|UserDefaults|fopen|getenv)\b|\b(?:Data|String|NSData|NSString|NSDictionary|NSArray)\s*\(\s*contentsOf|\.write\s*\(\s*to/g,
  },
}

const lineAt = (text, index) => text.slice(0, index).split("\n").length
// Blanked, never removed, so every line number still names a line of the file.
const blank = (match) => match.replace(/[^\n]/g, " ")

export default {
  definition: {
    id: RULE,
    version: 1,
    summary: "the modules of name() and describe() reach no disk, network, process or environment, in any implementation",
    defaultPaths: DEFAULT_MODULES,
    fixable: false,
  },
  async run(ctx) {
    const modules = Array.isArray(ctx.options?.modules) ? ctx.options.modules : DEFAULT_MODULES
    const findings = []
    for (const file of modules) {
      const language = LANGUAGES[path.extname(file)]
      if (language === undefined) {
        findings.push({ rule: RULE, file, evidence: `${file} is named by this gate, which has no rule for its extension` })
        continue
      }
      let raw
      try {
        raw = readFileSync(path.join(ctx.repoRoot, file), "utf8")
      } catch {
        findings.push({ rule: RULE, file, evidence: `${file} is named by this gate and absent from the tree` })
        continue
      }
      const code = raw.replace(language.comment, (match, string) => (string === undefined ? blank(match) : match))
      const bare = code.replace(language.string, blank)
      for (const match of (language.importsInStrings ? code : bare).matchAll(language.imports)) {
        // Python names several modules in one statement: `import typing, os`.
        const named = (match.slice(1).find((group) => group !== undefined) ?? "").split(",").map((part) => part.trim().split(/\s+/)[0])
        for (const module of named) {
          if (language.allowed.test(module)) continue
          const line = lineAt(code, match.index + match[0].search(/\S/))
          findings.push({ rule: RULE, file, line, evidence: `imports \`${module}\`, which is not on the list this module may name` })
        }
      }
      for (const match of bare.matchAll(language.refused)) {
        findings.push({ rule: RULE, file, line: lineAt(code, match.index), evidence: `uses \`${match[0].replace(/\s+/g, " ")}\` — name() and describe() are pure; the caller gathers the facts` })
      }
    }
    return { findings, examined: modules.length }
  },
}
