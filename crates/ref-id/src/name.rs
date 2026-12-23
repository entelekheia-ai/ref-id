// SPDX-License-Identifier: Apache-2.0
//
// `name()` composes the type, the locator and an origin of an identifier from facts the caller gathered
// and a choice the caller states; `describe()` reads them back. Both are pure: they read no disk, no
// network and no version control, and they verify no fact. The block-to-type mapping, the flags each
// block lists and the order of the observations are read from `spec.naming`; nothing here restates them.

use crate::build::build;
use crate::grammar::Grammar;
use crate::parse::parse;
use crate::relations::version_tail;
use crate::spec::{load_spec, Spec};
use crate::types::{
    BuildParts, Description, FolderDescription, FolderFacts, NameInput, NameResult, NameUse, Named, PackageDescription, PackageFacts, QualifierValue, Refusal,
};
use serde_json::Value;

fn refuse(code: &str) -> NameResult {
    Err(Refusal { code: code.to_string() })
}

/// An empty string is an absent datum.
fn present(value: Option<&String>) -> Option<&str> {
    value.map(String::as_str).filter(|s| !s.is_empty())
}

fn block<'a>(spec: &'a Spec, key: &str) -> Option<&'a Value> {
    spec.value(&["naming", "blocks", key])
}

fn lists(block: &Value, what: &str, key: &str) -> bool {
    match block.get(what) {
        Some(Value::Array(items)) => items.iter().any(|i| i.as_str() == Some(key)),
        Some(Value::Object(map)) => map.contains_key(key),
        _ => false,
    }
}

/// Whether a field composed into the locator fits the pattern its block declares for it, if any. Checked
/// before the pieces are joined: the joined locator no longer says which field a separator came from, so
/// `build()` cannot. A pattern that does not compile is a broken build, not a
/// refusal of the input.
fn fits(spec: &Spec, block: &Value, field: &str, value: Option<&str>) -> bool {
    match (value, block.get("patterns").and_then(|p| p.get(field)).and_then(Value::as_str)) {
        (Some(value), Some(pattern)) => Grammar::of(spec).and_then(|g| g.matches(spec, pattern, value)).expect("a declared field pattern compiles"),
        _ => true,
    }
}

