// SPDX-License-Identifier: Apache-2.0
//
// The conformance runner: one check per vector in the embedded specification, plus the integrity
// checks and the proof that the embedded copy is the repository's spec. It is an executable rather
// than a test target so that it runs on a toolchain without XCTest or the Swift Testing macros.
// Exit status is non-zero on any failure. The specification is the oracle; nothing here is hardcoded.

import Foundation
import RefId


/// `--parse` and `--pairs` both escape `\n`/`\r` on the way in, the same way `--parse` always has.
func unescapeLine(_ line: String) -> String {
    line.replacingOccurrences(of: "\\n", with: "\n").replacingOccurrences(of: "\\r", with: "\r")
}

/// A `QualifierRelation` as the JSON shape a `relate` vector describes: `relation`, plus `nested` only
/// when there is one — the key is omitted, never `null`, when the qualifier has no nested result.
func qualifierRelationToJSON(_ relation: QualifierRelation) -> [String: Any] {
    var out: [String: Any] = ["relation": relation.relation.rawValue]
    if let nested = relation.nested { out["nested"] = relateResultToJSONObject(nested) }
    return out
}

/// A `RelateResult` as the JSON object `spec.vectors.relate`'s `expect.relate` describes.
func relateResultToJSONObject(_ result: RelateResult) -> [String: Any] {
    [
        "type": result.type.rawValue,
        "version": result.version.rawValue,
        "locatorStem": result.locatorStem.rawValue,
        "locatorVersion": result.locatorVersion.rawValue,
        "fragmentPath": result.fragmentPath.rawValue,
        "fragmentRefinements": result.fragmentRefinements.mapValues { $0.rawValue },
        "qualifiers": result.qualifiers.mapValues(qualifierRelationToJSON),
    ]
}

/// `relate`'s return as `--pairs`' protocol wants it on the wire: the object above, or JSON `null` for a
/// pair `relate` refuses.
func relateResultToJSON(_ result: RelateResult?) -> Any {
    result.map(relateResultToJSONObject) ?? NSNull()
}

/// A `VerdictResult` as the JSON object `spec.vectors.verdict`'s `expect.verdict` describes.
func verdictResultToJSONObject(_ result: VerdictResult) -> [String: Any] {
    [
        "identity": result.identity.rawValue,
        "content": result.content.rawValue,
        "decidedBy": ["identity": result.decidedBy.identity, "content": result.decidedBy.content],
    ]
}

/// `verdict`'s return as `--pairs`' protocol wants it on the wire: the object above, or JSON `null` for
/// a pair `verdict` refuses.
func verdictResultToJSON(_ result: VerdictResult?) -> Any {
    result.map(verdictResultToJSONObject) ?? NSNull()
}

// `--parse`: read one identifier per line on stdin, print one canonical JSON result per line — the
// surface the differential test against the TypeScript reference reads.
if CommandLine.arguments.contains("--parse") {
    // `--canonical` keeps the field the default protocol drops. The drop is deliberate: a locator's
    // validity belongs to the format, and the four purl validators disagree at the edge, so the shared
    // protocol compares every field except that verdict. Canonicalisation is a different question —
    // two systems that compare identifiers by canonical form must agree on it — so it is measurable
    // here rather than silently excluded with the verdict.
    let withCanonical = CommandLine.arguments.contains("--canonical")
    var failures = 0
    while let line = readLine(strippingNewline: true) {
        let input = unescapeLine(line)
        do {
            let result = try parse(input)
            var json = result.asJSON()
            if !withCanonical { json["canonical"] = nil }
            if let serialised = try? serialise(result) { json["serialised"] = serialised }
            print(try canonicalise(json))
        } catch {
            failures += 1
            print("{\"threw\":\(try canonicalise(String(describing: error)))}")
        }
    }
    exit(failures == 0 ? 0 : 1)
}

