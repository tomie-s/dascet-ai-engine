import type { SupabaseClient } from "@supabase/supabase-js";
import type { VoyageAIClient } from "voyageai";
import { callProvider, ProviderError } from "./errors.js";
import type { PromptTool } from "./prompt.js";
import { PROVIDER_POLICY } from "./timeouts.js";

const MATCH_THRESHOLD = 0.45;
const MATCH_COUNT = 5;

export type SearchClients = {
  voyage: Pick<VoyageAIClient, "embed">;
  supabase: SupabaseClient;
};

export type SearchTools = (query: string, signal?: AbortSignal) => Promise<PromptTool[]>;

/**
 * Catalogue search for the agent's search_tools tool, using clients built once from the
 * validated config (src/lib/services.ts).
 *
 * Retrieves up to five catalogue products for a plain-language query, in similarity
 * order. When any match is available in Canada, only Canadian products are returned.
 * Returns an empty array when nothing matches. `signal` stops the Voyage AI and Supabase
 * calls when the request is cancelled or out of time. Provider failures are thrown as
 * ProviderError.
 */
export function createSearch({ voyage, supabase }: SearchClients): SearchTools {
  return async function searchTools(query, signal) {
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
  };
}