/// Composes the parts `build()` takes from the facts and the choice, or refuses with one code of `naming.refusals`.
pub fn name(input: &NameInput) -> NameResult {
    let Ok(spec) = load_spec() else { return refuse("out-of-format") };
    let choice = &input.r#use;
    let supplied = match choice.r#type.as_str() {
        "package" => input.package.is_some(),
        "folder" => input.folder.is_some(),
        _ => false,
    };
    let Some(chosen) = block(spec, &choice.r#type).filter(|_| supplied) else { return refuse("block-missing") };

    let package: Option<&PackageFacts> = input.package.as_ref().filter(|_| choice.r#type == "package");
    let folder: Option<&FolderFacts> = input.folder.as_ref().filter(|_| choice.r#type == "folder");

    let version = if lists(chosen, "flags", "version") { package.and_then(|p| present(p.version.as_ref())) } else { None };
    let subpath = if lists(chosen, "flags", "subpath") { present(input.subpath.as_ref()) } else { None };
    let origin = if lists(chosen, "flags", "origin") { folder.and_then(|f| present(f.origin.as_ref())) } else { None };

    if (choice.version && version.is_none()) || (choice.subpath && subpath.is_none()) || (choice.origin && origin.is_none()) {
        return refuse("flag-without-datum");
    }
    if package.is_some() && choice.subpath && !choice.version {
        return refuse("subpath-without-version");
    }

    let declared_name = package.map(|p| p.name.as_str()).or(folder.map(|f| f.name.as_str()));
    let composed = [
        ("ecosystem", package.map(|p| p.ecosystem.as_str())),
        ("name", declared_name),
        ("version", version.filter(|_| choice.version)),
        ("subpath", subpath.filter(|_| choice.subpath)),
    ];
    if !composed.iter().all(|(field, value)| fits(spec, chosen, field, *value)) {
        return refuse("out-of-format");
    }

    let mut locator = match (package, folder) {
        (Some(p), _) => format!("{}/{}", p.ecosystem, p.name),
        (_, Some(f)) => f.name.clone(),
        _ => return refuse("block-missing"),
    };
    if let (true, Some(v)) = (choice.version, version) {
        locator.push('@');
        locator.push_str(v);
    }
    if let (true, Some(s)) = (choice.subpath, subpath) {
        locator.push('/');
        locator.push_str(s);
    }
    let mut qualifiers = Vec::new();
    if let (true, Some(o)) = (choice.origin, origin) {
        qualifiers.push(("origin".to_string(), QualifierValue::Plain(o.to_string())));
    }
    let parts = BuildParts { r#type: chosen.get("type").and_then(Value::as_str).unwrap_or("").to_string(), locator, qualifiers, fragment: None };
    if build(&parts).is_err() {
        return refuse("out-of-format");
    }

    let mut observations = Vec::new();
    for code in spec.value(&["naming", "observations"]).and_then(Value::as_array).into_iter().flatten().filter_map(|o| o.get("code")?.as_str()) {
        let applies = match code {
            "package-unpublished" => package.is_some_and(|p| !p.published),
            "package-declared" => folder.is_some() && input.package.is_some(),
            "folder-without-origin" => folder.is_some_and(|f| present(f.origin.as_ref()).is_some()) && !choice.origin,
            _ => false,
        };
        if applies {
            observations.push(code.to_string());
        }
    }
    Ok(Named { parts, observations })
}

/// The index of the first `@` at index 1 or later that is not preceded by `/` (the version marker).
/// The one reading of that cut: `describe()` and the Package URL reader share it.
pub(crate) fn version_marker(locator: &str) -> Option<usize> {
    let mut previous: Option<char> = None;
    for (index, c) in locator.char_indices() {
        if index >= 1 && c == '@' && previous != Some('/') {
            return Some(index);
        }
        previous = Some(c);
    }
    None
}

fn nonempty(s: &str) -> Option<String> {
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

/// The input a `describe()` result stands for (`naming.describe.roundtrip`): each flag on exactly when its
/// datum is present.
fn stands_for(described: &Description) -> NameInput {
    let package = described.package.as_ref();
    let folder = described.folder.as_ref();
    NameInput {
        r#use: NameUse {
            r#type: described.r#type.clone(),
            version: package.is_some_and(|p| p.version.is_some()),
            subpath: described.subpath.is_some(),
            origin: folder.is_some_and(|f| f.origin.is_some()),
        },
        package: package.map(|p| PackageFacts { ecosystem: p.ecosystem.clone(), name: p.name.clone(), version: p.version.clone(), published: true }),
        folder: folder.map(|f| FolderFacts { name: f.name.clone(), origin: f.origin.clone() }),
        subpath: described.subpath.clone(),
    }
}

/// Reads an identifier back into the block it was named through, as verbatim substrings; `None` for an
/// identifier that does not parse `ok` or whose type no block owns, for any piece that would be empty, and
/// for a result `name()` would refuse, so whatever this returns, `name()` composes back.
pub fn describe(identifier: &str) -> Option<Description> {
    let spec = load_spec().ok()?;
    let parsed = parse(identifier).ok()?;
    if parsed.status != spec.status("ok").ok()? {
        return None;
    }
    let (key, chosen) = spec
        .object(&["naming", "blocks"])?
        .iter()
        .find(|(_, b)| b.get("type").and_then(Value::as_str) == Some(parsed.r#type.as_str()))?;
    let locator = parsed.locator.as_str();
    let has_ecosystem = lists(chosen, "fields", "ecosystem");

    let (ecosystem, name, version, subpath) = if version_tail(spec, &parsed.r#type) {
        match version_marker(locator) {
            Some(at) => {
                let (head, tail) = (&locator[..at], &locator[at + 1..]);
                let (ecosystem, name) = if has_ecosystem { head.split_once('/').unwrap_or((head, "")) } else { ("", head) };
                let (version, subpath) = match tail.split_once('/') {
                    Some((v, s)) => (v, Some(s)),
                    None => (tail, None),
                };
                (ecosystem, name, Some(version), subpath)
            }
            None if has_ecosystem => {
                let (ecosystem, name) = locator.split_once('/').unwrap_or((locator, ""));
                (ecosystem, name, None, None)
            }
            None => ("", locator, None, None),
        }
    } else {
        ("", locator, None, None)
    };
    if name.is_empty() || (has_ecosystem && ecosystem.is_empty()) || version == Some("") || subpath == Some("") {
        return None;
    }
    let mut out = Description { r#type: key.clone(), package: None, folder: None, subpath: subpath.and_then(nonempty) };
    if has_ecosystem {
        out.package = Some(PackageDescription { ecosystem: ecosystem.to_string(), name: name.to_string(), version: version.and_then(nonempty) });
    } else {
        let origin = if lists(chosen, "fields", "origin") { parsed.qualifiers.iter().find(|p| p.key == "origin").map(|p| p.value.clone()) } else { None };
        if origin.as_deref() == Some("") {
            return None;
        }
        out.folder = Some(FolderDescription { name: name.to_string(), origin });
    }
    self::name(&stands_for(&out)).is_ok().then_some(out)
}
