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
 * It stops an accident, not an adversary: comments and the text of strings are blanked before reading, so prose about
 * `node:fs` is not a finding; code interpolated into a string is read. A call it has no name for passes.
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

const SLASH = { line: "//", block: ["/*", "*/"] }
const NESTING = { ...SLASH, nested: true }
const RUST_IO = "fs|net|process|env|io|os|thread"

// `quotes`: each string opener, longest first, with the `[open, bracket, close]` of its interpolation when it has one:
// the text of a string is blanked, and the code interpolated into it is read. `imports`: each capture is a module the
// file names. `allowed`: the modules it may name. `roots`: a path used without an import, held to `allowed` too.
const LANGUAGES = {
  ".ts": {
    comments: SLASH,
    quotes: [["`", ["${", "{", "}"]], ['"'], ["'"]],
    // Read with the strings in place: a TypeScript import names its module in one.
    importsInStrings: true,
    imports: /(?:^|[;}])\s*(?:import\s*|(?:import|export)\b[^;"'`(]*?\bfrom\s*)["']([^"']+)["']/gm,
    allowed: /^\.\.?\//,
    refused: /(?<![\w$]|(?<!\.\.)\.)(?:process|window|fetch|require|XMLHttpRequest|WebSocket|Deno|Bun|localStorage|globalThis)\b|\bimport\s*\(|\bimport\.meta\b/g,
  },
  ".rs": {
    comments: NESTING,
    quotes: [['"']],
    char: /'(?:\\(?:u\{[^}]*\}|x..|.)|[^'\\])'/y,
    imports: /^\s*(?:pub\s*(?:\([^)]*\))?\s+)?(?:use|extern\s+crate)\s+(?:::)?(\w+)/gm,
    allowed: /^(?:crate|self|super|serde_json|std|core|alloc|str|char|bool|[iu](?:8|16|32|64|128|size)|f32|f64)$/,
    // The second alternative is a path from the crate root, `::name::`.
    roots: /(?:(?<![\w:.>]|::\s)|(?<=(?:^|[^\w>:])::))([a-z_]\w*)\s*::/gm,
    // `std` is admitted as a root for its data types, so its IO modules are refused by name, wherever they sit in a `use`.
    refused: new RegExp(String.raw`\buse\s*(?:::)?\{|\b(?:option_)?env\s*!|\buse\s+(?:::)?std\b[^;]*?\b(?:${RUST_IO})\b|\bstd\s*::\s*(?:${RUST_IO})\b|\.\s*(?:exists|try_exists|is_file|is_dir|is_symlink|metadata|symlink_metadata|read_dir|read_link|canonicalize)\s*\(|\binclude(?:_str|_bytes)?\s*!|\bunsafe\b`, "g"),
  },
  ".py": {
    comments: { line: "#" },
    quotes: [['"""', ["{", "{", "}"]], ["'''", ["{", "{", "}"]], ['"', ["{", "{", "}"]], ["'", ["{", "{", "}"]]],
    // Only an f-string interpolates; a doubled brace in one is text.
    interpolates: /(?<![\w])(?:[fF][rR]?|[rR][fF])$/,
    imports: /(?:^|[:;])[^\S\n]*(?:from\s+(\S+)\s+import\b|import\s+([^\n;]+))/gm,
    allowed: /^(?:\.[\w.]*|__future__|typing|dataclasses|collections\.abc)$/,
    refused: /(?<![\w.])(?:open|exec|eval|input|__import__)\s*\(/g,
  },
  ".swift": {
    comments: NESTING,
    quotes: [['"""', ["\\(", "(", ")"]], ['"', ["\\(", "(", ")"]]],
    imports: /(?:^|;)\s*(?:(?:@\w+(?:\([^)]*\))?|public|package|internal|fileprivate|private)\s+)*import\s+(?:(?:struct|class|enum|func|protocol|typealias|var|let)\s+)?(\w+)/gm,
    allowed: /^Foundation$/,
    refused: /\b(?:FileManager|FileHandle|InputStream|OutputStream|URLSession|URLRequest|Process|ProcessInfo|CommandLine|Pipe|Bundle|UserDefaults|NSHomeDirectory|NSTemporaryDirectory|NSUserName|fopen|getenv)\b|\b(?:Data|String|NSData|NSString|NSDictionary|NSArray|init)\s*\(\s*contentsOf|\.write\s*\(\s*to/g,
  },
}

/**
 * Reads `source` once and returns it twice at the same length and line breaks, so an index into either names a line of
 * the file: `code` with its comments blanked, and `bare` with the text of its strings blanked as well. Code interpolated
 * into a string stays in both. A regex literal and a raw string are read as ordinary code and strings.
 */
function strip(source, language) {
  const code = source.split("")
  const bare = source.split("")
  const erase = (into, from, to) => {
    for (let k = from; k < to && k < into.length; k++) if (into[k] !== "\n") into[k] = " "
  }
  const { line, block } = language.comments
  let at = 0
  const skipTo = (end) => {
    erase(code, at, end)
    erase(bare, at, end)
    at = end
  }
  // Past a Python format spec, up to the brace that closes its field: text, except a field nested in it.
  const readSpec = () => {
    while (at < source.length && source[at] !== "}" && source[at] !== "\n") {
      if (source[at] === "{") {
        at++
        readCode("{", "}")
      } else erase(bare, at, at + 1)
      at++
    }
  }
  const readString = ([quote, interpolation]) => {
    const interpolates = interpolation && (!language.interpolates || language.interpolates.test(source.slice(Math.max(0, at - 3), at)))
    at += quote.length
    while (at < source.length && !source.startsWith(quote, at)) {
      if (interpolates && source.startsWith(interpolation[0], at)) {
        const doubled = language.interpolates && source.startsWith("{{", at)
        if (!doubled) {
          at += interpolation[0].length
          readCode(interpolation[1], interpolation[2])
          at += 1
          continue
        }
        erase(bare, at, at + 2)
        at += 2
        continue
      }
      // In an f-string a backslash does not escape a brace: `\{x}` is a backslash and a field.
      const step = source[at] === "\\" && !(interpolates && language.interpolates && source[at + 1] === "{") ? 2 : 1
      // An unclosed one-line quote ends with its line, so a stray apostrophe cannot blank the rest of the file.
      if (source[at] === "\n" && quote.length === 1 && quote !== "`" && !language.char) return
      erase(bare, at, at + step)
      at += step
    }
    at += quote.length
  }
  const readCode = (open, close) => {
    let depth = 0
    let brackets = 0
    const inField = close !== undefined && language.interpolates !== undefined
    while (at < source.length) {
      if (inField && depth === 0 && brackets === 0 && source[at] === ":") {
        readSpec()
        return
      }
      if (inField && "([".includes(source[at])) brackets++
      if (inField && ")]".includes(source[at])) brackets--
      if (!inField && source.startsWith(line, at)) {
        const end = source.indexOf("\n", at)
        skipTo(end < 0 ? source.length : end)
        continue
      }
      if (block && source.startsWith(block[0], at)) {
        let end = at + 2
        for (let open = 1; open > 0 && end < source.length; ) {
          if (source.startsWith(block[1], end)) open--
          else if (language.comments.nested && source.startsWith(block[0], end)) open++
          else {
            end++
            continue
          }
          end += 2
        }
        skipTo(Math.min(end, source.length))
        continue
      }
      if (language.char) {
        language.char.lastIndex = at
        const char = language.char.exec(source)
        if (char) {
          erase(bare, at + 1, at + char[0].length - 1)
          at += char[0].length
          continue
        }
      }
      const quoted = language.quotes.find(([quote]) => source.startsWith(quote, at))
      if (quoted) {
        readString(quoted)
        continue
      }
      if (source[at] === close) {
        if (depth === 0) return
        depth--
      } else if (source[at] === open) depth++
      at++
    }
  }
  readCode()
  return { code: code.join(""), bare: bare.join("") }
}

// Blanked, never removed, so every line number still names a line of the file.
const blank = (match) => match.replace(/[^\n]/g, " ")
const lineAt = (text, index) => text.slice(0, index).split("\n").length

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
      const { code, bare } = strip(raw, language)
      const text = language.importsInStrings ? code : bare
      for (const match of text.matchAll(language.imports)) {
        // Python names several modules in one statement: `import typing, os`.
        const named = (match.slice(1).find((group) => group !== undefined) ?? "").split(",").map((part) => part.trim().split(/\s+/)[0])
        for (const module of named) {
          if (language.allowed.test(module)) continue
          const line = lineAt(text, match.index + match[0].search(/[^\s;:}]/))
          findings.push({ rule: RULE, file, line, evidence: `imports \`${module}\`, which is not on the list this module may name` })
        }
      }
      // A `use` is judged above by its first segment; the segments inside its braces are not roots.
      const paths = bare.replace(/^\s*(?:pub\s*(?:\([^)]*\))?\s+)?use\b[^;]*;/gm, blank)
      // What an admitted `use` brought in may root a path: `use std::fmt;` then `fmt::Display`.
      const brought = new Set(language.roots ? [...bare.matchAll(/\buse\b([^;]*);/g)].flatMap((match) => match[1].match(/\w+/g) ?? []) : [])
      for (const match of language.roots ? paths.matchAll(language.roots) : []) {
        if (language.allowed.test(match[1]) || (brought.has(match[1]) && !match.input.slice(0, match.index).endsWith("::"))) continue
        findings.push({ rule: RULE, file, line: lineAt(bare, match.index), evidence: `reaches into \`${match[1]}\`, which is not on the list this module may name` })
      }
      for (const match of bare.matchAll(language.refused)) {
        findings.push({ rule: RULE, file, line: lineAt(bare, match.index), evidence: `uses \`${match[0].replace(/\s+/g, " ")}\` — name() and describe() are pure; the caller gathers the facts` })
      }
    }
    return { findings, examined: modules.length }
  },
}
