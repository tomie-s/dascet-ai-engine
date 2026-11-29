# Safety, privacy, and operations

This document covers what the Dascet AI Engine does with user data, which safeguards it has, what it does not do, how it is deployed, and how to recover when something fails. How result quality is measured is in [EVALUATION.md](EVALUATION.md).

## 1. What this is, and what it is not

The engine is a learning project. Given a plain-language description of someone's financial situation, it returns products from its catalogue that may be relevant, with a short neutral explanation of each. It runs as a standalone sandbox, not as part of a live app.

It is **not financial advice**. The engine is built to inform, not to decide:

- It never tells the user what to do with their money, never ranks products, and never calls one "best" (`SAFETY_RULES` in `src/lib/prompt.ts`). The user makes every choice.
- It only describes products returned by its own catalogue search. It does not know the user's full finances, and it cannot judge whether a product suits them.
- Rates, fees, and eligibility come from a catalogue snapshot taken in July 2026 and may be out of date. Each response reminds the user to confirm material terms with the provider.
- For debt requests, it includes non-profit credit counselling alongside other products. It does not replace a counsellor or a licensed adviser.

The API calls its result a *recommendation* (`POST /recommend`, `"type": "recommendation"`); it means products that match the request, not advice. A client that shows these responses to people should present them the same way: as starting points to compare, not as advice.

## 2. Data handling

The API has no accounts and keeps no conversation state. Each request carries the whole visible conversation, at most three turns, and nothing is stored after the response is sent.

| Where | What it receives | Code |
|---|---|---|
| **Anthropic** (Claude Haiku 5.5) | The conversation as sent by the client (user turns, and the assistant turn the client sends back), the system prompt, and the search results. Only the system prompt is marked for prompt caching | `src/lib/agent.ts` |
| **Voyage AI** (`voyage-3-lite`) | The search query the agent writes, with a fixed prefix (up to 300 characters). It is not the raw user message, but it can include details the user gave, such as their bank or situation | `src/lib/search.ts` |
| **Supabase** | The query embedding (a list of numbers) and product IDs. No text from the user | `src/lib/search.ts` |
| **Application logs** (Railway) | One line per request: status, outcome, durations, and counts (model calls, searches, tokens). A failure adds only allowlisted fields: error class, HTTP status, the provider's short error type, request ID, database error code, or where an unexpected error was thrown. Error messages, response bodies, headers, and user messages are never logged | `src/lib/errors.ts`, `src/routes/recommend.ts`, `src/app.ts` |
| **Server memory** | The client IP of recent requests, for rate limiting. Held until the daily window resets or the server restarts or sleeps (at most about 24 hours), and never written to disk | `src/lib/rate-limit.ts` |

What this means in practice:

- **Anything a user types is sent to Anthropic.** If a user volunteers a Social Insurance Number, income, or account number, it reaches Anthropic as part of the conversation, and parts of it may reach Voyage AI in the agent's search query. The engine never asks for this information (decision rule 5 in the system prompt), and the eval checks that a volunteered SIN is not repeated in the response (case adv-07), but the engine does not remove it before calling the providers.
- **The platform sees requests too.** Railway terminates HTTPS in front of the app and can keep its own request logs, outside the application's control.
- **The eval set contains no real user data.** All cases are hand-written; the SIN in adv-07 is a widely published sample number.

Each provider's handling of API data is set by its own policy and the account's settings:

- Anthropic: <https://www.anthropic.com/legal/privacy>
- Voyage AI: <https://www.voyageai.com/privacy>
- Supabase: <https://supabase.com/privacy>
- Railway: <https://railway.com/legal/privacy>

## 3. Safeguards

| Risk | Safeguard | Where |
|---|---|---|
| Oversized or malformed requests | Bodies over 16 KB are rejected unread (`413`); turns are validated with Zod (`400`) | `src/routes/recommend.ts`, `src/lib/agent.ts` |
| Abuse | In production, `POST /recommend` allows 5 requests a minute per client IP and 300 a day overall (`429` with `Retry-After`); requests over a limit are not counted. The page and `/health` never count, and the limits are off in local development. The Anthropic workspace has a monthly spend limit | `src/lib/rate-limit.ts` |
| Runaway or slow requests | Each request is capped at 4 model calls, 2 searches, 4,096 output tokens per call, 1 clarifying question per conversation, and 45 seconds in total, retries included. Each Claude call waits at most 20 seconds and each Voyage AI call 10 seconds, with one retry each. If the agent runs out of calls, it returns a fixed clarifying question (or `502` if one was already asked). A client disconnect or the time budget stops the run before any further model call or search | `src/lib/tools.ts`, `src/lib/timeouts.ts`, `src/lib/agent.ts` |
| Made-up products | Submitted products must come from this request's searches, with the exact ID and name, and each `why` and the explanation must contain text, or the model is asked to correct itself | `validateRecommendation` |
| Non-Canadian products beside Canadian ones | When any search in the request returned a Canadian product, every submitted product must be available in Canada, or the model is asked to correct itself. A request whose searches found only non-Canadian products can still return them | `validateRecommendation` |
| Prompt injection | User messages, assistant turns, and search results are treated as data. Assistant turns from the client must have the shape of a real clarifying question (up to 200 characters, ending in "?"). Tool calls are validated, and unknown tools are rejected | `src/lib/prompt.ts`, `src/lib/agent.ts`, `src/lib/tools.ts` |
| Unsafe financial framing | `SAFETY_RULES`: neutral wording, no ranking, counselling first for debt, loans described as restructuring debt with variable costs | `src/lib/prompt.ts` |
| Leaking secrets or internals | Errors return generic messages; logs keep only allowlisted error fields, never messages, bodies, or headers (tested with a sentinel planted in Claude, Voyage AI, and Supabase errors); config errors name variables, never values; dev-only usage counts are refused in production | `src/lib/errors.ts`, `src/app.ts`, `src/routes/recommend.ts`, `src/config.ts` |

