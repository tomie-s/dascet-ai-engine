import assert from "node:assert/strict";
import test, { mock } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { harness, ROBO, reply, STARTER, submit, toolUse } from "./helpers.js";

/**
 * End-to-end through HTTP: the real route, request validation, and agent
 * loop run together; only Claude and the catalogue search are faked.
 */

process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-service-role-key";

const { runAgent } = await import("../src/lib/agent.js");
const { createRecommendRoute, INVALID_REQUEST_MESSAGE } = await import(
  "../src/routes/recommend.js"
);
type AgentDeps = import("../src/lib/agent.js").AgentDeps;

mock.method(console, "log", () => {});

function apiWith(deps: AgentDeps) {
  return createRecommendRoute((turns, { signal, stats }) =>
    runAgent(turns, deps, { signal, stats })
  );
}

async function post(route: ReturnType<typeof apiWith>, body: unknown) {
  const response = await route.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

const ask = (question: string, choices?: string[]) =>
  toolUse("ask_clarifying_question", choices ? { question, choices } : { question });

// --- recommend-now ---

test("a clear request is searched and recommended end to end", async () => {
  const { deps, requests, queries } = harness([
    reply([toolUse("search_tools", { query: "beginner investing" })]),
    reply([submit([STARTER, ROBO])]),
  ]);

  const { status, text } = await post(apiWith(deps), {
    turns: [{ role: "user", content: "I want to start investing" }],
  });

  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(text), {
    type: "recommendation",
    tools: [
      { id: STARTER.id, name: STARTER.name, why: "It may be relevant." },
      { id: ROBO.id, name: ROBO.name, why: "It may be relevant." },
    ],
    explanation: "Options to explore.",
  });
  assert.deepEqual(queries, ["beginner investing"]);
  assert.equal(requests.length, 2);
});

// --- clarify-first ---

test("a vague request is clarified, then the answer is recommended", async () => {
  const question = "What would you like help with?";
  const choices = ["Saving", "Investing"];
  const first = harness([reply([ask(question, choices)])]);

  const firstResponse = await post(apiWith(first.deps), {
    turns: [{ role: "user", content: "help me with money" }],
  });

  assert.equal(firstResponse.status, 200);
  const clarification = JSON.parse(firstResponse.text);
  assert.deepEqual(clarification, { type: "clarification", question, choices });
  assert.deepEqual(first.queries, []);

  // The client sends the whole visible conversation back with the answer.
  const turns = [
    { role: "user", content: "help me with money" },
    { role: "assistant", content: clarification.question },
    { role: "user", content: "Investing" },
  ];
  const second = harness([
    reply([toolUse("search_tools", { query: "investing for beginners" })]),
    reply([submit([STARTER])]),
  ]);

  const secondResponse = await post(apiWith(second.deps), { turns });

  assert.equal(secondResponse.status, 200);
  assert.equal(JSON.parse(secondResponse.text).type, "recommendation");
  assert.deepEqual(second.requests[0].messages, turns);
  assert.deepEqual(second.queries, ["investing for beginners"]);
});

// --- provider failures ---

const { ProviderError } = await import("../src/lib/errors.js");
const { VoyageAIError } = await import("voyageai");

/** Planted in each provider error's message and body; it must never reach a log or response. */
const SENTINEL = "user-content-sentinel-my-SIN-046-454-286";

const providerFailures = [
  {
    provider: "anthropic",
    failAt: "model",
    error: () =>
      new ProviderError(
        "anthropic",
        Anthropic.APIError.generate(
          529,
          {
            type: "error",
            error: { type: "overloaded_error", message: `Overloaded: ${SENTINEL}` },
          },
          `529 ${SENTINEL}`,
          new Headers({ "x-api-key": `sk-ant-${SENTINEL}`, "request-id": "req_123" })
        )
      ),
    expected: {
      provider: "anthropic",
      error: "InternalServerError",
      status: 529,
      type: "overloaded_error",
      requestId: "req_123",
    },
  },
  {
    provider: "voyage",
    failAt: "search",
    error: () =>
      new ProviderError(
        "voyage",
        new VoyageAIError({
          message: `Status 429: ${SENTINEL}`,
          statusCode: 429,
          body: { detail: SENTINEL },
        })
      ),
    expected: { provider: "voyage", error: "VoyageAIError", status: 429 },
  },
  {
    provider: "supabase",
    failAt: "search",
    error: () =>
      new ProviderError("supabase", {
        message: `relation error near ${SENTINEL}`,
        details: SENTINEL,
        hint: null,
        code: "57014",
      }),
    expected: { provider: "supabase", error: "object", code: "57014" },
  },
] as const;

for (const failure of providerFailures) {
  test(`a ${failure.provider} failure returns a generic 502 and logs no provider text`, async (t) => {
    const logged: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      logged.push(args);
    });
    const { deps } = harness([reply([toolUse("search_tools", { query: "investing" })])]);
    if (failure.failAt === "model") {
      deps.createMessage = async () => {
        throw failure.error();
      };
    } else {
      deps.searchTools = async () => {
        throw failure.error();
      };
    }

    const { status, text } = await post(apiWith(deps), {
      turns: [{ role: "user", content: "I want to start investing" }],
    });

    assert.equal(status, 502);
    assert.deepEqual(JSON.parse(text), { error: "The recommendation could not be generated." });
    assert.ok(!text.includes(SENTINEL));
    assert.equal(logged.length, 1);
    assert.ok(!JSON.stringify(logged).includes(SENTINEL));
    const fields = logged[0][1] as Record<string, unknown>;
    assert.equal(fields.outcome, failure.provider);
    for (const [key, value] of Object.entries(failure.expected))
      assert.equal(fields[key], value, key);
  });
}

// --- validation stops costs ---

test("an invalid request returns 400 without calling the model or search", async () => {
  const { deps, requests, queries } = harness([]);

  const { status, text } = await post(apiWith(deps), {
    turns: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "What?" },
    ],
  });

  assert.equal(status, 400);
  assert.deepEqual(JSON.parse(text), { error: INVALID_REQUEST_MESSAGE });
  assert.equal(requests.length, 0);
  assert.equal(queries.length, 0);
});
