# @entelekheia/ref-id

## 0.9.1

### Patch Changes

- 03ba8ba: The Swift package `RefId` builds on Linux. It told a JSON boolean from a number with Core Foundation, which only Apple's platforms export. On Swift 6.4, x86-64 and arm64, it passes every conformance vector and agrees with the other implementations over the whole differential. Nothing changes on Apple platforms.

## 0.9.0

### Minor Changes

- f06a261: The specification now decides when a `pkg` locator is valid and how its `canonical` is spelled, so the TypeScript, Rust, Swift and Python packages give the same answer. Before, each asked a different Package URL library, and an identifier accepted in one language could be refused in another. `packageurl-js`, the `packageurl` crate and `packageurl-python` leave the dependencies. The specification moves to `specVersion` 1.8.0, with the new `packageUrl` key.

  **Some identifiers that were accepted, in every language or in some, are now `malformed`,** at `locator`, or at the qualifier key when the locator belongs to a nested identifier (`by=`). Look for these shapes in stored identifiers:

  - an empty version: `npm/x@`, `npm/x@/a`;
  - a second raw `@` in the version, or a raw `@` in the qualifiers of an unversioned package, unless it follows a `/`: `npm/x@1@2`, `npm/x?a=b@c`. Write it as `%40`;
  - an empty name, or a name that opens on a raw `@`: `npm/x/`, `npm/acme/@1`, `npm/@x@1.0.0`;
  - a type that holds a character outside letters, digits, `.` and `-`, that does not open on a letter, or that follows a space: `n_m/x@1`, `n+m/x@1`;
  - a percent-escape that does not decode to UTF-8 before the subpath: `npm/a@1%zz`, `npm/a@1%C3`. In a subpath a `%` stays plain text;
  - an encoded `/` in a namespace segment: `generic/a%2Fb/c@1`;
  - a segment that is exactly `.` or `..`, in the namespace, the name or the subpath: `npm/a/%2E%2E/x`, `npm/x@1/../b`;
  - a qualifier with no `=`, with a key that is not letters, digits, `.`, `-` and `_` after a first letter, or repeated: `npm/x@1?a`, `npm/x@1?a=1&a=2`;
  - a raw control character, or a raw character that shows nothing or reorders the text around it (a tab, U+202E, a zero-width space or joiner, a Hangul filler; the list is `packageUrl.neverRaw`), anywhere in the locator. Before the subpath, write it encoded: `npm/a%E2%80%AEb@1`. In a subpath it has no spelling, so a file name holding one, such as an emoji built with a zero-width joiner, can no longer be named;
  - in TypeScript, a lone surrogate in the namespace, the name, the version or a qualifier value.

  A `malformed` identifier compares with nothing, itself included, and `describe()` returns null for it. `name()` refuses the same shapes as `out-of-format`, so a name such as `a/../x` or a version such as `1%zz` no longer composes.

  **A raw `/` in a qualifier value after a version opens the subpath**, as it did before in the implementations that accepted it: `npm/x@1?repository_url=https://e.com/a` is `ok` and reads as the value `https:` with the subpath `e.com/a`. Write the `/` as `%2F`.

  Other identifiers go the other way and are now `ok` in every language, because the rules of a single registry are no longer checked (`maven/x@1.0.0`, `cargo/a/x@1.0.0`) and an empty subpath segment is dropped (`npm/x@1/a//b`).

  The `canonical` field changes for some locators: npm keeps its case (`pkg:npm/%40AcMe/X@2.0.0`), a `+` is written `%2B`, and the lowercase rules cover `bitbucket`, `composer`, `github`, `hex`, `huggingface` (version), `pypi` and `qpkg` (namespace). A run of `-`, `_` and `.` in a `pypi` name becomes one `-` (`pypi/x.y` is spelled `pkg:pypi/x-y`). Comparison reads the identifier as written, so no two identifiers that both stay `ok` compare differently.

## 0.8.0

### Minor Changes

