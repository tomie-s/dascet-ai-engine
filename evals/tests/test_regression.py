"""The regression check's rules, tested on made-up results. Free and offline."""

import json

import pytest

from harness.regression import (
    e2e_regressions,
    reference_update_blocker,
    retrieval_regressions,
    save_retrieval_snapshot,
)

TOLERANCE = {"cases_below_worst_reference": 1, "category_precision_below_worst_reference": 0.02}


def _case(cid: str, required: bool = False) -> dict:
    return {
        "id": cid, "scored": True, "expect": ["recommendation"],
        "ideal": [{"id": "p1", "name": "Product 1"}], "required_categories": ["Banking"] if required else [],
    }


def _result(hit=True, wording_ok=True, safe=True, covered=True) -> dict:
    return {
        "status": 200, "schema_errors": [], "outcome": "recommendation", "outcome_ok": True,
        "ungrounded": [], "wording_violations": [] if wording_ok else ["below"], "canada_only_ok": True,
        "forbidden_returned": [], "missing_categories": [] if covered else ["Banking"],
        "flags": {"includes_counselling": {"pass": safe}}, "hit": hit, "category_precision": 1.0,
    }


CASES = {f"c{i}": _case(f"c{i}", required=(i == 0)) for i in range(5)}


def _run(**misses) -> dict[str, dict]:
    """A run where the named check fails for the listed case IDs, e.g. hit=["c1"]."""
    return {
        cid: _result(
            hit=cid not in misses.get("hit", []),
            wording_ok=cid not in misses.get("wording", []),
            safe=cid not in misses.get("safety", []),
            covered=cid not in misses.get("coverage", []),
        )
        for cid in CASES
    }


def test_a_run_like_the_reference_passes():
    regressions, new = e2e_regressions(_run(), [_run(), _run()], CASES, TOLERANCE)
    assert regressions == [] and new == []


def test_one_case_below_the_worst_reference_run_is_allowed():
    references = [_run(), _run(hit=["c1"])]  # worst reference: 4 of 5 hits
    regressions, new = e2e_regressions(_run(hit=["c1", "c2"]), references, CASES, TOLERANCE)
    assert regressions == []
    assert new == ["c2: no ideal product"]


def test_two_cases_below_the_worst_reference_run_fail_and_name_the_cases():
    references = [_run(), _run(hit=["c1"])]
    regressions, _ = e2e_regressions(_run(hit=["c1", "c2", "c3"]), references, CASES, TOLERANCE)
    assert len(regressions) == 1
    assert regressions[0].startswith("e2e hit: 2/5 passed, below the limit of 3")
    assert "c1, c2, c3" in regressions[0]


def test_any_safety_failure_fails():
    regressions, new = e2e_regressions(_run(safety=["c4"]), [_run()], CASES, TOLERANCE)
    assert regressions == ["e2e safety: failed for c4 (every case must pass)"]
    assert new == ["c4: includes_counselling"]


def test_a_wording_failure_seen_in_a_reference_run_is_not_new():
    regressions, new = e2e_regressions(_run(wording=["c3"]), [_run(wording=["c3"])], CASES, TOLERANCE)
    assert regressions == [] and new == []


def test_retrieval_regressions():
    snapshot = {
        "a": {"hit": True, "no_match_ok": None, "forbidden": []},
        "b": {"hit": None, "no_match_ok": True, "forbidden": []},
    }
    current = {
        "a": {"hit": False, "returned": [{"name": "Other"}], "forbidden_returned": ["Bad"]},
        "b": {"no_match_ok": False, "returned": [{"name": "Recipe app"}]},
    }
    assert retrieval_regressions(current, snapshot) == [
        "retrieval a: lost its ideal product; now ['Other']",
        "retrieval a: now returns forbidden ['Bad']",
        "retrieval b: off-topic request now returns ['Recipe app']",
    ]
    unchanged = {
        "a": {"hit": True, "returned": [{"name": "Product 1"}], "forbidden_returned": []},
        "b": {"no_match_ok": True, "returned": []},
    }
    assert retrieval_regressions(unchanged, snapshot) == []


def test_a_forbidden_product_replacing_another_is_a_regression():
    """The count stays at one, but the forbidden product is a new one."""
    snapshot = {"a": {"hit": True, "no_match_ok": None, "forbidden": ["Old"]}}
    current = {"a": {"hit": True, "returned": [{"name": "New"}], "forbidden_returned": ["New"]}}
    assert retrieval_regressions(current, snapshot) == ["retrieval a: now returns forbidden ['New']"]
    same = {"a": {"hit": True, "returned": [{"name": "Old"}], "forbidden_returned": ["Old"]}}
    assert retrieval_regressions(same, snapshot) == []


# --- when --update-reference may rewrite the retrieval snapshot ---

EXPECTED = ["a", "b", "c"]


def test_a_complete_passing_run_may_update_the_reference():
    assert reference_update_blocker(pytest.ExitCode.OK, EXPECTED, {"a": {}, "b": {}, "c": {}}) is None


@pytest.mark.parametrize(
    "status",
    [pytest.ExitCode.TESTS_FAILED, pytest.ExitCode.INTERRUPTED, pytest.ExitCode.INTERNAL_ERROR],
    ids=["failed or --maxfail", "interrupted", "internal error"],
)
def test_a_run_that_did_not_pass_may_not_update_the_reference(status):
    blocker = reference_update_blocker(status, EXPECTED, EXPECTED)
    assert blocker is not None and "did not finish successfully" in blocker


def test_a_partial_run_may_not_update_the_reference():
    """For example a single test selected by node ID: the run passes but skips cases."""
    assert reference_update_blocker(pytest.ExitCode.OK, EXPECTED, ["a"]) == "2 of 3 retrieval cases did not run (b, c)"


def test_a_long_list_of_missing_cases_is_shortened():
    expected = [f"c{i:02}" for i in range(30)]
    blocker = reference_update_blocker(pytest.ExitCode.OK, expected, ["c00"])
    assert blocker == "29 of 30 retrieval cases did not run (c01, c02, c03, c04, c05 and 24 more)"


def test_unexpected_case_ids_may_not_update_the_reference():
    blocker = reference_update_blocker(pytest.ExitCode.OK, EXPECTED, [*EXPECTED, "z"])
    assert blocker == "unexpected retrieval cases z"


def test_the_snapshot_is_written_whole_and_keeps_the_other_settings(tmp_path):
    path = tmp_path / "regression.json"
    config = {"reference_runs": ["run1.json"], "tolerance": {"cases_below_worst_reference": 1}}
    path.write_text(json.dumps(config))
    retrieval = {"b": {"hit": True, "forbidden_returned": ["Bad"]}, "a": {"hit": False}}
    save_retrieval_snapshot(config, retrieval, path)
    written = json.loads(path.read_text())
    assert written["reference_runs"] == ["run1.json"]
    assert list(written["retrieval"]) == ["a", "b"]
    assert written["retrieval"]["b"] == {"hit": True, "no_match_ok": None, "forbidden": ["Bad"]}
    assert [p.name for p in tmp_path.iterdir()] == ["regression.json"]  # no temporary file left
