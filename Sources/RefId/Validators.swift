// SPDX-License-Identifier: Apache-2.0
//
// The one registry that maps a NAME the spec uses to behaviour: the owning validators (by
// `dispatch.<type>.validator`), the ways a delegated string is formed (by `dispatch.<type>.delegate`),
// the refinement range constraints (by `refinements.<key>.range`) and the policies this package
// implements. A validator or delegate name the spec uses and this file does not know degrades to
// `uncovered`; a range or policy name it does not know is a version mismatch, refused loudly.
//
// Package URL: the locator is read here, under the rule `spec.packageUrl` states. The steps and the
// operations are code; every table and pattern they consult is read from the loaded specification.

import Foundation

struct Validation {
    let ok: Bool
    let canonical: String?
}

enum Validators {
    typealias Validator = (Spec, [String: Any], String) throws -> Validation

    static let validators: [String: Validator] = [
        "package-url": { spec, _, delegated in try PackageURL.validate(spec, delegated) },
        "declared-name": { spec, entry, delegated in
            let pattern = entry["pattern"] as? String ?? ""
            return Validation(ok: try Grammar.of(spec).pattern(pattern).matches(delegated), canonical: nil)
        },
        // A number whose shape is right and whose check digit is wrong is a typo, not an identifier —
        // and it is the one error a pattern cannot see. Both registered schemes reduce to the same
        // weighted sum, so one function serves them; neither adds a dependency, which the portability
        // guardrail requires.
        "check-digit": { spec, entry, delegated in
            let pattern = entry["pattern"] as? String ?? ""
            let matches = try Grammar.of(spec).pattern(pattern).matches(delegated)
            return Validation(ok: matches && checkDigitHolds(delegated), canonical: nil)
        },
    ]

    /// The check digit of a registered article number.
    ///
    /// A ten-character book number weights its digits 10..1 and is correct when the sum is divisible by
    /// eleven, which is why its last character may be `X` for the value ten. Every other length is a GS1
    /// trade item number: the digits before the last are weighted 3 and 1 alternately from the right, and
    /// the last is whatever brings the total up to a multiple of ten.
    static func checkDigitHolds(_ value: String) -> Bool {
        let characters = Array(value)
        if characters.count == 10 {
            let weighted = characters.enumerated().reduce(0) { sum, pair in
                let (index, char) = pair
                let digit = char == "X" ? 10 : (char.wholeNumberValue ?? 0)
                return sum + digit * (10 - index)
            }
            return weighted % 11 == 0
        }
        let digits = characters.map { $0.wholeNumberValue ?? 0 }
        guard let declared = digits.last else { return false }
        let weighted = digits.dropLast().reversed().enumerated().reduce(0) { sum, pair in
            let (index, digit) = pair
            return sum + digit * (index % 2 == 0 ? 3 : 1)
        }
        return (10 - (weighted % 10)) % 10 == declared
    }

    struct Delegator {
        let form: (String, String) -> String
        let foldsType: Bool
    }

    static let delegators: [String: Delegator] = [
        "type-prefixed": Delegator(form: { type, locator in type + Structure.field + locator }, foldsType: true),
        "verbatim": Delegator(form: { _, locator in locator }, foldsType: false),
    ]

    static let ranges: [String: (String, String) -> Bool] = [
        "ascending": { value, boundSeparator in
            let bounds = boundSeparator.isEmpty ? [value] : value.components(separatedBy: boundSeparator)
            guard bounds.count >= 2, let first = Int(bounds[0]), let second = Int(bounds[1]) else { return true }
            return first <= second
        },
    ]

    /// The operations `spec.packageUrl.types` may list, by name. Each takes the decoded piece and the
    /// row entry that names it, which holds the operation's parameters.
    static let operations: [String: (String, [String: Any]) -> String] = [
        "lowercase": { value, _ in PackageURL.lowercaseASCII(value) },
        "collapse": { value, parameters in
            let characters = Set((parameters["characters"] as? String ?? "").unicodeScalars)
            let replacement = (parameters["to"] as? String ?? "").unicodeScalars
            var out = String.UnicodeScalarView()
            var inRun = false
            for scalar in value.unicodeScalars {
                if characters.contains(scalar) {
                    if !inRun { out.append(contentsOf: replacement) }
                    inRun = true
                } else {
                    out.append(scalar)
                    inRun = false
                }
            }
            return String(out)
        },
    ]

