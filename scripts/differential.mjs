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
import { readFileSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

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
 * Which fields are compared, and the one that is deliberately not.
 *
 * `delegated` and `nested` are shapes each implementation forms for itself. The **validity verdict of a
 * Package URL** is excluded by policy, not by convenience: a locator's validity belongs to the format,
 * and the four purl validators differ at the edge, as `docs/reference/implementation-differences.md`
 * measures. So a row where the ports disagree only on `status` between `ok` and `malformed`, for a `pkg`
 * locator, is reported as a known edge rather than as a failure. Every other field must match.
 *
 * THE EXEMPTION IS PER IMPLEMENTATION, NOT BLANKET. It is bought by the four validators being four
 * different pieces of software; the browser build resolves the same `packageurl-js` the Node build
 * does, so there is no edge for it to land on, and a disagreement between those two on a purl verdict
 * would be a defect in the browser build wearing the exemption as a disguise.
 */
const SHARES_THE_REFERENCE_VALIDATOR = new Set(["typescript-browser"])

function compare(name, mine, theirs, input) {
  const differences = []
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)])
  keys.delete("delegated")
  keys.delete("nested")
  for (const key of keys) {
    const [a, b] = [JSON.stringify(mine[key]), JSON.stringify(theirs[key])]
    if (a !== b) differences.push({ key, reference: a, [name]: b })
  }
  const onlyVerdict = differences.length > 0 && differences.every((d) => d.key === "status" || d.key === "part")
  const isPkg = input.startsWith("ref:pkg:") || /^ref:[0-9]+:pkg:/.test(input)
  return { differences, known: onlyVerdict && isPkg && !SHARES_THE_REFERENCE_VALIDATOR.has(name) }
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
let known = 0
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
    const { differences, known: isKnown } = compare(name, reference[index], rows[index], input)
    if (differences.length === 0) continue
    if (isKnown) {
      known += 1
      continue
    }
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

const suffix = known > 0 ? `, ${known} known purl-validity edge${known === 1 ? "" : "s"}` : ""
console.log(`differential: ${inputs.length} inputs × ${ports.length} implementations, ${failures} disagreement${failures === 1 ? "" : "s"}${suffix}`)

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
// A known purl-validity edge carries over: describe() differing on an input whose parse verdict was a
// known edge, and name() answering out-of-format in one port and parts in another for a package, are the
// validator difference docs/reference/implementation-differences.md records — never for the browser build.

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
// Refused by name() too, and kept out of the vectors because the Package URL validators spell or judge them differently.
const refusedPieces = ["npm/x?a=b@c", "npm/x@1@2", "npm/x@1@", "npm/x@1&2", "npm/a//b", "npm/@s@1", "npm/x@1.0.0/docs/../guide.md"]
const describeInputs = [...new Set([...inputs, ...refusedPieces.map((l) => `ref:pkg:${l}`), ...joined.map((id) => id.replace(/\n/g, "\\n").replace(/\r/g, "\\r"))])]
const describeParses = await Promise.all(
  ports.map(([name, launcher, parseArgs]) => launch(launcher, `${name} (parse, describe corpus)`, parseArgs, describeInputs)),
)
// The purl-validity edges: a Package URL one side reads `ok` and the other calls malformed at its locator.
//
// EVERY ONE IS PINNED, by implementation, by which side refuses and by identifier, in differential-edges.json. Excusing
// the kind of difference hid real faults: a review made one port refuse every scoped name with a subpath, and the run
// still reported 0 disagreements with the count of edges a little higher. The corpus is seeded, so the list is the same
// on every run. An edge outside the list fails, and so does a listed one that no longer happens.
//
//   node --experimental-strip-types scripts/differential.mjs --write-edges     rewrites the list: read its diff
const EDGES = join(ROOT, "scripts/differential-edges.json")
const writeEdges = process.argv.includes("--write-edges")
const pinned = new Set(
  writeEdges ? [] : Object.entries(JSON.parse(readFileSync(EDGES, "utf8"))).flatMap(([key, ids]) => ids.map((id) => `${key}\u0000${id}`)),
)
const met = new Set()
const knownInputs = new Set()
let canonicalOnly = 0
for (const [index, [name]] of ports.entries()) {
  if (index === 0 || SHARES_THE_REFERENCE_VALIDATOR.has(name)) continue
  for (const [row, input] of describeInputs.entries()) {
    const [mine, theirs] = [describeParses[0].rows?.[row], describeParses[index].rows?.[row]]
    if (mine?.type !== "pkg" || theirs?.type !== "pkg") continue
    if (mine.status === theirs.status) {
      if (mine.canonical !== theirs.canonical) canonicalOnly += 1
      continue
    }
    const refuser = [mine, theirs].find((side) => side.status === "malformed")
    if (refuser?.part !== "locator" || ![mine, theirs].some((side) => side.status === "ok")) continue
    knownInputs.add(`${name}\u0000${input}`)
    met.add(`${name} ${refuser === theirs ? "refuses" : "accepts"}\u0000${input}`)
  }
}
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
const candidates = []
const purlCandidate = (line, mine, theirs) =>
  JSON.parse(line).use?.type === "package" &&
  [mine, theirs].includes(JSON.stringify({ refusal: "out-of-format" })) &&
  [mine, theirs].some((row) => row.startsWith(`{"observations"`))
