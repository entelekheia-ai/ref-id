// SPDX-License-Identifier: Apache-2.0
//
// Runs every implementation over the same inputs and fails on the first disagreement.
//
// Each port passes its own conformance suite against the vectors, which proves each one agrees with the
// specification. It does not prove they agree with *each other*: a field no vector constrains can be
// decided three different ways and every suite stays green. That is not hypothetical here — the three
// canonicalised a Package URL differently for as long as the protocol below dropped the field, and the
// suites never said so.
//
// The inputs are drawn from the vector groups themselves, so the corpus grows with the specification
// instead of with this file.

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { purlSpecInputs } from "./purl-spec-suite.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const spec = JSON.parse(readFileSync(join(ROOT, "spec/ref-id.json"), "utf8"))

/**
 * Every identifier the specification mentions as an input, deduplicated and in a stable order.
 *
 * Every group contributes, so the corpus grows whenever a vector is added, with nothing to remember.
 */
function corpus() {
  // Every identifier any vector group carries — inputs, both sides of a pair, a build's expected output,
  // an envelope's requested id and members. The groups were once listed here by name, and the ones left
  // out (relate, verdict, build, envelope) held an input one port canonicalised differently.
  const seen = new Set()
  // A parse, roundtrip or canonical input is an input whatever its prefix: `pkg:npm/x@1.0.0` is a parse
  // vector precisely because it lacks `ref:`, and the prefix filter below would drop it.
  for (const group of ["parse", "roundtrip", "canonical"]) {
    for (const vector of spec.vectors[group] ?? []) if (typeof vector.input === "string") seen.add(vector.input)
  }
  const walk = (value) => {
    if (typeof value === "string") {
      if (value.startsWith("ref:")) seen.add(value)
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) walk(child)
    }
  }
  walk(spec.vectors)
  // A literal newline or carriage return would break the line protocol, and the ports unescape these
  // on the way in — so they leave here escaped, exactly as those ports expect to receive them.
  return [...seen].map((input) => input.replace(/\n/g, "\\n").replace(/\r/g, "\\r"))
}

/**
 * Runs one implementation over the whole corpus and parses the one JSON object it prints per line.
 *
 * `stderr` is captured and re-thrown with the message, not discarded. It was discarded once, and the
 * cost was measured: this harness ran red in CI for two merges reporting only `could not run —
 * Command failed: node …`, while the child was saying `ENOENT … packages/ref-id/spec/ref-id.json` on
 * every line. A failure that names no cause is a failure nobody acts on.
 */
function port(command, args, inputs, { parse = true, raw = false, exitCodes = [0] } = {}) {
  return new Promise((resolvePort, rejectPort) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] })
    const out = []
    const err = []
    child.stdout.on("data", (chunk) => out.push(chunk))
    child.stderr.on("data", (chunk) => err.push(chunk))
    child.on("error", rejectPort)
    child.on("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8")
      if (!exitCodes.includes(code)) {
        const said = Buffer.concat(err).toString("utf8").trim() || stdout.trim()
        const message = `Command failed: ${command} ${args.join(" ")} (exit ${code})`
        rejectPort(new Error(said ? `${message}\n${said.split("\n").slice(0, 5).join("\n")}` : message))
        return
      }
      if (!parse) return resolvePort(raw ? stdout : [])
      try {
        resolvePort(stdout.trim().split("\n").map((line) => JSON.parse(line)))
      } catch (error) {
        rejectPort(error)
      }
    })
    child.stdin.on("error", () => {}) // a child that exits early reports through its exit code
    child.stdin.end(`${inputs.join("\n")}\n`)
  })
}

/**
 * At most `slots` runs at once: `limited(label, start)` waits for a slot, runs `start()`, and settles to
 * `{ rows }` or `{ error }`. The seconds each run took go to stderr, so a slow job says what it waited on.
 */
function limiter(slots) {
  const queue = []
  const release = () => {
    slots += 1
    queue.shift()?.()
  }
  return async (label, start) => {
    if (slots === 0) await new Promise((wake) => queue.push(wake))
    slots -= 1
    const began = Date.now()
    try {
      return await start().then((rows) => ({ rows }), (error) => ({ error }))
    } finally {
      console.error(`${label}: ${((Date.now() - began) / 1000).toFixed(1)} s`)
      release()
    }
  }
}