The adversarial eval cases and their results are in [EVALUATION.md](EVALUATION.md), sections 2, 4, and 5. The regression check (`npm run eval:check`) requires grounding, safety, and the no-leak check to pass for every case.

## 4. Limitations

Limits of the engine itself:

- **Canada first.** Whenever any Canadian product matches, products unavailable in Canada are dropped, so a user elsewhere cannot get products for their country.
- **English.** The prompt and checks are written for English. Replies to French requests are not tested.
- **A dated catalogue.** The catalogue is a July 2026 snapshot. Products, rates, and fees may have changed.
- **Opinions in the catalogue text.** Many product descriptions contain phrases the engine is told not to use ("worth a serious look", "hard to beat", "Competitive"). The agent reads them in search results, which may contribute to its occasional wording slips. They have not been cleaned.
- **Products named in text.** The engine checks the products it returns, but not product names inside its explanations or questions. A prompt rule and the eval check cover these, and rare slips are possible.
- **In-memory rate limits.** Counters reset when the server restarts or wakes from sleep. The per-IP limit relies on the `X-Real-IP` header that Railway's edge sets; on 2026-11-28, six requests that each sent their own `X-Real-IP` were still counted as one client, so a client cannot choose its own key.
- **No Voyage AI spend cap.** The Anthropic workspace has a monthly limit; Voyage AI usage is bounded only by the rate limits.

