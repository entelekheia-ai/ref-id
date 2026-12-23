// SPDX-License-Identifier: Apache-2.0
//
// The one registry that maps a NAME the spec uses to behaviour: the owning validators (by
// `dispatch.<type>.validator`), the ways a delegated string is formed (by `dispatch.<type>.delegate`),
// the refinement range constraints (by `refinements.<key>.range`), the Package URL operations (by
// `packageUrl.types.<type>.<piece>[].op`) and the policies this crate implements. A validator or
// delegate name the spec uses and this file does not know degrades to `uncovered`; a range, operation
// or policy name it does not know is a version mismatch, refused loudly.

use crate::grammar::{Grammar, FIELD};
use crate::name::version_marker;
use crate::spec::Spec;
use crate::types::RefIdError;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fmt::Write as _;

pub(crate) struct Validation {
    pub ok: bool,
    pub canonical: Option<String>,
}

/// The pieces of a Package URL locator, decoded, as `packageUrl.steps` cuts them.
struct PackageUrl<'a> {
    r#type: String,
    namespace: Vec<String>,
    name: String,
    version: Option<String>,
    qualifiers: BTreeMap<String, String>,
    subpath: Vec<&'a str>,
}

fn hex_digit(byte: Option<&u8>) -> Option<u8> {
    char::from(*byte?).to_digit(16).map(|digit| digit as u8)
}