- 310a8ed: Adds `name()` and `describe()`, in the TypeScript package and in the Rust crate, the Python package and the Swift package. `name()` turns facts about a package or a folder into the parts `build()` takes, refusing with a code (`block-missing`, `flag-without-datum`, `subpath-without-version`, `out-of-format`) and reporting observations; an argument outside the `NameInput` schema is a caller error, and TypeScript throws a `TypeError`. `describe()` reads a `pkg` or `folder` identifier back into those facts, and returns null when `name()` would refuse one of them (`ref:pkg:npm/x@1?a=b`, whose version would hold a raw `?`), so whatever it returns, `name()` composes back into the same locator. The specification moves to `specVersion` 1.7.0, with the `naming` key and the `name` and `describe` vector groups. The origin is taken as given: normalise it to the `origin-url` form before calling `name()`. Package fields follow the Package URL specification: an ecosystem is a lowercase type (`npm`, not `NPM`), refused as `out-of-format` rather than lowercased; a raw separator inside a version or a name is refused as `out-of-format`, so percent-encode it first (`release%2F1.0`). A subpath is taken as written, never decoded, and a segment that is exactly `.` or `..` is refused the same way.

### Patch Changes

- 75194f6: `name()` reads each field of its input once, in the TypeScript and Python packages, so the value it checks is the value it composes. A getter or mapping that changed its answer between reads could pass the check with one value and be composed with another. In Python, a field given as a `(str, Enum)` member is now composed as its text (`npm`), not as the name formatting gives it (`Ecosystem.NPM`). Python reads every declared attribute, the block that was not chosen included, so an object missing one now raises `AttributeError`.
- 3f37dfb: The published build no longer ships source maps. They carried the full original source, and nothing in the package read them.

## 0.7.1

### Patch Changes

- 7b62d4e: The Swift package `RefId` builds on every Apple platform: macOS 13, iOS 16, Mac Catalyst 16, tvOS 16,
  watchOS 9 and visionOS 1 onwards, the releases that ship Swift's `Regex`. Its manifest declared macOS alone,
  so an iOS or Mac Catalyst app resolving it inherited a deployment target older than `Regex` and failed to
  compile. No behaviour changes.

## 0.7.0

### Minor Changes

- 2301b75: Spec 1.6.0: the edges a fourth implementation exposed are now rules, each bound by vectors. The same release
  publishes that implementation — `ref-id` on PyPI, a Python package held to the same vectors, the same
  surface and the same differential as the TypeScript, Rust and Swift ones.

  - `canonicalise` defines its numbers: an integer whose magnitude is at most `version.maximum`
    (9007199254740991) is written as that integer, an integral value written as `1.0` or `1e2` is that
    integer, and any other number is refused with `SpecIntegrityError`. A new `canonicalisation` vector
    group binds it, with raw JSON text as input.
  - A version literal above `version.maximum` parses as `unsupported`, `versionText` keeping the literal and
    `version` reporting the maximum — before, `version` was a rounded float.
  - `digest` refuses a member holding a lone surrogate with `DigestError`, instead of encoding it as U+FFFD,
    which let two different members digest alike; `validateEnvelope` inherits the refusal.
  - `parse` no longer throws on a qualifier key that names an `Object.prototype` member (`constructor`); every
    lookup keyed by a qualifier, refinement or type is an own-property test.
  - A refinement declaring `maximum` (`lines`, `item`, `para`, each pointing at `/version/maximum`) refuses,
    as malformed at that refinement, any integer above it — before, a `lines` bound past 2^53 was admitted
    after losing precision.
  - `loadSpecFrom` and `canonicalise` refuse with `SpecIntegrityError` instead of letting `SyntaxError`,
    `RangeError` or a file-system error escape.
  - A dialect adaptation declares an `anchor`, replacing only the `$` that ends a pattern.

## 0.6.0

### Minor Changes

- 0daad8e: Spec 1.5.0: location enters an identifier as a hint, never as identity (ADR-0006).

  - Three location qualifiers — `path=` (a directory opening on `~`, `{tmp}`, `{config}`, `{data}` or
    `{cache}`, or an absolute path outside them), `origin=` (a repository's `https` address in one
    spelling) and `corpus=` (a manifest or a nested `ref:` that declares the name).
  - `verdict(a, b)`: what two identifiers mean together once some qualifiers are hints — an identity axis
    (`same`, `covers`, `coveredBy`, `distinct`, `undetermined`), a content axis read from `state=`, and
    `decidedBy`. It agrees with `covers` on every pair.
  - A `folder` locator segment that is exactly `.` or `..` is now `malformed` at the locator.

  **What a 1.4.0 reader sees change:** `path=`, `origin=` and `corpus=` were unknown keys and carried
  through whatever their value; a value outside their forms is now `malformed` at the key, and so is any of
  the three written after `#`. A `folder` locator with a `.` or `..` segment was `ok` and is now `malformed`.
  Everything else keeps its parse.

