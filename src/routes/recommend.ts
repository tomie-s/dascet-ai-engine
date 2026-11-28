import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  AgentError,
  type AgentResult,
  newRunStats,
  type RunStats,
  runAgent,
  type Turn,
  turnsSchema,
} from "../lib/agent.js";
import {
  errorLogFields,
  type LogFields,
  ProviderError,
  UNEXPECTED_ERROR_MESSAGE,
} from "../lib/errors.js";
import { REQUEST_BUDGET_MS } from "../lib/timeouts.js";

const requestSchema = z.object({ turns: turnsSchema });

export const INVALID_REQUEST_MESSAGE =
  "Request body must contain 1 to 3 turns that alternate between user and assistant, " +
  "start and end with the user, and keep user messages between 1 and 2,000 characters " +
  "and assistant turns to one question of up to 200 characters.";

/** The largest valid body is about 13 KB (3-byte characters at every limit); anything over this is rejected unread. */
export const MAX_BODY_BYTES = 16 * 1_024;

export const BODY_TOO_LARGE_MESSAGE = "Request body is too large.";
export const PROVIDER_FAILURE_MESSAGE = "The recommendation could not be generated.";
export const TIMEOUT_MESSAGE = "The recommendation took too long. Try again.";

/** nginx's "client closed request": logged when the client disconnects; nobody receives it. */
export const CLIENT_CLOSED_STATUS = 499;

export type RunContext = { signal: AbortSignal; stats: RunStats };
export type RunAgentFn = (turns: Turn[], context: RunContext) => Promise<AgentResult>;

export type RecommendRouteOptions = { budgetMs?: number };

type Failure = { status: 502 | 504 | typeof CLIENT_CLOSED_STATUS; category: string };

/**
 * How a failed run is reported, or undefined for an application fault (a 500). Categories:
 * timeout (504), cancelled, anthropic / voyage / supabase (502), agent_exhausted (502).
 */
function classify(error: unknown, client: AbortSignal, deadline: AbortSignal): Failure | undefined {
  // Checked first: an abort surfaces as whatever the interrupted SDK call threw.
  if (deadline.aborted) return { status: 504, category: "timeout" };
  if (client.aborted) return { status: CLIENT_CLOSED_STATUS, category: "cancelled" };
  if (error instanceof ProviderError) return { status: 502, category: error.provider };
  if (error instanceof AgentError) return { status: 502, category: "agent_exhausted" };
  return undefined;
}

/**
 * The agent is injectable so tests can exercise every response path without paid calls.
 * EVAL_INCLUDE_USAGE=1 adds per-run token counts to each response for local evaluation
 * runs; production leaves it unset. Each request has one time budget (REQUEST_BUDGET_MS);
 * the agent gets a signal that aborts when the budget runs out or the client disconnects.
 */
export function createRecommendRoute(
  runAgentFn: RunAgentFn = (turns, { signal, stats }) =>
    runAgent(turns, undefined, {
      includeUsage: process.env.EVAL_INCLUDE_USAGE === "1",
      signal,
      stats,
    }),
  { budgetMs = REQUEST_BUDGET_MS }: RecommendRouteOptions = {}
) {
  const route = new Hono();

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (context) => context.json({ error: BODY_TOO_LARGE_MESSAGE }, 413),
  });

  route.post("/", limitBody, async (context) => {
    const body: unknown = await context.req.json().catch(() => null);
    const parsed = requestSchema.safeParse(body);

    if (!parsed.success) {
      return context.json({ error: INVALID_REQUEST_MESSAGE }, 400);
    }

    const start = performance.now();
    const client = context.req.raw.signal;
    const deadline = AbortSignal.timeout(budgetMs);
    const stats = newRunStats();
    // Counts, timings, and allowlisted error fields only: never conversation text.
    const log = (status: number, outcome: string, extra: LogFields = {}) => ({
      ...stats,
      status,
      outcome,
      durationMs: Math.round(performance.now() - start),
      ...extra,
    });

    try {
      const result = await runAgentFn(parsed.data.turns, {
        signal: AbortSignal.any([client, deadline]),
        stats,
      });
      console.log("Recommendation request", log(200, stats.outcome));
      return context.json(result);
    } catch (error) {
      const failure = classify(error, client, deadline);
      if (!failure) {
        // An application fault, not a provider failure: the same generic 500 as app.onError.
        console.error("Recommendation request", log(500, "unexpected", errorLogFields(error)));
        return context.json({ error: UNEXPECTED_ERROR_MESSAGE }, 500);
      }
      console.error(
        "Recommendation request",
        log(failure.status, failure.category, errorLogFields(error))
      );
      if (failure.status === CLIENT_CLOSED_STATUS) {
        return new Response(null, { status: CLIENT_CLOSED_STATUS });
      }
      return context.json(
        { error: failure.status === 504 ? TIMEOUT_MESSAGE : PROVIDER_FAILURE_MESSAGE },
        failure.status
      );
    }
  });

  return route;
}

export const recommendRoute = createRecommendRoute();
