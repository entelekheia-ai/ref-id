// SPDX-License-Identifier: Apache-2.0
//
// One assertion per conformance vector; the specification is the oracle, nothing here is hardcoded.
// A field is compared through the canonical JSON serialisation of both sides.

use ref_id::{describe, name, NameInput, build, canonical_identifier, canonicalise, covers, digest, load_spec, load_spec_from, parse, same_identifier, same_package, serialise, validate_envelope, BuildParts, FragmentParts, Pair, QualifierValue, RefIdError};
use serde_json::Value;

/// The JSON of a `NameResult`: a `Named`, or `{ "refusal": <code> }`.
fn name_result_to_json(result: &ref_id::NameResult) -> Value {
    match result {
        Ok(named) => named.to_json(),
        Err(refusal) => serde_json::json!({ "refusal": refusal.code }),
    }
}

fn build_parts(json: &Value) -> BuildParts {
    let mut qualifiers = Vec::new();
    for pair in json.get("qualifiers").and_then(Value::as_array).cloned().unwrap_or_default() {
        let key = pair[0].as_str().unwrap_or("").to_string();
        if let Some(plain) = pair[1].as_str() {
            qualifiers.push((key, QualifierValue::Plain(plain.to_string())));
        } else if let Some(nested) = pair[1].get("nested").and_then(Value::as_str) {
            qualifiers.push((key, QualifierValue::Nested(nested.to_string())));
        }
    }
    let fragment = match json.get("fragment") {
        Some(Value::String(path)) => Some(FragmentParts::Path(path.clone())),
        Some(Value::Object(full)) => Some(FragmentParts::Full {
            path: full.get("path").and_then(Value::as_str).unwrap_or("").to_string(),
            refinements: full
                .get("refinements")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|p| Pair::new(p[0].as_str().unwrap_or(""), p[1].as_str().unwrap_or(""))).collect())
                .unwrap_or_default(),
        }),
        _ => None,
    };
    BuildParts {
        r#type: json.get("type").and_then(Value::as_str).unwrap_or("").to_string(),
        locator: json.get("locator").and_then(Value::as_str).unwrap_or("").to_string(),
        qualifiers,
        fragment,
    }
}

/// Every group `spec.vectors` declares must be one this runner actually executes by name below — a
/// group nobody names never runs, in every implementation at once (measured: `comparison` shipped and
/// both runners stayed green without running it). Failing loudly here is the point: a group this runner
/// cannot yet run must say so, not stay silent.
#[test]
fn every_vector_group_runs() {
    let spec = load_spec().unwrap();
    let executed = ["parse", "canonical", "roundtrip", "build", "digest", "envelope", "comparison", "relate", "verdict", "canonicalisation", "name", "describe"];
    let mut missing: Vec<String> = spec.vector_classes().into_iter().filter(|c| !executed.contains(&c.as_str())).collect();
    missing.sort();
    assert!(missing.is_empty(), "spec/ref-id.json declares vector groups this runner does not execute: {missing:?}");
}

/// An `expect` of shape `{ "error": <part> }` means the identifier has no canonical form and
/// canonicalising it must refuse, naming that part.
#[test]
fn canonical_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("canonical") {
        let name = vector["name"].as_str().unwrap_or("?");
        let got = canonical_identifier(vector["input"].as_str().unwrap());
        match vector["expect"].as_str() {
            Some(wanted) => assert_eq!(got.unwrap(), wanted, "canonical: {name}"),
            None => {
                let part = vector["expect"]["error"].as_str().unwrap_or("?");
                let err = got.expect_err(&format!("canonical: {name} — expected a refusal"));
                assert!(format!("{err:?}").contains(part), "canonical: {name} — refusal did not name {part}");
            }
        }
    }
}

