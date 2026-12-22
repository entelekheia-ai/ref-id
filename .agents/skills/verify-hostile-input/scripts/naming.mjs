// SPDX-License-Identifier: Apache-2.0
// Hostile input for `name()` and `describe()`, through every implementation's `--name` and `--describe`.
//
//   node naming.mjs corpus [count] [seed]     default 20000 1
//   node naming.mjs timing [sizes…]           default 100000 1000000
//
// `corpus` draws every field of a NameInput from hostile atoms and ends with one verdict line per question:
//   agreement   an implementation answers `name()` or `describe()` differently from the TypeScript reference.
//               A package refused by one side only is an edge when the refusing side also parses the
//               identifier the other side built as `malformed`, and that identifier is not a plain one — the
//               Package URL validators part there. Every edge is counted by implementation and ecosystem: read
//               the `edge` lines, since a verdict cannot judge them
//   collision   two inputs whose package facts differ give one identifier. A folder is left out: its whole
//               locator is its name, so name `a` with subpath `b` and name `a/b` meet by declared rule
//   read-back   `describe()` of the identifier `name()` built does not return the package facts it was given
//   crash       an implementation exited non-zero or printed fewer rows than it read
// `timing` pumps one field per generator, at two sizes or more, and flags cost or output growing faster than the
// input. Growth past 1.5 times the size growth is timed again, three times at the largest size and at twice it, before
// it is reported. Not seen: a super-linear cost under about 0.15 s at the largest size, or under a larger linear one.
// Exit 1 when any verdict is not `none`.

import { spawn } from "node:child_process"
import { ROOT, escape, ports } from "./ports.mjs"

const [mode = "corpus", ...rest] = process.argv.slice(2)
const launchers = (flag) =>
  ports("parse", { browser: true }).map(([name, command, args]) => {
    const kept = args.filter((a) => a !== "--parse" && a !== "--canonical")
    return [name, command, [...kept, ...(flag === "--parse" ? (name === "swift" ? ["--parse"] : []) : [flag])]]
  })
const run = (command, args, input) =>
  new Promise((resolve) => {
    const start = process.hrtime.bigint()
    const child = spawn(command, args, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] })
    const timer = setTimeout(() => child.kill("SIGKILL"), Number(process.env.TIMEOUT ?? 60) * 1000)
    const out = []
    let err = ""
    child.stdout.on("data", (chunk) => out.push(chunk))
    child.stderr.on("data", (chunk) => (err += chunk))
    child.stdin.on("error", () => {}) // a child that died early is reported by its exit, not by EPIPE
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      const seconds = Number(process.hrtime.bigint() - start) / 1e9
      resolve({ code: code ?? signal, seconds, rows: Buffer.concat(out).toString("utf8").split("\n").filter(Boolean), err: err.slice(0, 200) })
    })
    child.stdin.end(input)
  })
const all = (flag, lines) => Promise.all(launchers(flag).map(async ([name, c, a]) => [name, await run(c, a, lines.join("\n") + "\n")]))
let bad = 0
const verdict = (question, found) => {
  if (found.length) bad++
  console.log(`verdict ${question}: ${found.length ? found.length : "none"}`)
  for (const line of found.slice(0, 8)) console.log(`    ${line.slice(0, 420)}`)
}

