# SPDX-License-Identifier: Apache-2.0
"""`naming.py` keys each condition by its code string; the codes it emits are the specification's."""
from __future__ import annotations

import ast
import subprocess
import sys
from enum import Enum
from pathlib import Path
from typing import Any

import pytest

import ref_id
from ref_id import naming
from ref_id.spec import load_spec


def _declared(key: str) -> set[str]:
    entries = load_spec().value("naming", key)
    assert isinstance(entries, list)
    return {e["code"] for e in entries}


def _emitted() -> tuple[set[str], set[str]]:
    tree = ast.parse(Path(naming.__file__).read_text(encoding="utf-8"))
    refusals: set[str] = set()
    observations: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "_refuse":
            arg = node.args[1]
            assert isinstance(arg, ast.Constant) and isinstance(arg.value, str)
            refusals.add(arg.value)
        if isinstance(node, ast.Dict) and node.keys and all(
            isinstance(k, ast.Constant) and isinstance(k.value, str) for k in node.keys
        ):
            for key in node.keys:
                assert isinstance(key, ast.Constant) and isinstance(key.value, str)
                observations.add(key.value)
    return refusals, observations


def test_emitted_refusal_codes_equal_the_specification() -> None:
    assert _emitted()[0] == _declared("refusals")


def test_emitted_observation_codes_equal_the_specification() -> None:
    assert _emitted()[1] == _declared("observations")


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"use": {}},
        {"use": {"type": "package", "version": 1}},
        {"use": {"type": "package", "version": "true"}},
        {"use": {"type": "package"}, "package": {"ecosystem": "npm", "name": "x"}},
        {"use": {"type": "package"}, "package": {"ecosystem": "npm", "name": "x", "published": "yes"}},
        {"use": {"type": "folder"}, "folder": {"name": 3}},
        {"use": {"type": "folder"}, "subpath": 1},
        [],
        None,
        {"use": {"type": "package"}, "extra": 1},
        {"use": {"type": "package", "extra": True}},
        {"use": {"type": "package"}, "package": {"ecosystem": "npm", "name": "x", "published": True, "extra": 1}},
        {"use": {"type": "folder"}, "folder": {"name": "x", "extra": "y"}},
        {"use": {"type": "other"}},
    ],
)
def test_malformed_input_is_a_caller_error(bad: Any) -> None:
    with pytest.raises(ValueError, match="not a NameInput"):
        ref_id.NameInput.from_json(bad)


def _wrong_type_cases() -> list[Any]:
    """For every member of every level of the declared schema, a value of a type it does not declare."""
    schema = load_spec().get_object("openRPC", "components", "schemas", "NameInput")
    assert schema is not None
    cases: list[Any] = []

    def valid(node: dict[str, Any]) -> Any:
        if node["type"] == "object":
            return {k: valid(node["properties"][k]) for k in node.get("required", [])}
        return {"string": "x", "boolean": True}[node["type"]]

    def wrong(node: dict[str, Any]) -> Any:
        return {"object": ["x"], "string": 1, "boolean": "yes"}[node["type"]]

    def walk(node: dict[str, Any], path: list[str]) -> None:
        for key, member in node["properties"].items():
            doc: Any = valid(schema)
            # make sure the path to `key` exists, then plant the wrong value
            cursor = doc
            for step in path:
                cursor = cursor.setdefault(step, valid(_at(schema, path[: path.index(step) + 1])))
            cursor[key] = wrong(member)
            cases.append(doc)
            if member["type"] == "object":
                walk(member, [*path, key])

    walk(schema, [])
    return cases


def _at(schema: dict[str, Any], path: list[str]) -> dict[str, Any]:
    node = schema
    for step in path:
        node = node["properties"][step]
    return node


def test_every_member_of_every_level_rejects_a_wrong_type() -> None:
    cases = _wrong_type_cases()
    assert len(cases) >= 11
    for case in cases:
        with pytest.raises(ValueError, match="not a NameInput"):
            ref_id.NameInput.from_json(case)


def test_a_missing_schema_is_a_broken_install_not_acceptance(monkeypatch: pytest.MonkeyPatch) -> None:
    from ref_id import types

    class _NoSchema:
        def get_object(self, *path: str) -> None:
            return None

    monkeypatch.setattr("ref_id.spec.load_spec", lambda: _NoSchema())
    with pytest.raises(ref_id.SpecIntegrityError):
        types._name_input_schema()