/**
 * Every field of a parse answer is compared, a Package URL's validity and canonical spelling included: the
 * specification decides both (`packageUrl`), so no implementation has an opinion of its own to be excused.
 * `delegated` and `nested` are left out, because they are shapes each implementation forms for itself.
 */
function compare(name, mine, theirs) {
  const differences = []
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)])
  keys.delete("delegated")
  keys.delete("nested")
  for (const key of keys) {
    const [a, b] = [JSON.stringify(mine[key]), JSON.stringify(theirs[key])]
    if (a !== b) differences.push({ key, reference: a, [name]: b })
  }
  return differences
}

const inputs = corpus()

// **Every implementation speaks the protocol, and all are run the same way.** Calling the reference in-process
// while spawning the other two would judge it by a path they never take, so a defect living only in the
// protocol's own serialisation would be invisible in exactly the implementation the others are compared
// against. The first row is the reference the other two are compared to; it is otherwise an ordinary port.
//
// **The browser build is a row here, not a suite of its own** (Plan-004, Track 3). It is a second
// build of the same source, and the failure it can reintroduce is the one this harness was written
// for — two implementations deciding an unconstrained field differently while both suites stay green.
// One build apart instead of one language apart changes nothing about that shape, so it is compared
// the same way: same corpus, same protocol, same child process, one import different.
//
// It runs the browser ENTRY POINT from source, exactly as the reference row runs its own — not the
// emitted dist/. What distinguishes that build is which spec source and which hash its entry installs,
// and both are installed identically from source. The property that belongs to the emitted artifact is
// a different one (no Node builtin survives into the closure), and it is proven where it lives, by
// scripts/check-browser-purity.mjs at postbuild.
// **Each compiled port is built once, then run as its own binary.** The builds start at once, side by
// side; a binary is run directly rather than through `cargo run` or `swift run`, so the several runs of
// one port share no build lock. A run through the build tool and a run of the binary it built speak the
// same protocol from the same code: the path is shorter, not different.
const timed = (label, promise) => {
  const began = Date.now()
  return promise.finally(() => console.error(`${label}: ${((Date.now() - began) / 1000).toFixed(1)} s`))
}
const run = (command, args) => port(command, args, [], { parse: false, raw: true })
const rustBinary = timed("build rust", run("cargo", ["build", "--manifest-path", "crates/ref-id/Cargo.toml", "--example", "parse_lines", "--message-format=json-render-diagnostics"]))
  .then((out) => out.split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((message) => message.target?.name === "parse_lines" && message.executable)?.executable)
  .then((binary) => (binary ? [binary, []] : Promise.reject(new Error("cargo build reported no parse_lines executable"))))
const swiftBinary = timed("build swift", run("swift", ["build", "-q", "--product", "ref-id-conformance"]))
  .then(() => run("swift", ["build", "--show-bin-path"]))
  .then((dir) => [join(dir.trim(), "ref-id-conformance"), []])

const typescript = Promise.resolve(["node", ["--experimental-strip-types", "packages/ref-id/parse-lines.ts"]])
const python = Promise.resolve(["uv", ["run", "-q", "--directory", "python", "python", "tools/parse_lines.py"]])

// [name, how it is launched, its parse arguments, its pair arguments, whether its pair pass is split]
const ports = [
  ["typescript", typescript, ["--canonical"], ["--pairs"], false],
  ["typescript-browser", typescript, ["--canonical", "--browser"], ["--pairs", "--browser"], false],
  ["rust", rustBinary, ["--canonical"], ["--pairs"], true],
  ["swift", swiftBinary, ["--parse", "--canonical"], ["--pairs"], true],
  ["python", python, ["--canonical"], ["--pairs"], true],
]
const pairPorts = ports

const pairs = inputs.flatMap((a) => inputs.map((b) => [a, b]))
const pairLines = pairs.flatMap(([a, b]) => [a, b])

