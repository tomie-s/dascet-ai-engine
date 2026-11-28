import assert from "node:assert/strict";
import test from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ProviderError } from "../src/lib/errors.js";
import { createSearch, type SearchClients } from "../src/lib/search.js";
import { createAnthropicClient, createMessageWith } from "../src/lib/services.js";
import { PROVIDER_POLICY } from "../src/lib/timeouts.js";
import { product, reply } from "./helpers.js";

/**
 * The live provider wiring, checked with fake SDK clients: no network, no credentials.
 * Each fake records what the real client would have been sent.
 */

type Query = { call: string; signal?: AbortSignal };

/** A Supabase query builder stand-in: records abortSignal() and resolves to `result`. */
function builder(queries: Query[], call: string, result: { data: unknown; error: unknown }) {
  const query: Query = { call };
  queries.push(query);
  const chain = {
    select: () => chain,
    in: () => chain,
    abortSignal(signal: AbortSignal) {
      query.signal = signal;
      return chain;
    },
    then: (resolve: (value: unknown) => void) => resolve(result),
  };
  return chain;
}

const EQ = { ...product("eq-bank", "EQ Bank"), canadian_available: true };
const ABROAD = { ...product("us-bank", "US Bank"), canadian_available: false };

function fakeClients({
  matches = [{ id: "us-bank" }, { id: "eq-bank" }],
  rows = [EQ, ABROAD] as unknown[],
  rpcError = null as unknown,
  embedError = undefined as unknown,
} = {}) {
  const embedCalls: { request: unknown; options: Record<string, unknown> }[] = [];
  const queries: Query[] = [];
  const clients: SearchClients = {
    voyage: {
      embed: (async (request: unknown, options: Record<string, unknown>) => {
        embedCalls.push({ request, options });
        if (embedError) throw embedError;
        return { data: [{ embedding: [0.1, 0.2] }] };
      }) as unknown as SearchClients["voyage"]["embed"],
    },
    supabase: {
      rpc: () => builder(queries, "rpc", { data: matches, error: rpcError }),
      from: () => builder(queries, "from", { data: rows, error: null }),
    } as unknown as SupabaseClient,
  };
  return { clients, embedCalls, queries };
}

test("search sends the abort signal to Voyage AI and both Supabase queries", async () => {
  const { clients, embedCalls, queries } = fakeClients();
  const signal = new AbortController().signal;

  await createSearch(clients)("investing", signal);

  assert.equal(embedCalls[0].options.abortSignal, signal);
  assert.deepEqual(
    queries.map((q) => [q.call, q.signal === signal]),
    [
      ["rpc", true],
      ["from", true],
    ]
  );
});

test("search gives each Voyage AI call its own timeout and one retry", async () => {
  const { clients, embedCalls } = fakeClients();

  await createSearch(clients)("investing");

  assert.equal(embedCalls[0].options.timeoutInSeconds, PROVIDER_POLICY.voyage.timeoutMs / 1_000);
  assert.equal(embedCalls[0].options.maxRetries, PROVIDER_POLICY.voyage.maxRetries);
  assert.deepEqual(embedCalls[0].request, {
    model: "voyage-3-lite",
    input: ["Canadian financial product discovery request: investing"],
    inputType: "query",
  });
});

test("search keeps similarity order and drops non-Canadian products when any is Canadian", async () => {
  const { clients } = fakeClients();
  assert.deepEqual(await createSearch(clients)("banking"), [EQ]);

  const abroadOnly = fakeClients({ matches: [{ id: "us-bank" }], rows: [ABROAD] });
  assert.deepEqual(await createSearch(abroadOnly.clients)("banking"), [ABROAD]);
});

test("search returns nothing without a second query when nothing matches", async () => {
  const { clients, queries } = fakeClients({ matches: [] });
  assert.deepEqual(await createSearch(clients)("recipes"), []);
  assert.deepEqual(
    queries.map((q) => q.call),
    ["rpc"]
  );
});

test("search failures are tagged with the provider that failed", async () => {
  const voyageDown = fakeClients({ embedError: new Error("Status 429") });
  await assert.rejects(
    createSearch(voyageDown.clients)("investing"),
    (error) => error instanceof ProviderError && error.provider === "voyage"
  );

  const supabaseDown = fakeClients({ rpcError: { code: "57014", message: "timeout" } });
  await assert.rejects(
    createSearch(supabaseDown.clients)("investing"),
    (error) => error instanceof ProviderError && error.provider === "supabase"
  );
});

test("the Claude client is built with the request-time timeout and one retry", () => {
  const client = createAnthropicClient({ anthropicApiKey: "test-key-not-used" });
  assert.equal(client.timeout, PROVIDER_POLICY.anthropic.timeoutMs);
  assert.equal(client.maxRetries, PROVIDER_POLICY.anthropic.maxRetries);
});

test("each model call carries the request's abort signal; failures are tagged anthropic", async () => {
  const sent: unknown[] = [];
  const fake = {
    messages: {
      create: async (_params: unknown, options: unknown) => {
        sent.push(options);
        return reply([]);
      },
    },
  } as unknown as Pick<Anthropic, "messages">;
  const signal = new AbortController().signal;

  await createMessageWith(fake)({} as Anthropic.MessageCreateParamsNonStreaming, signal);
  assert.deepEqual(sent, [{ signal }]);

  const failing = {
    messages: {
      create: async () => {
        throw new Error("overloaded");
      },
    },
  } as unknown as Pick<Anthropic, "messages">;
  await assert.rejects(
    createMessageWith(failing)({} as Anthropic.MessageCreateParamsNonStreaming),
    (error) => error instanceof ProviderError && error.provider === "anthropic"
  );
});