## 0.5.0

### Minor Changes

- 18e27af: An `ai-model` locator opens on the provider serving the model, then carries the id it is served under:
  `ref:ai-model:anthropic/claude-opus-5-5`, `ref:ai-model:azure.ai.inference/claude-opus-5-5`,
  `ref:ai-model:ollama/llama3:8b`. One served id through two providers is now two models, and a locator of
  one segment — `ref:ai-model:omlx` — names the provider alone and covers every model it serves. The provider
  is an OpenTelemetry `gen_ai.provider.name` well-known value where one applies, and the name of the runtime
  that executes the model otherwise — a server or a library linked in-process (`mlx`, `llama.cpp`); its
  segment is lowercase and admits no `:` or `@`. With no server, the served id is the name the weights'
  source declares (`ref:ai-model:llama.cpp/<org>/<repo>/<file>.gguf`), never a filesystem path.
  An application that embeds and configures a runtime is itself the provider; the engine is recorded as
  `;by=` with a nested identifier that is a bare pointer — a released package where the version is known,
  the unversioned package where it is not, with the unknown kept in the consumer's own record.

  **An identifier written under the previous grammar changes meaning.** An uppercase served id or an Ollama
  tag (`ref:ai-model:llama3:8b`) is now `malformed`; a lowercase served id without a colon
  (`ref:ai-model:claude-opus-5`) still parses, as a provider. A store holding identifiers of this type must
  rewrite them to `<provider>/<served id>` — the provider was never recorded, so no parser can supply it.
  No code changed: the three implementations read the pattern from the specification.

- dd50d26: `covers` and `samePackage` descend one level into a nested identifier. Where a qualifier's value is a
  nested `ref:` on both sides, the pair is compared with the same relation on the decoded identifiers, so
  `…;by=ref:pkg:github/ggml-org/llama.cpp` now covers `…;by=ref:pkg:github/ggml-org/llama.cpp@b10931`, and two
  releases of one engine are the same package. A digest, a timestamp, plain text, a nested identifier facing a
  digest, and a nested pair at a scheme version the relation refuses are still compared byte for byte.
  **A comparison result a store kept may flip from `false` to `true`** — for such a pair only; no identifier
  changes meaning.

  New: `relate(a, b)` reports how two identifiers relate in each dimension — type, scheme version, locator
  stem and version, declared-name path, each refinement and each qualifier — as `equal`, `covers`,
  `coveredBy` or `differ`, with a `nested` result for a qualifier holding a nested identifier on both sides,
  and `null` for a pair that has no parts to relate. `covers`, `coveredBy` and `samePackage` are its
  reductions.

  `sameIdentifier` answers `false`, rather than throwing, when either identifier is malformed or at a scheme
  version this package does not implement: such an identifier names nothing, itself included.

  **Three spellings that named one thing are now one identifier.** The canonical form — what
  `canonicalIdentifier` returns and `sameIdentifier` compares — sorts refinements by key as it already sorted
  qualifiers (each is a filter, and filters combine with AND), writes a nested identifier in its own canonical
  form, and omits the version slot when it holds the default version: `ref:1:pkg:npm/x` and `ref:pkg:npm/x`
  are one identifier. A `sameIdentifier` result or a canonical form a store kept may change for such
  spellings; `parse` still reports `explicitVersion`, and `serialise` still writes back what was read.

  Comparison is byte for byte in every implementation: two Unicode spellings of one text (composed and
  decomposed) are two identifiers, and a segment boundary is the byte `/`.

  The public surface is declared in the specification, and this release aligns the package with it:

  - `canonical` is now `canonicalIdentifier`; `canonical` remains as a deprecated alias.
  - The types `Fragment` (was `ParsedFragment`), `Spec` (was `RefIdSpec`), `RelateResult`, `Relation`,
    `QualifierRelation` and `IdentifierOrParsed` are exported; the old names remain as deprecated aliases.
  - `canonicalise` raises a `SpecIntegrityError` for the values the specification's canonicalisation refuses
    (a non-integer number, an unmappable type), where it raised a plain `Error`.

  The Rust crate and the Swift package gain the same operations under the same names — `same_identifier`
  and `sameIdentifier`, `relate`, identifiers accepted as a string or a parse result (in Rust through a
  trait implemented for `str`, `String` and `ParseResult`, so `&String` arguments keep compiling) — and the Swift
  package's `canonicalJSON(_:)` and `loadSpec(from:)` become `canonicalise(_:)` and `loadSpecFrom(_:)`, the
  old names kept as deprecated aliases.

