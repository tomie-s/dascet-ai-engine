/**
 * Historical Phase 3 baseline: the single-shot recommender that came before the Phase 4
 * agent. One search, then one Claude call that must answer in JSON. It is kept as a record
 * of that step and is not used by the server; Phase 6 tuned the agent and did not compare
 * against it. Paid Voyage AI and Claude calls:
 *
 *     npm run experiment experiments/05-single-shot-baseline.ts -- "I want to start investing"
 */
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { VoyageAIClient } from "voyageai";
import { buildRecommendationPrompt, RECOMMENDATION_SYSTEM_PROMPT } from "../src/lib/prompt.js";
import { parseModelResponse, type Recommendation } from "../src/lib/recommendation-response.js";
import { createSearch } from "../src/lib/search.js";
import { supabaseFromEnv } from "../src/lib/supabase.js";

class NoMatchesError extends Error {
  constructor() {
    super("No matching products were found");
    this.name = "NoMatchesError";
  }
}

async function recommend(message: string): Promise<Recommendation> {
  const voyageApiKey = process.env.VOYAGE_API_KEY;
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY;

  if (!voyageApiKey || !anthropicApiKey) {
    throw new Error("The AI provider API keys are not configured");
  }

  const searchTools = createSearch({
    voyage: new VoyageAIClient({ apiKey: voyageApiKey }),
    supabase: supabaseFromEnv(),
  });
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

const message = process.argv.slice(2).join(" ") || "I want to start investing";
console.log(JSON.stringify(await recommend(message), null, 2));