    static let policies = (unknownKey: "carry-through", repeatedKey: "malformed")

    private static var checked = Set<ObjectIdentifier>()
    private static let lock = NSLock()

    /// Refuses a spec whose declared policies, range names or Package URL operation names are ones this
    /// package does not implement.
    static func assertImplemented(_ spec: Spec) throws {
        lock.lock()
        defer { lock.unlock() }
        if checked.contains(ObjectIdentifier(spec)) { return }
        let declared: [(String, String, String)] = [
            ("grammar.state.unknownKey", spec.string("grammar", "state", "unknownKey"), policies.unknownKey),
            ("unknownRefinement", spec.string("unknownRefinement"), policies.unknownKey),
            ("grammar.state.repeatedKey", spec.string("grammar", "state", "repeatedKey"), policies.repeatedKey),
            ("grammar.fragment.repeatedKey", spec.string("grammar", "fragment", "repeatedKey"), policies.repeatedKey),
        ]
        for (field, value, implemented) in declared where value != implemented {
            throw RefIdError.specVersion("spec.\(field) declares \"\(value)\"; this package implements only \"\(implemented)\"")
        }
        for (key, refinement) in spec.dictionary("refinements") {
            if let range = (refinement as? [String: Any])?["range"] as? String, ranges[range] == nil {
                throw RefIdError.specVersion("spec.refinements.\(key).range declares \"\(range)\", which this package does not implement")
            }
        }
        for (type, row) in spec.dictionary("packageUrl", "types") {
            for (component, list) in row as? [String: Any] ?? [:] {
                for entry in list as? [[String: Any]] ?? [] {
                    let name = entry["op"] as? String ?? ""
                    if operations[name] == nil {
                        throw RefIdError.specVersion("spec.packageUrl.types.\(type).\(component) names the operation \"\(name)\", which this package does not implement")
                    }
                }
            }
        }
        checked.insert(ObjectIdentifier(spec))
    }

    static func delegatedString(_ spec: Spec, type: String, locator: String) -> String? {
        guard let entry = spec.dictionary("dispatch")[type] as? [String: Any],
              let mode = entry["delegate"] as? String, let delegator = delegators[mode] else { return nil }
        return delegator.form(type, locator)
    }

    static func foldsType(_ spec: Spec, type: String) -> Bool {
        guard let entry = spec.dictionary("dispatch")[type] as? [String: Any], let mode = entry["delegate"] as? String else { return false }
        return delegators[mode]?.foldsType ?? false
    }

    /// Runs the owning validator, or nil when the spec names one this package does not implement.
    static func validateLocator(_ spec: Spec, entry: [String: Any], delegated: String) throws -> Validation? {
        guard let name = entry["validator"] as? String, let validator = validators[name] else { return nil }
        return try validator(spec, entry, delegated)
    }

    /// True when no digit run in `value` exceeds the digit string named by a refinement's `maximum`
    /// pointer — compared by digit-string length first, never by parsing into a fixed-width integer,
    /// so a literal past `Int64` or `UInt64` still refuses rather than silently holding.
    static func maximumHolds(_ spec: Spec, _ refinement: [String: Any], value: String, boundSeparator: String) -> Bool {
        guard let pointer = refinement["maximum"] as? String, let maximum = spec.int64(atPointer: pointer) else { return true }
        let maximumDigits = String(maximum)
        let parts = boundSeparator.isEmpty ? [value] : value.components(separatedBy: boundSeparator)
        return !parts.contains { exceedsDigitMaximum($0, maximumDigits: maximumDigits) }
    }

    /// Compares two non-negative decimal digit strings by magnitude — first by length once leading
    /// zeros are stripped, then lexicographically, which agrees with numeric order for equal lengths.
    static func exceedsDigitMaximum(_ digits: String, maximumDigits: String) -> Bool {
        var stripped = digits
        while stripped.count > 1 && stripped.hasPrefix("0") { stripped.removeFirst() }
        if stripped.count != maximumDigits.count { return stripped.count > maximumDigits.count }
        return stripped > maximumDigits
    }

    static func rangeHolds(_ spec: Spec, _ refinement: [String: Any], value: String) -> Bool {
        let boundSeparator = refinement["boundSeparator"] as? String ?? ""
        if !maximumHolds(spec, refinement, value: value, boundSeparator: boundSeparator) { return false }
        guard let range = refinement["range"] as? String, let check = ranges[range] else { return true }
        return check(value, boundSeparator)
    }
}