/// `/canonicalisation`'s number rule: parse `json` with this crate's own JSON parser, canonicalise, and
/// compare to `expect` — or, when the vector names `refused: true`, canonicalising must raise
/// `SpecIntegrity`.
#[test]
fn canonicalisation_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("canonicalisation") {
        let name = vector["name"].as_str().unwrap_or("?");
        let json = vector["json"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(json).unwrap();
        match vector.get("expect").and_then(Value::as_str) {
            Some(expected) => assert_eq!(canonicalise(&parsed).unwrap(), expected, "canonicalisation: {name}"),
            None => {
                assert_eq!(vector["refused"].as_bool(), Some(true), "canonicalisation: {name} — vector names neither expect nor refused");
                assert!(matches!(canonicalise(&parsed), Err(RefIdError::SpecIntegrity(_))), "canonicalisation: {name} — expected a refusal");
            }
        }
    }
}

#[test]
fn parse_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("parse") {
        let name = vector["name"].as_str().unwrap_or("?");
        let result = parse(vector["input"].as_str().unwrap()).unwrap().to_json();
        for (key, wanted) in vector["expect"].as_object().unwrap() {
            let got = result.get(key).cloned().unwrap_or(Value::Null);
            assert_eq!(canonicalise(&got).unwrap(), canonicalise(wanted).unwrap(), "parse: {name} — field {key}");
        }
    }
}

#[test]
fn roundtrip_vectors() {
    let spec = load_spec().unwrap();
    for input in spec.vectors("roundtrip") {
        let input = input.as_str().unwrap();
        assert_eq!(serialise(&parse(input).unwrap()).unwrap(), input, "roundtrip: {input}");
    }
}

#[test]
fn build_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("build") {
        let name = vector["name"].as_str().unwrap_or("?");
        let parts = build_parts(&vector["parts"]);
        match &vector["expect"] {
            Value::String(expected) => assert_eq!(build(&parts).unwrap(), *expected, "build: {name}"),
            expect => {
                let wanted = expect["error"].as_str().unwrap();
                match build(&parts) {
                    Err(RefIdError::Build { part, message }) => {
                        assert_eq!(part, wanted, "build: {name} — part");
                        assert!(message.contains(wanted), "build: {name} — the message names the part: {message}");
                    }
                    other => panic!("build: {name} must refuse at {wanted}, got {other:?}"),
                }
            }
        }
    }
}

#[test]
fn digest_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("digest") {
        let name = vector["name"].as_str().unwrap_or("?");
        let members: Vec<String> = vector["members"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        match &vector["expect"] {
            Value::String(expected) => assert_eq!(digest(&members).unwrap(), *expected, "digest: {name}"),
            expect => {
                let wanted = expect["error"].as_str().unwrap();
                match digest(&members) {
                    Err(RefIdError::Digest { part, .. }) => assert_eq!(part, wanted, "digest: {name} — part"),
                    other => panic!("digest: {name} must refuse, got {other:?}"),
                }
            }
        }
    }
}

#[test]
fn envelope_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("envelope") {
        let name = vector["name"].as_str().unwrap_or("?");
        let result = validate_envelope(vector["requestedId"].as_str().unwrap(), &vector["envelope"]).unwrap();
        assert_eq!(result.admissible, vector["expect"].as_str() == Some("admissible"), "envelope: {name} — {:?}", result.reason);
    }
}

#[test]
fn comparison_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("comparison") {
        let name = vector["name"].as_str().unwrap_or("?");
        let a = vector["a"].as_str().unwrap();
        let b = vector["b"].as_str().unwrap();
        let expect = &vector["expect"];
        assert_eq!(same_package(a, b), expect["samePackage"].as_bool().unwrap(), "comparison: {name} — samePackage");
        assert_eq!(covers(a, b), expect["covers"].as_bool().unwrap(), "comparison: {name} — covers");
        assert_eq!(covers(b, a), expect["coversReversed"].as_bool().unwrap(), "comparison: {name} — coversReversed");
        assert_eq!(same_identifier(a, b), expect["sameIdentifier"].as_bool().unwrap(), "comparison: {name} — sameIdentifier");
    }
}