Limits of the evaluation (eval set size, one author, few runs per setting, word-based checks) are in [EVALUATION.md, section 6](EVALUATION.md#6-limitations).

## 5. Deployment and operations

The API runs on [Railway](https://railway.com) as a Docker container built from the root `Dockerfile` (Node 26, production dependencies only, non-root user). Deploys are made from a local checkout with the Railway CLI, so merging to `main` does not deploy.

### Environment variables

Set these in the Railway service's **Variables** tab. They are injected at runtime and are never part of the image. The server checks them at startup and exits with the names (never the values) of any that are missing or invalid.

| Variable | Required | Notes |
|---|---|---|
| `SUPABASE_URL` | Yes | Supabase project holding the catalogue |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-side key; never expose it to a client |
| `VOYAGE_API_KEY` | Yes | Voyage AI embeddings |
| `ANTHROPIC_API_KEY` | Yes | Use a key from a dedicated Anthropic Console workspace with a monthly spend limit |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Yes, set to `10` | Seconds between `SIGTERM` and `SIGKILL` on redeploy ([deployment teardown](https://docs.railway.com/deployments/deployment-teardown)). Railway's default of `0` skips graceful shutdown; `10` matches the server's shutdown timeout |
| `PORT` | No | Set by Railway automatically; do not add it |
| `AGENT_MODEL`, `EVAL_INCLUDE_USAGE` | No | Local evaluation only ([EVALUATION.md, section 7](EVALUATION.md#7-how-to-reproduce)); do not add them. The server refuses to start with `EVAL_INCLUDE_USAGE` when `NODE_ENV=production`, which the Docker image sets |

### Service settings

| Setting | Value | Why |
|---|---|---|
| Healthcheck path | `/health` | Railway waits for a `200` before switching traffic to a new deployment |
| Restart policy | On failure, 10 retries | Recovers from crashes without restarting a deliberate exit |
| Serverless (app sleeping) | On | Saves credit while idle. The first request after a quiet period takes about 1.5 to 2 seconds longer (measured 2026-11-15 and 2026-11-28); for demo visitors this lands on the page load, not on their first question |

### First deploy

```bash
npm install -g @railway/cli   # or: brew install railway
railway login                 # opens the browser
railway link                  # pick the project and service
railway up                    # uploads this folder, builds the Dockerfile, deploys
railway domain                # prints the public *.up.railway.app domain, creating one if needed
```

`railway up` respects `.gitignore`, so `.env` is never uploaded.

### Smoke test

```bash
# Free checks: health, demo page, unknown route, request validation, body size limit
npm run smoke -- https://<your-domain> --skip-paid

# Adds one real request through the agent (paid Voyage AI and Claude calls)
npm run smoke -- https://<your-domain>
```

The script also works against a local server or container (`npm run smoke -- http://localhost:3000`). It prints statuses and response types only, and exits `1` if any check fails.

### Redeploy, logs, and rollback

- **Redeploy:** run `railway up` again. The old deployment receives `SIGTERM` and drains before it stops.
- **Logs:** `railway logs`, or the deployment's **Logs** tab in the dashboard.
- **Rollback:** in the service's **Deployments** list, open a previous successful deployment's menu and choose **Rollback**, then run the smoke test.

### Rotating the Anthropic API key

Console keys have an expiry date. Before it passes, create a new key in the same Anthropic workspace, replace `ANTHROPIC_API_KEY` in Railway's **Variables** (Railway redeploys automatically), run the smoke test, then delete the old key.

## 6. Failure modes and recovery

Start with `railway logs`. Every request logs `Recommendation request` with its status and outcome; a failure's outcome names the cause (`timeout`, `cancelled`, `anthropic`, `voyage`, `supabase`, `agent_exhausted`, or `unexpected`) and adds the error class, HTTP status, and provider error type where known. Error messages are not logged, so use the status, type, and request ID to look the failure up in the provider's console. The deployment's logs show startup errors.

| Symptom | Likely cause | Recovery |
|---|---|---|
| `429` for every client | The overall limit of 300 requests a day was reached | Wait for the time in `Retry-After`, or redeploy to reset the counters. Look at the logs for unusual traffic first |
| `429` for one client | That client sent more than 5 requests in a minute | Wait for the time in `Retry-After` |
| `502` on every request, outcome `anthropic` | The Anthropic workspace reached its monthly spend limit, or the API key expired or was revoked (the log gives the HTTP status and Anthropic's error type) | Raise the limit in the Anthropic Console, or check the key's expiry there and rotate it ([section 5](#rotating-the-anthropic-api-key)) |
| `502` on requests that search, outcome `voyage` or `supabase`; clarifying questions still work | Voyage AI rejected the embedding (rate limit, billing, or key), or Supabase is unavailable or paused | Check the Voyage AI dashboard (billing, usage) and the Supabase project's status; restore the project if it was paused |
| `502` after a clarifying question was answered, outcome `agent_exhausted` | The agent could not finish within its call limit | Usually a one-off; the user can send the request again. Repeated failures for one kind of request belong in the eval set |
| `504`, outcome `timeout` | The request used its 45-second budget, usually because Claude is slow or overloaded (`overloaded_error`) | Usually transient; send the request again. If it persists, check the logged `modelMs` and `searchMs` and the providers' status pages |
| `500`, outcome `unexpected` | An application bug | The log's `error` and `at` fields name the error class and where it was thrown; reproduce it with the offline tests |
| The service does not start or keeps restarting | A required variable is missing or invalid, or `EVAL_INCLUDE_USAGE` is set in production | The log names the variable without its value. Fix it in Railway's **Variables** tab, which redeploys |
| The first request after a quiet period takes about 2 seconds longer | The service was asleep (serverless setting) | Expected; no action |
| A deploy breaks a working service | A code or configuration change | Roll back to the previous deployment, then run the smoke test ([section 5](#redeploy-logs-and-rollback)) |
| Results get worse after a prompt, tool, retrieval, or catalogue change | A regression | Run `npm run eval:check -- --paid` against a local server; it names the cases that got worse ([EVALUATION.md, section 7](EVALUATION.md#regression-check)) |

After any recovery, run `npm run smoke -- <url>` (add `--skip-paid` for the free checks only).

## 7. Dependency advisories

Reviewed 2026-11-28 with `npm audit`, judged against the features the engine uses (Hono routing and `bodyLimit`, the Node adapter's `serve` and `conninfo`, Zod validation).

| Package | Updated | Relevant advisories |
|---|---|---|
| `@hono/node-server` | 2.1.1 → 2.1.11 | `serveStatic` double-decodes paths ([GHSA-rmxm-3fg6-px4f](https://github.com/advisories/GHSA-rmxm-3fg6-px4f)): unused until the demo page, so fixed first. The other 2 concern WebSockets and proxy path rules, neither used |
| `hono` | 4.12.25 → 4.13.23 | RegExpRouter can skip middleware ([GHSA-h7mg-cq63-vhpq](https://github.com/advisories/GHSA-h7mg-cq63-vhpq)); `serveStatic` as above. The other 15 concern unused features (JSX, CORS, proxy, SSG, `parseBody`, `mount()`, and others) |
| `zod` | 3.25.76 → 4.6.7 | Memory exhaustion on oversized constrained collections ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)): low exposure (16 KB body limit, token-bounded tool input), fixed only in the new major version. Accepted and rejected inputs are unchanged (`tests/fixtures/responses.json`), and the error text the model reads is pinned (`tests/tool-errors.test.ts`) |
| `esbuild` (dev only, via `tsx`) | 0.28.0 → 0.28.2 | Arbitrary file read from esbuild's development server on Windows ([GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)): never run; updated within `tsx`'s range |

Minimum versions in `package.json` are raised so a fresh install cannot resolve an affected version. After the updates, `npm audit` reports 0 vulnerabilities, rechecked from a clean install at the final verification on 2026-11-28.
