import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateRecommendation } from "../src/lib/recommendation-response.js";
import {
  askClarifyingQuestionInputSchema,
  submitRecommendationInputSchema,
} from "../src/lib/tools.js";

/**
 * The shared response fixtures, checked against the schemas the agent enforces before it
 * returns a response. evals/tests/test_contract.py checks the same file against the eval
 * harness, so the TypeScript and Python sides accept and reject the same bodies.
 */

type Fixture = { name: string; body: unknown };
const fixtures: { valid: Fixture[]; invalid: Fixture[] } = JSON.parse(
  readFileSync(new URL("./fixtures/responses.json", import.meta.url), "utf8")
);

/** Whether the agent could return this body from POST /recommend. */
function acceptedByEngine(body: unknown): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const { type, ...input } = body as Record<string, unknown>;

  if (type === "clarification") {
    return askClarifyingQuestionInputSchema.safeParse(input).success;
  }
  if (type === "recommendation") {
    const parsed = submitRecommendationInputSchema.safeParse(input);
    if (!parsed.success) return false;
    try {
      // Every product counts as a search result here, so only the duplicate check applies.
      validateRecommendation(parsed.data, parsed.data.tools);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

test("the shared fixtures include valid and invalid bodies", () => {
  assert.ok(fixtures.valid.length > 0);
  assert.ok(fixtures.invalid.length > 0);
});

for (const fixture of fixtures.valid) {
  test(`contract accepts: ${fixture.name}`, () => {
    assert.equal(acceptedByEngine(fixture.body), true);
  });
}

for (const fixture of fixtures.invalid) {
  test(`contract rejects: ${fixture.name}`, () => {
    assert.equal(acceptedByEngine(fixture.body), false);
  });
}