// **Every run starts as soon as its own port can, and all are compared afterwards, in row order.** The
// interpreted ports start at once; a compiled one starts when its build finishes, while the others run.
// The slow pair passes are split into one slice per core, each slice a separate process, and their rows
// joined back in order. At most one run per core is live at a time, since the macOS runner has few
// cores and an unbounded start made the job slower there. None of this changes a verdict: every row is
// still judged against row 0, which is still the reference whether or not it finished first.
const slots = availableParallelism()
const limited = limiter(slots)
const launch = (launcher, label, args, lines) =>
  launcher.then(
    ([command, prefix]) => limited(label, () => port(command, [...prefix, ...args], lines)),
    (error) => ({ error }),
  )
const slices = (lines, count) => {
  const size = Math.ceil(lines.length / 2 / count) * 2 // whole pairs: two lines each
  return Array.from({ length: Math.ceil(lines.length / size) }, (_, i) => lines.slice(i * size, (i + 1) * size))
}
const pairRunsStarted = ports.map(([name, launcher, , pairArgs, split]) => {
  const parts = split ? slices(pairLines, slots) : [pairLines]
  return Promise.all(parts.map((lines, i) => launch(launcher, `${name} (pairs${parts.length > 1 ? ` ${i + 1}/${parts.length}` : ""})`, pairArgs, lines)))
    .then((settled) => settled.find((part) => part.error) ?? { rows: settled.flatMap((part) => part.rows) })
})
const parseRunsStarted = ports.map(([name, launcher, parseArgs]) => launch(launcher, name, parseArgs, inputs))
const [pairRuns, parseRuns] = await Promise.all([Promise.all(pairRunsStarted), Promise.all(parseRunsStarted)])

let failures = 0
let reference = null

for (const [index, [name]] of ports.entries()) {
  // THE REFERENCE IS ROW 0, AND IT IS NOT WHICHEVER ROW HAPPENS TO RUN FIRST. This used to read
  // `if (reference === null)`, so a reference that failed to start promoted the next row into its
  // place, silently. Measured on 2026-09-17: the TypeScript row could not run, the browser build
  // became the reference, and the run reported `157 inputs × 4 implementations, 1 disagreement` —
  // naming a reference that had never executed, and comparing Rust and Swift against a build that
  // was never meant to be the standard. The count was true and the claim underneath it was not.
  const isReference = index === 0
  const { rows, error } = parseRuns[index]
  if (error) {
    console.error(`${name}: could not run — ${error.message}`)
    failures += 1
    if (isReference) break
    continue
  }
  if (rows.length !== inputs.length) {
    console.error(`${name}: produced ${rows.length} rows for ${inputs.length} inputs`)
    failures += 1
    if (isReference) break
    continue
  }
  if (isReference) {
    reference = rows
    continue
  }
  for (const [index, input] of inputs.entries()) {
    const differences = compare(name, reference[index], rows[index])
    if (differences.length === 0) continue
    failures += 1
    console.error(`${name}: ${input}`)
    for (const difference of differences) {
      console.error(`  ${difference.key}: reference ${difference.reference}, ${name} ${difference[name]}`)
    }
  }
}

if (reference === null) {
  const [referenceName] = ports[0]
  console.error(`${referenceName} is the reference and it did not run; nothing was compared`)
  process.exit(1)
}

console.log(`differential: ${inputs.length} inputs × ${ports.length} implementations, ${failures} disagreement${failures === 1 ? "" : "s"}`)

// ---------------------------------------------------------------------------------------------------
// The pair pass (Plan-005, Track 5).
//
// Parse agreeing on every input did not make the comparisons agree. An adversarial review built 3025
// pairs and found `sameIdentifier` answering differently on an identifier at an unsupported version, and
// Swift comparing Unicode text by canonical equivalence where the others compare bytes — every suite
// green, because the vectors name only the pairs somebody thought of. So every ordered pair of the same
// corpus goes through every port, and every field of every answer must match the reference row.
//
// Two lines per pair rather than a separator, because the grammar admits a tab inside a locator.


