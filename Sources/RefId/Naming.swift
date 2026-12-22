// SPDX-License-Identifier: Apache-2.0
//
// `name()` composes the type and locator (and an origin) of an identifier from facts the caller gathered
// and a choice the caller states; `describe()` reads them back. Both are pure: no disk, no network, no
// verification of any fact. The rule is `spec.naming`; the block-to-type mapping, the flags each block
// lists, the refusal codes and the observation codes are read from it, never restated here.

import Foundation

/// A code of `naming.refusals` / `naming.observations`, read from the spec so a spelling that moved fails
/// loudly (an empty string) instead of silently diverging.
private func code(_ spec: Spec, _ list: String, _ wanted: String) -> String {
    let known = spec.array("naming", list).compactMap { ($0 as? [String: Any])?["code"] as? String }
    return known.contains(wanted) ? wanted : ""
}

/// The datum a flag stands for (`naming.flags`): the chosen block's version, the input's top-level
/// subpath, the chosen block's origin. An empty string is absent.
private func datum(_ flag: String, input: NameInput, version: String?, origin: String?) -> String? {
    let value: String?
    switch flag {
    case "version": value = version
    case "subpath": value = input.subpath
    case "origin": value = origin
    default: value = nil
    }
    guard let value, !value.isEmpty else { return nil }
    return value
}

private func isOn(_ use: NameUse, _ flag: String) -> Bool {
    switch flag {
    case "version": return use.version
    case "subpath": return use.subpath
    case "origin": return use.origin
    default: return false
    }
}

public func name(_ input: NameInput) -> NameResult {
    // The embedded specification is verified at load; one that does not load is a broken build, not an input.
    guard let spec = try? loadSpec() else { preconditionFailure("the embedded specification does not load") }
    func refuse(_ wanted: String) -> NameResult { .refused(code(spec, "refusals", wanted)) }

    let blocks = spec.dictionary("naming", "blocks")
    let blockKey = input.use.type
    guard let block = blocks[blockKey] as? [String: Any], let type = block["type"] as? String else { return refuse("block-missing") }
    let supplied: Bool
    switch blockKey {
    case "package": supplied = input.package != nil
    case "folder": supplied = input.folder != nil
    default: supplied = false
    }
    guard supplied else { return refuse("block-missing") }

    let listed = block["flags"] as? [String] ?? []
    let version = input.package?.version
    let origin = input.folder?.origin
    // Every flag the caller turned on, in the spec's flag order; one the block does not list has no datum.
    var data: [String: String] = [:]
    for flag in spec.dictionary("naming", "flags").keys.sorted() where isOn(input.use, flag) {
        guard listed.contains(flag), let value = datum(flag, input: input, version: version, origin: origin) else {
            return refuse("flag-without-datum")
        }
        data[flag] = value
    }
    if blockKey == "package", input.use.subpath, !input.use.version { return refuse("subpath-without-version") }

    // Each field is checked before the pieces are joined: the joined locator no longer says which field a
    // separator came from, so `build()` cannot. A pattern that does not compile is a broken build, not an input.
    let patterns = block["patterns"] as? [String: Any] ?? [:]
    let composed = [("ecosystem", input.package?.ecosystem), ("name", input.package?.name), ("version", data["version"]), ("subpath", data["subpath"])]
    for case let (field, value?) in composed {
        guard let declared = patterns[field] as? String else { continue }
        guard let regex = try? Grammar.of(spec).pattern(declared) else { preconditionFailure("the pattern of \(field) does not compile") }
        guard regex.matches(value) else { return refuse("out-of-format") }
    }

    var locator: String
    var qualifiers: [(String, QualifierValue)] = []
    var observations: [String] = []
    var published = true
    switch blockKey {
    case "package":
        let package = input.package!
        published = package.published
        locator = package.ecosystem + "/" + package.name
        if let version = data["version"] { locator += "@" + version }
        if let subpath = data["subpath"] { locator += "/" + subpath }
    default:
        locator = input.folder!.name
        if let subpath = data["subpath"] { locator += "/" + subpath }
        if let origin = data["origin"] { qualifiers.append(("origin", .plain(origin))) }
    }

    let parts = BuildParts(type: type, locator: locator, qualifiers: qualifiers)
    guard (try? build(parts)) != nil else { return refuse("out-of-format") }

    // Observations never block; each one that applies is returned, in the order of `naming.observations`.
    for entry in spec.array("naming", "observations") {
        guard let wanted = (entry as? [String: Any])?["code"] as? String else { continue }
        let applies: Bool
        switch wanted {
        case "package-unpublished": applies = blockKey == "package" && !published
        case "package-declared": applies = blockKey == "folder" && input.package != nil
        case "folder-without-origin": applies = blockKey == "folder" && !(origin ?? "").isEmpty && !input.use.origin
        default: applies = false
        }
        if applies { observations.append(wanted) }
    }
    return .named(Named(parts: parts, observations: observations))
}

