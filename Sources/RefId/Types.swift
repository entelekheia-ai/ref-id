// SPDX-License-Identifier: Apache-2.0

/// A `key=value` pair, in the order it appeared in the input, value kept verbatim.
public struct Pair: Equatable, Sendable {
    public let key: String
    public let value: String
    public init(_ key: String, _ value: String) {
        self.key = key
        self.value = value
    }
}

public struct Fragment: Equatable, Sendable {
    public let path: String
    public let refinements: [Pair]
    public init(path: String, refinements: [Pair]) {
        self.path = path
        self.refinements = refinements
    }
}

/// What `parse` returns. `status` is one of `spec.statuses`; `part` one of `spec.parts` on `malformed`.
public struct ParseResult: Equatable, Sendable {
    public var input: String
    public var status: String
    public var version: Int
    public var explicitVersion: Bool
    /// The version token as written, when explicit — so that serialising returns the same bytes.
    public var versionText: String?
    public var type: String
    /// The captured group, verbatim.
    public var locator: String
    /// The string handed to the owning validator, formed per `dispatch.<type>.delegate`; nil when the type is not dispatched.
    public var delegated: String?
    /// The validator's own canonical spelling of `delegated`, when the format defines one.
    public var canonical: String?
    public var qualifiers: [Pair]
    /// The decoded identifier behind each qualifier value that nests one.
    public var nested: [String: String]?
    public var fragment: Fragment?
    public var part: String?

    /// The result as the JSON shape the specification's vectors describe — what a conformance test compares.
    public func asJSON() -> [String: Any] {
        var out: [String: Any] = [
            "input": input,
            "status": status,
            "version": version,
            "explicitVersion": explicitVersion,
            "type": type,
            "locator": locator,
            "qualifiers": qualifiers.map { [$0.key, $0.value] },
        ]
        out["fragment"] = fragment.map { ["path": $0.path, "refinements": $0.refinements.map { [$0.key, $0.value] }] as [String: Any] } ?? NSNull()
        if let versionText { out["versionText"] = versionText }
        if let delegated { out["delegated"] = delegated }
        if let canonical { out["canonical"] = canonical }
        if let nested { out["nested"] = nested }
        if let part { out["part"] = part }
        return out
    }
}

public enum QualifierValue: Equatable, Sendable {
    case plain(String)
    case nested(String)
}

public enum FragmentParts: Equatable, Sendable {
    case path(String)
    case full(path: String, refinements: [Pair])
}

/// The parts a producer hands to `build`. `location` never reaches the identifier.
public struct BuildParts {
    public var type: String
    /// For a type-prefixed dispatch, either the bare group (`npm/x@1.0.0`) or the intact format string (`pkg:npm/x@1.0.0`).
    public var locator: String
    public var qualifiers: [(String, QualifierValue)]
    public var fragment: FragmentParts?
    public var location: Any?
    public init(type: String, locator: String, qualifiers: [(String, QualifierValue)] = [], fragment: FragmentParts? = nil, location: Any? = nil) {
        self.type = type
        self.locator = locator
        self.qualifiers = qualifiers
        self.fragment = fragment
        self.location = location
    }
}

public struct EnvelopeResult: Equatable, Sendable {
    public let admissible: Bool
    public let reason: String?
}

/// One relation between two identifiers in one dimension — `spec.comparison.relate.relations`.
public enum Relation: String, Equatable, Sendable {
    case equal
    case covers
    case coveredBy
    case differ
}

/// A qualifier's relation, and — only where both values are a nested `ref:` this operation accepted —
/// the nested pair's own `RelateResult`, whose reduction is this member's `relation`.
public struct QualifierRelation: Equatable, Sendable {
    public let relation: Relation
    public let nested: RelateResult?
    public init(relation: Relation, nested: RelateResult? = nil) {
        self.relation = relation
        self.nested = nested
    }
}

/// What `relate` returns for a pair it accepts; `nil` for a pair it refuses — `spec.comparison.relate`.
public struct RelateResult: Equatable, Sendable {
    public let type: Relation
    public let version: Relation
    public let locatorStem: Relation
    public let locatorVersion: Relation
    public let fragmentPath: Relation
    public let fragmentRefinements: [String: Relation]
    public let qualifiers: [String: QualifierRelation]
    public init(
        type: Relation,
        version: Relation,
        locatorStem: Relation,
        locatorVersion: Relation,
        fragmentPath: Relation,
        fragmentRefinements: [String: Relation],
        qualifiers: [String: QualifierRelation]
    ) {
        self.type = type
        self.version = version
        self.locatorStem = locatorStem
        self.locatorVersion = locatorVersion
        self.fragmentPath = fragmentPath
        self.fragmentRefinements = fragmentRefinements
        self.qualifiers = qualifiers
    }
}

/// `verdict()`'s identity axis: whether the two name the same thing, as far as their parts can tell
/// (`comparison.verdict.axes.identity`).
public enum VerdictIdentity: String, Equatable, Sendable {
    case same
    case covers
    case coveredBy
    case distinct
    case undetermined
}