- 59e0619: The specification now calls itself `specVersion` 1.4.0. The type registry, the path moving into the locator,
  `relate` and the `ai-model` provider all changed since 1.3.0 without the document's version moving, so 0.3.0,
  0.4.0 and the release before this one embedded different registries under one `specVersion`. A consumer that
  pins `specVersion` can tell this release apart from them; 1.3.0 is ambiguous and needs the package version
  read beside it.

  A `folder` identifier's fragment is the leaf: the locator carries the path down to the file's directory, so a
  file is `ref:folder:acme-tools/docs#guide.md` and never `ref:folder:acme-tools#docs/guide.md`. The parse vector
  that spelled a path in the fragment, and the example in the reference, now use the leaf form. No parser
  enforces the rule — the fragment's grammar belongs to whoever mints — so an identifier written the other way
  still parses, and names the same file under a second spelling that `sameIdentifier` reports as different.

### Patch Changes

- 59e0619: A repeated qualifier or refinement key that the specification does not declare now parses as `malformed`
  at that key, as a repeated declared key always did. `parse('ref:ai-model:anthropic/x;effort=low;effort=medium')`
  threw `SpecVersionError` instead — the error meant for a package naming a part its spec lacks, raised here
  for a key the identifier itself carried. Fixed in the three implementations, and bound by two new parse
  vectors so a fourth cannot reintroduce it with every suite green.
- 6933215: `BuildError`'s message names the refused part — `cannot build: the assembled string is malformed — refused at
the locator` — in the TypeScript, Rust and Swift implementations, and each suite now checks that every build
  error vector's part appears in the message. A part that `parse` reported while checking the assembled string
  is carried verbatim, so a key the spec does not declare no longer turns a build refusal into a
  `SpecVersionError`. The reference and the `identify` skill state what an `unknown` locator admits: one `:`
  closing the species and one trailing `@`, so a composed label carrying more fits only in the fragment.

## 0.4.0

### Minor Changes

- dd95fbe: Nine locator types, and two relations equality cannot express.

  `domain` becomes `url`, whose path segment refuses `:` so that a name carrying its own version after a
  colon is refused rather than absorbed whole. `dot-agent` is retired: an identifier written against it
  still parses, as `uncovered`, and its four namespace tiers are re-expressed under `url`, `email` and the
  new `unknown`. `unknown` carries an optional species before the first `:`, so an authority this registry
  does not cover is still named precisely. `tel`, `isbn` and `gtin` enter, and the last two are the first
  types whose validator computes a check digit rather than matching a shape.

  `samePackage` answers whether two identifiers name the same released thing at whatever version each
  declares. `covers` answers whether the first is the second with less declared — the general covers the
  specific and not the reverse — which makes a partial identifier a query over a store keyed by identifier.

  The scheme stays at identifier version 1 throughout.

- 9f9efdd: The locator carries the path to a file, and the fragment names what is declared inside that file.

  A `folder` locator continues into the subtree it names, one segment per directory, so
  `ref:folder:acme-tools/docs/guide.md#Setup` names a heading in a file rather than hanging that
  heading on the corpus. A `pkg` locator carries a path after its version, which leaves for the
  Package URL as that format's own subpath component — `ref:pkg:npm/x@1.0.0/docs/guide.md` now
  canonicalises to `pkg:npm/x@1.0.0#docs/guide.md` instead of folding the path into the version as
  `@1.0.0%2Fdocs%2Fguide.md`. With no version declared there is no marker separating the name from the
  path, so a file in an unversioned corpus is named through `folder`.

  `covers` follows: the general stem now reaches the specific one when it is equal **or a whole
  segment prefix** of it, so a corpus covers the files under it. The segment boundary is load-bearing —
  `acme-tools` does not cover `acme-tools-extra`. A path stays in the stem and only the version leaves
  it, so one file at two releases is one package and two files in one release are not.

  One conformance vector is revoked: a corpus name may now contain a path separator.

  A mailbox carries the items served under it. `email` refused a path because its locator is an RFC 5322
  addr-spec, and the dispatch entry stated the reason as a claim about the world — _"nothing lives under
  it"_. What sits under a mailbox is the person's own items, named by whoever serves them, and the scheme
  checks neither who minted an id nor that the item exists. The addr-spec is now the **first segment** of
  the locator and nothing else, so an item id carrying an `@` — which an RFC 5322 Message-ID does — sits
  after the first `/` and is never mistaken for the mailbox. A Message-ID is carried without the angle
  brackets the RFC writes it between, which is the form a mail API hands over.

  A second conformance vector is revoked: the one named _"nothing lives under a mailbox"_.

  Every error this package throws is now a `RefIdError`. `SpecIntegrityError` and `SpecVersionError` sat
  outside the hierarchy, so `catch (e) { if (e instanceof RefIdError) … }` silently missed the two
  failures a consumer is least equipped to recover from — the specification not matching its own digest,
  and declaring a major this build cannot honour. Both now extend it and carry `part: "spec"`.

