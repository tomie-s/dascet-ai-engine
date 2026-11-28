import Anthropic from "@anthropic-ai/sdk";
import { VoyageAIClient } from "voyageai";
import type { Config } from "../config.js";
import type { AgentDeps } from "./agent.js";
import { callProvider } from "./errors.js";
import { createSearch } from "./search.js";
import { createSupabaseClient } from "./supabase.js";
import { PROVIDER_POLICY } from "./timeouts.js";

/** The Claude client with the request-time limits in src/lib/timeouts.ts. */
export function createAnthropicClient(config: Pick<Config, "anthropicApiKey">): Anthropic {
  return new Anthropic({
    apiKey: config.anthropicApiKey,
    timeout: PROVIDER_POLICY.anthropic.timeoutMs,
    maxRetries: PROVIDER_POLICY.anthropic.maxRetries,
  });
}

/** Sends one model call with the request's abort signal; failures become ProviderError. */
export function createMessageWith(
  anthropic: Pick<Anthropic, "messages">
): AgentDeps["createMessage"] {
  return (params, signal) =>
    callProvider("anthropic", () => anthropic.messages.create(params, { signal }));
}

/**
 * The agent's live dependencies, built once from the validated config when the server
 * starts. Each client is created once and reused across requests.
 */
export function createServices(config: Config): AgentDeps {
  return {
    createMessage: createMessageWith(createAnthropicClient(config)),
    searchTools: createSearch({
      voyage: new VoyageAIClient({ apiKey: config.voyageApiKey }),
      supabase: createSupabaseClient(config.supabaseUrl, config.supabaseServiceRoleKey),
    }),
  };
}