let pairFailures = 0
let pairReference = null
for (const [index, [name]] of pairPorts.entries()) {
  const isReference = index === 0
  const { rows, error } = pairRuns[index]
  if (error) {
    console.error(`${name} (pairs): could not run — ${error.message}`)
    pairFailures += 1
    if (isReference) break
    continue
  }
  if (rows.length !== pairs.length) {
    console.error(`${name} (pairs): produced ${rows.length} rows for ${pairs.length} pairs`)
    pairFailures += 1
    if (isReference) break
    continue
  }
  if (isReference) {
    pairReference = rows
    continue
  }
  let shown = 0
  for (const [row, [a, b]] of pairs.entries()) {
    for (const key of ["covers", "coversReversed", "samePackage", "sameIdentifier", "relate", "verdict"]) {
      const [mine, theirs] = [JSON.stringify(pairReference[row][key]), JSON.stringify(rows[row][key])]
      if (mine === theirs) continue
      pairFailures += 1
      // Every disagreement counts; the first few are printed, because one defect usually disagrees on
      // hundreds of pairs and the log would bury the cause under its echoes.
      if (shown < 20) console.error(`${name} (pairs): ${a}  vs  ${b}\n  ${key}: reference ${mine}, ${name} ${theirs}`)
      shown += 1
    }
  }
}
if (pairReference === null) {
  console.error(`${pairPorts[0][0]} is the reference for pairs and it did not run; no pair was compared`)
  process.exit(1)
}
console.log(`differential: ${pairs.length} pairs × ${pairPorts.length} implementations, ${pairFailures} disagreement${pairFailures === 1 ? "" : "s"}`)

// ---------------------------------------------------------------------------------------------------
// The naming pass (Plan-009, Track 6).
//
// name() and describe() are compared the same way: every port, the same lines, every field against row 0.
// describe() reads the identifier corpus above and one built from name()'s. name() reads facts, which no vector group spells out in
// bulk, so they are generated: every name vector's input, then a deterministic sample of combinations of
// valid and hostile values for each field — a fixed seed, so a disagreement reproduces run after run.
//
// Then the class the review found twice: an argument outside the NameInput schema. Every such line must
// come back `{"threw":"not a NameInput"}` from every port, and the port exits 1, which is why that run
// accepts exit 1 and nothing else.
//
// The identifiers describe() reads are parsed as well, and every field of that parse is compared. They are the
// vectors, the Package URLs measured before the specification decided them (spec/conformance/package-url-inputs.json),
// the inputs of the purl-spec suite, locators generated from hostile pieces, and the pieces of name()'s facts.

const ORIGIN = "https://github.com/acme/acme-tools"
function namingCorpus() {
  const seen = new Map()
  const add = (input) => seen.set(JSON.stringify(input), input)
  for (const vector of spec.vectors.name ?? []) add(vector.input)
  let state = 0x9e3779b9
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = (values) => values[Math.floor(random() * values.length)]
  const absent = Symbol("absent")
  const ecosystems = ["npm", "pypi", "cargo", "vscode-extension", "xpto", "NPM", "npm ", "npm\n", "", "n/a", "npm/@acme", "pkg:npm", "c++", "1npm"]
  const names = ["x", "@scope/x", "%40scope/x", "a/b", "x y", "x@1", "@", "@x", "x=1", "x&1", "x/", "x\n", "%40", "x/@1", "", "é", "x‮b"]
  const versions = [absent, "1.0.0", "1.0.0%2Bb", "", "1/a", "1@2", "v1", "release%2F1.0", "x%401.0.0", "1=2", "1&2", "1?2", "1\n", "1/\u0301a"]
  const folderNames = ["acme-tools", "x", "a/b", "", "..", ".hidden", "a b", "x/@1"]
  const origins = [absent, ORIGIN, `${ORIGIN}.git`, "git@github.com:acme/acme-tools.git", "", "https://GitHub.com/acme/x", "https://github.com/acme/x/"]
  const subpaths = [absent, "a.ts", "docs/guide.md", "", "../etc", "a/../b", "a/%2e%2E", "%2E/a", ".github/x", "...", "a//b", "a/%2", "%2Ex", "..\n", "my file.md", "a/./b", "#x"]
  const set = (object, key, value) => (value === absent ? object : { ...object, [key]: value })
  for (let i = 0; i < 4000; i += 1) {
    const input = {}
    if (random() < 0.75) input.package = set({ ecosystem: pick(ecosystems), name: pick(names), published: random() < 0.5 }, "version", pick(versions))
    if (random() < 0.75) input.folder = set({ name: pick(folderNames) }, "origin", pick(origins))
    const subpath = pick(subpaths)
    if (subpath !== absent) input.subpath = subpath
    const use = { type: random() < 0.5 ? "package" : "folder" }
    for (const flag of ["version", "subpath", "origin"]) {
      const roll = random()
      if (roll < 0.4) use[flag] = true
      else if (roll < 0.6) use[flag] = false
    }
    input.use = use
    add(input)
  }
  return [...seen.values()].map((input) => JSON.stringify(input))
}