fn temp_dir() -> std::path::PathBuf {
    // A counter, not the clock: two tests starting in the same microsecond shared one directory and
    // overwrote each other's sidecar, which turned a version failure into an integrity failure.
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("ref-id-{}-{}-{}", std::process::id(), n, std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn integrity_embedded_copy_is_the_repository_spec() {
    let (json, sidecar) = ref_id::embedded_spec_text();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../spec");
    assert_eq!(json, std::fs::read_to_string(root.join("ref-id.json")).unwrap(), "the embedded spec must be byte-identical to spec/ref-id.json");
    assert_eq!(sidecar, std::fs::read_to_string(root.join("ref-id.json.sha256")).unwrap(), "the embedded sidecar must be byte-identical");
}

#[test]
fn integrity_altered_byte_fails() {
    let (json, sidecar) = ref_id::embedded_spec_text();
    let mut object: Value = serde_json::from_str(json).unwrap();
    let scheme = object["scheme"].as_str().unwrap().to_string();
    object["scheme"] = Value::String(scheme + "x");
    let dir = temp_dir();
    std::fs::write(dir.join("ref-id.json"), serde_json::to_string(&object).unwrap()).unwrap();
    std::fs::write(dir.join("ref-id.json.sha256"), sidecar).unwrap();
    assert!(matches!(load_spec_from(&dir), Err(RefIdError::SpecIntegrity(_))));
}

#[test]
fn integrity_unsupported_major_fails() {
    use sha2::{Digest as _, Sha256};
    let (json, _) = ref_id::embedded_spec_text();
    let mut object: Value = serde_json::from_str(json).unwrap();
    object["specVersion"] = Value::String("2.0.0".into());
    let dir = temp_dir();
    std::fs::write(dir.join("ref-id.json"), serde_json::to_string(&object).unwrap()).unwrap();
    let digest = format!("{:x}\n", Sha256::digest(canonicalise(&object).unwrap().as_bytes()));
    std::fs::write(dir.join("ref-id.json.sha256"), digest).unwrap();
    assert!(matches!(load_spec_from(&dir), Err(RefIdError::SpecVersion(_))));
}

#[test]
fn dialect_measurement() {
    // What the adaptations table records for rust-regex is measured here: does the canonical expression
    // compile unchanged, and does its `$` already refuse a trailing line break?
    let spec = load_spec().unwrap();
    let unadapted = regex::Regex::new(spec.grammar_expression()).expect("the canonical expression must compile unchanged in the regex crate");
    assert!(!unadapted.is_match("ref:folder:acme-tools\n"), "the regex crate's $ must not match before a trailing newline (no adaptation needed)");
}

#[test]
fn name_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("name") {
        let label = vector["name"].as_str().unwrap_or("?");
        let input = NameInput::from_json(&vector["input"]).unwrap_or_else(|| panic!("name: {label} — input unreadable"));
        let got = name_result_to_json(&name(&input));
        assert_eq!(canonicalise(&got).unwrap(), canonicalise(&vector["expect"]).unwrap(), "name: {label}");
    }
}

#[test]
fn name_input_outside_the_schema_is_unreadable() {
    let ok = serde_json::json!({"package": {"ecosystem": "npm", "name": "x", "published": true}, "use": {"type": "package"}});
    assert!(NameInput::from_json(&ok).is_some());
    let cases = [
        ("missing published", serde_json::json!({"package": {"ecosystem": "npm", "name": "x"}, "use": {"type": "package"}})),
        ("published as string", serde_json::json!({"package": {"ecosystem": "npm", "name": "x", "published": "false"}, "use": {"type": "package"}})),
        ("flag as number", serde_json::json!({"package": {"ecosystem": "npm", "name": "x", "published": true}, "use": {"type": "package", "version": 1}})),
        ("missing use.type", serde_json::json!({"use": {}})),
        ("missing package name", serde_json::json!({"package": {"ecosystem": "npm", "published": true}, "use": {"type": "package"}})),
        ("top-level unknown member", serde_json::json!({"use": {"type": "package"}, "extra": 1})),
        ("package unknown member", serde_json::json!({"package": {"ecosystem": "npm", "name": "x", "published": true, "extra": 1}, "use": {"type": "package"}})),
        ("folder unknown member", serde_json::json!({"folder": {"name": "x", "extra": 1}, "use": {"type": "folder"}})),
        ("use unknown member", serde_json::json!({"use": {"type": "folder", "extra": true}})),
        ("use.type outside the enum", serde_json::json!({"use": {"type": "other"}})),
        ("use.type not a string", serde_json::json!({"use": {"type": 5}})),
        ("null", serde_json::Value::Null),
        ("array", serde_json::json!([])),
        ("subpath not a string", serde_json::json!({"subpath": 3, "use": {"type": "package"}})),
        ("package.name array", serde_json::json!({"package": {"ecosystem": "npm", "name": ["x"], "published": true}, "use": {"type": "package"}})),
        ("package.ecosystem number", serde_json::json!({"package": {"ecosystem": 1, "name": "x", "published": true}, "use": {"type": "package"}})),
        ("package.version number", serde_json::json!({"package": {"ecosystem": "npm", "name": "x", "version": 1, "published": true}, "use": {"type": "package"}})),
        ("package not an object", serde_json::json!({"package": "x", "use": {"type": "package"}})),
        ("folder not an object", serde_json::json!({"folder": "x", "use": {"type": "folder"}})),
        ("folder.name number", serde_json::json!({"folder": {"name": 1}, "use": {"type": "folder"}})),
        ("folder.origin number", serde_json::json!({"folder": {"name": "x", "origin": 1}, "use": {"type": "folder"}})),
        ("use not an object", serde_json::json!({"use": 1})),
        ("use.version string", serde_json::json!({"use": {"type": "package", "version": "yes"}})),
        ("use.subpath string", serde_json::json!({"use": {"type": "package", "subpath": "yes"}})),
        ("use.origin string", serde_json::json!({"use": {"type": "folder", "origin": "yes"}})),
    ];
    for (label, value) in cases {
        assert!(NameInput::from_json(&value).is_none(), "{label}");
    }
}

/// The input `name()` would need to reproduce a description: its block, `published: true` for a package,
/// its subpath, and each flag on exactly when its datum is present. Test code only, never public surface.
fn derive_input(expect: &Value) -> Value {
    let block = expect["type"].as_str().unwrap();
    let mut input = serde_json::Map::new();
    let mut flags = serde_json::Map::new();
    flags.insert("type".into(), Value::String(block.into()));
    let piece = &expect[block];
    if block == "package" {
        let mut p = piece.clone();
        p["published"] = Value::Bool(true);
        input.insert("package".into(), p);
        flags.insert("version".into(), Value::Bool(piece.get("version").is_some()));
    } else {
        input.insert("folder".into(), piece.clone());
        flags.insert("origin".into(), Value::Bool(piece.get("origin").is_some()));
    }
    if let Some(sub) = expect.get("subpath") {
        input.insert("subpath".into(), sub.clone());
    }
    flags.insert("subpath".into(), Value::Bool(expect.get("subpath").is_some()));
    input.insert("use".into(), Value::Object(flags));
    Value::Object(input)
}

#[test]
fn describe_vectors() {
    let spec = load_spec().unwrap();
    for vector in spec.vectors("describe") {
        let label = vector["name"].as_str().unwrap_or("?");
        let got = describe(vector["identifier"].as_str().unwrap()).map(|d| d.to_json()).unwrap_or(Value::Null);
        assert_eq!(canonicalise(&got).unwrap(), canonicalise(&vector["expect"]).unwrap(), "describe: {label}");
        if let Some(roundtrip) = vector.get("roundtrip") {
            let input = NameInput::from_json(&derive_input(&vector["expect"])).unwrap();
            let named = name(&input).unwrap_or_else(|r| panic!("describe roundtrip: {label} — refused {r:?}"));
            assert_eq!(canonicalise(&named.parts.to_json()).unwrap(), canonicalise(roundtrip).unwrap(), "describe roundtrip: {label}");
        }
    }
}
