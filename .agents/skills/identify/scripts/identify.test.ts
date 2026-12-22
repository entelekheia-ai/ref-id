// SPDX-License-Identifier: Apache-2.0
//
// Runs `identify.ts` as a subprocess against fixtures built under the OS temp directory, never against
// the real home, git config or SSH agent. `IDENTIFY_SCRIPT` lets the same suite run against another copy
// of the script (see the skill's Gate step), so a path here is never hardcoded past this constant.

import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, "../../../..")
const SCRIPT = process.env.IDENTIFY_SCRIPT ?? join(HERE, "identify.ts")

// Mirrors `identify.ts`'s own `mirrorSpec()` so importing the package directly (for `verdict`) works from
// a fresh checkout too, without depending on a prior `mint` call having run first.
mkdirSync(join(ROOT, "packages/ref-id/spec"), { recursive: true })
for (const name of ["ref-id.json", "ref-id.json.sha256"]) {
  copyFileSync(join(ROOT, "spec", name), join(ROOT, "packages/ref-id/spec", name))
}
const refId: typeof import("../../../../packages/ref-id/src/index.ts") = await import(
  join(ROOT, "packages/ref-id/src/index.ts")
)

function tmpDir(prefix = "identify-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function withTmp<T>(fn: (dir: string) => T): T {
  const dir = tmpDir()
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function git(dir: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: dir, stdio: ["ignore", "ignore", "ignore"] })
}

function initRepo(dir: string, opts: { remote?: string } = {}): void {
  mkdirSync(dir, { recursive: true })
  git(dir, "init", "-q", "-b", "main")
  if (opts.remote) git(dir, "remote", "add", "origin", opts.remote)
}

function commitAll(dir: string, message = "init"): void {
  git(dir, "add", "-A")
  git(dir, "-c", "user.email=test@example.invalid", "-c", "user.name=test", "commit", "-q", "-m", message)
}

/** A blank per-test HOME, no real user config/credentials/SSH agent ever reaches the subprocess, and the
 * subprocess resolves the same temp directory the fixtures were built under (so `{tmp}` matches). */
function baseEnv(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: "1",
  }
  for (const key of ["TMPDIR", "TMP", "TEMP"]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return { ...env, ...extra }
}

interface RunResult {
  exitCode: number
  stdout: string
  json: any
}

function run(args: string[], env: NodeJS.ProcessEnv): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env })
    return { exitCode: 0, stdout, json: JSON.parse(stdout) }
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string }
    const stdout = failure.stdout ?? ""
    return { exitCode: failure.status ?? 1, stdout, json: stdout ? JSON.parse(stdout) : undefined }
  }
}

/** Shared assertion: a `folder` locator this script names never carries a `.` or `..` segment
 * (a consumer mapping the locator onto a path would otherwise inherit a traversal). */
function assertNoDotSegments(locator: string): void {
  for (const segment of locator.split("/")) {
    assert.notEqual(segment, ".", `locator "${locator}" contains a "." segment`)
    assert.notEqual(segment, "..", `locator "${locator}" contains a ".." segment`)
  }
}