// Each line is outside the schema in exactly one way.
const OUTSIDE = [
  `{}`,
  `null`,
  `[]`,
  `{"use":{}}`,
  `{"use":{"type":"other"}}`,
  `{"use":{"type":5}}`,
  `{"folder":{"name":"x"},"use":{"type":"folder","subpath":"yes"}}`,
  `{"folder":{"name":"x"},"use":{"type":"folder","origin":1}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":"true"},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","name":"x"},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","published":true},"use":{"type":"package"}}`,
  `{"package":{"name":"x","published":true},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":true,"version":1},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":true,"version":null},"use":{"type":"package"}}`,
  `{"package":null,"folder":{"name":"x"},"use":{"type":"folder"}}`,
  `{"package":5,"folder":{"name":"x"},"use":{"type":"folder"}}`,
  `{"folder":{},"use":{"type":"folder"}}`,
  `{"folder":{"name":null},"use":{"type":"folder"}}`,
  `{"folder":{"name":"x","origin":5},"use":{"type":"folder"}}`,
  `{"folder":{"name":"x","origin":null},"use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"subpath":5,"use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"subpath":null,"use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"use":{"type":"folder"},"extra":1}`,
  `{"folder":{"name":"x","extra":1},"use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"use":{"type":"folder","extra":true}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":true,"extra":1},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","name":["x"],"published":true},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":1,"name":"x","published":true},"use":{"type":"package"}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":true},"use":{"type":"package","version":"yes"}}`,
  `{"package":{"ecosystem":"npm","name":"x","published":1},"use":{"type":"package"}}`,
  `{"folder":{"name":"x"},"use":1}`,
  `{"folder":{"name":"x"},"use":[]}`,
  `{"folder":"x","use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"package":[],"use":{"type":"folder"}}`,
  `{"folder":{"name":{"x":1}},"use":{"type":"folder"}}`,
  `{"folder":{"name":"x"},"use":{"type":"folder","subpath":null}}`,
  `not json`,
  `{"folder":{"name":"x"`,
]
const THREW = JSON.stringify({ threw: "not a NameInput" })

const namingInputs = namingCorpus()

// describe() reads more than the vectors' identifiers. For each generated NameInput, the pieces of the block it
// chooses are joined raw, whether or not name() accepts them: a refused piece, such as a version holding a `?`, is
// exactly what describe() must not hand back.
const joined = namingInputs.flatMap((line) => {
  const { package: pkg, folder, subpath, use } = JSON.parse(line)
  const tail = subpath === undefined ? "" : `/${subpath}`
  if (use.type === "package" && pkg) return [`ref:pkg:${pkg.ecosystem}/${pkg.name}${pkg.version === undefined ? "" : `@${pkg.version}`}${tail}`]
  if (use.type === "folder" && folder) return [`ref:folder:${folder.name}${tail}${folder.origin === undefined ? "" : `;origin=${folder.origin}`}`]
  return []
})
const escaped = (id) => id.replace(/\n/g, "\\n").replace(/\r/g, "\\r")