// `--pairs` (Plan-005, Track 5): stdin carries two lines per pair — `a`, then `b`, escaped the same way
// `--parse` escapes a line — and stdout carries one canonical-JSON line per pair: `covers`,
// `coversReversed` (`covers(b, a)`), `samePackage`, `sameIdentifier` and `relate` (the full result, or
// `null`). Two lines per pair rather than one line with a separator, because the grammar admits a tab
// inside a locator.
if CommandLine.arguments.contains("--pairs") {
    var lines: [String] = []
    while let line = readLine(strippingNewline: true) { lines.append(line) }
    guard lines.count % 2 == 0 else {
        FileHandle.standardError.write(Data("ref-id-conformance --pairs: \(lines.count) lines is not an even number of lines (two per pair)\n".utf8))
        exit(1)
    }
    var index = 0
    while index < lines.count {
        let a = unescapeLine(lines[index])
        let b = unescapeLine(lines[index + 1])
        let row: [String: Any] = [
            "covers": covers(a, b),
            "coversReversed": covers(b, a),
            "samePackage": samePackage(a, b),
            "sameIdentifier": sameIdentifier(a, b),
            "relate": relateResultToJSON(relate(a, b)),
            "verdict": verdictResultToJSON(verdict(a, b)),
        ]
        print(try canonicalise(row))
        index += 2
    }
    exit(0)
}

/// A JSON boolean, never a number: `JSONSerialization` reads `1` and `true` into the same `NSNumber`.
func jsonBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber else { return nil }
    #if canImport(Darwin)
    return CFGetTypeID(number) == CFBooleanGetTypeID() ? number.boolValue : nil
    #else
    return value is Bool ? number.boolValue : nil
    #endif
}

/// The embedded spec's `NameInput` schema is missing or unreadable: a broken install, never a caller error.
struct BrokenInstall: Error, CustomStringConvertible {
    let description: String
}

/// `openRPC.components.schemas.NameInput`, read from the embedded spec; no member name, type or enum value
/// of it is written in this file. A schema that cannot be found stops the run.
func loadNameInputSchema() throws -> [String: Any] {
    let urls = try embeddedSpecURLs()
    let data = try Data(contentsOf: urls.json)
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let schemas = ((root["openRPC"] as? [String: Any])?["components"] as? [String: Any])?["schemas"] as? [String: Any],
          let input = schemas["NameInput"] as? [String: Any] else {
        throw BrokenInstall(description: "broken install: the embedded spec has no openRPC.components.schemas.NameInput")
    }
    return input
}

/// Whether `value` satisfies `schema`, walking `type`, `enum`, `required`, `properties` and
/// `additionalProperties` at each level. A `type` the walker does not know is a broken install.
func conforms(_ value: Any, to schema: [String: Any]) throws -> Bool {
    if let allowed = schema["enum"] as? [Any] {
        guard let s = value as? String, jsonBool(value) == nil, allowed.contains(where: { ($0 as? String) == s }) else { return false }
    }
    switch schema["type"] as? String {
    case "object":
        guard let dict = value as? [String: Any] else { return false }
        let properties = schema["properties"] as? [String: Any] ?? [:]
        for key in schema["required"] as? [String] ?? [] where dict[key] == nil { return false }
        for (key, member) in dict {
            guard let sub = properties[key] as? [String: Any] else {
                if (schema["additionalProperties"] as? Bool) == false { return false }
                continue
            }
            if !(try conforms(member, to: sub)) { return false }
        }
        return true
    case "string": return value is String && jsonBool(value) == nil
    case "boolean": return jsonBool(value) != nil
    case .some(let other): throw BrokenInstall(description: "broken install: NameInput schema has the type \(other), which the runner does not read")
    case .none: return true
    }
}

/// Reads a `NameInput`: the line must satisfy the embedded schema, whole; anything else is `nil`, a caller
/// error and never a refusal. The mapping below only moves already-validated members into the struct.
func nameInputFromJSON(_ json: [String: Any]) throws -> NameInput? {
    guard try conforms(json, to: loadNameInputSchema()) else { return nil }
    let p = json["package"] as? [String: Any]
    let f = json["folder"] as? [String: Any]
    let u = json["use"] as? [String: Any] ?? [:]
    return NameInput(
        package: p.map { NamePackage(ecosystem: $0["ecosystem"] as? String ?? "", name: $0["name"] as? String ?? "", version: $0["version"] as? String, published: jsonBool($0["published"]) ?? false) },
        folder: f.map { NameFolder(name: $0["name"] as? String ?? "", origin: $0["origin"] as? String) },
        subpath: json["subpath"] as? String,
        use: NameUse(type: u["type"] as? String ?? "", version: jsonBool(u["version"]) ?? false, subpath: jsonBool(u["subpath"]) ?? false, origin: jsonBool(u["origin"]) ?? false))
}