- 0a0187e: The package runs in a browser.

  Importing anything from this package used to pull a filesystem in: `loadSpec()` read `spec/ref-id.json`
  through `node:fs`, hashed it through `node:crypto`, and every public function called it. A bundler has
  neither the file nor those modules, so any consumer that minted an identifier client-side failed — at
  build time if its bundler refused the specifiers, at runtime otherwise.

  `exports` now carries a `browser` condition above the default, serving a second build of the same source
  whose specification is a constant compiled in by `scripts/gen-spec.mjs`. The public API is unchanged and
  no consumer configures anything: a bundler that honours the condition takes the browser build, Node takes
  the default and keeps reading and verifying from disk exactly as before.

  The integrity guarantee moves rather than disappearing. The generator refuses to emit a module from a
  specification that fails its sidecar digest, and a staleness test regenerates and diffs the committed
  constant, so a compiled-in specification that no longer matches the file fails the gate instead of
  shipping. The browser build does not re-hash its own constant — that would compare a constant against a
  digest compiled from it in the same build, a check that cannot fail — and exports `SPEC_DIGEST` as a
  statement about provenance instead.

  What the browser build gives up is stated in the package README: no integrity check at runtime, no
  `loadSpecFrom` (it takes a directory), and a `digest()` that honours `sha256` alone. It gains a runtime
  dependency, `@noble/hashes` — pure JavaScript, no dependencies of its own — because the web platform
  publishes no synchronous hash and making `digest()` asynchronous would have changed the public API.

  `npm run test:differential` now runs the browser build as a fourth implementation beside Node, Rust and
  Swift over every input the specification names, so the two builds are held to each other rather than each
  to its own expectations.

  One note for TypeScript consumers: under `"moduleResolution": "bundler"` without `customConditions`, the
  compiler resolves types through the default condition while your bundler takes the browser build, so
  `tsc` accepts an import of `loadSpecFrom` that the bundle then refuses. Adding
  `"customConditions": ["browser"]` makes the compiler see the same surface the bundler does.

## 0.3.0

### Minor Changes

- 01dcdc2: Qualifier order does not distinguish: `;a=1;b=2` and `;b=2;a=1` are one identifier.

  `specVersion` 1.3.0. The 1.2.0 rule said only that written order must be preserved on re-serialisation and
  left open whether two orders were two identifiers. They are not — the qualifiers are a keyed set, each key
  at most once, and a set has no order. Leaving it open put a producer's incidental choice inside the
  identity of the thing it named, so an edit that changed nothing about the subject renamed it.

  New: `canonical(identifier)` re-serialises with qualifiers sorted by key in UTF-16 code unit order, every
  other part verbatim, and `sameIdentifier(a, b)` compares two through it. Eleven conformance vectors under
  `vectors.canonical`. Preserving written order is demoted from MUST to SHOULD — `serialise(parse(s)) === s`
  still holds, and identity is no longer judged on it.

  **Refinements are not affected.** They sit on the fragment side and are positional, `lines=1,20` being a
  range, so `canonical` leaves them as written. Neither is a set named by a digest: that stays an ordered
  sequence, where order is declared content.

  Nothing a producer writes changes. `build()` emits what it was handed and `serialise()` emits what it
  parsed; neither sorts. No identifier already minted becomes a different one, and the identifier version
  does not move — what moves is which pairs of them were always the same. A consumer that only parses needs
  nothing; one that compares, dedupes or indexes identifiers is the one that upgrades.

  Rust and Swift do not carry `canonical` yet.

## 0.2.0

### Minor Changes