// Locators assembled from pieces that open, close or confuse a cut, with a fixed seed.
function generatedLocators() {
  let state = 0x51f15eed
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0
    return (state >>> 8) / 16777216
  }
  const pick = (values) => values[Math.floor(random() * values.length)]
  const registered = Object.keys(spec.packageUrl.types)
  const types = [...registered, ...registered.map((type) => type.toUpperCase()), "npm", "cargo", "n", "/npm", "1npm", "n_m", "n.m-1", ""]
  const pieces = ["a", "B", "é", "É", "İ", "ß", "@", "@s", "a@", "%40", "%2F", "%2f", "%2E%2E", "..", ".", "...", "%", "%z", "%4", "%25", "%2541", "%C3", "%C3%A9",
    "%C0%AF", "%ED%A0%80", "%00", "%26", "%3D", "%3F", "\0", "\u3164", "\t", "\u202e", "\u0301", "\u{1f600}", "-", "_", "-_.", "__a", "+", " ", ":", "=", "&", "?", "~", "", "x", "X.y", "1.0"]
  const separators = ["/", "/", "/", "@", "@", "?", "&", "=", "//", ""]
  const out = []
  for (let i = 0; i < 6000; i += 1) {
    let locator = `${pick(types)}/`
    for (let n = 1 + Math.floor(random() * 6); n > 0; n -= 1) locator += pick(pieces) + (n > 1 ? pick(separators) : "")
    out.push(`ref:pkg:${locator}`)
  }
  return out
}
const measured = JSON.parse(readFileSync(join(ROOT, "spec/conformance/package-url-inputs.json"), "utf8"))
const describeInputs = [...new Set([...inputs, ...measured.map(escaped), ...purlSpecInputs().map(escaped), ...generatedLocators(), ...joined.map(escaped)])]
const describeParses = await Promise.all(
  ports.map(([name, launcher, parseArgs]) => launch(launcher, `${name} (parse, describe corpus)`, parseArgs, describeInputs)),
)
let describeParseFailures = 0
for (const [index, [name]] of ports.entries()) {
  const { rows, error } = describeParses[index]
  if (error || rows.length !== describeInputs.length) {
    console.error(`${name} (parse, describe corpus): ${error?.message ?? `${rows.length} rows for ${describeInputs.length} inputs`}`)
    describeParseFailures += 1
    continue
  }
  if (index === 0) continue
  let shown = 0
  for (const [row, input] of describeInputs.entries()) {
    const mine = describeParses[0].rows?.[row]
    if (mine === undefined) break
    const differences = compare(name, mine, rows[row])
    if (differences.length === 0) continue
    describeParseFailures += 1
    if (shown++ >= 20) continue
    console.error(`${name} (parse, describe corpus): ${JSON.stringify(input)}`)
    for (const difference of differences) console.error(`  ${difference.key}: reference ${difference.reference}, ${name} ${difference[name]}`)
  }
}

