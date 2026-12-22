# SPDX-License-Identifier: Apache-2.0
"""The one registry that maps a NAME the specification uses to behaviour: the owning validators (by
`dispatch.<type>.validator`), the ways a delegated string is formed (by `dispatch.<type>.delegate`), the
refinement range constraints (by `refinements.<key>.range`), the Package URL operations (by
`packageUrl.types`) and the policies this package implements. A
validator or delegate name the specification uses and this file does not know degrades to `uncovered`; a
range, operation or policy name it does not know is a version mismatch, refused loudly.

Ported from `crates/ref-id/src/validators.rs`.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from string import ascii_lowercase, ascii_uppercase, hexdigits
from typing import Any
from weakref import WeakSet

from .errors import SpecVersionError
from .grammar import FIELD, PAIR
from .spec import Spec

__all__: list[str] = []


@dataclass(frozen=True, slots=True)
class Validation:
    ok: bool
    canonical: str | None = None


def split_version(locator: str) -> tuple[str, str, str | None] | None:
    """The one cut of a locator at its version: (stem, version, subpath), or `None` when it carries none.
    `packageUrl.steps` opens on it, and comparison and `describe()` read a locator through it too.

    An `@` that opens a segment — preceded by `/`, or first in the string — belongs to a namespace. The
    version runs from the first other `@` to the next `/`, and whatever follows that `/` is the subpath.
    """
    for index in range(1, len(locator)):
        if locator[index] != "@" or locator[index - 1] == "/":
            continue
        slash = locator.find("/", index)
        if slash < 0:
            return locator[:index], locator[index + 1 :], None
        return locator[:index], locator[index + 1 : slash], locator[slash + 1 :]
    return None


class _Malformed(Exception):
    """A locator `packageUrl.steps` refuses. Never leaves this module."""


_ASCII_LOWER = str.maketrans(ascii_uppercase, ascii_lowercase)

_DOT_SEGMENTS = (".", "..")


def _lowercase(value: str, _operation: dict[str, Any]) -> str:
    return value.translate(_ASCII_LOWER)


def _collapse(value: str, operation: dict[str, Any]) -> str:
    characters = set(operation["characters"])
    out: list[str] = []
    in_run = False
    for char in value:
        if char not in characters:
            out.append(char)
            in_run = False
        elif not in_run:
            out.append(operation["to"])
            in_run = True
    return "".join(out)


# `packageUrl.operations`, by the name `packageUrl.types` uses.
_OPERATIONS: dict[str, Callable[[str, dict[str, Any]], str]] = {"lowercase": _lowercase, "collapse": _collapse}


def _decode(raw: str) -> str:
    """One percent-decoding, strict: `%XX` is one octet, every other character its UTF-8 octets."""
    first, *escaped = raw.split("%")
    octets = bytearray(first.encode("utf-8"))
    for piece in escaped:
        if len(piece) < 2 or piece[0] not in hexdigits or piece[1] not in hexdigits:
            raise _Malformed
        octets.append(int(piece[:2], 16))
        octets += piece[2:].encode("utf-8")
    return octets.decode("utf-8")


def _qualifiers(spec: Spec, text: str) -> dict[str, str]:
    key_pattern = spec.get_str("packageUrl", "qualifierKey")
    grammar = spec.grammar()
    out: dict[str, str] = {}
    for piece in text.split("&"):
        if not piece:
            continue
        key, pair, value = piece.partition(PAIR)
        if not pair or not grammar.matches(spec, key_pattern, key):
            raise _Malformed
        decoded = _decode(value)
        if not decoded:
            continue
        key = key.translate(_ASCII_LOWER)
        if key in out:
            raise _Malformed
        out[key] = decoded
    return out


def _canonical_package_url(spec: Spec, locator: str) -> str:
    """`packageUrl.steps`, in order: the canonical spelling of a locator, or `_Malformed` / `UnicodeError`."""
    locator.encode("utf-8")  # a lone surrogate has no encoding, wherever it sits
    never_raw = [(int(first, 16), int(last, 16)) for first, last in spec.value("packageUrl", "neverRaw") or []]
    if any(first <= ord(char) <= last for char in set(locator) for first, last in never_raw):
        raise _Malformed
    split = split_version(locator)
    version: str | None = None
    subpath: str | None = None
    if split is None:
        remainder, _, qualifier_text = locator.partition("?")
    else:
        remainder, tail, subpath = split
        if "?" in remainder:
            raise _Malformed
        version, _, qualifier_text = tail.partition("?")
        if not version or "@" in version:
            raise _Malformed

    type_, _, path = remainder.lstrip("/").partition("/")
    if not spec.grammar().matches(spec, spec.get_str("packageUrl", "type"), type_):
        raise _Malformed
    *namespace, name = path.split("/")
    if not name or name.startswith("@"):
        raise _Malformed

    namespace = [_decode(segment) for segment in namespace if segment]
    name = _decode(name)
    if version is not None:
        version = _decode(version)
    qualifiers = _qualifiers(spec, qualifier_text)
    if any("/" in segment or segment in _DOT_SEGMENTS for segment in namespace) or name in _DOT_SEGMENTS:
        raise _Malformed
    segments = [segment for segment in (subpath or "").split("/") if segment]
    if any(segment in _DOT_SEGMENTS for segment in segments):
        raise _Malformed

    type_ = type_.translate(_ASCII_LOWER)
    rules = spec.get_object("packageUrl", "types", type_) or {}

    def apply(component: str, value: str) -> str:
        for operation in rules.get(component, []):
            value = _OPERATIONS[operation["op"]](value, operation)
        return value

    namespace = [apply("namespace", segment) for segment in namespace]
    name = apply("name", name)
    if version is not None:
        version = apply("version", version)

    literal = frozenset(spec.get_str("packageUrl", "literal").encode("utf-8"))

    def encode(value: str) -> str:
        return "".join(chr(octet) if octet in literal else f"%{octet:02X}" for octet in value.encode("utf-8"))

    out = ["pkg:", type_, "/"]
    out.extend(f"{encode(segment)}/" for segment in namespace)
    out.append(encode(name))
    if version is not None:
        out.append(f"@{encode(version)}")
    if qualifiers:
        out.append("?" + "&".join(f"{key}{PAIR}{encode(qualifiers[key])}" for key in sorted(qualifiers)))
    if segments:
        out.append("#" + "/".join(encode(segment) for segment in segments))
    return "".join(out)


def _package_url(spec: Spec, _entry: dict[str, Any], delegated: str) -> Validation:
    # The delegated string is `pkg:<locator>`; the steps read the locator.
    locator = delegated.partition(FIELD)[2]
    try:
        return Validation(ok=True, canonical=_canonical_package_url(spec, locator))
    except (_Malformed, UnicodeError):
        return Validation(ok=False)


def _declared_name(spec: Spec, entry: dict[str, Any], delegated: str) -> Validation:
    pattern = entry.get("pattern", "")
    grammar = spec.grammar()
    return Validation(ok=grammar.matches(spec, pattern, delegated))


def _check_digit_holds(value: str) -> bool:
    """The check digit of a registered article number.

    A ten-character book number weights its digits 10..1 and is correct when the sum is divisible by
    eleven, which is why its last character may be `X` for the value ten. Every other length is a GS1
    trade item number: the digits before the last are weighted 3 and 1 alternately from the right, and
    the last is whatever brings the total up to a multiple of ten.

    Ported from `crates/ref-id/src/validators.rs:76` (`check_digit_holds`).
    """
    if len(value) == 10:
        weighted = sum((10 if char == "X" else int(char)) * (10 - index) for index, char in enumerate(value))
        return weighted % 11 == 0
    digits = [int(char) for char in value]
    if not digits:
        return False
    declared = digits[-1]
    weighted = sum(digit * (3 if index % 2 == 0 else 1) for index, digit in enumerate(reversed(digits[:-1])))
    return (10 - (weighted % 10)) % 10 == declared


def _check_digit(spec: Spec, entry: dict[str, Any], delegated: str) -> Validation:
    pattern = entry.get("pattern", "")
    grammar = spec.grammar()
    matches = grammar.matches(spec, pattern, delegated)
    return Validation(ok=matches and _check_digit_holds(delegated))


Validator = Callable[[Spec, dict[str, Any], str], Validation]

_VALIDATORS: dict[str, Validator] = {
    "package-url": _package_url,
    "declared-name": _declared_name,
    "check-digit": _check_digit,
}


@dataclass(frozen=True, slots=True)
class _Delegator:
    form: Callable[[str, str], str]
    folds_type: bool


_DELEGATORS: dict[str, _Delegator] = {
    "type-prefixed": _Delegator(form=lambda t, l: f"{t}{FIELD}{l}", folds_type=True),
    "verbatim": _Delegator(form=lambda _t, l: l, folds_type=False),
}


def _as_digits(text: str) -> str | None:
    """As Rust's `str::parse::<u64>()` reads a bound: digits only, no sign, no separators — but returned
    as a leading-zero-stripped digit string rather than converted to an `int`, so a value with thousands
    of digits (this package does not bound refinement values to `u64`, unlike Rust — the open spec
    question `_ascending`'s docstring names) never hits CPython's int-conversion digit-count guard."""
    return text.lstrip("0") or "0" if text.isascii() and text.isdigit() else None


def _magnitude_at_most(a: str, b: str) -> bool:
    """Whether digit string `a` is numerically `<=` digit string `b`, both already leading-zero-stripped:
    magnitude order is decided by length first, then lexicographically — equivalent to comparing the two
    as integers without ever converting either to one."""
    if len(a) != len(b):
        return len(a) < len(b)
    return a <= b


def _ascending(value: str, separator: str) -> bool:
    bounds = value.split(separator) if separator else [value]
    if len(bounds) < 2:
        return True
    first, second = _as_digits(bounds[0]), _as_digits(bounds[1])
    if first is None or second is None:
        return True
    return _magnitude_at_most(first, second)


_RANGES: dict[str, Callable[[str, str], bool]] = {"ascending": _ascending}

_UNKNOWN_KEY_POLICY = "carry-through"
_REPEATED_KEY_POLICY = "malformed"

# Keyed by the `Spec` instance itself, not `id(spec)`: an id is only unique while the object is alive,
# and a short-lived `Spec` (a test's `load_spec_from` over a temporary copy) can be garbage-collected and
# have its id reused by an unrelated later `Spec`, which would then skip this check by accident.
_IMPLEMENTED: WeakSet[Spec] = WeakSet()


def assert_implemented(spec: Spec, /) -> None:
    """Refuses a spec whose declared policies, range names or operation names are ones this package does not implement."""
    if spec in _IMPLEMENTED:
        return
    declared = [
        ("grammar.state.unknownKey", spec.get_str("grammar", "state", "unknownKey"), _UNKNOWN_KEY_POLICY),
        ("unknownRefinement", spec.get_str("unknownRefinement"), _UNKNOWN_KEY_POLICY),
        ("grammar.state.repeatedKey", spec.get_str("grammar", "state", "repeatedKey"), _REPEATED_KEY_POLICY),
        ("grammar.fragment.repeatedKey", spec.get_str("grammar", "fragment", "repeatedKey"), _REPEATED_KEY_POLICY),
    ]
    for field_name, value, implemented in declared:
        if value != implemented:
            raise SpecVersionError(f"spec.{field_name} declares {value!r}; this package implements only {implemented!r}")
    refinements = spec.get_object("refinements") or {}
    for key_name, refinement in refinements.items():
        name = refinement.get("range") if isinstance(refinement, dict) else None
        if name is not None and name not in _RANGES:
            raise SpecVersionError(f"spec.refinements.{key_name}.range declares {name!r}, which this package does not implement")
    for type_, rules in (spec.get_object("packageUrl", "types") or {}).items():
        for component, operations in rules.items():
            for operation in operations:
                if operation.get("op") not in _OPERATIONS:
                    raise SpecVersionError(
                        f"spec.packageUrl.types.{type_}.{component} declares the operation {operation.get('op')!r}, "
                        "which this package does not implement"
                    )
    _IMPLEMENTED.add(spec)


def _dispatch_entry(spec: Spec, type_: str) -> dict[str, Any] | None:
    dispatch = spec.get_object("dispatch") or {}
    entry = dispatch.get(type_)
    return entry if isinstance(entry, dict) else None


def delegated_string(spec: Spec, type_: str, locator: str) -> str | None:
    entry = _dispatch_entry(spec, type_)
    if entry is None:
        return None
    mode = entry.get("delegate")
    delegator = _DELEGATORS.get(mode) if isinstance(mode, str) else None
    if delegator is None:
        return None
    return delegator.form(type_, locator)


def folds_type(spec: Spec, type_: str) -> bool:
    entry = _dispatch_entry(spec, type_)
    if entry is None:
        return False
    mode = entry.get("delegate")
    delegator = _DELEGATORS.get(mode) if isinstance(mode, str) else None
    return delegator.folds_type if delegator is not None else False


def validate_locator(spec: Spec, entry: dict[str, Any], delegated: str) -> Validation | None:
    """Runs the owning validator, or None when the spec names one this package does not implement."""
    name = entry.get("validator")
    validator = _VALIDATORS.get(name) if isinstance(name, str) else None
    if validator is None:
        return None
    return validator(spec, entry, delegated)


def _refinement_maximum(spec: Spec, refinement: dict[str, Any]) -> str | None:
    """`refinement["maximum"]`, a JSON Pointer into the specification (`/version/maximum`), resolved to a
    digit string — never a literal here, and `None` when the refinement declares no bound, which keeps
    today's behaviour for one."""
    pointer = refinement.get("maximum")
    if not isinstance(pointer, str):
        return None
    resolved = spec.pointer(pointer)
    if not isinstance(resolved, int) or isinstance(resolved, bool):
        return None
    return _as_digits(str(resolved))


def range_holds(spec: Spec, refinement: dict[str, Any], value: str) -> bool:
    separator = refinement.get("boundSeparator", "")
    name = refinement.get("range")
    check = _RANGES.get(name) if isinstance(name, str) else None
    if check is not None and not check(value, separator):
        return False
    maximum = _refinement_maximum(spec, refinement)
    if maximum is not None:
        bounds = value.split(separator) if separator else [value]
        for bound in bounds:
            digits = _as_digits(bound)
            if digits is not None and not _magnitude_at_most(digits, maximum):
                return False
    return True