let namingKnown = 0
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
      // Its cause is already checked: the parse of this very line parts the same way.
      if (label === "describe" && knownInputs.has(`${name}\u0000${line}`)) {
        namingKnown += 1
        continue
      }
      if (!SHARES_THE_REFERENCE_VALIDATOR.has(name) && label === "name" && purlCandidate(line, mine, theirs)) {
        // Held until its cause is checked: a candidate counts as a known edge only when the port that refused
        // reads the identifier the other side built as malformed. Without that, any refusal a port invents
        // for a package hides under this rule (a review planted one; 385 edges, every gate green).
        candidates.push({ name, label, line, mine, theirs })
        continue
      }
      namingFailures += 1
      if (shown++ < 20) console.error(`${name} (${label}): ${line}\n  reference ${mine}, ${name} ${theirs}`)
    }
  }
}
// The cause check. For each candidate, the refusing side parses `ref:pkg:<locator>` the accepting side built;
// `name()` puts no qualifier on a package, so that string is the whole identifier.
const REFUSED = JSON.stringify({ refusal: "out-of-format" })
const byRefuser = new Map()
for (const c of candidates) {
  const [refuser, accepted] = c.theirs === REFUSED ? [c.name, c.mine] : [ports[0][0], c.theirs]
  c.refuser = refuser
  c.id = `ref:pkg:${JSON.parse(accepted).parts.locator}`
  if (!byRefuser.has(refuser)) byRefuser.set(refuser, new Set())
  byRefuser.get(refuser).add(c.id)
}
const verdicts = new Map()
await Promise.all(
  [...byRefuser].map(async ([refuser, ids]) => {
    const [, launcher, parseArgs] = ports.find(([portName]) => portName === refuser)
    const list = [...ids]
    const { rows, error } = await launch(launcher, `${refuser} (cause check)`, parseArgs, list)
    if (error) throw error
    list.forEach((id, i) => verdicts.set(`${refuser}\u0000${id}`, rows[i].status))
  }),
)
for (const c of candidates) {
  if (verdicts.get(`${c.refuser}\u0000${c.id}`) === "malformed") {
    namingKnown += 1
    met.add(`${c.name} ${c.refuser === c.name ? "refuses" : "accepts"}\u0000${c.id}`)
    continue
  }
  namingFailures += 1
  console.error(`${c.name} (${c.label}): ${c.line}\n  reference ${c.mine}, ${c.name} ${c.theirs} — not a purl-validity edge: ${c.refuser} parses ${c.id} as ${verdicts.get(`${c.refuser}\u0000${c.id}`)}`)
}
if (writeEdges) {
  const list = {}
  for (const edge of [...met].sort()) {
    const [key, id] = edge.split("\u0000")
    ;(list[key] ??= []).push(id)
  }
  writeFileSync(EDGES, `${JSON.stringify(list, null, 1)}\n`)
  console.error(`wrote ${met.size} edges to scripts/differential-edges.json`)
} else {
  const moved = [...[...met].filter((edge) => !pinned.has(edge)).map((edge) => [edge, "is a new purl-validity edge"]),
    ...[...pinned].filter((edge) => !met.has(edge)).map((edge) => [edge, "is listed in differential-edges.json and no longer happens"])]
  namingFailures += moved.length
  for (const [edge, what] of moved.slice(0, 20)) console.error(`${edge.replace("\u0000", " ")}: ${what}`)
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
const namingSuffix = `, ${namingKnown} rows on ${met.size} pinned purl-validity edges, ${canonicalOnly} spelled differently in canonical form alone (not judged here)`
console.log(`differential: ${describeInputs.length} describe (${roundTrips} round trips) + ${namingInputs.length} name + ${OUTSIDE.length} outside-schema lines × ${ports.length} implementations, ${namingFailures} disagreement${namingFailures === 1 ? "" : "s"}${namingSuffix}`)
process.exit(failures === 0 && pairFailures === 0 && namingFailures === 0 ? 0 : 1)
