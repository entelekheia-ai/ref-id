# SPDX-License-Identifier: Apache-2.0
"""`name()` composes the type and locator (and an origin) of an identifier from facts the caller gathered
and a choice the caller states; `describe()` reads them back. Both are pure. Every rule is read from
`spec.naming` and `spec.dispatch`: the blocks, their types, their flags, the refusal and observation
codes and the order they run in.
"""
from __future__ import annotations

from dataclasses import fields
from typing import Any, TypeVar

from .build import build
from .errors import BuildError
from .parse import parse
from .spec import Spec, load_spec
from .types import (
    BuildParts,
    Description,
    FolderDescription,
    FolderFacts,
    Named,
    NameInput,
    NameResult,
    NameUse,
    PackageDescription,
    PackageFacts,
    Refusal,
)

__all__ = ["describe", "name"]

_Facts = TypeVar("_Facts", NameUse, PackageFacts, FolderFacts)


def _plain(value: Any) -> Any:
    """The text of a `str` subclass. Formatting one may write something else: a `(str, Enum)` member equal to
    `npm` formats as `Ecosystem.NPM`, so the pattern would check one text and the locator carry another."""
    return str.__str__(value) if isinstance(value, str) else value


def _taken(kind: type[_Facts], given: _Facts) -> _Facts:
    return kind(**{field.name: _plain(getattr(given, field.name)) for field in fields(kind)})


def _read_once(given: NameInput) -> NameInput:
    """A copy made by reading each attribute once. `name()` checks and composes from it alone, so an attribute
    that changes its answer cannot be checked with one value and composed with another."""
    package, folder = given.package, given.folder
    return NameInput(
        use=_taken(NameUse, given.use),
        package=None if package is None else _taken(PackageFacts, package),
        folder=None if folder is None else _taken(FolderFacts, folder),
        subpath=_plain(given.subpath),
    )


def _blocks(spec: Spec) -> dict[str, Any]:
    return spec.get_object("naming", "blocks") or {}


def _present(value: str | None) -> str | None:
    """An empty string is an absent datum."""
    return value if value else None


def _datum(input_: NameInput, block: str, flag: str, listed: list[str]) -> str | None:
    if flag not in listed:
        return None
    if flag == "subpath":
        return _present(input_.subpath)
    facts = getattr(input_, block, None)
    return _present(getattr(facts, flag, None))


def _codes(spec: Spec, key: str) -> list[str]:
    entries = spec.value("naming", key)
    return [e["code"] for e in entries if isinstance(e, dict) and isinstance(e.get("code"), str)] if isinstance(entries, list) else []


def _refuse(declared: list[str], code: str) -> Refusal:
    """A refusal keyed by its code; a code the specification no longer declares is a fault, not a guess."""
    if code not in declared:
        raise RuntimeError(f"naming.refusals does not declare {code!r}")
    return Refusal(code)