func buildPartsToJSON(_ parts: BuildParts) -> [String: Any] {
    var out: [String: Any] = ["type": parts.type, "locator": parts.locator]
    if !parts.qualifiers.isEmpty {
        out["qualifiers"] = parts.qualifiers.map { pair -> [Any] in
            switch pair.1 {
            case .plain(let plain): return [pair.0, plain]
            case .nested(let nested): return [pair.0, ["nested": nested]]
            }
        }
    }
    return out
}

func nameResultToJSON(_ result: NameResult) -> [String: Any] {
    switch result {
    case .named(let named): return ["parts": buildPartsToJSON(named.parts), "observations": named.observations]
    case .refused(let code): return ["refusal": code]
    }
}

func descriptionToJSON(_ description: Description?) -> Any {
    guard let d = description else { return NSNull() }
    var out: [String: Any] = ["type": d.type]
    if let p = d.package {
        var pj: [String: Any] = ["ecosystem": p.ecosystem, "name": p.name]
        if let v = p.version { pj["version"] = v }
        out["package"] = pj
    }
    if let f = d.folder {
        var fj: [String: Any] = ["name": f.name]
        if let o = f.origin { fj["origin"] = o }
        out["folder"] = fj
    }
    if let s = d.subpath { out["subpath"] = s }
    return out
}

/// The round trip a `describe` vector binds, derived in test code only: the input `name()` would need to
/// reproduce the described identifier, each flag on exactly when its datum is present.
func roundtripInput(_ d: Description) -> NameInput {
    let use = NameUse(type: d.type, version: d.package?.version != nil, subpath: d.subpath != nil, origin: d.folder?.origin != nil)
    return NameInput(
        package: d.package.map { NamePackage(ecosystem: $0.ecosystem, name: $0.name, version: $0.version, published: true) },
        folder: d.folder.map { NameFolder(name: $0.name, origin: $0.origin) },
        subpath: d.subpath, use: use)
}

// `--name`: one `NameInput` JSON per line; one canonical `NameResult` per line.
if CommandLine.arguments.contains("--name") {
    var threw = false
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8), let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            print("{\"threw\":\"not a NameInput\"}")
            threw = true
            continue
        }
        guard let input = try nameInputFromJSON(json) else {
            print("{\"threw\":\"not a NameInput\"}")
            threw = true
            continue
        }
        print(try canonicalise(nameResultToJSON(name(input))))
    }
    exit(threw ? 1 : 0)
}

// `--describe`: one identifier per line (escaped as `--parse` escapes it); one canonical `Description` or `null`.
if CommandLine.arguments.contains("--describe") {
    while let line = readLine(strippingNewline: true) {
        print(try canonicalise(descriptionToJSON(describe(unescapeLine(line)))))
    }
    exit(0)
}

var passed = 0
var failed = 0

func check(_ condition: Bool, _ message: @autoclosure () -> String) {
    if condition { passed += 1 } else { failed += 1; print("✘ \(message())") }
}

func canonical(_ value: Any) throws -> String { try RefId.canonicalise(value) }

func vectors(_ cls: String) throws -> [[String: Any]] {
    try loadSpec().vectorClass(cls)
}

func buildParts(_ json: [String: Any]) -> BuildParts {
    var qualifiers: [(String, QualifierValue)] = []
    for pair in json["qualifiers"] as? [[Any]] ?? [] {
        let key = pair[0] as? String ?? ""
        if let plain = pair[1] as? String {
            qualifiers.append((key, .plain(plain)))
        } else if let nested = (pair[1] as? [String: Any])?["nested"] as? String {
            qualifiers.append((key, .nested(nested)))
        }
    }
    var fragment: FragmentParts?
    if let path = json["fragment"] as? String {
        fragment = .path(path)
    } else if let full = json["fragment"] as? [String: Any] {
        let refinements = (full["refinements"] as? [[String]] ?? []).map { Pair($0[0], $0[1]) }
        fragment = .full(path: full["path"] as? String ?? "", refinements: refinements)
    }
    return BuildParts(type: json["type"] as? String ?? "", locator: json["locator"] as? String ?? "", qualifiers: qualifiers, fragment: fragment, location: json["location"])
}