/// The reading `spec.packageUrl.steps` states, in its order, one pass over each piece.
///
/// Works on the locator's UTF-8 bytes: every delimiter is one ASCII byte, which never occurs inside the
/// encoding of another code point, so a slice between two delimiters is well-formed text.
enum PackageURL {
    private static let prefix = "pkg:"
    private static let at = UInt8(ascii: "@")
    private static let slash = UInt8(ascii: "/")
    private static let question = UInt8(ascii: "?")
    private static let ampersand = UInt8(ascii: "&")
    private static let equals = UInt8(ascii: "=")
    private static let percent = UInt8(ascii: "%")
    private static let hexDigits = Array("0123456789ABCDEF".utf8)

    private struct Parsed {
        var type: String
        var namespace: [String]
        var name: String
        var version: String?
        var qualifiers: [(key: String, value: String)]
        var subpath: [String]
    }

    /// Validates a delegated `pkg:` string and, when it can be read, gives its canonical spelling.
    static func validate(_ spec: Spec, _ delegated: String) throws -> Validation {
        let grammar = try Grammar.of(spec)
        let typePattern = try grammar.pattern(spec.string("packageUrl", "type"))
        let keyPattern = try grammar.pattern(spec.string("packageUrl", "qualifierKey"))
        guard delegated.hasBytePrefix(prefix), !holdsNeverRaw(spec, delegated),
              var parsed = read(Array(delegated.utf8.dropFirst(prefix.utf8.count)), typePattern, keyPattern) else {
            return Validation(ok: false, canonical: nil)
        }
        normalise(spec, &parsed)
        return Validation(ok: true, canonical: write(spec, parsed))
    }

    /// Whether the text holds a character of `spec.packageUrl.neverRaw`, ranges of code points in hexadecimal.
    private static func holdsNeverRaw(_ spec: Spec, _ text: String) -> Bool {
        let declared = spec.dictionary("packageUrl")["neverRaw"] as? [[String]] ?? []
        let ranges = declared.compactMap { range -> ClosedRange<UInt32>? in
            guard range.count == 2, let first = UInt32(range[0], radix: 16), let last = UInt32(range[1], radix: 16), first <= last else { return nil }
            return first...last
        }
        return text.unicodeScalars.contains { scalar in ranges.contains { $0.contains(scalar.value) } }
    }

    private static func read(_ locator: [UInt8], _ typePattern: Regex<AnyRegexOutput>, _ keyPattern: Regex<AnyRegexOutput>) -> Parsed? {
        // the subpath, then the qualifiers
        let cut = firstCut(locator)
        let package = locator[..<(cut?.slash ?? locator.endIndex)]
        let query = package.firstIndex(of: question)
        var remainder = package[..<(query ?? package.endIndex)]

        // the version
        var rawVersion: ArraySlice<UInt8>?
        if let cut {
            if let query, cut.at > query { return nil }
            let tail = remainder[(cut.at + 1)...]
            if tail.isEmpty || tail.contains(at) { return nil }
            rawVersion = tail
            remainder = remainder[..<cut.at]
        }

        // type, namespace and name
        let path = remainder.drop(while: { $0 == slash })
        guard let typeEnd = path.firstIndex(of: slash) else { return nil }
        let type = String(decoding: path[..<typeEnd], as: UTF8.self)
        guard typePattern.matches(type) else { return nil }
        var segments = path[(typeEnd + 1)...].split(separator: slash, omittingEmptySubsequences: false)
        guard let rawName = segments.popLast(), !rawName.isEmpty, rawName.first != at else { return nil }

        var namespace: [String] = []
        for raw in segments where !raw.isEmpty {
            guard let segment = decode(raw), !segment.utf8.contains(slash), !isDotSegment(segment.utf8) else { return nil }
            namespace.append(segment)
        }
        guard let name = decode(rawName), !isDotSegment(name.utf8) else { return nil }
        var version: String?
        if let rawVersion {
            guard let decoded = decode(rawVersion) else { return nil }
            version = decoded
        }

        var qualifiers: [(key: String, value: String)] = []
        if let query {
            var seen = Set<[UInt8]>()
            for piece in package[(query + 1)...].split(separator: ampersand, omittingEmptySubsequences: true) {
                guard let separator = piece.firstIndex(of: equals) else { return nil }
                let key = String(decoding: piece[..<separator], as: UTF8.self)
                guard keyPattern.matches(key), let value = decode(piece[(separator + 1)...]) else { return nil }
                if value.utf8.isEmpty { continue }
                let folded = lowercaseASCII(key)
                guard seen.insert(Array(folded.utf8)).inserted else { return nil }
                qualifiers.append((key: folded, value: value))
            }
        }

        var subpath: [String] = []
        if let slashIndex = cut?.slash {
            for segment in locator[(slashIndex + 1)...].split(separator: slash, omittingEmptySubsequences: true) {
                if isDotSegment(segment) { return nil }
                subpath.append(String(decoding: segment, as: UTF8.self))
            }
        }
        return Parsed(type: type, namespace: namespace, name: name, version: version, qualifiers: qualifiers, subpath: subpath)
    }

