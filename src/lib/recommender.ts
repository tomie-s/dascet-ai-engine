import Anthropic from "@anthropic-ai/sdk";
import { VoyageAIClient } from "voyageai";
import { callProvider, ProviderError } from "./errors.js";
import {
  buildRecommendationPrompt,
  type PromptTool,
  RECOMMENDATION_SYSTEM_PROMPT,
} from "./prompt.js";
import { parseModelResponse } from "./recommendation-response.js";
import { supabase } from "./supabase.js";
import { PROVIDER_POLICY } from "./timeouts.js";

export type { Recommendation } from "./recommendation-response.js";

const MATCH_THRESHOLD = 0.45;
const MATCH_COUNT = 5;

export class NoMatchesError extends Error {
  constructor() {
    super("No matching products were found");
    this.name = "NoMatchesError";
  }
}

/**
 * Retrieves up to five catalogue products for a plain-language query, in
 * similarity order. When any match is available in Canada, only Canadian
 * products are returned. Returns an empty array when nothing matches.
 * `signal` stops the Voyage AI and Supabase calls when the request is cancelled
 * or out of time. Provider failures are thrown as ProviderError.
 */
export async function searchTools(query: string, signal?: AbortSignal): Promise<PromptTool[]> {
  const voyageApiKey = process.env.VOYAGE_API_KEY;
  if (!voyageApiKey) throw new Error("The Voyage AI API key is not configured");

  const voyage = new VoyageAIClient({ apiKey: voyageApiKey });
  const retrievalQuery = `Canadian financial product discovery request: ${query}`;
  const embeddingResponse = await callProvider("voyage", () =>
    voyage.embed(
      { model: "voyage-3-lite", input: [retrievalQuery], inputType: "query" },
      {
        abortSignal: signal,
        timeoutInSeconds: PROVIDER_POLICY.voyage.timeoutMs / 1_000,
        maxRetries: PROVIDER_POLICY.voyage.maxRetries,
      }
    )
  );
  const embedding = embeddingResponse.data?.[0]?.embedding;

  if (!embedding) {
    throw new ProviderError("voyage", new Error("Voyage AI did not return an embedding"));
  }

  let rpc = supabase.rpc("match_financial_tools", {
    query_embedding: embedding,
    match_threshold: MATCH_THRESHOLD,
    match_count: MATCH_COUNT,
  });
  if (signal) rpc = rpc.abortSignal(signal);
  const { data: matches, error: matchError } = await callProvider("supabase", async () => rpc);
  if (matchError) throw new ProviderError("supabase", matchError);

  const matchedIds: string[] = (matches ?? []).map((row: { id: string }) => row.id);
  if (matchedIds.length === 0) return [];

  let lookup = supabase
    .from("financial_tools")
    .select(
      "id, name, tagline, description, target_situations, key_features, experience_level, pricing_plain, canadian_available"
    )
    .in("id", matchedIds);
  if (signal) lookup = lookup.abortSignal(signal);
  const { data, error: selectError } = await callProvider("supabase", async () => lookup);
  if (selectError) throw new ProviderError("supabase", selectError);

  const fetchedTools = (data ?? []) as PromptTool[];
  const tools = matchedIds
    .map((id) => fetchedTools.find((tool) => tool.id === id))
    .filter((tool): tool is PromptTool => tool !== undefined);

  const canadianTools = tools.filter((tool) => tool.canadian_available);
  return canadianTools.length > 0 ? canadianTools : tools;
}

/** Single-shot recommender: the Phase 3 baseline the agent is compared against in Phase 6. */
export async function recommend(
  message: string
): Promise<import("./recommendation-response.js").Recommendation> {
  const voyageApiKey = process.env.VOYAGE_API_KEY;
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY;

  if (!voyageApiKey || !anthropicApiKey) {
    throw new Error("The AI provider API keys are not configured");
  }

  const promptTools = await searchTools(message);
  if (promptTools.length === 0) throw new NoMatchesError();

  const anthropic = new Anthropic({ apiKey: anthropicApiKey });
  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1024,
    temperature: 0,
    system: RECOMMENDATION_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildRecommendationPrompt(message, promptTools) }],
  });
  const rawText = response.content.find((block) => block.type === "text")?.text;

  if (!rawText) throw new Error("Claude did not return a text response");

  return parseModelResponse(rawText, promptTools);
}
