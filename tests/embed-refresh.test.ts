import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BATCH_PAUSE_MS,
  EMBEDDING_DIMENSION,
  type EmbeddingItem,
  exitCode,
  MAX_ATTEMPTS,
  orderedVectors,
  type RefreshDeps,
  refreshEmbeddings,
  summaryLines,
  type Tool,
} from "../scripts/embed-refresh.js";

/** Fake Voyage AI and Supabase: no network, no database writes, no waiting. */

const tool = (n: number): Tool => ({
  id: `tool-${n}`,
  name: `Tool ${n}`,
  tagline: "A tagline",
  description: null,
  category: [],
  target_situations: [],
  key_features: [],
  experience_level: null,
  pricing_model: null,
  pricing_plain: null,
  canadian_available: true,
});

const vector = (value: number) => new Array(EMBEDDING_DIMENSION).fill(value);

/** A correct response: one vector per text, each filled with its own index. */
const goodResponse = (texts: string[]): EmbeddingItem[] =>
  texts.map((_, index) => ({ index, embedding: vector(index) }));

function fakes(
  tools: Tool[],
  embed: RefreshDeps["embed"],
  failUpdatesFor: string[] = []
): { deps: RefreshDeps; stored: Map<string, number[]>; sleeps: number[]; embedCalls: number } {
  const state = { stored: new Map<string, number[]>(), sleeps: [] as number[], embedCalls: 0 };
  const deps: RefreshDeps = {
    fetchMissing: async () => tools.filter((t) => !state.stored.has(t.id)),
    embed: async (texts) => {
      state.embedCalls++;
      return embed(texts);
    },
    update: async (id, embedding) => {
      if (failUpdatesFor.includes(id)) throw new Error("update rejected");
      state.stored.set(id, embedding);
    },
    sleep: async (ms) => {
      state.sleeps.push(ms);
    },
    log: () => {},
  };
  return {
    deps,
    stored: state.stored,
    sleeps: state.sleeps,
    get embedCalls() {
      return state.embedCalls;
    },
  };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => tool(i + 1));

test("a complete success stores every product and exits 0", async () => {
  const fake = fakes(range(12), async (texts) => goodResponse(texts));
  const summary = await refreshEmbeddings(fake.deps);
  assert.deepEqual(summary, { found: 12, embedded: 12, failed: [] });
  assert.equal(exitCode(summary), 0);
  assert.equal(fake.stored.size, 12);
  assert.deepEqual(fake.sleeps, [BATCH_PAUSE_MS]); // one pause between the two batches
});

test("a re-run with nothing missing does no work and exits 0", async () => {
  const fake = fakes([], async () => assert.fail("no embedding call expected"));
  const summary = await refreshEmbeddings(fake.deps);
  assert.deepEqual(summary, { found: 0, embedded: 0, failed: [] });
  assert.equal(exitCode(summary), 0);
  assert.deepEqual(summaryLines(summary), ["No approved products are missing an embedding."]);
});

test("a total failure stores nothing, exits 1, and stops after the retry limit", async () => {
  const fake = fakes(range(3), async () => {
    throw new Error("Voyage unavailable");
  });
  const summary = await refreshEmbeddings(fake.deps);
  assert.equal(summary.embedded, 0);
  assert.equal(summary.failed.length, 3);
  assert.match(summary.failed[0].reason, /embedding failed: Voyage unavailable/);
  assert.equal(exitCode(summary), 1);
  assert.equal(fake.stored.size, 0);
  assert.equal(fake.embedCalls, MAX_ATTEMPTS);
  assert.deepEqual(fake.sleeps, [BATCH_PAUSE_MS, BATCH_PAUSE_MS * 2]); // backoff between attempts
});