    private static func isDotSegment<Bytes: Collection>(_ bytes: Bytes) -> Bool where Bytes.Element == UInt8 {
        bytes.elementsEqual(".".utf8) || bytes.elementsEqual("..".utf8)
    }

    /// One percent-decoding pass, strict: `nil` for a `%` that does not begin two hexadecimal digits, and
    /// for octets that are not well-formed UTF-8. Decoding repairs what is ill-formed, so the text is
    /// well-formed exactly when it gives the same octets back.
    private static func decode(_ raw: ArraySlice<UInt8>) -> String? {
        var octets: [UInt8] = []
        octets.reserveCapacity(raw.count)
        var index = raw.startIndex
        while index < raw.endIndex {
            if raw[index] == percent {
                guard raw.endIndex - index > 2, let high = hexValue(raw[index + 1]), let low = hexValue(raw[index + 2]) else { return nil }
                octets.append(high << 4 | low)
                index += 3
            } else {
                octets.append(raw[index])
                index += 1
            }
        }
        let text = String(decoding: octets, as: UTF8.self)
        return text.utf8.elementsEqual(octets) ? text : nil
    }

    private static func hexValue(_ byte: UInt8) -> UInt8? {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return byte - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return byte - UInt8(ascii: "a") + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"): return byte - UInt8(ascii: "A") + 10
        default: return nil
        }
    }

    /// A to Z only: `String.lowercased()` follows the runtime's Unicode tables.
    static func lowercaseASCII(_ value: String) -> String {
        String(decoding: value.utf8.map { (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains($0) ? $0 + 32 : $0 }, as: UTF8.self)
    }

    /// Applies what `spec.packageUrl.types` lists for the type, which is lowercased first.
    private static func normalise(_ spec: Spec, _ parsed: inout Parsed) {
        parsed.type = lowercaseASCII(parsed.type)
        let row = spec.dictionary("packageUrl", "types")[parsed.type] as? [String: Any] ?? [:]
        func apply(_ component: String, _ value: String) -> String {
            (row[component] as? [[String: Any]] ?? []).reduce(value) { current, entry in
                Validators.operations[entry["op"] as? String ?? ""]?(current, entry) ?? current
            }
        }
        parsed.namespace = parsed.namespace.map { apply("namespace", $0) }
        parsed.name = apply("name", parsed.name)
        parsed.version = parsed.version.map { apply("version", $0) }
    }

    private static func write(_ spec: Spec, _ parsed: Parsed) -> String {
        let literal = Set(spec.string("packageUrl", "literal").unicodeScalars)
        func encode(_ value: String) -> String {
            var out: [UInt8] = []
            for scalar in value.unicodeScalars {
                let bytes = String(scalar).utf8
                if literal.contains(scalar) {
                    out.append(contentsOf: bytes)
                } else {
                    for byte in bytes {
                        out.append(percent)
                        out.append(hexDigits[Int(byte >> 4)])
                        out.append(hexDigits[Int(byte & 0x0F)])
                    }
                }
            }
            return String(decoding: out, as: UTF8.self)
        }

        var out = prefix + parsed.type + "/"
        for segment in parsed.namespace { out += encode(segment) + "/" }
        out += encode(parsed.name)
        if let version = parsed.version { out += "@" + encode(version) }
        if !parsed.qualifiers.isEmpty {
            let ordered = parsed.qualifiers.sorted { $0.key.utf8.lexicographicallyPrecedes($1.key.utf8) }
            out += "?" + ordered.map { $0.key + "=" + encode($0.value) }.joined(separator: "&")
        }
        if !parsed.subpath.isEmpty { out += "#" + parsed.subpath.map(encode).joined(separator: "/") }
        return out
    }
}