/// Every group `spec.vectors` declares must be one this runner actually executes by name below — a
/// group nobody names never runs, in every implementation at once (measured: `comparison` shipped and
/// both runners stayed green without running it). Failing loudly here is the point: a group this
/// runner cannot yet run must say so, not stay silent.
func checkEveryVectorGroupRuns() throws {
    let spec = try loadSpec()
    let executed: Set<String> = ["parse", "canonical", "roundtrip", "build", "digest", "envelope", "comparison", "relate", "verdict", "canonicalisation", "name", "describe"]
    let missing = spec.vectorClasses().filter { !executed.contains($0) }.sorted()
    check(missing.isEmpty, "every-vector-group-runs: spec/ref-id.json declares vector groups this runner does not execute: \(missing)")
}

/// One relation from a `relate` vector's JSON — the four names `Relation` declares, verbatim.
func relationFromJSON(_ raw: Any?) -> Relation? {
    guard let name = raw as? String else { return nil }
    return Relation(rawValue: name)
}

/// A `RelateResult` (or `nil`, for a vector's `expect.relate: null`) rebuilt from the vector's own JSON
/// shape, so it can be compared against `relate(a, b)` with `==` rather than field by field.
func relateResultFromJSON(_ json: Any?) -> RelateResult? {
    guard let dict = json as? [String: Any],
          let type = relationFromJSON(dict["type"]),
          let version = relationFromJSON(dict["version"]),
          let locatorStem = relationFromJSON(dict["locatorStem"]),
          let locatorVersion = relationFromJSON(dict["locatorVersion"]),
          let fragmentPath = relationFromJSON(dict["fragmentPath"])
    else { return nil }
    var fragmentRefinements: [String: Relation] = [:]
    for (key, value) in dict["fragmentRefinements"] as? [String: Any] ?? [:] {
        if let relation = relationFromJSON(value) { fragmentRefinements[key] = relation }
    }
    var qualifiers: [String: QualifierRelation] = [:]
    for (key, value) in dict["qualifiers"] as? [String: Any] ?? [:] {
        guard let qualifier = value as? [String: Any], let relation = relationFromJSON(qualifier["relation"]) else { continue }
        qualifiers[key] = QualifierRelation(relation: relation, nested: relateResultFromJSON(qualifier["nested"]))
    }
    return RelateResult(
        type: type, version: version, locatorStem: locatorStem, locatorVersion: locatorVersion,
        fragmentPath: fragmentPath, fragmentRefinements: fragmentRefinements, qualifiers: qualifiers
    )
}

/// A `VerdictResult` (or `nil`, for a vector's `expect.verdict: null`) rebuilt from the vector's own
/// JSON shape, so it can be compared against `verdict(a, b)` with `==` rather than field by field.
func verdictResultFromJSON(_ json: Any?) -> VerdictResult? {
    guard let dict = json as? [String: Any],
          let identity = (dict["identity"] as? String).flatMap(VerdictIdentity.init(rawValue:)),
          let content = (dict["content"] as? String).flatMap(VerdictContent.init(rawValue:)),
          let decidedBy = dict["decidedBy"] as? [String: Any],
          let decidedByIdentity = decidedBy["identity"] as? [String],
          let decidedByContent = decidedBy["content"] as? [String]
    else { return nil }
    return VerdictResult(identity: identity, content: content, decidedBy: VerdictDecidedBy(identity: decidedByIdentity, content: decidedByContent))
}

/// `comparison.verdict.symmetry`: `verdict(b, a)` is `verdict(a, b)` with `covers` and `coveredBy`
/// exchanged on the identity axis; the content axis and `decidedBy` stay exactly as they were.
func mirroredVerdict(_ result: VerdictResult?) -> VerdictResult? {
    guard let result else { return nil }
    let identity: VerdictIdentity
    switch result.identity {
    case .covers: identity = .coveredBy
    case .coveredBy: identity = .covers
    default: identity = result.identity
    }
    return VerdictResult(identity: identity, content: result.content, decidedBy: result.decidedBy)
}

/// A sample the schema accepts, every member present, built from the schema alone.
func sample(_ schema: [String: Any]) -> Any {
    if let values = schema["enum"] as? [Any], let first = values.first { return first }
    switch schema["type"] as? String {
    case "object":
        var out: [String: Any] = [:]
        for (key, sub) in schema["properties"] as? [String: Any] ?? [:] { out[key] = sample(sub as? [String: Any] ?? [:]) }
        return out
    case "boolean": return true
    default: return "x"
    }
}

