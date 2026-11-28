import assert from "node:assert/strict";
import test from "node:test";
import { parseModelResponse, validateRecommendation } from "../src/lib/recommendation-response.js";

const candidates = [
  { id: "one", name: "Product One" },
  { id: "two", name: "Product Two" },
];

const validResponse = {
  tools: [{ id: "one", name: "Product One", why: "Relevant context." }],
  explanation: "Options to explore.",
};

test("accepts a valid candidate-bound response", () => {
  assert.deepEqual(parseModelResponse(JSON.stringify(validResponse), candidates), validResponse);
});

test("tolerates an unnecessary JSON markdown fence", () => {
  const raw = `\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\``;
  assert.deepEqual(parseModelResponse(raw, candidates), validResponse);
});

test("rejects hallucinated products and changed names", () => {
  const outsider = {
    ...validResponse,
    tools: [{ id: "three", name: "Product Three", why: "Not retrieved." }],
  };
  const renamed = {
    ...validResponse,
    tools: [{ id: "one", name: "Wrong Name", why: "Changed name." }],
  };

  assert.throws(
    () => parseModelResponse(JSON.stringify(outsider), candidates),
    /outside the candidate list/
  );
  assert.throws(
    () => parseModelResponse(JSON.stringify(renamed), candidates),
    /outside the candidate list/
  );
});

test("rejects duplicate products", () => {
  const duplicate = {
    ...validResponse,
    tools: [validResponse.tools[0], validResponse.tools[0]],
  };

  assert.throws(
    () => parseModelResponse(JSON.stringify(duplicate), candidates),
    /same product more than once/
  );
});

test("rejects malformed model output", () => {
  assert.throws(() => parseModelResponse("not JSON", candidates));
  assert.throws(() =>
    parseModelResponse(JSON.stringify({ tools: [], explanation: "" }), candidates)
  );
});

test("rejects whitespace-only why and explanation", () => {
  const blankWhy = { ...validResponse, tools: [{ ...validResponse.tools[0], why: "   " }] };
  const blankExplanation = { ...validResponse, explanation: " \n\t " };

  assert.throws(() => parseModelResponse(JSON.stringify(blankWhy), candidates));
  assert.throws(() => parseModelResponse(JSON.stringify(blankExplanation), candidates));
});

test("the Canada-only rule applies to the whole candidate pool", () => {
  const pool = [
    { id: "one", name: "Product One", canadian_available: true },
    { id: "abroad", name: "Abroad", canadian_available: false },
  ];
  const abroad = { id: "abroad", name: "Abroad", why: "Elsewhere." };

  const mixed = { ...validResponse, tools: [validResponse.tools[0], abroad] };
  assert.throws(() => validateRecommendation(mixed, pool), /unavailable in Canada/);
  assert.throws(
    () => validateRecommendation({ ...validResponse, tools: [abroad] }, pool),
    /unavailable in Canada/
  );
  assert.deepEqual(validateRecommendation(validResponse, pool), validResponse);

  // Only non-Canadian candidates: the fallback is allowed.
  const abroadOnly = [pool[1]];
  assert.deepEqual(
    validateRecommendation({ ...validResponse, tools: [abroad] }, abroadOnly).tools,
    [abroad]
  );
});
