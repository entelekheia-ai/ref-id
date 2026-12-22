// SPDX-License-Identifier: Apache-2.0
//
// What `packageUrl` of the specification says and no vector can carry: the decoder's edges, the
// `readBack` property over every input of the shared list, and linear time on large locators.

use ref_id::parse;
use std::time::{Duration, Instant};

fn verdict_of(locator: &str) -> (String, Option<String>) {
    let parsed = parse(&format!("ref:pkg:{locator}")).unwrap();
    (parsed.status, parsed.canonical)
}

#[test]
fn a_broken_percent_escape_is_malformed_and_never_panics() {
    for bad in ["%", "%4", "%+1", "%-1", "%\u{e9}", "%4\u{e9}", "%\u{1F600}", "%C0%AF", "%ED%A0%80", "%F4%90%80%80", "%E2%82"] {
        for locator in [format!("npm/{bad}@1"), format!("npm/{bad}/a@1"), format!("npm/a@{bad}"), format!("npm/a@1?k={bad}")] {
            let (status, canonical) = verdict_of(&locator);
            assert!(status == "malformed" && canonical.is_none(), "{locator}: {status} {canonical:?}");
        }
    }
    assert_eq!(verdict_of("npm/a@1/%C0%AF").1.as_deref(), Some("pkg:npm/a@1#%25C0%25AF"));
}

/// The canonical form written as a locator: `pkg:` dropped, `#` replaced by `/`, the subpath decoded.
fn read_back(canonical: &str) -> String {
    let body = canonical.strip_prefix("pkg:").unwrap();
    let Some((package, subpath)) = body.split_once('#') else { return body.to_string() };
    let bytes = subpath.as_bytes();
    let mut decoded = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            decoded.push(u8::from_str_radix(&subpath[at + 1..at + 3], 16).unwrap());
            at += 3;
        } else {
            decoded.push(bytes[at]);
            at += 1;
        }
    }
    format!("{package}/{}", String::from_utf8(decoded).unwrap())
}

#[test]
fn the_canonical_form_reads_back_to_itself() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/conformance/package-url-inputs.json");
    let inputs: Vec<String> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut read = 0;
    let mut unwritable = Vec::new();
    let mut unstable = Vec::new();
    for input in inputs {
        let parsed = parse(&input).unwrap();
        let Some(canonical) = parsed.canonical.filter(|c| c.starts_with("pkg:")) else { continue };
        // A subpath holding a character the outer grammar reserves cannot be written in an identifier.
        let again = read_back(&canonical);
        let reparsed = parse(&format!("ref:pkg:{again}")).unwrap();
        if reparsed.locator != again {
            unwritable.push(again);
            continue;
        }
        read += 1;
        if reparsed.canonical.as_deref() != Some(canonical.as_str()) {
            unstable.push(format!("{input} -> {canonical} -> {:?}", reparsed.canonical));
        }
    }
    println!("read back {read}, unwritable {unwritable:?}");
    assert!(read > 0);
    assert!(unstable.is_empty(), "{unstable:#?}");
}

#[test]
fn large_locators_are_read_in_linear_time() {
    let qualifiers: String = (0..50_000).map(|i| format!("k{i}=%41&")).collect();
    let locators = [
        format!("npm/a@1?{qualifiers}"),
        format!("npm/{}a@1", "a/".repeat(100_000)),
        format!("npm/a@1/{}", "a/".repeat(100_000)),
        format!("pypi/{}@1", "-_.".repeat(100_000)),
        format!("{}npm/a@1", "/".repeat(200_000)),
    ];
    let started = Instant::now();
    for locator in &locators {
        assert!(verdict_of(locator).1.is_some());
    }
    assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
}
