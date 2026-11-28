/**
 * Time limits for one POST /recommend request. The whole request has one budget; every
 * provider call also gets the request's abort signal, so the budget or a client disconnect
 * stops work in progress, and the agent starts no new step after either.
 *
 * Retries are counted honestly: each of the agent's at most 4 model calls is up to
 * 2 Anthropic attempts, and each of its at most 2 searches is up to 2 Voyage AI attempts
 * plus 2 Supabase queries. The request budget caps the total regardless.
 */
export const REQUEST_BUDGET_MS = 45_000;

export const PROVIDER_POLICY = {
  anthropic: { timeoutMs: 20_000, maxRetries: 1 },
  voyage: { timeoutMs: 10_000, maxRetries: 1 },
} as const;