def name(input_: NameInput, /) -> NameResult:
    """Composes the parts of an identifier from the caller's facts and choice. A refusal is returned."""
    input_ = _read_once(input_)
    spec = load_spec()
    blocks = _blocks(spec)
    refusals = _codes(spec, "refusals")
    observations = _codes(spec, "observations")
    use = input_.use
    chosen = use.type
    entry = blocks.get(chosen)
    facts = getattr(input_, chosen, None) if isinstance(entry, dict) else None
    if not isinstance(entry, dict) or facts is None:
        return _refuse(refusals, "block-missing")
    listed = [f for f in entry.get("flags", []) if isinstance(f, str)]

    flags = list((spec.get_object("naming", "flags") or {}).keys())
    data = {flag: _datum(input_, chosen, flag, listed) for flag in flags}
    for flag in flags:
        if getattr(use, flag, False) and data[flag] is None:
            return _refuse(refusals, "flag-without-datum")
    if "version" in listed and "subpath" in listed and use.subpath and not use.version:
        return _refuse(refusals, "subpath-without-version")

    # Each field is checked before the pieces are joined: the joined locator no longer says which field a
    # separator came from, so `build()` cannot.
    patterns = entry.get("patterns") or {}
    composed = (
        ("ecosystem", getattr(facts, "ecosystem", None)),
        ("name", facts.name),
        ("version", data.get("version") if use.version else None),
        ("subpath", data.get("subpath") if use.subpath else None),
    )
    for field, value in composed:
        if value is not None and field in patterns and not spec.grammar().matches(spec, patterns[field], value):
            return _refuse(refusals, "out-of-format")

    if chosen == "package":
        locator = f"{facts.ecosystem}/{facts.name}"
    else:
        locator = facts.name
    if use.version and data.get("version") is not None:
        locator += f"@{data['version']}"
    if use.subpath and data.get("subpath") is not None:
        locator += f"/{data['subpath']}"
    qualifiers: tuple[tuple[str, str], ...] = ()
    origin = data.get("origin")
    if use.origin and origin is not None:
        qualifiers = (("origin", origin),)
    parts = BuildParts(type=entry["type"], locator=locator, qualifiers=qualifiers)
    try:
        build(parts)
    except BuildError:
        return _refuse(refusals, "out-of-format")

    fired = {
        "package-unpublished": chosen == "package" and facts.published is False,
        "package-declared": chosen == "folder" and input_.package is not None,
        "folder-without-origin": chosen == "folder" and bool(_present(facts.origin)) and not use.origin,
    }
    return Named(parts=parts, observations=tuple(code for code in observations if fired.get(code, False)))


def _split_version(locator: str) -> tuple[str, str, str | None] | None:
    """The first `@` at index >= 1 not preceded by `/`: (stem, version, subpath), or `None` without one."""
    for index in range(1, len(locator)):
        if locator[index] != "@" or locator[index - 1] == "/":
            continue
        slash = locator.find("/", index)
        if slash < 0:
            return locator[:index], locator[index + 1 :], None
        return locator[:index], locator[index + 1 : slash], locator[slash + 1 :]
    return None


def _stands_for(described: Description) -> NameInput:
    """The input a `describe()` result stands for (`naming.describe.roundtrip`): each flag on exactly when its
    datum is present."""
    package, folder = described.package, described.folder
    return NameInput(
        use=NameUse(
            type=described.type,
            version=package is not None and package.version is not None,
            subpath=described.subpath is not None,
            origin=folder is not None and folder.origin is not None,
        ),
        package=None
        if package is None
        else PackageFacts(ecosystem=package.ecosystem, name=package.name, version=package.version, published=True),
        folder=None if folder is None else FolderFacts(name=folder.name, origin=folder.origin),
        subpath=described.subpath,
    )


def describe(identifier: str, /) -> Description | None:
    """Reads the block an identifier was named through back from it, or `None` when it was not named through
    one or `name()` would refuse the result: whatever this returns, `name()` composes back."""
    described = _read_back(identifier)
    if described is None or isinstance(name(_stands_for(described)), Refusal):
        return None
    return described


def _read_back(identifier: str) -> Description | None:
    """The pieces of the locator, split by `naming.describe.rule`, before `name()` is asked about them."""
    spec = load_spec()
    result = parse(identifier)
    if result.status != spec.status("ok"):
        return None
    block = next(
        (key for key, entry in _blocks(spec).items() if isinstance(entry, dict) and entry.get("type") == result.type),
        None,
    )
    if block is None:
        return None
    dispatch = (spec.get_object("dispatch") or {}).get(result.type)
    version_tail = isinstance(dispatch, dict) and dispatch.get("versionTail") is True
    locator = result.locator
    version: str | None = None
    subpath: str | None = None
    if version_tail:
        split = _split_version(locator)
        stem = locator
        if split is not None:
            stem, version, subpath = split
            if not version or subpath == "":
                return None
        ecosystem, slash, rest = stem.partition("/")
        if not slash or not ecosystem or not rest:
            return None
        if block != "package":
            return None
        return Description(
            type=block,
            package=PackageDescription(ecosystem=ecosystem, name=rest, version=version),
            subpath=subpath,
        )
    origin = next((value for key, value in result.qualifiers if key == "origin"), None)
    if not locator or origin == "":
        return None
    return Description(type=block, folder=FolderDescription(name=locator, origin=origin))