private func nonEmpty(_ bytes: ArraySlice<UInt8>) -> String? {
    bytes.isEmpty ? nil : String(decoding: bytes, as: UTF8.self)
}

/// The input a `describe()` result stands for (`naming.describe.roundtrip`): each flag on exactly when its
/// datum is present.
private func standsFor(_ described: Description) -> NameInput {
    NameInput(
        package: described.package.map { NamePackage(ecosystem: $0.ecosystem, name: $0.name, version: $0.version, published: true) },
        folder: described.folder.map { NameFolder(name: $0.name, origin: $0.origin) },
        subpath: described.subpath,
        use: NameUse(
            type: described.type,
            version: described.package?.version != nil,
            subpath: described.subpath != nil,
            origin: described.folder?.origin != nil
        )
    )
}

/// Reads an identifier back into the block it was named through (`naming.describe.rule`): `nil` unless it
/// parses ok and its type is the type of a block, when a piece would be an empty string, or when `name()`
/// would refuse the result — so whatever this returns, `name()` composes back.
public func describe(_ identifier: String) -> Description? {
    guard let described = readBack(identifier), case .named = name(standsFor(described)) else { return nil }
    return described
}

/// The pieces of the locator, before `name()` is asked about them.
private func readBack(_ identifier: String) -> Description? {
    guard let spec = try? loadSpec() else { preconditionFailure("the embedded specification does not load") }
    guard let parsed = try? parse(identifier), let ok = try? spec.status("ok"), parsed.status == ok else { return nil }
    let blocks = spec.dictionary("naming", "blocks")
    guard let blockKey = blocks.keys.sorted().first(where: { (blocks[$0] as? [String: Any])?["type"] as? String == parsed.type }) else { return nil }

    let dispatch = spec.dictionary("dispatch")[parsed.type] as? [String: Any]
    let tail = dispatch?["versionTail"] as? Bool ?? false
    let bytes = Array(parsed.locator.utf8)
    let slash = UInt8(ascii: "/")
    let at = UInt8(ascii: "@")

    if blockKey == "package" {
        guard tail else { return nil }
        var atIndex: Int?
        if bytes.count > 1 {
            for index in 1..<bytes.count where bytes[index] == at && bytes[index - 1] != slash {
                atIndex = index
                break
            }
        }
        let head = atIndex.map { bytes[..<$0] } ?? bytes[...]
        guard let cut = head.firstIndex(of: slash),
              let ecosystem = nonEmpty(head[..<cut]), let name = nonEmpty(head[(cut + 1)...]) else { return nil }
        var version: String?
        var subpath: String?
        if let atIndex {
            let rest = bytes[(atIndex + 1)...]
            if let end = rest.firstIndex(of: slash) {
                guard let v = nonEmpty(rest[..<end]), let s = nonEmpty(rest[(end + 1)...]) else { return nil }
                version = v
                subpath = s
            } else {
                guard let v = nonEmpty(rest) else { return nil }
                version = v
            }
        }
        return Description(type: blockKey, package: DescribedPackage(ecosystem: ecosystem, name: name, version: version), subpath: subpath)
    }

    // A type without versionTail: the whole locator is the name, there is no subpath.
    guard !tail, let name = nonEmpty(bytes[...]) else { return nil }
    var origin: String?
    if let value = parsed.qualifiers.first(where: { $0.key == "origin" })?.value {
        guard !value.isEmpty else { return nil }
        origin = value
    }
    return Description(type: blockKey, folder: DescribedFolder(name: name, origin: origin))
}
