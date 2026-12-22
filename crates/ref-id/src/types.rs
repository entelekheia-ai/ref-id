// SPDX-License-Identifier: Apache-2.0

use serde_json::{json, Value};
use std::fmt;

/// A `key=value` pair, in the order it appeared in the input, value kept verbatim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pair {
    pub key: String,
    pub value: String,
}

impl Pair {
    pub fn new(key: impl Into<String>, value: impl Into<String>) -> Self {
        Pair { key: key.into(), value: value.into() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fragment {
    pub path: String,
    pub refinements: Vec<Pair>,
}

/// What `parse` returns. `status` is one of `spec.statuses`; `part` one of `spec.parts` on `malformed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseResult {
    pub input: String,
    pub status: String,
    pub version: i64,
    pub explicit_version: bool,
    /// The version token as written, when explicit — so that serialising returns the same bytes.
    pub version_text: Option<String>,
    pub r#type: String,
    /// The captured group, verbatim.
    pub locator: String,
    /// The string handed to the owning validator, formed per `dispatch.<type>.delegate`; absent when the type is not dispatched.
    pub delegated: Option<String>,
    /// The validator's own canonical spelling of `delegated`, when the format defines one.
    pub canonical: Option<String>,
    pub qualifiers: Vec<Pair>,
    /// The decoded identifier behind each qualifier value that nests one, keyed by qualifier key.
    pub nested: Option<Vec<(String, String)>>,
    pub fragment: Option<Fragment>,
    pub part: Option<String>,
}

fn pairs_json(pairs: &[Pair]) -> Value {
    Value::Array(pairs.iter().map(|p| json!([p.key, p.value])).collect())
}

impl ParseResult {
    /// The result as the JSON shape the specification's vectors describe — what a conformance test compares.
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("input".into(), Value::String(self.input.clone()));
        out.insert("status".into(), Value::String(self.status.clone()));
        out.insert("version".into(), json!(self.version));
        out.insert("explicitVersion".into(), Value::Bool(self.explicit_version));
        out.insert("type".into(), Value::String(self.r#type.clone()));
        out.insert("locator".into(), Value::String(self.locator.clone()));
        out.insert("qualifiers".into(), pairs_json(&self.qualifiers));
        out.insert(
            "fragment".into(),
            match &self.fragment {
                Some(f) => json!({ "path": f.path, "refinements": pairs_json(&f.refinements) }),
                None => Value::Null,
            },
        );
        if let Some(v) = &self.version_text {
            out.insert("versionText".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.delegated {
            out.insert("delegated".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.canonical {
            out.insert("canonical".into(), Value::String(v.clone()));
        }
        if let Some(nested) = &self.nested {
            let map: serde_json::Map<String, Value> = nested.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect();
            out.insert("nested".into(), Value::Object(map));
        }
        if let Some(v) = &self.part {
            out.insert("part".into(), Value::String(v.clone()));
        }
        Value::Object(out)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QualifierValue {
    Plain(String),
    Nested(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FragmentParts {
    Path(String),
    Full { path: String, refinements: Vec<Pair> },
}

/// The parts a producer hands to `build`. A location never reaches the identifier, so none is carried.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BuildParts {
    pub r#type: String,
    /// For a type-prefixed dispatch, either the bare group (`npm/x@1.0.0`) or the intact format string (`pkg:npm/x@1.0.0`).
    pub locator: String,
    pub qualifiers: Vec<(String, QualifierValue)>,
    pub fragment: Option<FragmentParts>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvelopeResult {
    pub admissible: bool,
    pub reason: Option<String>,
}

/// Every error this crate raises. `parse` raises none for an identifier problem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefIdError {
    /// `build` was given a part the grammar cannot carry.
    Build { part: String, message: String },
    /// `digest` was given a member that is not one identifier string.
    Digest { part: String, message: String },
    /// `serialise` was given a result that has no faithful string form.
    Serialise { part: String, message: String },
    /// The embedded specification does not match its sidecar digest.
    SpecIntegrity(String),
    /// The embedded specification declares a version or vocabulary this crate does not support.
    SpecVersion(String),
}

impl RefIdError {
    pub fn part(&self) -> Option<&str> {
        match self {
            RefIdError::Build { part, .. } | RefIdError::Digest { part, .. } | RefIdError::Serialise { part, .. } => Some(part),
            _ => None,
        }
    }
}

impl fmt::Display for RefIdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RefIdError::Build { part, message } => write!(f, "BuildError at {part}: {message}"),
            RefIdError::Digest { part, message } => write!(f, "DigestError at {part}: {message}"),
            RefIdError::Serialise { part, message } => write!(f, "SerialiseError at {part}: {message}"),
            RefIdError::SpecIntegrity(m) => write!(f, "SpecIntegrityError: {m}"),
            RefIdError::SpecVersion(m) => write!(f, "SpecVersionError: {m}"),
        }
    }
}

impl std::error::Error for RefIdError {}

/// The package block of a `name()` input. `published` is the caller's assertion, never verified.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PackageFacts {
    pub ecosystem: String,
    pub name: String,
    pub version: Option<String>,
    pub published: bool,
}

/// The folder block of a `name()` input.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FolderFacts {
    pub name: String,
    pub origin: Option<String>,
}

/// The caller's choice: the block to name through (`type`) and each piece it turns on. A flag absent is off.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NameUse {
    pub r#type: String,
    pub version: bool,
    pub subpath: bool,
    pub origin: bool,
}

/// What `name()` takes: facts the caller gathered, and the choice.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NameInput {
    pub package: Option<PackageFacts>,
    pub folder: Option<FolderFacts>,
    pub subpath: Option<String>,
    pub r#use: NameUse,
}

/// What `name()` returns when it accepts: the parts for `build()` and every observation that applies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub parts: BuildParts,
    pub observations: Vec<String>,
}

/// What `name()` returns when it refuses: one of the codes `naming.refusals` declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: String,
}

pub type NameResult = Result<Named, Refusal>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageDescription {
    pub ecosystem: String,
    pub name: String,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderDescription {
    pub name: String,
    pub origin: Option<String>,
}

/// What `describe()` returns: the block an identifier was named through, as verbatim substrings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Description {
    pub r#type: String,
    pub package: Option<PackageDescription>,
    pub folder: Option<FolderDescription>,
    pub subpath: Option<String>,
}

/// Whether `value` satisfies `schema`, walking `type`, `enum`, `required`, `properties` and
/// `additionalProperties` as the embedded spec declares them. Nothing about `NameInput` is written here: a
/// schema keyword this walker does not know, or a `type` it cannot name, is a broken install and panics.
fn satisfies(schema: &Value, value: &Value) -> bool {
    let schema = schema.as_object().expect("spec.openRPC NameInput: a schema node is not an object");
    if let Some(kind) = schema.get("type") {
        let kind = kind.as_str().expect("spec.openRPC NameInput: `type` is not a string");
        let ok = match kind {
            "object" => value.is_object(),
            "string" => value.is_string(),
            "boolean" => value.is_boolean(),
            "number" | "integer" => value.is_number(),
            "array" => value.is_array(),
            "null" => value.is_null(),
            other => panic!("spec.openRPC NameInput: unknown type {other:?}"),
        };
        if !ok {
            return false;
        }
    }
    if let Some(allowed) = schema.get("enum") {
        if !allowed.as_array().expect("spec.openRPC NameInput: `enum` is not an array").contains(value) {
            return false;
        }
    }
    if let Some(map) = value.as_object() {
        let props = schema.get("properties").map(|p| p.as_object().expect("spec.openRPC NameInput: `properties` is not an object"));
        if let Some(required) = schema.get("required") {
            for key in required.as_array().expect("spec.openRPC NameInput: `required` is not an array") {
                if !map.contains_key(key.as_str().expect("spec.openRPC NameInput: a `required` entry is not a string")) {
                    return false;
                }
            }
        }
        let closed = schema.get("additionalProperties") == Some(&Value::Bool(false));
        for (key, member) in map {
            match props.and_then(|p| p.get(key)) {
                Some(sub) => {
                    if !satisfies(sub, member) {
                        return false;
                    }
                }
                None if closed => return false,
                None => {}
            }
        }
    }
    true
}

impl NameInput {
    /// Reads the JSON shape of `spec.openRPC` `NameInput`. `None` when the value is outside that schema: not an
    /// object, a required member missing, an undeclared member, a wrong type or an enum value outside the list.
    /// The schema is walked from the embedded spec; a spec without it panics (a broken install), never accepts.
    /// Nothing is defaulted except an absent flag of `use`, which the schema says is off.
    pub fn from_json(value: &Value) -> Option<NameInput> {
        let spec = crate::spec::load_spec().expect("the embedded spec must load");
        let schema = spec.pointer("/openRPC/components/schemas/NameInput").expect("spec.openRPC.components.schemas.NameInput is missing");
        if !satisfies(schema, value) {
            return None;
        }
        // Validated: every member below exists with the type the schema declares.
        let obj = value.as_object()?;
        let text = |m: &serde_json::Map<String, Value>, k: &str| m.get(k).and_then(Value::as_str).map(String::from);
        let u = obj.get("use")?.as_object()?;
        let flag = |k: &str| u.get(k).and_then(Value::as_bool).unwrap_or(false);
        let package = obj.get("package").and_then(Value::as_object).map(|p| PackageFacts {
            ecosystem: text(p, "ecosystem").unwrap_or_default(),
            name: text(p, "name").unwrap_or_default(),
            version: text(p, "version"),
            published: p.get("published").and_then(Value::as_bool).unwrap_or(false),
        });
        let folder = obj.get("folder").and_then(Value::as_object).map(|f| FolderFacts { name: text(f, "name").unwrap_or_default(), origin: text(f, "origin") });
        Some(NameInput {
            package,
            folder,
            subpath: text(obj, "subpath"),
            r#use: NameUse { r#type: text(u, "type").unwrap_or_default(), version: flag("version"), subpath: flag("subpath"), origin: flag("origin") },
        })
    }
}

impl BuildParts {
    /// The JSON shape of `spec.openRPC` `BuildParts`; `qualifiers` and `fragment` keys are absent when empty.
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("type".into(), Value::String(self.r#type.clone()));
        out.insert("locator".into(), Value::String(self.locator.clone()));
        if !self.qualifiers.is_empty() {
            let pairs = self
                .qualifiers
                .iter()
                .map(|(k, v)| match v {
                    QualifierValue::Plain(s) => json!([k, s]),
                    QualifierValue::Nested(s) => json!([k, { "nested": s }]),
                })
                .collect();
            out.insert("qualifiers".into(), Value::Array(pairs));
        }
        match &self.fragment {
            Some(FragmentParts::Path(p)) => {
                out.insert("fragment".into(), Value::String(p.clone()));
            }
            Some(FragmentParts::Full { path, refinements }) => {
                out.insert("fragment".into(), json!({ "path": path, "refinements": pairs_json(refinements) }));
            }
            None => {}
        }
        Value::Object(out)
    }
}

impl Named {
    pub fn to_json(&self) -> Value {
        json!({ "parts": self.parts.to_json(), "observations": self.observations })
    }
}

impl Description {
    pub fn to_json(&self) -> Value {
        let mut out = serde_json::Map::new();
        out.insert("type".into(), Value::String(self.r#type.clone()));
        if let Some(p) = &self.package {
            let mut m = serde_json::Map::new();
            m.insert("ecosystem".into(), Value::String(p.ecosystem.clone()));
            m.insert("name".into(), Value::String(p.name.clone()));
            if let Some(v) = &p.version {
                m.insert("version".into(), Value::String(v.clone()));
            }
            out.insert("package".into(), Value::Object(m));
        }
        if let Some(f) = &self.folder {
            let mut m = serde_json::Map::new();
            m.insert("name".into(), Value::String(f.name.clone()));
            if let Some(o) = &f.origin {
                m.insert("origin".into(), Value::String(o.clone()));
            }
            out.insert("folder".into(), Value::Object(m));
        }
        if let Some(s) = &self.subpath {
            out.insert("subpath".into(), Value::String(s.clone()));
        }
        Value::Object(out)
    }
}