/// A value of the wrong type for `schema`: a number for everything but a number, which no `NameInput` member is.
func wrongType(_ schema: [String: Any]) -> Any { 1 }

/// One test over the class: a wrong type for every member of every level of `NameInput`, and an unknown
/// member at every object level, is a caller error (`nil`), never a refusal or a stop.
func runNameInputClassTest() throws {
    let schema = try loadNameInputSchema()
    check(try nameInputFromJSON(sample(schema) as? [String: Any] ?? [:]) != nil, "NameInput: the full sample from the schema is accepted")
    var cases = 0
    func walk(_ schema: [String: Any], _ path: [String], _ value: [String: Any]) throws {
        let label = path.isEmpty ? "(root)" : path.joined(separator: ".")
        var extra = value
        extra["__unknown__"] = true
        check(try conformsAtPath(path, extra) == false, "NameInput: unknown member under \(label) is a caller error")
        cases += 1
        for (key, raw) in schema["properties"] as? [String: Any] ?? [:] {
            let sub = raw as? [String: Any] ?? [:]
            let member = path + [key]
            check(try conformsAtPath(member, wrongType(sub)) == false, "NameInput: \(member.joined(separator: ".")) of the wrong type is a caller error")
            cases += 1
            if sub["type"] as? String == "object", let inner = value[key] as? [String: Any] { try walk(sub, member, inner) }
        }
    }
    /// The full sample with `replacement` set at `path` (the sample itself when the path is empty), asked of the reader.
    func conformsAtPath(_ path: [String], _ replacement: Any) throws -> Bool {
        var root = sample(schema) as? [String: Any] ?? [:]
        func set(_ node: inout [String: Any], _ rest: ArraySlice<String>) {
            guard let head = rest.first else { return }
            if rest.count == 1 { node[head] = replacement; return }
            var child = node[head] as? [String: Any] ?? [:]
            set(&child, rest.dropFirst())
            node[head] = child
        }
        if path.isEmpty { guard let whole = replacement as? [String: Any] else { return false }; root = whole } else { set(&root, path[...]) }
        return try nameInputFromJSON(root) != nil
    }
    try walk(schema, [], sample(schema) as? [String: Any] ?? [:])
    check(cases > 0, "NameInput: the class test walked nothing")
}

func runNamingVectors() throws {
    try runNameInputClassTest()
    for vector in try vectors("name") {
        let label = vector["name"] as? String ?? "?"
        guard let input = try nameInputFromJSON(vector["input"] as? [String: Any] ?? [:]) else { check(false, "name: \(label): input is not a NameInput"); continue }
        let got = try canonical(nameResultToJSON(name(input)))
        let want = try canonical(vector["expect"] ?? NSNull())
        check(got == want, "name: \(label): got \(got), want \(want)")
    }
    for vector in try vectors("describe") {
        let label = vector["name"] as? String ?? "?"
        let got = describe(vector["identifier"] as? String ?? "")
        let gotJSON = try canonical(descriptionToJSON(got))
        let wantJSON = try canonical(vector["expect"] ?? NSNull())
        check(gotJSON == wantJSON, "describe: \(label): got \(gotJSON), want \(wantJSON)")
        guard let roundtrip = vector["roundtrip"] else { continue }
        guard let got else { check(false, "describe: \(label): roundtrip on a null result"); continue }
        let result = nameResultToJSON(name(roundtripInput(got)))
        let gotParts = try canonical(result["parts"] ?? result)
        let wantParts = try canonical(roundtrip)
        check(gotParts == wantParts, "describe roundtrip: \(label): got \(gotParts), want \(wantParts)")
    }
}