test("a remote carrying userinfo never leaks the credential, and origin is omitted", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://alice:SECRET@example.invalid/Org%20X/repo.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, stdout, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.equal(json.status, "ok")
      assert.ok(!stdout.includes("SECRET"), "the credential must never reach stdout")
      assert.ok(!stdout.includes("alice:SECRET"))
      assert.equal(typeof json.originOmitted, "string", "the value does not fit origin-url, so it is dropped rather than kept")
      assert.ok(!json.ref.includes("origin="))
      if (json.type === "folder") assertNoDotSegments(json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a file outside any git repository is named from the nearest package.json", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "foo" }))
      writeFileSync(join(dir, "a.md"), "hi\n")
      const { exitCode, json } = run(["mint", "--path", join(dir, "a.md"), "--fragment", "x"], baseEnv(home))
      assert.equal(exitCode, 0)
      assert.equal(json.status, "ok")
      assert.equal(json.type, "folder")
      assert.equal(json.locator, "foo/a.md")
      assert.ok(json.ref.startsWith("ref:folder:foo/a.md"))
      assert.ok(json.ref.includes("corpus=package.json"))
      assertNoDotSegments(json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a scoped manifest is skipped for the nearest name that fits the folder pattern", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "acme-root" }))
      mkdirSync(join(dir, "sub"))
      writeFileSync(join(dir, "sub", "package.json"), JSON.stringify({ name: "@acme/x" }))
      writeFileSync(join(dir, "sub", "a.md"), "hi\n")
      const { exitCode, json } = run(["mint", "--path", join(dir, "sub", "a.md"), "--fragment", "x"], baseEnv(home))
      assert.equal(exitCode, 0)
      assert.equal(json.status, "ok")
      assert.equal(json.type, "folder")
      // The parent's name opens the locator; the path is measured from the parent, not from `sub/`.
      assert.equal(json.locator, "acme-root/sub/a.md")
      assert.ok(json.ref.includes("corpus=package.json"))
      assertNoDotSegments(json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a non-default port drops origin=; the default port is stripped and origin= is kept", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const nonDefault = join(dir, "repo-nondefault")
      initRepo(nonDefault, { remote: "https://example.invalid:8443/org/repo" })
      writeFileSync(join(nonDefault, "a.md"), "hi\n")
      commitAll(nonDefault)
      const port = run(["mint", "--path", join(nonDefault, "a.md"), "--fragment", "x", "--offline"], baseEnv(home))
      assert.equal(port.exitCode, 0)
      assert.ok(!port.json.ref.includes("origin="), "a non-default port is a different address, not a second spelling")
      assert.equal(typeof port.json.originOmitted, "string")

      const defaultPort = join(dir, "repo-defaultport")
      initRepo(defaultPort, { remote: "https://example.invalid:443/org/repo" })
      writeFileSync(join(defaultPort, "a.md"), "hi\n")
      commitAll(defaultPort)
      const stripped = run(["mint", "--path", join(defaultPort, "a.md"), "--fragment", "x", "--offline"], baseEnv(home))
      assert.equal(stripped.exitCode, 0)
      assert.ok(stripped.json.ref.includes("origin=https://example.invalid/org/repo"))
      assert.equal(stripped.json.originOmitted, undefined)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a global insteadOf rewrite to a local bare repo never turns a private origin public", () => {
  withTmp((dir) => {
    // The alias below only ever reaches the isolated `ls-remote` this script runs to check visibility:
    // the repo's own remote is stored with a different case, so the ambient `git config --get-all
    // remote.origin.url` lookup (unisolated, and identical in both the reviewed and the pre-review
    // script) does not itself apply the rewrite — only an unisolated visibility check would.
    const bareBase = join(dir, "rewrite-base")
    const barePath = join(bareBase, "org", "repo")
    mkdirSync(barePath, { recursive: true })
    execFileSync("git", ["init", "--bare", "-q", barePath])
    const seed = join(dir, "seed")
    initRepo(seed)
    writeFileSync(join(seed, "f"), "hi\n")
    commitAll(seed)
    execFileSync("git", ["push", "-q", barePath, "main"], { cwd: seed })

    const repo = join(dir, "repo")
    initRepo(repo, { remote: "https://EXAMPLE.INVALID/org/repo.git" })
    writeFileSync(join(repo, "a.md"), "hi\n")
    commitAll(repo)

    const globalConfig = join(dir, "global.gitconfig")
    writeFileSync(globalConfig, `[url "file://${bareBase}/"]\n\tinsteadOf = https://example.invalid/\n`)
    const home = join(dir, "blank-home")
    mkdirSync(home, { recursive: true })

    // Deliberately no --offline: this is the one test that must exercise the real (isolated) network
    // check, against the reserved host example.invalid, whose DNS is guaranteed to fail.
    const { exitCode, json } = run(
      ["mint", "--path", join(repo, "a.md"), "--fragment", "x"],
      baseEnv(home, { GIT_CONFIG_GLOBAL: globalConfig }),
    )
    assert.equal(exitCode, 0)
    assert.equal(json.visibility, "private", "the rewrite must not leak through the visibility check")
    assert.ok(json.variants, "a non-public visibility carries both variants")
    assert.ok(json.variants.private.ref.includes("origin=https://example.invalid/org/repo"))
    assert.ok(!json.variants.public.ref.includes("origin="))
    assertNoDotSegments(json.locator)
  })
})

test("--offline makes no request and reports both variants with a warning", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://example.invalid/org/repo" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"], baseEnv(home))
      assert.equal(exitCode, 0)
      assert.equal(json.visibility, "unknown")
      assert.match(json.visibilityBy, /--offline/)
      assert.ok(json.variants)
      assert.ok(json.variants.public.ref.startsWith("ref:folder:repo/a.md"))
      assert.ok(!json.variants.public.ref.includes("origin="))
      assert.ok(!json.variants.public.ref.includes("path="))
      assert.ok(json.variants.private.ref.includes("origin=https://example.invalid/org/repo"))
      assert.equal(typeof json.variants.warning, "string")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("two files at different paths in one repository mint distinct identifiers", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://example.invalid/org/repo" })
      writeFileSync(join(repo, "README.md"), "root\n")
      mkdirSync(join(repo, "crates", "x"), { recursive: true })
      writeFileSync(join(repo, "crates", "x", "README.md"), "crate\n")
      // The crate is deliberately named the same as the repository — proves that coincidence does not
      // collapse the two identifiers, since the `folder` corpus name comes from the repository, not
      // from this manifest.
      writeFileSync(join(repo, "crates", "x", "Cargo.toml"), '[package]\nname = "repo"\nversion = "0.1.0"\n')
      commitAll(repo)
      const root = run(["mint", "--path", join(repo, "README.md"), "--fragment", "x", "--offline"], baseEnv(home))
      const nested = run(
        ["mint", "--path", join(repo, "crates", "x", "README.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(root.exitCode, 0)
      assert.equal(nested.exitCode, 0)
      const verdict = refId.verdict(root.json.ref, nested.json.ref)
      assert.equal(verdict?.identity, "distinct")
      assertNoDotSegments(root.json.locator)
      assertNoDotSegments(nested.json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("the same file minted from a repo and from its worktree is the same identifier", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://example.invalid/org/repo" })
      writeFileSync(join(repo, "note.md"), "hello\n")
      commitAll(repo)
      const worktree = join(dir, "wt")
      execFileSync("git", ["worktree", "add", "-q", "-b", "wtbranch", worktree], { cwd: repo })
      const fromRepo = run(["mint", "--path", join(repo, "note.md"), "--fragment", "x", "--offline"], baseEnv(home))
      const fromWorktree = run(
        ["mint", "--path", join(worktree, "note.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(fromRepo.exitCode, 0)
      assert.equal(fromWorktree.exitCode, 0)
      const verdict = refId.verdict(fromRepo.json.ref, fromWorktree.json.ref)
      assert.equal(verdict?.identity, "same")
      assertNoDotSegments(fromRepo.json.locator)
      assertNoDotSegments(fromWorktree.json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("--root given through a symbolic link mints a locator with no . or .. segment", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const real = join(dir, "real")
      mkdirSync(join(real, "sub"), { recursive: true })
      writeFileSync(join(real, "sub", "a.md"), "hi\n")
      const link = join(dir, "link")
      symlinkSync(real, link)
      const { exitCode, json } = run(
        ["mint", "--path", join(link, "sub", "a.md"), "--root", link, "--fragment", "x"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.equal(json.locator, "real/sub/a.md")
      assertNoDotSegments(json.locator)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a repo with no remote is named ~/ under HOME and {tmp}/ under the temp directory", () => {
  const homeFixture = tmpDir("identify-home-")
  const spoofTmp = tmpDir("identify-spooftmp-")
  const elsewhere = tmpDir("identify-elsewhere-")
  const secondHome = tmpDir("identify-home2-")
  try {
    // Give the subprocess its own, different notion of "temp" so this fixture — itself built under the
    // real OS temp directory — is not ALSO a match for `{tmp}` once it doubles as HOME.
    const underHome = join(homeFixture, "proj")
    initRepo(underHome)
    writeFileSync(join(underHome, "a.md"), "hi\n")
    const homeResult = run(
      ["mint", "--path", join(underHome, "a.md"), "--fragment", "x"],
      baseEnv(homeFixture, { TMPDIR: spoofTmp, TMP: spoofTmp, TEMP: spoofTmp }),
    )
    assert.equal(homeResult.exitCode, 0)
    assert.ok(homeResult.json.ref.includes("path=~/proj"), homeResult.stdout)
    assert.ok(!homeResult.json.ref.includes(homeFixture), "no real path segment reaches the identifier")

    const underTmp = join(elsewhere, "proj2")
    initRepo(underTmp)
    writeFileSync(join(underTmp, "a.md"), "hi\n")
    const tmpResult = run(["mint", "--path", join(underTmp, "a.md"), "--fragment", "x"], baseEnv(secondHome))
    assert.equal(tmpResult.exitCode, 0)
    assert.match(tmpResult.json.ref, /path=\{tmp\}\/.*\/proj2/, tmpResult.stdout)
  } finally {
    rmSync(homeFixture, { recursive: true, force: true })
    rmSync(spoofTmp, { recursive: true, force: true })
    rmSync(elsewhere, { recursive: true, force: true })
    rmSync(secondHome, { recursive: true, force: true })
  }
})

test("origin= is the remote the repository records, not the caller's insteadOf rewrite of it", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://github.com/acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      // A mirror configured on this machine alone: `git remote get-url` would apply it.
      const gitconfig = join(home, "gitconfig")
      writeFileSync(gitconfig, '[url "https://mirror.example.invalid/"]\n\tinsteadOf = https://github.com/\n')
      const { exitCode, json, stdout } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home, { GIT_CONFIG_GLOBAL: gitconfig }),
      )
      assert.equal(exitCode, 0)
      assert.ok(json.ref.includes("origin=https://github.com/acme/tools"), `ref was ${json.ref}`)
      assert.ok(!stdout.includes("mirror.example.invalid"), "a machine-local rewrite must not reach the identifier")
      // The `.git` suffix on the remote names the corpus, not the locator: `tools`, not `tools.git`.
      assert.equal(json.locator, "tools/a.md")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("an SSH remote names the same corpus and origin= as its https equivalent", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "git@github.com:acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(json.ref.includes("origin=https://github.com/acme/tools"), `ref was ${json.ref}`)
      assert.equal(json.locator, "tools/a.md")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a scp-form SSH remote whose origin= is refused still folds its fallback corpus name to lowercase", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      // `ssh://git@github.com:22/Acme/Tools.git` fails looksLikeDnsHost's port-and-userinfo-free host
      // extraction not at all — it is refused because normaliseOrigin never accepts a non-default port —
      // so the corpus name here can only come from the fallback (lastSegmentName), never from
      // normaliseOrigin's result. Issue #36 requires the two to fold case the same way regardless of which
      // one supplies the name.
      initRepo(repo, { remote: "ssh://git@github.com:22/Acme/Tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.equal(json.locator, "tools/a.md", `ref was ${json.ref}`)
      assert.ok(!json.ref.includes("origin="), `ref was ${json.ref}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("git+ssh:// and ssh+git:// aliases never reach origin=, the same as ssh://", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      for (const scheme of ["git+ssh", "ssh+git"]) {
        const repo = join(dir, `repo-${scheme}`)
        initRepo(repo, { remote: `${scheme}://git@github.com-work/acme/tools.git` })
        writeFileSync(join(repo, "a.md"), "hi\n")
        commitAll(repo)
        const { exitCode, json } = run(
          ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
          baseEnv(home),
        )
        assert.equal(exitCode, 0)
        assert.ok(!json.ref.includes("origin="), `${scheme}: ref was ${json.ref}`)
        assert.equal(json.locator, "tools/a.md", `${scheme}: ref was ${json.ref}`)
        assert.match(json.originOmitted, /github\.com-work/, `${scheme}: ${json.originOmitted}`)
        assert.match(json.originOmitted, /local alias from ssh config/, `${scheme}: ${json.originOmitted}`)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a mixed-case https remote folds into a lowercase corpus name, matching origin=", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://GitHub.com/Acme/Tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.equal(json.locator, "tools/a.md")
      assert.ok(json.ref.includes("origin=https://github.com/acme/tools"), `ref was ${json.ref}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("an SSH host alias with a suffix omits origin=, naming the alias", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "git@github.com-work:acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(!json.ref.includes("origin="), `ref was ${json.ref}`)
      assert.equal(typeof json.originOmitted, "string")
      assert.match(json.originOmitted, /github\.com-work/)
      assert.match(json.originOmitted, /local alias from ssh config/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a single-word SSH host omits origin=, naming it, with the generic message (a single label never fits origin-url, alias or not)", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "git@work:acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(!json.ref.includes("origin="), `ref was ${json.ref}`)
      assert.equal(typeof json.originOmitted, "string")
      assert.match(json.originOmitted, /\bwork\b/)
      // A bare label carries no dot, so it fails `origin-url` on shape alone, with or without the alias
      // check — the alias wording is reserved for a host that would otherwise have passed (issue #37 note).
      assert.match(json.originOmitted, /does not fit origin-url/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("an IP-literal SSH remote omits origin= with the generic message, never the alias wording", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "git@192.168.1.10:acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(!json.ref.includes("origin="), `ref was ${json.ref}`)
      assert.equal(typeof json.originOmitted, "string")
      assert.match(json.originOmitted, /does not fit origin-url/)
      assert.doesNotMatch(json.originOmitted, /local alias from ssh config/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("an ssh:// URL with an alias host omits origin=, naming the alias", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "ssh://github.com-work/acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(!json.ref.includes("origin="), `ref was ${json.ref}`)
      assert.equal(typeof json.originOmitted, "string")
      assert.match(json.originOmitted, /github\.com-work/)
      assert.match(json.originOmitted, /local alias from ssh config/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("the alias message never contains a remote's userinfo", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "ssh://tok:secret@github.com-work/acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json, stdout } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.equal(typeof json.originOmitted, "string")
      assert.match(json.originOmitted, /local alias from ssh config/)
      assert.ok(!stdout.includes("secret"), "the credential must never reach the alias message")
      assert.ok(!stdout.includes("tok:secret"))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("an SSH host whose last label is an IDN xn-- label is accepted", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "git@example.xn--p1ai:acme/tools.git" })
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      assert.ok(json.ref.includes("origin=https://example.xn--p1ai/acme/tools"), `ref was ${json.ref}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

test("a remote made with `git remote set-url --add` names the corpus and origin= from the first value, not the last", () => {
  withTmp((dir) => {
    const home = tmpDir("identify-home-")
    try {
      const repo = join(dir, "repo")
      initRepo(repo, { remote: "https://github.com/acme/first" })
      git(repo, "remote", "set-url", "--add", "origin", "https://github.com/acme/second")
      writeFileSync(join(repo, "a.md"), "hi\n")
      commitAll(repo)
      const { exitCode, json } = run(
        ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"],
        baseEnv(home),
      )
      assert.equal(exitCode, 0)
      // `git config --get` alone would answer with the last value written (`second`); `git remote
      // get-url` and `fetch` both use the first, which is the value this locator and origin= must match.
      assert.ok(json.ref.includes("origin=https://github.com/acme/first"), `ref was ${json.ref}`)
      assert.equal(json.locator, "first/a.md")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------- golden outputs
//
// Recorded from the script before `mint` was moved onto `name()` (Plan-009 Track 7): the identifiers it
// mints are asserted by exact equality, so the switch cannot change one of them unseen. A case builds its
// fixture under a HOME inside a throwaway directory and gives the subprocess a different temp directory,
// so a machine-local `path=` hint reads `~/…` and never carries the temporary directory's name.

interface Golden {
  ref: string
  private: string | undefined
  public: string | undefined
  nameFrom: string | undefined
  originOmitted: string | undefined
}

function goldenOf(json: any): Golden {
  return {
    ref: json.ref,
    private: json.variants?.private.ref,
    public: json.variants?.public.ref,
    nameFrom: json.nameFrom,
    originOmitted: json.originOmitted,
  }
}

function golden(
  title: string,
  build: (home: string, dir: string) => string[],
  expected: Golden,
  extraEnv: (home: string) => NodeJS.ProcessEnv = () => ({}),
): void {
  test(`golden: ${title}`, () => {
    withTmp((dir) => {
      const home = join(dir, "home")
      const spoofTmp = join(dir, "spoof-tmp")
      mkdirSync(home, { recursive: true })
      mkdirSync(spoofTmp, { recursive: true })
      const args = build(home, dir)
      const result = run(args, baseEnv(home, { TMPDIR: spoofTmp, TMP: spoofTmp, TEMP: spoofTmp, ...extraEnv(home) }))
      assert.equal(result.exitCode, 0, result.stdout)
      assert.deepEqual(goldenOf(result.json), expected)
    })
  })
}

const NONE = { private: undefined, public: undefined, originOmitted: undefined }

function repoWith(dir: string, name: string, remote: string | undefined, files: Record<string, string> = { "a.md": "x\n" }): string {
  const repo = join(dir, name)
  initRepo(repo, remote ? { remote } : {})
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  if (remote) commitAll(repo)
  return repo
}

golden(
  "a package file the manifest ships is a pkg locator at the manifest's version",
  (home) => {
    const pkg = join(home, "pk")
    mkdirSync(join(pkg, "lib"), { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "goldpkg", version: "1.2.3", files: ["lib"] }))
    writeFileSync(join(pkg, "lib", "a.md"), "x\n")
    return ["mint", "--path", join(pkg, "lib", "a.md"), "--fragment", "x"]
  },
  { ...NONE, ref: "ref:pkg:npm/goldpkg@1.2.3/lib/a.md#x", nameFrom: "manifest" },
)

golden(
  "a file inside an npm package that npm would not ship is a folder locator named from the manifest",
  (home) => {
    const pkg = join(home, "pk")
    mkdirSync(join(pkg, "lib"), { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "goldpkg", version: "1.2.3", files: ["lib"] }))
    writeFileSync(join(pkg, "lib", "a.md"), "x\n")
    writeFileSync(join(pkg, "outside.md"), "x\n")
    return ["mint", "--path", join(pkg, "outside.md"), "--fragment", "x"]
  },
  { ...NONE, ref: "ref:folder:goldpkg/outside.md;corpus=package.json;path=~/pk#x", nameFrom: "manifest" },
)

golden(
  "--corpus names the npm package unversioned, from a file inside it",
  (home) => {
    const pkg = join(home, "pk")
    mkdirSync(join(pkg, "lib"), { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "goldpkg", version: "1.2.3", files: ["lib"] }))
    writeFileSync(join(pkg, "lib", "a.md"), "x\n")
    return ["mint", "--path", join(pkg, "lib", "a.md"), "--corpus"]
  },
  { ...NONE, ref: "ref:pkg:npm/goldpkg", nameFrom: "manifest" },
)

golden(
  "--corpus names the npm package unversioned, from its directory",
  (home) => {
    const pkg = join(home, "pk")
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "goldpkg", version: "1.2.3" }))
    return ["mint", "--path", pkg, "--corpus"]
  },
  { ...NONE, ref: "ref:pkg:npm/goldpkg", nameFrom: "manifest" },
)

golden(
  "--corpus names a crate from a nested Cargo.toml inside a repository with a remote",
  (_home, dir) => {
    const repo = repoWith(dir, "repo", "https://example.invalid/org/repo", {
      "a.md": "x\n",
      "crates/x/Cargo.toml": '[package]\nname = "repo"\nversion = "0.1.0"\n',
      "crates/x/README.md": "x\n",
    })
    return ["mint", "--path", join(repo, "crates", "x", "README.md"), "--corpus", "--offline"]
  },
  { ...NONE, ref: "ref:pkg:cargo/repo", nameFrom: "manifest" },
)

const ORIGIN = "origin=https://example.invalid/org/repo"

golden(
  "a file in a repository with a remote carries origin= privately and omits it publicly",
  (_home, dir) => {
    const repo = repoWith(dir, "repo", "https://example.invalid/org/repo")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ref: `ref:folder:repo/a.md;${ORIGIN}#x`,
    private: `ref:folder:repo/a.md;${ORIGIN}#x`,
    public: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "a nested file under a crate named like the repository keeps the repository's name",
  (_home, dir) => {
    const repo = repoWith(dir, "repo", "https://example.invalid/org/repo", {
      "a.md": "x\n",
      "crates/x/Cargo.toml": '[package]\nname = "repo"\nversion = "0.1.0"\n',
      "crates/x/README.md": "x\n",
    })
    return ["mint", "--path", join(repo, "crates", "x", "README.md"), "--fragment", "x", "--offline"]
  },
  {
    ref: `ref:folder:repo/crates/x/README.md;${ORIGIN}#x`,
    private: `ref:folder:repo/crates/x/README.md;${ORIGIN}#x`,
    public: "ref:folder:repo/crates/x/README.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "--path-hint adds the machine-local path= to the private variant only",
  (home) => {
    const repo = repoWith(home, "repo", "https://example.invalid/org/repo")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline", "--path-hint"]
  },
  {
    ref: `ref:folder:repo/a.md;${ORIGIN};path=~/repo#x`,
    private: `ref:folder:repo/a.md;${ORIGIN};path=~/repo#x`,
    public: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "--name-from-manifest in a repository whose manifest does not reach the file still names from origin",
  (_home, dir) => {
    const repo = repoWith(dir, "repo", "https://example.invalid/org/repo")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline", "--name-from-manifest"]
  },
  {
    ref: `ref:folder:repo/a.md;${ORIGIN}#x`,
    private: `ref:folder:repo/a.md;${ORIGIN}#x`,
    public: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "a remote carrying userinfo drops origin= and names the redacted remote",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "https://alice:SECRET@example.invalid/Org%20X/repo.git")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ...NONE,
    ref: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: "the remote (https://example.invalid/Org%20X/repo.git) does not fit origin-url",
  },
)

golden(
  "a non-default port drops origin=",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "https://example.invalid:8443/org/repo")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ...NONE,
    ref: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: "the remote (https://example.invalid:8443/org/repo) does not fit origin-url",
  },
)

golden(
  "the default port is stripped from origin=",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "https://example.invalid:443/org/repo")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ref: `ref:folder:repo/a.md;${ORIGIN}#x`,
    private: `ref:folder:repo/a.md;${ORIGIN}#x`,
    public: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "a scp-form SSH remote names the same corpus and origin= as its https equivalent",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "git@github.com:Acme/Tools.git")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ref: "ref:folder:tools/a.md;origin=https://github.com/acme/tools#x",
    private: "ref:folder:tools/a.md;origin=https://github.com/acme/tools#x",
    public: "ref:folder:tools/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "an SSH host alias drops origin= and still names the corpus",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "git@gh-work:acme/tools.git")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ...NONE,
    ref: "ref:folder:tools/a.md#x",
    nameFrom: "origin",
    originOmitted: "the remote (git@gh-work:acme/tools.git) does not fit origin-url",
  },
)

golden(
  "a mixed-case https remote folds into lowercase in both the corpus name and origin=",
  (_home, dir) => {
    const repo = repoWith(dir, "r", "https://EXAMPLE.invalid/Org/Repo.git")
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  {
    ref: `ref:folder:repo/a.md;${ORIGIN}#x`,
    private: `ref:folder:repo/a.md;${ORIGIN}#x`,
    public: "ref:folder:repo/a.md#x",
    nameFrom: "origin",
    originOmitted: undefined,
  },
)

golden(
  "a repository with no remote is named from its top level, with path= under HOME",
  (home) => {
    const repo = repoWith(home, "proj", undefined)
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x"]
  },
  { ...NONE, ref: "ref:folder:proj/a.md;path=~/proj#x", nameFrom: "toplevel" },
)

golden(
  "a file outside any repository is named from the nearest manifest, with corpus=",
  (home) => {
    const og = join(home, "og")
    mkdirSync(og, { recursive: true })
    writeFileSync(join(og, "package.json"), JSON.stringify({ name: "foo" }))
    writeFileSync(join(og, "a.md"), "x\n")
    return ["mint", "--path", join(og, "a.md"), "--fragment", "x"]
  },
  { ...NONE, ref: "ref:folder:foo/a.md;corpus=package.json;path=~/og#x", nameFrom: "manifest" },
)

golden(
  "--root names the corpus from the directory handed in, through a symbolic link",
  (home) => {
    mkdirSync(join(home, "real", "sub"), { recursive: true })
    writeFileSync(join(home, "real", "sub", "a.md"), "x\n")
    symlinkSync(join(home, "real"), join(home, "link"))
    return ["mint", "--path", join(home, "link", "sub", "a.md"), "--root", join(home, "link"), "--fragment", "x"]
  },
  { ...NONE, ref: "ref:folder:real/sub/a.md;path=~/real#x", nameFrom: "root" },
)

test("golden: an explicit --locator is taken as given and carries no nameFrom", () => {
  withTmp((dir) => {
    const result = run(["mint", "--type", "folder", "--locator", "c/p/a.md", "--fragment", "x"], baseEnv(dir))
    assert.equal(result.exitCode, 0, result.stdout)
    assert.deepEqual(goldenOf(result.json), { ...NONE, ref: "ref:folder:c/p/a.md#x", nameFrom: undefined })
    assert.equal(result.json.nameSource, "given")
  })
})

// ---------------------------------------------------------------- refusals of the naming step
//
// Expected values were recorded from the script as it stood at 0f350d3, before it called `name()`
// (`git show 0f350d3:.agents/skills/identify/scripts/identify.ts`, run through a scratch mirror of the
// repository layout), so a path character the locator refuses stays a `build-refused` at the `locator` part
// and is never reported as the corpus name being unusable.

const RESERVED_LOCATOR =
  "cannot build: a locator is handed to its validator verbatim and cannot carry a reserved character — refused at the locator"

function refusal(title: string, build: (home: string, dir: string) => string[], expected: { refusal: string; part?: string; because?: string }): void {
  test(`refusal: ${title}`, () => {
    withTmp((dir) => {
      const home = join(dir, "home")
      mkdirSync(home, { recursive: true })
      const result = run(build(home, dir), baseEnv(home))
      assert.equal(result.exitCode, 2, result.stdout)
      assert.equal(result.json.refusal, expected.refusal)
      assert.equal(result.json.evidence.part, expected.part)
      assert.equal(result.json.because, expected.because)
    })
  })
}

refusal(
  "a path character the locator refuses, in a git repository, is build-refused at the locator",
  (home) => {
    const repo = repoWith(home, "repo", undefined, { "docs/a#b.md": "x\n" })
    return ["mint", "--path", join(repo, "docs", "a#b.md"), "--fragment", "x", "--offline"]
  },
  { refusal: "build-refused", part: "locator", because: RESERVED_LOCATOR },
)

refusal(
  "a path character the locator refuses, in a file npm ships, is build-refused at the locator",
  (home) => {
    const pkg = join(home, "pk")
    mkdirSync(join(pkg, "lib"), { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "goldpkg", version: "1.2.3", files: ["lib"] }))
    writeFileSync(join(pkg, "lib", "a#b.js"), "x\n")
    return ["mint", "--path", join(pkg, "lib", "a#b.js"), "--fragment", "x"]
  },
  { refusal: "build-refused", part: "locator", because: RESERVED_LOCATOR },
)

refusal(
  "a resolved name outside the declared pattern is corpus-name-unusable, and carries no part",
  (home) => {
    const repo = repoWith(home, "_repo", undefined)
    return ["mint", "--path", join(repo, "a.md"), "--fragment", "x", "--offline"]
  },
  { refusal: "corpus-name-unusable", part: undefined, because: "the resolved name does not fit a declared corpus name" },
)
