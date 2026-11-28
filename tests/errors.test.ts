import assert from "node:assert/strict";
import test from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { callProvider, errorLogFields, ProviderError } from "../src/lib/errors.js";

const SENTINEL = "sentinel-user-text-and-sk-ant-key";

test("callProvider wraps any failure with the provider's name and keeps the cause", async () => {
  const original = new Error(SENTINEL);
  const error = await callProvider("voyage", async () => {
    throw original;
  }).catch((caught: unknown) => caught);

  assert.ok(error instanceof ProviderError);
  assert.equal(error.provider, "voyage");
  assert.equal(error.cause, original);
  assert.ok(!error.message.includes(SENTINEL));
});

test("callProvider does not wrap an error twice", async () => {
  const inner = new ProviderError("supabase", new Error("x"));
  const error = await callProvider("anthropic", async () => {
    throw inner;
  }).catch((caught: unknown) => caught);
  assert.equal(error, inner);
});

test("provider errors log their class, status, type, and request ID, never text or headers", () => {
  const apiError = Anthropic.APIError.generate(
    429,
    { type: "error", error: { type: "rate_limit_error", message: SENTINEL } },
    SENTINEL,
    new Headers({ "x-api-key": SENTINEL, "request-id": "req_abc-1" })
  );
  Object.assign(apiError, { request: { body: SENTINEL } });

  const fields = errorLogFields(new ProviderError("anthropic", apiError));

  assert.deepEqual(fields, {
    provider: "anthropic",
    error: "RateLimitError",
    status: 429,
    type: "rate_limit_error",
    requestId: "req_abc-1",
  });
  assert.ok(!JSON.stringify(fields).includes(SENTINEL));
});

test("fields that do not look like identifiers are dropped", () => {
  const fake = Object.assign(new Error(SENTINEL), {
    status: "429 with text",
    code: `${SENTINEL} code`,
    requestID: `${SENTINEL} with spaces`,
    error: { error: { type: `Not A Type ${SENTINEL}` } },
  });

  const fields = errorLogFields(new ProviderError("voyage", fake));

  assert.deepEqual(fields, { provider: "voyage", error: "Error" });
});

test("an application error logs its class and where it was thrown, not its message", () => {
  const fields = errorLogFields(new TypeError(SENTINEL));

  assert.equal(fields.error, "TypeError");
  assert.match(String(fields.at), /errors\.test\.ts/);
  assert.ok(!JSON.stringify(fields).includes(SENTINEL));
});

test("a thrown non-error logs only its type", () => {
  assert.deepEqual(errorLogFields(SENTINEL), { error: "string" });
  assert.deepEqual(errorLogFields(undefined), { error: "undefined" });
});