if (mode === "corpus") {
  const count = Number(rest[0] ?? 20000)
  let state = Number(rest[1] ?? 1) >>> 0
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const pick = (list) => list[random(list.length)]
  const atoms = ["a", "x", "1", "/", "@", "?", "=", "&", "#", ";", ":", "%", "%2", "%2F", "%40", "%zz", "%00", "%C3", ".", "..", "-", "_", "+", " ", "\n", "\r", "\t", "\0", "\\", "\"", "\u0301", "\u200d", "\u202e", "\u2028", "\u20e3", "é", "😀", "ref:", "__proto__", "constructor"]
  const hostile = (max) => Array.from({ length: 1 + random(max) }, () => pick(atoms)).join("")
  const mixed = (good, max) => (random(3) ? pick(good) : random(2) ? pick(good) + hostile(2) : hostile(max))
  const input = () => {
    const isPackage = random(4) > 0
    const value = { use: { type: isPackage ? "package" : "folder" } }
    // Now and then the block that was not chosen is there too, or the one that was is not.
    if (isPackage ? random(40) > 0 : random(3) === 0) {
      value.package = { ecosystem: mixed(["npm", "pypi", "cargo", "github", "golang", "xpto"], 3), name: mixed(["x", "@a/x", "a/x", "x%401"], 5), published: random(3) > 0 }
      if (random(3)) value.package.version = mixed(["1", "1.0.0-b.1", "release%2F1", "1+b"], 4)
    }
    if (isPackage ? random(6) === 0 : random(40) > 0) {
      value.folder = { name: mixed(["x", "a/b", ".x"], 5) }
      if (random(2)) value.folder.origin = mixed(["https://github.com/a/b", "git@github.com:a/b.git"], 3)
    }
    if (random(2)) value.subpath = mixed(["a.ts", "docs/a", "..a", "%2E%2E"], 5)
    for (const flag of ["version", "subpath", "origin"]) if (random(4) > 0 && ((flag === "subpath" ? value.subpath : value[value.use.type]?.[flag]) || random(30) === 0)) value.use[flag] = true
    return value
  }
  const values = Array.from({ length: count }, input)
  const lines = values.map((v) => JSON.stringify(v))
  const named = await all("--name", lines)
  const crash = named.filter(([, r]) => r.code !== 0 || r.rows.length !== lines.length).map(([n, r]) => `${n} --name exit ${r.code}, ${r.rows.length}/${lines.length} rows ${r.err}`)
  const idOf = (row) => (row.parts ? `ref:${row.parts.type}:${row.parts.locator}` + (row.parts.qualifiers ?? []).map(([k, v]) => `;${k}=${v}`).join("") : undefined)
  const rows = Object.fromEntries(named.map(([n, r]) => [n, r.rows.map((l) => JSON.parse(l))]))
  // Every identifier any implementation built, read back and re-parsed by all of them.
  const built = [...new Set(Object.values(rows).flatMap((list) => list.map(idOf).filter(Boolean)))]
  const at = new Map(built.map((id, i) => [id, i]))
  const [described, parsed] = await Promise.all([all("--describe", built.map(escape)), all("--parse", built.map(escape))])
  for (const [flag, list] of [["--describe", described], ["--parse", parsed]])
    for (const [n, r] of list) if (r.code !== 0 || r.rows.length !== built.length) crash.push(`${n} ${flag} exit ${r.code}, ${r.rows.length}/${built.length} rows ${r.err}`)
  const seen = Object.fromEntries(described.map(([n, r]) => [n, r.rows.map((l) => JSON.parse(l))]))
  const status = Object.fromEntries(parsed.map(([n, r]) => [n, r.rows.map((l) => JSON.parse(l).status)]))
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v)
  const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
  const agreement = []
  const collision = []
  const readBack = []
  const edges = {}
  // An edge is a Package URL one validator accepts and another calls malformed, on an identifier that holds something
  // unusual. A difference of any other kind, or on a plain identifier, is a disagreement — except the one plain edge
  // `docs/reference/implementation-differences.md` measures: the Rust crate refuses a namespace on `cargo` and `pypi`.
  const PLAIN = /^ref:pkg:(?:npm\/@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z]+(?:\/[a-z0-9._-]+)+)(?:@[A-Za-z0-9._+-]+(?:\/[a-z0-9._-]+)*)?$/
  const isEdge = (name, id, i) => {
    const pair = [status[name][i], status.typescript[i]]
    if (name === "typescript-browser" || !id.startsWith("ref:pkg:") || !pair.includes("ok") || !pair.includes("malformed")) return false
    if (PLAIN.test(id) && !(name === "rust" && pair[0] === "malformed" && /^ref:pkg:(?:cargo|pypi)\/[^/@]+\/[^/@]+/.test(id))) return false
    const key = `${name} ${pair[0] === "ok" ? "accepts" : "refuses"} ${/^ref:pkg:(npm|pypi|cargo|github|golang|xpto)\//.exec(id)?.[1] ?? "other"}`
    edges[key] = (edges[key] ?? 0) + 1
    return true
  }
  // The line protocol reads `\\n` and `\\r` as escapes, so an identifier holding either as text cannot be sent.
  const sendable = (id) => !/\\[nr]/.test(id)
  let unsent = 0
  const accepted = {}
  for (const name of Object.keys(rows)) {
    const owner = new Map()
    accepted[name] = 0
    values.forEach((value, i) => {
      const [mine, theirs] = [rows[name][i], rows.typescript[i]]
      if (!same(mine, theirs)) {
        const id = idOf(mine) ?? idOf(theirs)
        const oneRefused = (mine.refusal === "out-of-format") !== (theirs.refusal === "out-of-format")
        const mayBeEdge = value.use.type === "package" && oneRefused && id
        if (mayBeEdge && !sendable(id)) unsent++
        else if (!(mayBeEdge && isEdge(name, id, at.get(id))))
          agreement.push(`${name} name ${lines[i]} → ${JSON.stringify(mine)} vs ${JSON.stringify(theirs)}`)
      }
      const id = idOf(mine)
      if (!id) return
      accepted[name]++
      if (value.use.type !== "package") return
      const { ecosystem, name: item, version } = value.package
      const facts = { type: "package", package: { ecosystem, name: item, ...(value.use.version ? { version } : {}) }, ...(value.use.subpath ? { subpath: value.subpath } : {}) }
      const key = JSON.stringify(facts)
      if ((owner.get(id) ?? key) !== key) collision.push(`${name} ${JSON.stringify(id)} ← ${owner.get(id)} and ${key}`)
      owner.set(id, key)
      if (sendable(id) && !same(seen[name][at.get(id)], facts)) readBack.push(`${name} ${JSON.stringify(id)} → ${JSON.stringify(seen[name][at.get(id)])} from ${key}`)
    })
    seen[name].forEach((mine, i) => {
      if (!sendable(built[i]) || same(mine, seen.typescript[i])) return
      if (!isEdge(name, built[i], i)) agreement.push(`${name} describe ${JSON.stringify(built[i])} → ${JSON.stringify(mine)} vs ${JSON.stringify(seen.typescript[i])}`)
    })
  }
  console.log(`inputs ${count}, accepted ${JSON.stringify(accepted)}, identifiers ${built.length}, not sendable ${unsent}`)
  for (const key of Object.keys(edges).sort()) console.log(`edge ${key}: ${edges[key]}`)
  verdict("agreement", agreement)
  verdict("collision", collision)
  verdict("read-back", readBack)
  verdict("crash", crash)
} else {
  const sizes = (rest.length ? rest : ["100000", "1000000"]).map(Number)
  if (sizes.length < 2 || !sizes.every((n, i) => Number.isInteger(n) && n > (i ? sizes[i - 1] : 0))) {
    console.error("usage: naming.mjs timing <size> <larger size> […] — growth needs two whole, increasing sizes")
    process.exit(2)
  }
  const pk = (over, subpath) => JSON.stringify({ package: { ecosystem: "npm", name: "x", version: "1", published: true, ...over }, ...(subpath === undefined ? {} : { subpath }), use: { type: "package", version: true, ...(subpath === undefined ? {} : { subpath: true }) } })
  const fo = (folder, subpath) => JSON.stringify({ folder: { name: "x", ...folder }, ...(subpath === undefined ? {} : { subpath }), use: { type: "folder", ...(folder.origin ? { origin: true } : {}), ...(subpath === undefined ? {} : { subpath: true }) } })
  const rep = (s, n) => s.repeat(Math.floor(n / s.length))
  const generators = {
    ecosystemLetters: ["--name", (n) => pk({ ecosystem: rep("a", n) + "!" })],
    nameSegments: ["--name", (n) => pk({ name: rep("a/", n) + "@" })],
    nameAccepted: ["--name", (n) => pk({ name: rep("a", n) })],
    nameUnicode: ["--name", (n) => pk({ name: rep("é", n) })],
    versionLetters: ["--name", (n) => pk({ version: rep("a", n) + "/" })],
    versionPercent: ["--name", (n) => pk({ version: rep("%61", n) })],
    subpathDots: ["--name", (n) => pk({}, rep(".", n) + "/..")],
    subpathEmptySegments: ["--name", (n) => pk({}, rep("/", n) + "..")],
    subpathTriples: ["--name", (n) => pk({}, rep(".../", n) + "..")],
    subpathAccepted: ["--name", (n) => pk({}, rep("a/", n) + "b")],
    folderSegments: ["--name", (n) => fo({ name: rep("..a/", n) + ".." })],
    folderOriginDots: ["--name", (n) => fo({ origin: "https://" + rep("a.", n) + "!" })],
    folderOriginSegments: ["--name", (n) => fo({ origin: "https://example.com/" + rep("a/", n) + "b.git" })],
    unknownMembers: ["--name", (n) => JSON.stringify({ use: { type: "folder" }, folder: { name: "x" }, ...Object.fromEntries(Array.from({ length: Math.floor(n / 12) }, (_, i) => ["k" + i, 1])) })],
    deepMember: ["--name", (n) => `{"use":{"type":"folder"},"folder":{"name":${rep("[", n / 2)}${rep("]", n / 2)}}}`],
    describeSlashAts: ["--describe", (n) => "ref:pkg:npm/" + rep("@a/", n) + "x@1"],
    describeSegments: ["--describe", (n) => "ref:pkg:npm/x@1/" + rep("a/", n) + "b"],
    describeAts: ["--describe", (n) => "ref:pkg:npm/x" + rep("@", n)],
    describeFolder: ["--describe", (n) => "ref:folder:" + rep("a/", n) + "b"],
  }
  const longest = (v) => (typeof v === "string" ? Buffer.byteLength(v) : v && typeof v === "object" ? Math.max(0, ...Object.values(v).map(longest)) : 0)
  const startup = {}
  for (const flag of ["--name", "--describe"]) for (const [n, c, a] of launchers(flag)) startup[n + flag] = (await run(c, a, (flag === "--name" ? fo({}) : "ref:folder:a") + "\n")).seconds
  const [slow, big, dead] = [[], [], []]
  const died = (r) => r.rows[0] === undefined || !(r.code === 0 || (r.code === 1 && r.rows[0].includes('"threw"')))
  for (const [generator, [flag, make]] of Object.entries(generators)) {
    const cells = []
    for (const [name, command, args] of launchers(flag)) {
      const seconds = []
      let row
      for (const n of sizes) {
        const line = make(n)
        const r = await run(command, args, line + "\n")
        seconds.push(r.code === "SIGKILL" ? Infinity : Math.max(r.seconds - startup[name + flag], 0))
        // `--name` exits 1 after a line outside the schema, having printed its row; anything else is a death.
        row = r.rows[0]
        if (died(r)) dead.push(`${name} ${generator} n=${n} exit ${r.code} ${r.err}`)
        else {
          const ratio = longest(JSON.parse(row)) / Buffer.byteLength(line)
          if (ratio > 3) big.push(`${name} ${generator} n=${n} out×${ratio.toFixed(1)}`)
        }
      }
      // A small time is mostly noise, so a suspicion is confirmed where the cost is large enough to read: doubling the
      // input doubles a linear cost and quadruples a quadratic one.
      const growth = seconds.at(-1) / Math.max(seconds.at(-2), 0.01)
      if (growth > 1.5 * (sizes.at(-1) / sizes.at(-2))) {
        // The lowest of three: another process can only add time.
        const lowest = async (n) => {
          let best = Infinity
          for (let i = 0; i < 3; i++) {
            const r = await run(command, args, make(n) + "\n")
            if (r.code === "SIGKILL") return Infinity
            if (died(r)) dead.push(`${name} ${generator} n=${n} exit ${r.code} ${r.err}`)
            best = Math.min(best, r.seconds - startup[name + flag])
          }
          return best
        }
        const once = await lowest(sizes.at(-1))
        const doubled = (await lowest(2 * sizes.at(-1))) / Math.max(once, 0.01)
        if (!(doubled <= 3)) slow.push(`${name} ${generator} ×${growth.toFixed(0)}, then ×${doubled.toFixed(1)} for ×2`)
      }
      const kind = row === undefined ? "none" : (Object.keys(JSON.parse(row) ?? { null: 0 }).join("+") || "?")
      cells.push(`${name}=${seconds.at(-1).toFixed(2)}s[${kind.slice(0, 18)}]`)
    }
    console.log(`${generator.padEnd(22)} n=${sizes.at(-1)} ${cells.join(" ")}`)
  }
  verdict("super-linear", slow)
  verdict("amplification", big)
  verdict("crash", dead)
}
process.exitCode = bad ? 1 : 0