/// `%XX` is one octet and any other character its UTF-8 octets; `None` for a `%` without two
/// hexadecimal digits, or for octets that are not well-formed UTF-8.
fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            out.push(hex_digit(bytes.get(at + 1))? * 16 + hex_digit(bytes.get(at + 2))?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn percent_encode(raw: &str, literal: &HashSet<char>, out: &mut String) {
    for c in raw.chars() {
        if literal.contains(&c) {
            out.push(c);
        } else {
            for byte in c.encode_utf8(&mut [0; 4]).bytes() {
                // Writing into a String cannot fail.
                let _ = write!(out, "%{byte:02X}");
            }
        }
    }
}

fn dot_segment(segment: &str) -> bool {
    segment == "." || segment == ".."
}

/// Whether a value matches the pattern `packageUrl.<key>` declares.
fn package_url_pattern(spec: &Spec, key: &str, value: &str) -> Result<bool, RefIdError> {
    let pattern = spec.value(&["packageUrl", key]).and_then(Value::as_str).ok_or_else(|| RefIdError::SpecVersion(format!("spec.packageUrl.{key} is not a pattern")))?;
    Grammar::of(spec)?.matches(spec, pattern, value)
}

/// Whether the text holds a character of `packageUrl.neverRaw`, ranges of code points in hexadecimal.
fn holds_never_raw(spec: &Spec, text: &str) -> Result<bool, RefIdError> {
    let refused = || RefIdError::SpecVersion("spec.packageUrl.neverRaw is not a list of code point ranges".to_string());
    let code = |bound: &Value| bound.as_str().and_then(|hex| u32::from_str_radix(hex, 16).ok());
    let ranges = spec
        .value(&["packageUrl", "neverRaw"])
        .and_then(Value::as_array)
        .ok_or_else(refused)?
        .iter()
        .map(|range| Some((code(range.get(0)?)?, code(range.get(1)?)?)))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(refused)?;
    Ok(text.chars().any(|c| ranges.iter().any(|&(first, last)| (first..=last).contains(&u32::from(c)))))
}

/// Steps 1 to 9 of `packageUrl.steps`; `None` is malformed. One pass over each piece.
fn read_package_url<'a>(spec: &Spec, locator: &'a str) -> Result<Option<PackageUrl<'a>>, RefIdError> {
    if holds_never_raw(spec, locator)? {
        return Ok(None);
    }
    let marker = version_marker(locator);
    let (package, subpath) = match marker.and_then(|at| locator[at..].find('/').map(|rel| at + rel)) {
        Some(slash) => (&locator[..slash], &locator[slash + 1..]),
        None => (locator, ""),
    };
    let (head, query) = package.split_once('?').unwrap_or((package, ""));
    let (path, version) = match marker {
        None => (head, None),
        Some(at) => {
            // The marker lies inside the qualifiers.
            if at >= head.len() {
                return Ok(None);
            }
            let version = &head[at + 1..];
            if version.is_empty() || version.contains('@') {
                return Ok(None);
            }
            (&head[..at], Some(version))
        }
    };

    let Some((r#type, rest)) = path.trim_start_matches('/').split_once('/') else { return Ok(None) };
    if !package_url_pattern(spec, "type", r#type)? {
        return Ok(None);
    }
    let mut segments: Vec<&str> = rest.split('/').collect();
    let Some(name) = segments.pop() else { return Ok(None) };
    if name.is_empty() || name.starts_with('@') {
        return Ok(None);
    }

    let mut namespace = Vec::new();
    for segment in segments.into_iter().filter(|segment| !segment.is_empty()) {
        match percent_decode(segment) {
            Some(decoded) if !decoded.contains('/') && !dot_segment(&decoded) => namespace.push(decoded),
            _ => return Ok(None),
        }
    }
    let Some(name) = percent_decode(name).filter(|name| !dot_segment(name)) else { return Ok(None) };
    let version = match version {
        None => None,
        Some(raw) => match percent_decode(raw) {
            Some(decoded) => Some(decoded),
            None => return Ok(None),
        },
    };

    let mut qualifiers = BTreeMap::new();
    for piece in query.split('&').filter(|piece| !piece.is_empty()) {
        let Some((key, value)) = piece.split_once('=') else { return Ok(None) };
        let Some(value) = percent_decode(value) else { return Ok(None) };
        if !package_url_pattern(spec, "qualifierKey", key)? {
            return Ok(None);
        }
        if !value.is_empty() && qualifiers.insert(key.to_ascii_lowercase(), value).is_some() {
            return Ok(None);
        }
    }

    let subpath: Vec<&str> = subpath.split('/').filter(|segment| !segment.is_empty()).collect();
    if subpath.iter().any(|segment| dot_segment(segment)) {
        return Ok(None);
    }
    Ok(Some(PackageUrl { r#type: r#type.to_ascii_lowercase(), namespace, name, version, qualifiers, subpath }))
}

/// Step 10: the operations `packageUrl.types` lists for one piece of one type, in list order.
fn apply_operations(spec: &Spec, r#type: &str, piece: &str, value: &mut String) -> Result<(), RefIdError> {
    let Some(listed) = spec.value(&["packageUrl", "types", r#type, piece]).and_then(Value::as_array) else { return Ok(()) };
    for declared in listed {
        *value = resolve_operation(declared)?(declared, value);
    }
    Ok(())
}

/// Step 11.
fn write_package_url(spec: &Spec, scheme: &str, purl: &PackageUrl) -> String {
    let literal: HashSet<char> = spec.string(&["packageUrl", "literal"]).chars().collect();
    let mut out = format!("{scheme}{FIELD}{}/", purl.r#type);
    for segment in &purl.namespace {
        percent_encode(segment, &literal, &mut out);
        out.push('/');
    }
    percent_encode(&purl.name, &literal, &mut out);
    if let Some(version) = &purl.version {
        out.push('@');
        percent_encode(version, &literal, &mut out);
    }
    for (index, (key, value)) in purl.qualifiers.iter().enumerate() {
        out.push(if index == 0 { '?' } else { '&' });
        out.push_str(key);
        out.push('=');
        percent_encode(value, &literal, &mut out);
    }
    for (index, segment) in purl.subpath.iter().enumerate() {
        out.push(if index == 0 { '#' } else { '/' });
        percent_encode(segment, &literal, &mut out);
    }
    out
}

/// The Package URL, read by `packageUrl` of the specification. The delegated string carries the scheme
/// its delegate mode prefixed; the rule's locator is what follows it.
fn package_url(spec: &Spec, _entry: &Value, delegated: &str) -> Result<Validation, RefIdError> {
    let refused = Validation { ok: false, canonical: None };
    let Some((scheme, locator)) = delegated.split_once(FIELD) else { return Ok(refused) };
    let Some(mut purl) = read_package_url(spec, locator)? else { return Ok(refused) };
    for segment in &mut purl.namespace {
        apply_operations(spec, &purl.r#type, "namespace", segment)?;
    }
    apply_operations(spec, &purl.r#type, "name", &mut purl.name)?;
    if let Some(version) = &mut purl.version {
        apply_operations(spec, &purl.r#type, "version", version)?;
    }
    Ok(Validation { ok: true, canonical: Some(write_package_url(spec, scheme, &purl)) })
}

fn declared_name(spec: &Spec, entry: &Value, delegated: &str) -> Result<Validation, RefIdError> {
    let pattern = entry.get("pattern").and_then(Value::as_str).unwrap_or("");
    Ok(Validation { ok: Grammar::of(spec)?.matches(spec, pattern, delegated)?, canonical: None })
}

/// The check digit of a registered article number.
///
/// A ten-character book number weights its digits 10..1 and is correct when the sum is divisible by
/// eleven, which is why its last character may be `X` for the value ten. Every other length is a GS1
/// trade item number: the digits before the last are weighted 3 and 1 alternately from the right, and the
/// last is whatever brings the total up to a multiple of ten. Ported from
/// `packages/ref-id/src/validators.ts:44` (`checkDigitHolds`).
fn check_digit_holds(value: &str) -> bool {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() == 10 {
        let weighted: u64 = chars
            .iter()
            .enumerate()
            .map(|(index, &c)| {
                let digit = if c == 'X' { 10 } else { c.to_digit(10).unwrap_or(0) as u64 };
                digit * (10 - index as u64)
            })
            .sum();
        return weighted % 11 == 0;
    }
    let digits: Vec<u64> = chars.iter().map(|c| c.to_digit(10).unwrap_or(0) as u64).collect();
    let declared = match digits.last() {
        Some(&d) => d,
        None => return false,
    };
    let weighted: u64 = digits[..digits.len() - 1]
        .iter()
        .rev()
        .enumerate()
        .map(|(index, &digit)| digit * if index % 2 == 0 { 3 } else { 1 })
        .sum();
    (10 - (weighted % 10)) % 10 == declared
}

fn check_digit(spec: &Spec, entry: &Value, delegated: &str) -> Result<Validation, RefIdError> {
    let pattern = entry.get("pattern").and_then(Value::as_str).unwrap_or("");
    let matches = Grammar::of(spec)?.matches(spec, pattern, delegated)?;
    Ok(Validation { ok: matches && check_digit_holds(delegated), canonical: None })
}

type Validator = fn(&Spec, &Value, &str) -> Result<Validation, RefIdError>;

fn validator(name: &str) -> Option<Validator> {
    match name {
        "package-url" => Some(package_url),
        "declared-name" => Some(declared_name),
        "check-digit" => Some(check_digit),
        _ => None,
    }
}

struct Delegator {
    form: fn(&str, &str) -> String,
    folds_type: bool,
}

fn delegator(mode: &str) -> Option<Delegator> {
    match mode {
        "type-prefixed" => Some(Delegator { form: |t, l| format!("{t}{FIELD}{l}"), folds_type: true }),
        "verbatim" => Some(Delegator { form: |_, l| l.to_string(), folds_type: false }),
        _ => None,
    }
}

/// True when the decimal digit string `value` is numerically no greater than `bound` — compared by
/// length then lexicographically after stripping leading zeros, never by parsing into a fixed-width
/// integer, because a digit run the grammar admits (`^[0-9]+$`) has no declared width and a value that
/// overflows `u64` must still compare as what it is, not fall back to "holds".
fn digits_at_most(value: &str, bound: &str) -> bool {
    let normalise = |s: &str| {
        let trimmed = s.trim_start_matches('0');
        if trimmed.is_empty() { "0".to_string() } else { trimmed.to_string() }
    };
    let (v, b) = (normalise(value), normalise(bound));
    (v.len(), v.as_str()) <= (b.len(), b.as_str())
}

fn range(name: &str) -> Option<fn(&str, &str) -> bool> {
    match name {
        "ascending" => Some(|value, separator| {
            let bounds: Vec<&str> = if separator.is_empty() { vec![value] } else { value.split(separator).collect() };
            match (bounds.first(), bounds.get(1)) {
                (Some(first), Some(second)) => digits_at_most(first, second),
                _ => true,
            }
        }),
        _ => None,
    }
}

/// Resolves a refinement's `maximum` — a JSON Pointer such as `/version/maximum` into the specification
/// itself — to the bound it names, as a decimal digit string. A pointer that does not resolve to a
/// number is the specification declaring a bound this crate cannot back, refused loudly (`SpecVersion`)
/// rather than silently treated as no bound at all.
fn resolve_maximum(spec: &Spec, pointer: &str, key: &str) -> Result<String, RefIdError> {
    match spec.pointer(pointer) {
        Some(v) if v.is_i64() || v.is_u64() => Ok(v.to_string()),
        _ => Err(RefIdError::SpecVersion(format!("spec.refinements.{key}.maximum points at {pointer:?}, which is not a number"))),
    }
}

/// True when every digit run inside `value` is at most the refinement's declared `maximum` (or it
/// declares none). `refinements.lines`, `.item` and `.para` each point the same key, `/version/maximum`,
/// but the pointer is read generically rather than assuming that — and the value is compared as a digit
/// string, never parsed into `u64`, so a digit run many times longer than the bound never overflows into
/// silently holding.
pub(crate) fn within_maximum(spec: &Spec, key: &str, refinement: &Value, value: &str) -> Result<bool, RefIdError> {
    let Some(pointer) = refinement.get("maximum").and_then(Value::as_str) else { return Ok(true) };
    let bound = resolve_maximum(spec, pointer, key)?;
    Ok(value.split(|c: char| !c.is_ascii_digit()).filter(|run| !run.is_empty()).all(|run| digits_at_most(run, &bound)))
}

type Operation = fn(&Value, &str) -> String;

/// The operations `packageUrl.types` may name. `lowercase` folds A to Z only.
fn operation(name: &str) -> Option<Operation> {
    match name {
        "lowercase" => Some(|_, value| value.to_ascii_lowercase()),
        "collapse" => Some(collapse),
        _ => None,
    }
}

/// Each run of one or more of `characters`, in any mix, becomes one `to`.
fn collapse(declared: &Value, value: &str) -> String {
    let parameter = |key: &str| declared.get(key).and_then(Value::as_str).unwrap_or("");
    let characters: HashSet<char> = parameter("characters").chars().collect();
    let mut out = String::with_capacity(value.len());
    let mut in_run = false;
    for c in value.chars() {
        let collapsed = characters.contains(&c);
        if !collapsed {
            out.push(c);
        } else if !in_run {
            out.push_str(parameter("to"));
        }
        in_run = collapsed;
    }
    out
}

fn resolve_operation(declared: &Value) -> Result<Operation, RefIdError> {
    let name = declared.get("op").and_then(Value::as_str).unwrap_or("");
    operation(name).ok_or_else(|| RefIdError::SpecVersion(format!("spec.packageUrl.types declares the operation {name:?}, which this crate does not implement")))
}

const UNKNOWN_KEY_POLICY: &str = "carry-through";
const REPEATED_KEY_POLICY: &str = "malformed";

/// Refuses a spec whose declared policies, range names or operation names are ones this crate does not implement.
pub(crate) fn assert_implemented(spec: &Spec) -> Result<(), RefIdError> {
    spec.implemented
        .get_or_init(|| {
            let declared = [
                ("grammar.state.unknownKey", spec.string(&["grammar", "state", "unknownKey"]), UNKNOWN_KEY_POLICY),
                ("unknownRefinement", spec.string(&["unknownRefinement"]), UNKNOWN_KEY_POLICY),
                ("grammar.state.repeatedKey", spec.string(&["grammar", "state", "repeatedKey"]), REPEATED_KEY_POLICY),
                ("grammar.fragment.repeatedKey", spec.string(&["grammar", "fragment", "repeatedKey"]), REPEATED_KEY_POLICY),
            ];
            for (field, value, implemented) in declared {
                if value != implemented {
                    return Err(RefIdError::SpecVersion(format!("spec.{field} declares {value:?}; this crate implements only {implemented:?}")));
                }
            }
            if let Some(refinements) = spec.object(&["refinements"]) {
                for (key, refinement) in refinements {
                    if let Some(name) = refinement.get("range").and_then(Value::as_str) {
                        if range(name).is_none() {
                            return Err(RefIdError::SpecVersion(format!("spec.refinements.{key}.range declares {name:?}, which this crate does not implement")));
                        }
                    }
                    if let Some(pointer) = refinement.get("maximum").and_then(Value::as_str) {
                        resolve_maximum(spec, pointer, key)?;
                    }
                }
            }
            if let Some(types) = spec.object(&["packageUrl", "types"]) {
                for pieces in types.values().filter_map(Value::as_object) {
                    for declared in pieces.values().filter_map(Value::as_array).flatten() {
                        resolve_operation(declared)?;
                    }
                }
            }
            Ok(())
        })
        .clone()
}

fn dispatch_entry<'a>(spec: &'a Spec, r#type: &str) -> Option<&'a Value> {
    spec.object(&["dispatch"]).and_then(|m| m.get(r#type))
}

pub(crate) fn delegated_string(spec: &Spec, r#type: &str, locator: &str) -> Option<String> {
    let entry = dispatch_entry(spec, r#type)?;
    let mode = entry.get("delegate").and_then(Value::as_str)?;
    Some((delegator(mode)?.form)(r#type, locator))
}

pub(crate) fn folds_type(spec: &Spec, r#type: &str) -> bool {
    dispatch_entry(spec, r#type)
        .and_then(|e| e.get("delegate").and_then(Value::as_str))
        .and_then(delegator)
        .map(|d| d.folds_type)
        .unwrap_or(false)
}

/// Runs the owning validator, or None when the spec names one this crate does not implement.
pub(crate) fn validate_locator(spec: &Spec, entry: &Value, delegated: &str) -> Result<Option<Validation>, RefIdError> {
    match entry.get("validator").and_then(Value::as_str).and_then(validator) {
        Some(validate) => validate(spec, entry, delegated).map(Some),
        None => Ok(None),
    }
}

pub(crate) fn range_holds(refinement: &Value, value: &str) -> bool {
    match refinement.get("range").and_then(Value::as_str).and_then(range) {
        Some(check) => check(value, refinement.get("boundSeparator").and_then(Value::as_str).unwrap_or("")),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canonical::canonicalise;
    use crate::spec::{embedded_spec_text, load_spec_from};
    use sha2::{Digest as _, Sha256};

    #[test]
    fn an_operation_this_crate_lacks_is_a_version_mismatch() {
        let mut spec: Value = serde_json::from_str(embedded_spec_text().0).unwrap();
        spec["packageUrl"]["types"]["pypi"]["name"][0]["op"] = Value::from("reverse");
        let dir = std::env::temp_dir().join(format!("ref-id-unknown-op-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ref-id.json"), spec.to_string()).unwrap();
        std::fs::write(dir.join("ref-id.json.sha256"), format!("{:x}", Sha256::digest(canonicalise(&spec).unwrap().as_bytes()))).unwrap();
        let loaded = load_spec_from(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(matches!(assert_implemented(&loaded.unwrap()), Err(RefIdError::SpecVersion(_))));
    }
}