func run() throws {
    try runNamingVectors()
    try checkEveryVectorGroupRuns()
    // surface: Surface.generated.swift's typed references already fail this executable's build
    // when a declared method is missing or its label/type moved (see the file for the known
    // divergences). This call only exercises the runtime half — a spec change that adds or
    // removes a method without the file being regenerated.
    for problem in try checkDeclaredMethodsMatchSpec() {
        check(false, "surface: \(problem)")
    }
    checkSurfaceReferences() // never fails at runtime — its job is done by the time this executable built at all
    // parse
    for vector in try vectors("parse") {
        let name = vector["name"] as? String ?? "?"
        let result = try parse(vector["input"] as! String).asJSON()
        for (key, wanted) in vector["expect"] as! [String: Any] {
            let got = try canonical(result[key] ?? NSNull())
            let expected = try canonical(wanted)
            check(got == expected, "parse: \(name) — field \(key): got \(got), wanted \(expected)")
        }
    }
    // canonical — an `expect` that is not a string carries `{ error: <part> }`: the identifier has no
    // canonical form and canonicalising it must refuse, naming that part.
    for vector in try vectors("canonical") {
        let name = vector["name"] as? String ?? "?"
        let input = vector["input"] as! String
        if let wanted = vector["expect"] as? String {
            check((try? canonicalIdentifier(input)) == wanted, "canonical: \(name)")
        } else {
            let part = (vector["expect"] as? [String: Any])?["error"] as? String ?? "?"
            var refused = false
            do { _ = try canonicalIdentifier(input) } catch { refused = "\(error)".contains(part) }
            check(refused, "canonical: \(name) — expected a refusal naming \(part)")
        }
    }
    // roundtrip
    for input in try loadSpec().roundtripVectors() {
        check(try serialise(try parse(input)) == input, "roundtrip: \(input)")
    }
    // build
    for vector in try vectors("build") {
        let name = vector["name"] as? String ?? "?"
        let parts = buildParts(vector["parts"] as! [String: Any])
        if let expected = vector["expect"] as? String {
            do { check(try build(parts) == expected, "build: \(name)") } catch { check(false, "build: \(name) threw \(error)") }
        } else if let wanted = (vector["expect"] as? [String: Any])?["error"] as? String {
            do { _ = try build(parts); check(false, "build: \(name) must refuse at \(wanted)") } catch let error as RefIdError {
                check(error.part == wanted, "build: \(name) — part \(String(describing: error.part)) wanted \(wanted)")
                if case .build(_, let message) = error {
                    check(message.contains(wanted), "build: \(name) — the message names the part: \(message)")
                }
            }
        }
    }
    // digest
    for vector in try vectors("digest") {
        let name = vector["name"] as? String ?? "?"
        let members = vector["members"] as! [String]
        if let expected = vector["expect"] as? String {
            do { check(try digest(members) == expected, "digest: \(name)") } catch { check(false, "digest: \(name) threw \(error)") }
        } else if let wanted = (vector["expect"] as? [String: Any])?["error"] as? String {
            do { _ = try digest(members); check(false, "digest: \(name) must refuse") } catch let error as RefIdError {
                check(error.part == wanted, "digest: \(name) — part")
            }
        }
    }
    // envelope
    for vector in try vectors("envelope") {
        let name = vector["name"] as? String ?? "?"
        let result = try validateEnvelope(requestedId: vector["requestedId"] as! String, envelope: vector["envelope"])
        check(result.admissible == ((vector["expect"] as? String) == "admissible"), "envelope: \(name) — \(result.reason ?? "")")
    }
    // comparison
    for vector in try vectors("comparison") {
        let name = vector["name"] as? String ?? "?"
        let a = vector["a"] as! String
        let b = vector["b"] as! String
        let expect = vector["expect"] as! [String: Any]
        check(samePackage(a, b) == (expect["samePackage"] as! Bool), "comparison: \(name) — samePackage")
        check(covers(a, b) == (expect["covers"] as! Bool), "comparison: \(name) — covers")
        check(covers(b, a) == (expect["coversReversed"] as! Bool), "comparison: \(name) — coversReversed")
        check(sameIdentifier(a, b) == (expect["sameIdentifier"] as! Bool), "comparison: \(name) — sameIdentifier")
    }

    // relate — the full result, plus the three booleans `spec.comparison.relate.reductions` declares
    for vector in try vectors("relate") {
        let name = vector["name"] as? String ?? "?"
        let a = vector["a"] as! String
        let b = vector["b"] as! String
        let expect = vector["expect"] as! [String: Any]
        let wanted = relateResultFromJSON(expect["relate"])
        check(relate(a, b) == wanted, "relate: \(name) — relation")
        check(samePackage(a, b) == (expect["samePackage"] as! Bool), "relate: \(name) — samePackage")
        check(covers(a, b) == (expect["covers"] as! Bool), "relate: \(name) — covers")
        check(covers(b, a) == (expect["coversReversed"] as! Bool), "relate: \(name) — coversReversed")
    }

    // verdict — every vector's result, plus its mirror per comparison.verdict.symmetry
    for vector in try vectors("verdict") {
        let name = vector["name"] as? String ?? "?"
        let a = vector["a"] as! String
        let b = vector["b"] as! String
        let expect = vector["expect"] as! [String: Any]
        let forward = verdict(a, b)
        let wanted = verdictResultFromJSON(expect["verdict"])
        check(forward == wanted, "verdict: \(name) — verdict(a, b)")
        check(verdict(b, a) == mirroredVerdict(forward), "verdict: \(name) — verdict(b, a)")
    }

    // canonicalisation — parsed with Foundation's own JSON reader, then canonicalised; `expect` is
    // already in canonical form, or `refused: true` names a `RefIdError.specIntegrity` instead.
    for vector in try vectors("canonicalisation") {
        let name = vector["name"] as? String ?? "?"
        let json = try JSONSerialization.jsonObject(with: Data((vector["json"] as! String).utf8), options: [.fragmentsAllowed])
        if let expected = vector["expect"] as? String {
            do { check(try canonical(json) == expected, "canonicalisation: \(name)") } catch { check(false, "canonicalisation: \(name) threw \(error)") }
        } else {
            do { _ = try canonical(json); check(false, "canonicalisation: \(name) must refuse") } catch RefIdError.specIntegrity { check(true, "") } catch { check(false, "canonicalisation: \(name) threw the wrong error: \(error)") }
        }
    }

    // integrity: the embedded copy is the repository's spec (when run from the repository)
    let repositorySpec = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("spec")
    let urls = try embeddedSpecURLs()
    if FileManager.default.fileExists(atPath: repositorySpec.appendingPathComponent("ref-id.json").path) {
        check(try Data(contentsOf: urls.json) == Data(contentsOf: repositorySpec.appendingPathComponent("ref-id.json")), "integrity: Sources/RefId/Resources/ref-id.json is not a byte-identical copy of spec/ref-id.json")
        check(try Data(contentsOf: urls.sidecar) == Data(contentsOf: repositorySpec.appendingPathComponent("ref-id.json.sha256")), "integrity: the sidecar copy is not byte-identical")
    }
    // integrity: an altered byte fails; an unsupported major fails; the real one loads
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ref-id-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    var object = try JSONSerialization.jsonObject(with: try Data(contentsOf: urls.json)) as! [String: Any]
    object["scheme"] = (object["scheme"] as! String) + "x"
    try JSONSerialization.data(withJSONObject: object).write(to: tmp.appendingPathComponent("ref-id.json"))
    try Data(contentsOf: urls.sidecar).write(to: tmp.appendingPathComponent("ref-id.json.sha256"))
    do { _ = try loadSpecFrom(tmp); check(false, "integrity: an altered copy loaded") } catch RefIdError.specIntegrity { check(true, "") } catch { check(false, "integrity: altered copy threw \(error)") }
    object = try JSONSerialization.jsonObject(with: try Data(contentsOf: urls.json)) as! [String: Any]
    object["specVersion"] = "2.0.0"
    let data = try JSONSerialization.data(withJSONObject: object)
    try data.write(to: tmp.appendingPathComponent("ref-id.json"))
    try (RefId.sha256Hex(try RefId.canonicalise(try JSONSerialization.jsonObject(with: data))) + "\n").write(to: tmp.appendingPathComponent("ref-id.json.sha256"), atomically: true, encoding: .utf8)
    do { _ = try loadSpecFrom(tmp); check(false, "integrity: specVersion 2.0.0 loaded") } catch RefIdError.specVersion { check(true, "") } catch { check(false, "integrity: version 2 threw \(error)") }
    check(try loadSpec().scheme == "ref", "integrity: the embedded spec does not load")

    // security: a hostile spec file must never crash the process — `loadSpecFrom` canonicalises the
    // raw JSON to check it against the sidecar digest before anything else, and every number in it
    // must come back either an `Int64` or a refusal, never a trap. The sidecar content does not matter
    // here: canonicalisation runs, and must refuse, before the digest comparison is reached.
    let hostile = FileManager.default.temporaryDirectory.appendingPathComponent("ref-id-hostile-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: hostile, withIntermediateDirectories: true)
    try "not a digest\n".write(to: hostile.appendingPathComponent("ref-id.json.sha256"), atomically: true, encoding: .utf8)

    func expectHostileRefusal(_ json: String, _ label: String) throws {
        try json.write(to: hostile.appendingPathComponent("ref-id.json"), atomically: true, encoding: .utf8)
        do {
            _ = try loadSpecFrom(hostile)
            check(false, "security: \(label) loaded instead of being refused")
        } catch RefIdError.specIntegrity {
            check(true, "")
        } catch {
            check(false, "security: \(label) threw the wrong error: \(error)")
        }
    }
    // A Double at the Int64 magnitude bound: `Double(Int64.max)` rounds up to `2^63`, one past what
    // `Int64` holds, so a naive `abs(double) <= Double(maximum)` guard passes and `Int64(double)` traps.
    try expectHostileRefusal(#"{"a":9223372036854775808.0}"#, "a Double at Int64's magnitude bound")
    // The same bound, reached through `version.maximum` itself rather than through the default —
    // paired with a value at that same bound, the field the bound is meant to police.
    try expectHostileRefusal(
        #"{"version":{"maximum":9223372036854775807},"a":9223372036854775808.0}"#,
        "version.maximum at Int64.max, paired with a Double at that bound"
    )
    // An unsigned NSNumber above Int64.max: JSONSerialization parses `18446744073709551615` as an
    // NSNumber whose objCType is "Q" (unsigned long long) and whose `int64Value` wraps to `-1` — the
    // form the other three implementations refuse rather than silently reinterpreting.
    try expectHostileRefusal(#"{"a":[18446744073709551615]}"#, "an unsigned NSNumber above Int64.max")

    // Package URL canonicalisation: no vector binds these, because purl canonicalisation is this port's
    // own declared exception (see Validators.swift's header) — the differential test against the
    // reference (`packageurl-js`) is what catches a drift here, and these two are what it found.
    //
    // The version component must be re-encoded from its decoded value the same way the namespace and
    // name already are, keeping only what `packageurl-js`'s `encodeVersion` keeps literal (`:` and `+`)
    // and encoding everything else `encodeURIComponent` would, including `=`.
    func purlCanonical(_ input: String) throws -> String? { try parse(input).canonical }

    check(
        try purlCanonical("ref:pkg:npm/x@1.0.0%3Bstate=swh:1:rev:7e29bb6000000000000000000000000000000000%23S")
            == "pkg:npm/x@1.0.0%3Bstate%3Dswh:1:rev:7e29bb6000000000000000000000000000000000%23S",
        "purl: version component encodes '=' as the reference does"
    )
    check(
        try purlCanonical("ref:pkg:npm/x@1.0.0%3Bstate=swh:1:rev:7e29bb6000000000000000000000000000000000")
            == "pkg:npm/x@1.0.0%3Bstate%3Dswh:1:rev:7e29bb6000000000000000000000000000000000",
        "purl: version component encodes '=' as the reference does, with no trailing fragment"
    )
    // A percent-escape's hex digits are uppercase in the canonical form, matching the reference across
    // every component — including a qualifier value, whose serialisation here reorders the query string
    // rather than decoding and re-encoding each value, so an escape's case only reaches uppercase
    // through the pass this checks.
    check(
        try purlCanonical("ref:pkg:npm/@acme/x@2.%3b0.0")
            == "pkg:npm/%40acme/x@2.%3B0.0",
        "purl: a percent-escape carried in from the input is uppercased in the canonical form"
    )
    check(
        try purlCanonical("ref:pkg:npm/x@1.0.0?k=1%3b2")
            == "pkg:npm/x@1.0.0?k=1%3B2",
        "purl: a qualifier value's percent-escape is uppercased in the canonical form"
    )

    // the dialect measurement: does the canonical expression compile unchanged here?
    let expression = try loadSpec().grammarExpression()
    check((try? Regex(expression)) != nil, "dialect: the canonical expression does not compile unchanged in swift-regex")
}

do {
    try run()
} catch {
    failed += 1
    print("✘ runner threw: \(error)")
}
print("swift conformance: \(passed) passed, \(failed) failed")
exit(failed == 0 ? 0 : 1)
