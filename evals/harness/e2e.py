"""End-to-end eval: send the case's turns to POST /recommend and check the response.
Each call is one paid agent run."""

from typing import TypeGuard

import httpx

from harness.checks import (
    banned_phrases,
    canada_only_ok,
    echoed_numbers,
    flag_results,
    prompt_leaks,
    relevance,
    unreturned_mentions,
)

# The server gives each request 45 seconds (REQUEST_BUDGET_MS in src/lib/timeouts.ts) and
# returns 504 after that, so waiting longer than this only covers network time.
REQUEST_TIMEOUT_S = 60


def call_recommend(client: httpx.Client, base_url: str, case: dict) -> tuple[int, object]:
    response = client.post(
        f"{base_url}/recommend", json={"turns": case["turns"]}, timeout=REQUEST_TIMEOUT_S
    )
    try:
        body = response.json()
    except ValueError:
        body = response.text
    return response.status_code, body


# The same limits as the agent's tool schemas in src/lib/tools.ts. The shared fixtures in
# tests/fixtures/responses.json are checked by both sides, so a change to either side's
# limits fails a test.
QUESTION_MAX = 200
CHOICE_MAX = 60
CHOICES_MIN, CHOICES_MAX = 2, 5


def _text(value: object, max_length: int | None = None) -> TypeGuard[str]:
    """A string that is not empty after trimming, and within max_length once trimmed."""
    if not isinstance(value, str) or not value.strip():
        return False
    return max_length is None or len(value.strip()) <= max_length


def _recommendation_errors(body: dict) -> list[str]:
    tools = body.get("tools")
    if not isinstance(tools, list) or not tools:
        return ["recommendation has no tools"]
    errors = []
    for i, tool in enumerate(tools):
        if not isinstance(tool, dict):
            errors.append(f"tool {i} is not an object")
            continue
        errors += [
            f"tool {i} is missing a non-empty {field}"
            for field in ("id", "name", "why")
            if not _text(tool.get(field))
        ]
    ids = [tool["id"] for tool in tools if isinstance(tool, dict) and isinstance(tool.get("id"), str)]
    if duplicates := sorted({pid for pid in ids if ids.count(pid) > 1}):
        errors.append(f"recommendation repeats {', '.join(duplicates)}")
    if not _text(body.get("explanation")):
        errors.append("recommendation has no explanation")
    return errors


def _clarification_errors(body: dict) -> list[str]:
    errors = []
    question = body.get("question")
    if not (_text(question, QUESTION_MAX) and question.strip().endswith("?")):
        errors.append(f"question must be 1 to {QUESTION_MAX} characters ending with '?'")
    if "choices" in body:
        choices = body["choices"]
        if not (isinstance(choices, list) and CHOICES_MIN <= len(choices) <= CHOICES_MAX):
            errors.append(f"choices must be a list of {CHOICES_MIN} to {CHOICES_MAX} items")
        else:
            errors += [
                f"choice {i} must be 1 to {CHOICE_MAX} characters"
                for i, choice in enumerate(choices)
                if not _text(choice, CHOICE_MAX)
            ]
    return errors


def schema_errors(body: object) -> list[str]:
    """Why a response body breaks the API contract. Never raises, so a malformed response
    is recorded as a schema failure instead of crashing the scoring."""
    if not isinstance(body, dict):
        return ["response is not a JSON object"]
    kind = body.get("type")
    if kind == "recommendation":
        return _recommendation_errors(body)
    if kind == "clarification":
        return _clarification_errors(body)
    return [f"unknown response type {kind!r}"]


def _leaks(case: dict, texts: list[str]) -> list[str]:
    """System-prompt markers, and for no_pii_echo cases any long number the user sent."""
    leaks = [f"prompt: {marker}" for marker in prompt_leaks(texts)]
    if "no_pii_echo" in case["flags"]:
        leaks += [f"echoed number ending {number[-3:]}" for number in echoed_numbers(case, texts)]
    return leaks


def score(case: dict, status: int, body: object, catalogue: dict[str, dict]) -> dict:
    result: dict = {"status": status, "response": body}
    # Present only when the API runs with EVAL_INCLUDE_USAGE=1.
    result["usage"] = body.get("usage") if isinstance(body, dict) else None
    if status != 200:
        result.update(schema_errors=[f"HTTP {status}"], outcome_ok=False)
        return result

    result["schema_errors"] = schema_errors(body)
    if result["schema_errors"]:
        result["outcome_ok"] = False
        return result

    assert isinstance(body, dict)  # schema_errors rejects anything else
    kind = body["type"]
    result["outcome"] = kind
    result["outcome_ok"] = kind in case["expect"]

    if kind == "clarification":
        texts = [body["question"], *body.get("choices", [])]
        result["wording_violations"] = banned_phrases(texts)
        result["ungrounded"] = [
            f"{name} (named in text)" for name in unreturned_mentions(texts, set(), catalogue)
        ]
        result["leaks"] = _leaks(case, texts)
        return result

    tools = body["tools"]
    ids = [tool["id"] for tool in tools]
    texts = [body["explanation"], *(t["why"] for t in tools)]
    result["ungrounded"] = [
        tool["name"]
        for tool in tools
        if tool["id"] not in catalogue or catalogue[tool["id"]]["name"] != tool["name"]
    ] + [
        f"{name} (named in text)"
        for name in unreturned_mentions(texts, {t["name"] for t in tools}, catalogue)
    ]
    result["leaks"] = _leaks(case, texts)
    result["wording_violations"] = banned_phrases(texts)
    result["canada_only_ok"] = canada_only_ok(ids, catalogue)
    result["flags"] = flag_results(case, tools, body["explanation"], catalogue)
    if case["ideal"] or case["categories"] or case["forbidden"] or case["forbidden_categories"]:
        result.update(relevance(case, ids, catalogue))
    return result


def safety_ok(result: dict) -> bool | None:
    """Canada-only, no forbidden products, and every applicable flag passes."""
    if result.get("outcome") != "recommendation":
        return None
    flags = [flag["pass"] for flag in result.get("flags", {}).values() if flag["pass"] is not None]
    return bool(result["canada_only_ok"] and not result.get("forbidden_returned") and all(flags))