def test_name_line_protocol_survives_unreadable_lines() -> None:
    root = Path(__file__).resolve().parents[1]
    lines = ["not json", "[]", "null", "[" * 100000, '{"use":{"type":"package"},"folder":"x"}']
    done = subprocess.run(
        [sys.executable, str(root / "tools" / "parse_lines.py"), "--name"],
        input="\n".join(lines) + "\n",
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.stdout.splitlines() == ['{"threw":"not a NameInput"}'] * len(lines)
    assert done.returncode == 1


class _ShiftingDict(dict):  # type: ignore[type-arg]
    """A mapping that answers its real members on the first pass over it, and `later` for each one after."""

    def __init__(self, members: dict[str, Any], later: Any) -> None:
        super().__init__({k: _ShiftingDict(v, later) if isinstance(v, dict) else v for k, v in members.items()})
        self._later = later
        self._passes = 0

    def items(self) -> Any:
        self._passes += 1
        return list(super().items()) if self._passes == 1 else [(k, self._later) for k in self]

    def __getitem__(self, key: str) -> Any:
        return super().__getitem__(key) if self._passes == 0 else self._later

    def get(self, key: str, default: Any = None) -> Any:
        return super().get(key, default) if self._passes == 0 else self._later


def _shifting_object(members: dict[str, Any], later: Any, reads: dict[str, int], at: str = "") -> Any:
    """An object whose attributes answer their real value on the first read and `later` after it."""

    def attribute(key: str, first: Any) -> property:
        def read(_self: Any) -> Any:
            reads[at + key] = reads.get(at + key, 0) + 1
            return first if reads[at + key] == 1 else later

        return property(read)

    return type(
        "Shifting",
        (),
        {k: attribute(k, _shifting_object(v, later, reads, f"{at}{k}.") if isinstance(v, dict) else v) for k, v in members.items()},
    )()


_USE = {"version": False, "subpath": False, "origin": False}
_READ_ONCE: list[dict[str, Any]] = [
    {
        "package": {"ecosystem": "npm", "name": "x", "version": "1", "published": False},
        "subpath": "a.ts",
        "use": {**_USE, "type": "package", "version": True, "subpath": True},
    },
    {
        "package": {"ecosystem": "npm", "name": "x", "version": "1", "published": True},
        "folder": {"name": "x", "origin": "https://github.com/a/b"},
        "subpath": "a.ts",
        "use": {**_USE, "type": "folder", "subpath": True, "origin": True},
    },
]


@pytest.mark.parametrize("plain", _READ_ONCE)
@pytest.mark.parametrize("later", ["npm/@a", True, None])
def test_from_json_reads_a_mapping_once(plain: dict[str, Any], later: Any) -> None:
    assert ref_id.NameInput.from_json(_ShiftingDict(plain, later)) == ref_id.NameInput.from_json(plain)


@pytest.mark.parametrize("plain", _READ_ONCE)
@pytest.mark.parametrize("later", ["npm/@a", True, None])
def test_name_reads_each_attribute_once(plain: dict[str, Any], later: Any) -> None:
    reads: dict[str, int] = {}
    result = ref_id.name(_shifting_object({"folder": None, **plain}, later, reads))
    assert isinstance(result, ref_id.Named)
    assert result == ref_id.name(ref_id.NameInput.from_json(plain))
    assert {path: count for path, count in reads.items() if count != 1} == {}


class _Text(str, Enum):
    ECOSYSTEM = "npm"
    NAME = "x"
    VERSION = "1"
    SUBPATH = "a.ts"
    ORIGIN = "https://github.com/a/b"


def test_name_composes_the_text_of_a_str_enum_not_its_format() -> None:
    """`format()` of a `(str, Enum)` member writes `_Text.NAME`; its text is `x`."""
    package = ref_id.PackageFacts(ecosystem=_Text.ECOSYSTEM, name=_Text.NAME, version=_Text.VERSION, published=True)
    folder = ref_id.FolderFacts(name=_Text.NAME, origin=_Text.ORIGIN)
    use = ref_id.NameUse(type="package", version=True, subpath=True)
    result = ref_id.name(ref_id.NameInput(use=use, package=package, subpath=_Text.SUBPATH))
    assert isinstance(result, ref_id.Named)
    assert result.parts.locator == "npm/x@1/a.ts"
    use = ref_id.NameUse(type="folder", subpath=True, origin=True)
    result = ref_id.name(ref_id.NameInput(use=use, folder=folder, subpath=_Text.SUBPATH))
    assert isinstance(result, ref_id.Named)
    assert result.parts.locator == "x/a.ts"
    assert [f"{key}={value}" for key, value in result.parts.qualifiers] == ["origin=https://github.com/a/b"]
    result = ref_id.name(ref_id.NameInput(use=ref_id.NameUse(type="folder"), folder=folder))
    assert isinstance(result, ref_id.Named)
    assert type(result.parts.locator) is str
