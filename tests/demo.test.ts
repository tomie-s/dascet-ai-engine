import assert from "node:assert/strict";
import test from "node:test";
import {
  EXAMPLE_PROMPTS,
  errorMessage,
  isAgentResponse,
  MAX_MESSAGE_LENGTH,
  MAX_TURNS,
  retryAfterSeconds,
  shortId,
  turnsWithClarification,
  turnsWithMessage,
} from "../public/demo.js";
import { AGENT_LIMITS } from "../src/lib/tools.js";

/** The demo page's logic, without a browser. */

test("the page's limits match the API's", () => {
  assert.equal(MAX_TURNS, AGENT_LIMITS.maxTurns);
  assert.equal(MAX_MESSAGE_LENGTH, 2_000);
});

test("the example prompts include the eval-tested clarification case", () => {
  assert.ok(EXAMPLE_PROMPTS.includes("Help me with my money."));
});

test("a clarify-then-answer conversation sends the whole thread back", () => {
  const first = turnsWithMessage([], "  Help me with my money.  ", false);
  assert.deepEqual(first, [{ role: "user", content: "Help me with my money." }]);

  const asked = turnsWithClarification(first, "What would you like help with?");
  const answer = turnsWithMessage(asked, "Investing", false);
  assert.deepEqual(answer, [
    { role: "user", content: "Help me with my money." },
    { role: "assistant", content: "What would you like help with?" },
    { role: "user", content: "Investing" },
  ]);
  assert.equal(answer.length, MAX_TURNS);
});

test("a finished conversation, or one with no room left, starts over", () => {
  const done = [{ role: "user" as const, content: "I want to start investing" }];
  assert.deepEqual(turnsWithMessage(done, "And saving?", true), [
    { role: "user", content: "And saving?" },
  ]);

  const full = [
    { role: "user" as const, content: "a" },
    { role: "assistant" as const, content: "b?" },
    { role: "user" as const, content: "c" },
  ];
  assert.deepEqual(turnsWithMessage(full, "d", false), [{ role: "user", content: "d" }]);
});

test("Retry-After tells the per-visitor limit from the daily cap", () => {
  assert.equal(retryAfterSeconds("42"), 42);
  assert.equal(retryAfterSeconds(null), undefined);
  assert.equal(retryAfterSeconds("soon"), undefined);
  assert.match(errorMessage(429, 42), /Wait a minute/);
  assert.match(errorMessage(429, 60), /Wait a minute/);
  assert.match(errorMessage(429, 3_600), /daily limit\. Try again tomorrow/);
  assert.match(errorMessage(429, undefined), /Wait a minute/);
});

test("every failure has a friendly message, never a raw status", () => {
  const messages = [undefined, 400, 413, 500, 502, 504, 418].map((status) => errorMessage(status));
  assert.match(messages[0], /Couldn't reach the demo/);
  assert.match(messages[2], /too long.*2,000 characters/);
  assert.match(messages[4], /couldn't get an answer/);
  assert.match(messages[5], /took too long/);
  for (const message of messages) assert.doesNotMatch(message, /\b(400|413|418|500|502|504)\b/);
});

test("only the two documented response shapes are rendered", () => {
  assert.equal(isAgentResponse({ type: "clarification", question: "What?" }), true);
  assert.equal(
    isAgentResponse({ type: "clarification", question: "What?", choices: ["a", "b"] }),
    true
  );
  assert.equal(
    isAgentResponse({
      type: "recommendation",
      tools: [{ id: "eq", name: "EQ Bank", why: "No fees." }],
      explanation: "Options.",
    }),
    true
  );
  for (const body of [
    null,
    "text",
    { error: "Something went wrong." },
    { type: "clarification" },
    { type: "clarification", question: "What?", choices: [1] },
    { type: "recommendation", tools: [{ id: "eq" }], explanation: "x" },
    { type: "recommendation", tools: "eq", explanation: "x" },
  ]) {
    assert.equal(isAgentResponse(body), false, JSON.stringify(body));
  }
});

test("catalogue IDs are shortened to 8 characters for display", () => {
  assert.equal(shortId("b59eca0a-1ab4-4531-9686-07d096815fe7"), "b59eca0a");
  assert.equal(shortId("eq-bank"), "eq-bank");
});