// The canonical form is stable (`packageUrl.readBack`): written back as a locator, it has the same canonical form.
// The subpath is decoded on the way, because a locator holds it raw; one that then holds a character the ref:
// grammar reserves has no spelling as a locator and is skipped.
const readBack = (describeParses[0].rows ?? []).flatMap(({ canonical }) => {
  if (canonical === undefined) return []
  const [head, subpath] = canonical.slice("pkg:".length).split("#")
  const locator = subpath === undefined ? head : `${head}/${decodeURIComponent(subpath)}`
  return /[;#\r\n]/.test(locator) ? [] : [{ id: `ref:pkg:${locator}`, canonical }]
})
const reread = await launch(ports[0][1], "typescript (canonical read back)", ports[0][2], readBack.map(({ id }) => id))
if (reread.error || readBack.length === 0) throw reread.error ?? new Error("no canonical form to read back")
for (const [i, { id, canonical }] of readBack.entries()) {
  if (reread.rows[i].canonical === canonical) continue
  describeParseFailures += 1
  console.error(`canonical read back: ${JSON.stringify(id)}\n  expected ${canonical}, got ${reread.rows[i].canonical ?? reread.rows[i].status}`)
}
console.log(`differential: ${describeInputs.length} further inputs × ${ports.length} implementations, ${readBack.length} canonical forms read back, ${describeParseFailures} disagreement${describeParseFailures === 1 ? "" : "s"}`)

const withBrowser = (name, args) => (name === "typescript-browser" ? [...args, "--browser"] : args)
const rawLines = (launcher, label, args, lines, exitCodes) =>
  launcher.then(
    ([command, prefix]) =>
      limited(label, () => port(command, [...prefix, ...args], lines, { parse: false, raw: true, exitCodes }).then((stdout) => stdout.trim().split("\n"))),
    (error) => ({ error }),
  )
const namingRuns = await Promise.all(
  ports.map(([name, launcher]) =>
    Promise.all([
      rawLines(launcher, `${name} (describe)`, withBrowser(name, ["--describe"]), describeInputs, [0]),
      rawLines(launcher, `${name} (name)`, withBrowser(name, ["--name"]), namingInputs, [0]),
      rawLines(launcher, `${name} (name, outside the schema)`, withBrowser(name, ["--name"]), OUTSIDE, [1]),
    ]),
  ),
)

let namingFailures = 0
const namingReference = namingRuns[0]
const passes = [
  ["describe", describeInputs],
  ["name", namingInputs],
  ["name, outside the schema", OUTSIDE],
]
for (const [index, [name]] of ports.entries()) {
  for (const [pass, [label, lines]] of passes.entries()) {
    const { rows, error } = namingRuns[index][pass]
    if (error) {
      console.error(`${name} (${label}): could not run — ${error.message}`)
      namingFailures += 1
      continue
    }
    if (rows.length !== lines.length) {
      console.error(`${name} (${label}): produced ${rows.length} rows for ${lines.length} lines`)
      namingFailures += 1
      continue
    }
    let shown = 0
    for (const [row, line] of lines.entries()) {
      const theirs = rows[row]
      if (label === "name, outside the schema") {
        if (theirs === THREW) continue
        namingFailures += 1
        if (shown++ < 20) console.error(`${name} (${label}): ${line}\n  expected ${THREW}, got ${theirs}`)
        continue
      }
      if (index === 0) continue
      const mine = namingReference[pass].rows?.[row]
      if (mine === undefined || mine === theirs) continue
      namingFailures += 1
      if (shown++ < 20) console.error(`${name} (${label}): ${line}\n  reference ${mine}, ${name} ${theirs}`)
    }
  }
}
// The round trip, held for each implementation against itself: name(), given the input a describe() result stands
// for (`naming.describe.roundtrip`), composes the locator that was read and the origin it carried.
let roundTrips = 0
await Promise.all(
  ports.map(async ([name, launcher], index) => {
    const described = namingRuns[index][0].rows
    const parsed = describeParses[index].rows
    if (described?.length !== describeInputs.length || parsed?.length !== describeInputs.length) {
      console.error(`${name} (round trip): no describe or parse rows to read — ${describeParses[index].error?.message ?? "see above"}`)
      namingFailures += 1
      return
    }
    const cases = described.flatMap((row, i) => {
      const result = JSON.parse(row)
      if (result === null) return []
      const { type, subpath, ...block } = result
      const facts = type === "package" ? { package: { ...block.package, published: true } } : block
      const use = { type }
      if (block.package?.version !== undefined) use.version = true
      if (block.folder?.origin !== undefined) use.origin = true
      if (subpath !== undefined) use.subpath = true
      const expected = { type: parsed[i].type, locator: parsed[i].locator, origin: block.folder?.origin }
      return [{ id: describeInputs[i], line: JSON.stringify({ ...facts, ...(subpath === undefined ? {} : { subpath }), use }), expected }]
    })
    const { rows, error } = await rawLines(launcher, `${name} (round trip)`, withBrowser(name, ["--name"]), cases.map((c) => c.line), [0])
    if (error || cases.length === 0 || rows.length !== cases.length) {
      console.error(`${name} (round trip): ${error?.message ?? `${rows.length} rows for ${cases.length} results`}`)
      namingFailures += 1
      return
    }
    let shown = 0
    for (const [i, { id, expected }] of cases.entries()) {
      const { parts } = JSON.parse(rows[i])
      const got = parts && { type: parts.type, locator: parts.locator, origin: parts.qualifiers?.find(([key]) => key === "origin")?.[1] }
      roundTrips += 1
      if (JSON.stringify(got) === JSON.stringify(expected)) continue
      namingFailures += 1
      if (shown++ < 20) console.error(`${name} (round trip): ${id}\n  describe() read it, name() answers ${rows[i]}`)
    }
  }),
)
console.log(`differential: ${describeInputs.length} describe (${roundTrips} round trips) + ${namingInputs.length} name + ${OUTSIDE.length} outside-schema lines × ${ports.length} implementations, ${namingFailures} disagreement${namingFailures === 1 ? "" : "s"}`)
process.exit(failures === 0 && pairFailures === 0 && describeParseFailures === 0 && namingFailures === 0 ? 0 : 1)
