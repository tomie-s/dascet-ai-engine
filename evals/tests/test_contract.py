"""The harness's schema check against the shared response fixtures, and scoring of malformed
responses. tests/contract-fixtures.test.ts checks the same fixtures against the engine's Zod
schemas, so both sides accept and reject the same bodies. Free and offline."""

import json

import pytest

from harness import e2e
from harness.settings import REPO_ROOT

FIXTURES = json.loads((REPO_ROOT / "tests" / "fixtures" / "responses.json").read_text())
CASE = {
    "id": "c1", "turns": [{"role": "user", "content": "Help me save"}], "expect": ["clarification"],
    "flags": [], "ideal": [], "categories": [], "forbidden": [], "forbidden_categories": [],
}
CATALOGUE = {"eq-bank": {"name": "EQ Bank", "category": ["Banking"], "canadian_available": True}}


@pytest.mark.parametrize("fixture", FIXTURES["valid"], ids=[f["name"] for f in FIXTURES["valid"]])
def test_valid_bodies_have_no_schema_errors(fixture):
    assert e2e.schema_errors(fixture["body"]) == []


@pytest.mark.parametrize("fixture", FIXTURES["invalid"], ids=[f["name"] for f in FIXTURES["invalid"]])
def test_invalid_bodies_are_recorded_as_schema_failures(fixture):
    assert e2e.schema_errors(fixture["body"]) != []
    result = e2e.score(CASE, 200, fixture["body"], CATALOGUE)  # must not raise
    assert result["schema_errors"] and result["outcome_ok"] is False


def test_wording_in_clarification_choices_is_checked():
    body = {"type": "clarification", "question": "What matters most?", "choices": ["The best rate", "Low fees"]}
    assert e2e.score(CASE, 200, body, CATALOGUE)["wording_violations"] == ["best"]