test("a failed batch still pauses before the next batch", async () => {
  let call = 0;
  const fake = fakes(range(12), async (texts) => {
    call++;
    if (call <= MAX_ATTEMPTS) throw new Error("rate limited");
    return goodResponse(texts);
  });
  const summary = await refreshEmbeddings(fake.deps);
  assert.equal(summary.embedded, 2); // the second batch has 2 products
  assert.equal(summary.failed.length, 10);
  assert.equal(exitCode(summary), 1);
  assert.deepEqual(fake.sleeps, [BATCH_PAUSE_MS, BATCH_PAUSE_MS * 2, BATCH_PAUSE_MS]);
});

test("a transient failure is retried and then succeeds", async () => {
  let call = 0;
  const fake = fakes(range(2), async (texts) => {
    call++;
    if (call === 1) throw new Error("timeout");
    return goodResponse(texts);
  });
  const summary = await refreshEmbeddings(fake.deps);
  assert.deepEqual(summary, { found: 2, embedded: 2, failed: [] });
});

test("a partial update failure exits 1 and a re-run retries only the missing product", async () => {
  const tools = range(3);
  const first = fakes(tools, async (texts) => goodResponse(texts), ["tool-2"]);
  const summary = await refreshEmbeddings(first.deps);
  assert.equal(summary.embedded, 2);
  assert.deepEqual(summary.failed, [{ name: "Tool 2", reason: "update failed: update rejected" }]);
  assert.equal(exitCode(summary), 1);

  // The re-run sees only what is still missing.
  let texts: string[] = [];
  const rerun = fakes(tools, async (input) => {
    texts = input;
    return goodResponse(input);
  });
  for (const [id, embedding] of first.stored) rerun.stored.set(id, embedding);
  const second = await refreshEmbeddings(rerun.deps);
  assert.deepEqual(second, { found: 1, embedded: 1, failed: [] });
  assert.equal(texts.length, 1);
  assert.match(texts[0], /^Name: Tool 2\n/);
});

test("out-of-order vectors are stored by their index, not their position", async () => {
  const fake = fakes(range(3), async (texts) => goodResponse(texts).reverse());
  await refreshEmbeddings(fake.deps);
  assert.equal(fake.stored.get("tool-1")?.[0], 0);
  assert.equal(fake.stored.get("tool-2")?.[0], 1);
  assert.equal(fake.stored.get("tool-3")?.[0], 2);
});

test("a missing vector fails the whole batch without storing any of it", async () => {
  const fake = fakes(range(3), async (texts) => goodResponse(texts).slice(1));
  const summary = await refreshEmbeddings(fake.deps);
  assert.equal(summary.embedded, 0);
  assert.equal(fake.stored.size, 0);
  assert.match(summary.failed[0].reason, /expected 3 embeddings, got 2/);
});

test("orderedVectors rejects responses that do not match the inputs", () => {
  const good = goodResponse(["a", "b"]);
  assert.deepEqual(orderedVectors(good, 2), [vector(0), vector(1)]);

  const cases: [string, EmbeddingItem[] | undefined, RegExp][] = [
    ["no data", undefined, /expected 2 embeddings, got 0/],
    ["too many", goodResponse(["a", "b", "c"]), /expected 2 embeddings, got 3/],
    ["missing index", [{ embedding: vector(0) }, good[1]], /index undefined is outside/],
    ["index out of range", [good[0], { index: 2, embedding: vector(1) }], /index 2 is outside/],
    ["duplicate index", [good[0], { index: 0, embedding: vector(1) }], /index 0 appears twice/],
    [
      "wrong dimension",
      [good[0], { index: 1, embedding: [1, 2, 3] }],
      /has 3 numbers, expected 512/,
    ],
    ["missing vector", [good[0], { index: 1 }], /has 0 numbers/],
    [
      "not finite",
      [good[0], { index: 1, embedding: [...vector(1).slice(1), Number.NaN] }],
      /not a finite number/,
    ],
  ];
  for (const [name, items, error] of cases) {
    assert.throws(() => orderedVectors(items, 2), error, name);
  }
});