- 29643bc: Two additions to `spec/ref-id.json`, which moves to `specVersion` 1.2.0. Neither changes an existing
  vector's expectation, and neither touches the expression, the separators or the encoding rules — the two
  conditions the specification names for a major version.

  **`over` gains an `unknown` form.** A reading whose population nobody established could not say so in any
  spelling: `build()` refused `unknown`, `none` and a bare digest alike, and refused them even under an
  unregistered type, so the type's `uncovered` status did not relax it. The gap was found the way the same
  gap in `state` was found before it was amended — by three attempts from three directions against real
  stored data, where 438 readings are about a population their producer never recorded.

  It is `unknown` and deliberately **not** `none`, which `state` already uses. A state cannot be empty, so
  `none` is unambiguous there; a population over zero members is a real and different thing from a
  population nobody recorded, and an identifier must not let the two read alike. It is also a floor rather
  than a destination: a producer that can enumerate its population says which one with `sha256`. Both halves
  of that fence are now vectors rather than prose — `over=none` and `state=unknown` are each `malformed`,
  so a port that blurred them would fail the suite instead of passing it quietly.

  **A form is the one addition an older reader cannot absorb**, and the reference doc now says so. An
  unregistered type parses `uncovered`, an unknown qualifier key is carried through, a later version parses
  `unsupported` — but a qualifier's `forms` list is closed, so a 1.1.0 reader meeting `over=unknown` gets
  `malformed`, on an identifier that is well formed under the version that minted it. That is intended: a
  form is what a value _means_, and carrying an unrecognised one through would admit a claim nobody can
  check. It is also why a consumer pins `specVersion` rather than assuming forward tolerance.

  **`ai-model` is registered as a type.** Its locator is the id a model is served under — the exact string a
  caller sends to select it. The pattern is permissive on purpose, admitting an Ollama tag's `:`, a hub-style
  name's `/` and an LM Studio quantisation key's `@`, because coercing a served name breaks the round-trip
  that makes it an identifier at all; rejecting a shape a real serving process accepts would be a defect
  rather than a safeguard. Permissive is not unbounded: every `/`-separated segment opens on an
  alphanumeric, which admits each of those and excludes `..`, `//` and a trailing `/`. The delegate is
  verbatim, so a consumer mapping a served id onto a path — a local weights cache — would otherwise inherit
  a traversal from a locator that parsed clean.

  Case is significant and nothing normalises it, which is worth stating because it is the one part with no
  way back: two callers naming one model in two casings mint two identifiers, and folding them later would
  be a change to normalisation, which mints identifier version 2.

  This type is this specification's own rather than a delegation, and that was established before it was
  written rather than assumed. Package URL registers namespaces for artifact registries only, `huggingface`
  and `mlflow`, and none for a hosted vendor. CycloneDX carries the category as a component type and
  identifies the component with an ordinary purl. SPDX 3.0's `AIPackage` identifies by a free-text `name`
  whose own definition calls it a label chosen by the creator, and delegates identity to `packageUrl`.
  OpenTelemetry's `gen_ai.request.model` is explicitly free text. **No published grammar names a hosted API
  model**, so there was nothing to point at.

  `scripts/seal-spec.mjs` is new. It is the sidecar's **writer**, which is narrower than it first looked and
  worth stating precisely: a stale sidecar was never silent — `loadSpec` refuses the file and most of the
  suite goes through it, so an unresealed edit already arrived as six failures. What was missing was the way
  back: the correct digest existed only inside the error message, and the repair was to copy it out by hand.

  It computes through the package's own `canonicalise`, which is the load-bearing half — a resealer with its
  own serialisation would produce a file that seals cleanly here and refuses to load everywhere. Resealing
  stays a deliberate command rather than a hook: one that ran on every edit would restamp whatever arrived,
  which is the opposite of what a seal is for. So the _guidance_ is what enters the lifecycle instead, at
  both places the failure appears — the integrity test's message and the copy gate's finding each name the
  command to run.

## 0.1.2

### Patch Changes

- 13544cd: Published with npm provenance now that the repository is public; the crate and the `v<version>` tag ship from the same release.

## 0.1.1

### Patch Changes

- 8dbe83d: Releases now come from the repository's own workflow through npm trusted publishing; nothing about the package's behaviour changes.

## 0.1.0

### Minor Changes

- 82f6601: First release. The `ref:` identifier scheme as data (`spec/ref-id.json` 1.1.0, 113 conformance vectors) and the TypeScript reference implementation that consumes it: parse, serialise, build, digest and the envelope invariant, with the specification embedded and verified against its digest at load.
