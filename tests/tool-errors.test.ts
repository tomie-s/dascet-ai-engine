import assert from "node:assert/strict";
import test from "node:test";
import { parseToolCall, ToolCallError } from "../src/lib/tools.js";

/**
 * The exact error text the model receives for an invalid tool call. It is part of the
 * agent's behaviour (the model reads it to correct itself), so it must not change when
 * Zod changes its default messages. Recorded on Zod 3.25.76 before the Zod 4 migration.
 */
const CASES: [string, unknown, string][] = [
  ["search_tools", {}, "query: Required"],
  ["search_tools", { query: 5 }, "query: Expected string, received number"],
  ["search_tools", { query: "ab" }, "query: String must contain at least 3 character(s)"],
  [
    "search_tools",
    { query: "x".repeat(301) },
    "query: String must contain at most 300 character(s)",
  ],
  ["search_tools", null, "input: Expected object, received null"],
  ["ask_clarifying_question", {}, "question: Required"],
  [
    "ask_clarifying_question",
    { question: "No mark" },
    `question: Invalid input: must end with "?"`,
  ],
  [
    "ask_clarifying_question",
    { question: "" },
    `question: String must contain at least 1 character(s); question: Invalid input: must end with "?"`,
  ],
  [
    "ask_clarifying_question",
    { question: `${"x".repeat(200)}?` },
    "question: String must contain at most 200 character(s)",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: ["a"] },
    "choices: Array must contain at least 2 element(s)",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: ["a", "b", "c", "d", "e", "f"] },
    "choices: Array must contain at most 5 element(s)",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: ["a", 2] },
    "choices.1: Expected string, received number",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: ["a", ""] },
    "choices.1: String must contain at least 1 character(s)",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: ["a", "x".repeat(61)] },
    "choices.1: String must contain at most 60 character(s)",
  ],
  [
    "ask_clarifying_question",
    { question: "Q?", choices: "a" },
    "choices: Expected array, received string",
  ],
  ["submit_recommendation", {}, "tools: Required; explanation: Required"],
  [
    "submit_recommendation",
    { tools: [], explanation: "e" },
    "tools: Array must contain at least 1 element(s)",
  ],
  [
    "submit_recommendation",
    { tools: [{ id: "a" }], explanation: "e" },
    "tools.0.name: Required; tools.0.why: Required",
  ],
  [
    "submit_recommendation",
    { tools: [{ id: "a", name: "A", why: "  " }], explanation: "e" },
    "tools.0.why: String must contain at least 1 character(s)",
  ],
  [
    "submit_recommendation",
    { tools: [{ id: "a", name: "A", why: "w" }], explanation: "" },
    "explanation: String must contain at least 1 character(s)",
  ],
  [
    "submit_recommendation",
    { tools: "a", explanation: 1 },
    "tools: Expected array, received string; explanation: Expected string, received number",
  ],
];

for (const [name, input, expected] of CASES) {
  test(`${name} error text: ${expected}`, () => {
    assert.throws(
      () => parseToolCall(name, input),
      (error) =>
        error instanceof ToolCallError && error.message === `Invalid input for ${name}: ${expected}`
    );
  });
}