/// `verdict()`'s content axis: whether the two carry the same frozen bytes, read from the qualifiers
/// whose `verdict.axis` is `content` (`comparison.verdict.axes.content`).
public enum VerdictContent: String, Equatable, Sendable {
    case same
    case different
    case unknown
}

/// `VerdictResult.decidedBy` — by path in `relate`'s result, the members that produced each axis's
/// value (`comparison.verdict.result.decidedBy` states the order and the population rule per value).
public struct VerdictDecidedBy: Equatable, Sendable {
    public let identity: [String]
    public let content: [String]
    public init(identity: [String], content: [String]) {
        self.identity = identity
        self.content = content
    }
}

/// What `verdict(a, b)` returns for a pair `relate` accepts (`comparison.verdict`); `nil` for a pair it
/// refuses.
public struct VerdictResult: Equatable, Sendable {
    public let identity: VerdictIdentity
    public let content: VerdictContent
    public let decidedBy: VerdictDecidedBy
    public init(identity: VerdictIdentity, content: VerdictContent, decidedBy: VerdictDecidedBy) {
        self.identity = identity
        self.content = content
        self.decidedBy = decidedBy
    }
}

/// Every error this package raises. `parse` raises none for an identifier problem.
public enum RefIdError: Error, Equatable {
    /// `build` was given a part the grammar cannot carry.
    case build(part: String, message: String)
    /// `digest` was given a member that is not one identifier string.
    case digest(part: String, message: String)
    /// `serialise` was given a result that has no faithful string form.
    case serialise(part: String, message: String)
    /// The embedded specification does not match its sidecar digest.
    case specIntegrity(String)
    /// The embedded specification declares a version or vocabulary this package does not support.
    case specVersion(String)

    public var part: String? {
        switch self {
        case .build(let part, _), .digest(let part, _), .serialise(let part, _): return part
        case .specIntegrity, .specVersion: return nil
        }
    }
}

import Foundation

// MARK: - name() and describe() (`spec.naming`)

/// The package block `name()` is given (`naming.blocks.package.fields`).
public struct NamePackage: Equatable, Sendable {
    public var ecosystem: String
    public var name: String
    public var version: String?
    public var published: Bool
    public init(ecosystem: String, name: String, version: String? = nil, published: Bool) {
        self.ecosystem = ecosystem
        self.name = name
        self.version = version
        self.published = published
    }
}

/// The folder block `name()` is given (`naming.blocks.folder.fields`).
public struct NameFolder: Equatable, Sendable {
    public var name: String
    public var origin: String?
    public init(name: String, origin: String? = nil) {
        self.name = name
        self.origin = origin
    }
}

/// The caller's choice: which block (`type` is a key of `naming.blocks`) and which pieces to turn on.
public struct NameUse: Equatable, Sendable {
    public var type: String
    public var version: Bool
    public var subpath: Bool
    public var origin: Bool
    public init(type: String, version: Bool = false, subpath: Bool = false, origin: Bool = false) {
        self.type = type
        self.version = version
        self.subpath = subpath
        self.origin = origin
    }
}

/// What `name()` takes: facts the caller gathered, and the choice.
public struct NameInput: Equatable, Sendable {
    public var package: NamePackage?
    public var folder: NameFolder?
    public var subpath: String?
    public var use: NameUse
    public init(package: NamePackage? = nil, folder: NameFolder? = nil, subpath: String? = nil, use: NameUse) {
        self.package = package
        self.folder = folder
        self.subpath = subpath
        self.use = use
    }
}

/// What `name()` returns when it accepts: the parts for `build()` and every observation that applies.
public struct Named {
    public var parts: BuildParts
    public var observations: [String]
    public init(parts: BuildParts, observations: [String]) {
        self.parts = parts
        self.observations = observations
    }
}

/// What `name()` returns: the parts, or one refusal code of `naming.refusals`. A refusal is a value, never a throw.
public enum NameResult {
    case named(Named)
    case refused(String)
}

public struct DescribedPackage: Equatable, Sendable {
    public var ecosystem: String
    public var name: String
    public var version: String?
    public init(ecosystem: String, name: String, version: String? = nil) {
        self.ecosystem = ecosystem
        self.name = name
        self.version = version
    }
}

public struct DescribedFolder: Equatable, Sendable {
    public var name: String
    public var origin: String?
    public init(name: String, origin: String? = nil) {
        self.name = name
        self.origin = origin
    }
}

/// What `describe()` returns: the block an identifier was named through, as verbatim substrings. An
/// absent piece is `nil`, never an empty string.
public struct Description: Equatable, Sendable {
    /// A key of `naming.blocks`.
    public var type: String
    public var package: DescribedPackage?
    public var folder: DescribedFolder?
    public var subpath: String?
    public init(type: String, package: DescribedPackage? = nil, folder: DescribedFolder? = nil, subpath: String? = nil) {
        self.type = type
        self.package = package
        self.folder = folder
        self.subpath = subpath
    }
}
