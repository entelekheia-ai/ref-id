# SPDX-License-Identifier: Apache-2.0
"""`naming.py` keys each condition by its code string; the codes it emits are the specification's."""
from __future__ import annotations

import ast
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
