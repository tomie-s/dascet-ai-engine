# Dascet AI Engine

A learning project: an AI product recommendation engine built for Dascet, a Canadian fintech product in development that aims to help young Canadians understand and compare financial products. The engine runs on its own as a standalone sandbox, not as part of a live app. It describes products a user may want to compare; it does not give financial advice or tell anyone what to choose.

**[Try the demo](#demo)** · **[Examples](examples/README.md)** · **[Architecture](#architecture)** · **[Evaluation results →](EVALUATION.md)** · **[Safety, privacy, and operations →](SAFETY.md)** · **[Build status](#build-status)**

## What This Is

Dascet's catalogue holds 200+ curated financial products. This engine lets a user describe their financial situation in plain language and returns the most relevant products — not by keyword matching, but by semantic understanding.

It uses embeddings, vector search, and an LLM reasoning layer to bridge the gap between "I have credit card debt and no savings" and the right set of products to explore.

The engine uses its own Supabase database with a July 2026 snapshot of that catalogue, so it runs independently of Dascet. The catalogue is private and is not part of this repository (see [Running it yourself](#running-it-yourself)).

## Demo

The API serves a one-page demo at `/`: describe a money situation, answer the agent's question if it asks one, and see which products it found, each with the agent's reason and its catalogue ID. Two example prompts show both paths: "I want to start investing" goes straight to a recommendation, and "Help me with my money." gets a clarifying question first.

The page is plain HTML, CSS, and JavaScript in `public/`, served by the same Hono app as the API. Because it shares the API's origin, there is no CORS setup, no second host, and no extra configuration: deploying the API deploys the page. It sends a strict Content-Security-Policy, renders model text as text only, and shows friendly messages for rate limits (it tells the per-visitor limit from the daily cap by `Retry-After`), timeouts, and provider failures.

**Live demo: <https://dascet-ai-engine-production.up.railway.app/>**. It is limited to 5 questions a minute per visitor and 300 a day in total, so it can show "try again tomorrow" late in a busy day. The first visit after a quiet period takes a second or two longer while the service wakes up.

A short recording of the clarify-then-recommend flow, for when the demo has reached its daily limit:

https://github.com/user-attachments/assets/ab14b4d7-0455-4562-b91b-a035238b7a37

## What I'm Learning

This project is a hands-on learning exercise covering:

- **Embeddings** — converting text into vectors for semantic similarity search
- **RAG (Retrieval-Augmented Generation)** — retrieving relevant context before generating a response
- **Prompt Engineering** — writing structured, reliable prompts for consistent LLM output
- **Agentic Workflows** — multi-step reasoning with tool use and clarifying questions
- **Deployment & MLOps** — shipping and observing a real AI API
- **Evaluation** — measuring whether the system is actually working well
- **Governance & Security** — rate limiting, prompt injection defence, safe AI output

## Architecture

```mermaid
flowchart TD
    page["Demo page or API client"] -->|"POST /recommend with the whole conversation"| limit["Rate limit<br/>5 a minute per client, 300 a day"]
    limit --> check["Request validation<br/>16 KB, 1 to 3 turns"]
    check --> agent{"Agent loop: Claude Haiku 5.5<br/>at most 4 calls, 45 seconds"}
    agent -->|search_tools| search["Voyage AI embedding, then pgvector search in Supabase<br/>top 5, Canadian products first"]
    search -->|"results as data"| agent
    agent -->|ask_clarifying_question| question["Clarifying question"]
    agent -->|submit_recommendation| ground["Grounding check<br/>only products this run's searches returned"]
    ground -->|"rejected: the model corrects itself"| agent
    ground --> answer["Recommendation"]
```

Each request runs a bounded loop. Claude chooses one of three tools; the code validates every tool call, runs searches on the server, and accepts a recommendation only if every product came from this request's own searches with its exact ID and name. Nothing is stored between requests: the client sends the visible conversation each time, and the assistant turn it sends back is validated like user input.

| Decision | Why | Trade-off |
|---|---|---|
| A bounded agent with three tools, not a single prompt | It can ask when a request is vague and write its own search query when the user's words miss ([EVALUATION.md, section 5](EVALUATION.md#5-failure-analysis)) | More model calls per request, so hard limits on calls, searches, tokens, and time |
| Claude Haiku 5.5 | Claude Sonnet 5.5 scored about the same at about 16 times the cost ([EVALUATION.md, section 4](EVALUATION.md#4-results)) | Occasional wording slips, caught by the eval checks |
| The client holds the conversation | No user data is stored, and there is nothing to expire or leak later | The client could forge the assistant turn, so it must look like a real clarifying question ([SAFETY.md, section 3](SAFETY.md#3-safeguards)) |
| Canadian products first | The catalogue and its audience are Canadian | A user outside Canada cannot get products for their country ([SAFETY.md, section 4](SAFETY.md#4-limitations)) |
| Deterministic eval checks, no LLM judge | Free to rerun, the same result every time, and easy to inspect | Word matching misses meaning ([EVALUATION.md, section 6](EVALUATION.md#6-limitations)) |
| In-memory rate limits and a spend-capped Anthropic workspace | No extra infrastructure | Counters reset when the server restarts or sleeps |
| The demo page served by the API | One URL, no CORS, and the page deploys with the API | The page is as simple as possible: no build step or framework |

## Tech Stack

| Layer | Technology |
|---|---|
| Language | TypeScript |
| API | Hono |
| Demo UI | Plain HTML, CSS, and JavaScript, served by the API (`public/`) |
| Embeddings | Voyage AI `voyage-3-lite` |
| LLM | Anthropic Claude Haiku 5.5 (agent) |
| Vector Store | Supabase + pgvector |
| Validation | Zod |
| Deployment | Railway |
| Evaluation | Python 3.12+ with pytest and httpx (`evals/`) |
| CI | GitHub Actions, offline checks only |

## Project Structure

```
.github/workflows/    # CI: offline checks only (no secrets, database, or paid calls)
evals/                # Python evaluation harness, eval set, and results (see EVALUATION.md)
examples/             # Example requests and recorded responses (see examples/README.md)
experiments/          # Phase 1–3 learning scripts and the single-shot baseline (not production code)
scripts/              # Smoke test, Phase 1–2 database checks, and embedding refresh
src/
├── config.ts         # The only place the server reads the environment (validated)
├── lib/
│   ├── agent.ts      # Bounded agent loop
│   ├── search.ts     # Catalogue search (Voyage AI embedding + pgvector)
│   ├── services.ts   # Builds the Claude, Voyage AI, and Supabase clients once from config
│   └── ...           # Tools, prompts, validation, errors, time limits, rate limits
├── routes/           # Hono API route handlers
└── server.ts         # API entry point: config, then services, then the app
public/               # The demo page, served at /
supabase/migrations/  # Schema and catalogue-correction migrations (no product data)
```

`src/server.ts` is the one place the app is assembled. It validates the
environment once (`loadConfig`), builds each provider client once
(`createServices`), and passes them to the agent; the routes and agent take
their dependencies as arguments. Importing any module creates no client and
needs no credentials, so `npm test` runs with fakes and no `.env`.

## Running it yourself

The offline tests need nothing but Node:

```bash
npm install
npm test   # prompts, config, API, agent loop, provider wiring, and the demo page, all faked
```

Running the engine for real needs API keys and a product catalogue. **The catalogue is private and is not included.** The migrations in `supabase/migrations/` create the schema, the `financial_tools` table and the `match_financial_tools` search function, and correct a few named rows of the private snapshot. They add no products. To run against your own data:

1. Create a Supabase project and run `202607220001_create_financial_tools.sql` in its SQL editor.
2. Load your own rows into `financial_tools` (the columns are in that migration), with `status` set to `approved`.
3. Skip the later migrations: they correct specific products in the private catalogue, matched by name, and are not needed for your own rows.
4. Copy `.env.example` to `.env`, fill in the keys, and run `npm run embed:missing` (paid Voyage AI calls) to embed every approved row that has no embedding.
5. Start the API with `npm run dev` and send one of the [examples](examples/README.md).

`npm run test:phase1-2` and the eval set's labels (`npm run eval`, `npm run eval:check`) assume the private 210-row catalogue, so they fail on other data. Without a catalogue, try the engine through the [demo](#demo).

Other commands, once `.env` and a catalogue are in place:

```bash
# Run an experiment script
npm run experiment experiments/01-embed-one-tool.ts

# Run the read-only Phase 1–2 regression suite
npm run test:phase1-2

# Run everything: the database checks plus the offline suite
npm run test:all

# Start the recommendation API on http://localhost:3000
npm run dev

# In another terminal, request a recommendation (makes paid Voyage AI and Claude calls)
curl -X POST http://localhost:3000/recommend \
  -H 'content-type: application/json' \
  -d '{"turns":[{"role":"user","content":"I am new to investing and want to start small"}]}'
```

The Phase 1–2 database checks verify catalogue integrity, embedding coverage
and dimensions, and pgvector retrieval against the private catalogue, without
making paid embedding or LLM calls.

Code quality uses Biome:

| Command | Purpose |
| --- | --- |
| `npm run lint:check` | Check lint rules without changing files |
| `npm run lint` | Apply safe lint fixes |
| `npm run format:check` | Check formatting without changing files |
| `npm run format` | Format files |
| `npm run fix:check` | Check lint, formatting, and import organization |
| `npm run lint:fix` | Apply safe fixes, formatting, and import organization |
| `npm run staged` | Apply Biome fixes to staged files |
| `npm run type-check` | Run all TypeScript checks (alias for `typecheck`) |

## API

The server validates its configuration at startup and exits with a list of
missing or invalid variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`VOYAGE_API_KEY`, `ANTHROPIC_API_KEY`, optional `PORT`).

### `GET /`

Serves the [demo page](#demo) and its files (`/app.js`, `/demo.js`, `/styles.css`), with `Cache-Control: no-cache` so a deploy shows at once.

### `GET /health`

Returns `200` `{"status":"ok"}`.

### `POST /recommend`

Recommendations come from a bounded agent loop. Claude
(`claude-haiku-5-5`) decides whether to search the catalogue, ask one
clarifying question, or recommend, using exactly three tools:

| Tool | What it does |
|---|---|
| `search_tools` | Vector search over the catalogue (up to five products; only Canadian-available ones when any match) |
| `ask_clarifying_question` | Asks the user one short question, with optional choices. Ends the run |
| `submit_recommendation` | Returns products found by this run's searches (only Canadian-available ones when any search returned one). Ends the run |

Every tool call is validated in code: unknown tools, invalid input, and
products that weren't returned by a search are rejected, and the model is
asked to correct itself.

**Limits per request:** at most 4 model calls, 2 searches, 4,096 output
tokens per call, 1 clarifying question per conversation, and 45 seconds in
total (in the Completion check, 43 requests took a median of 5.2 seconds and
at most 10.5). If the agent can't finish within its calls, it returns a fixed
clarifying question instead (or a `502` if one was already asked). Each
Claude call waits at most 20 seconds and is retried once; each Voyage AI
embedding waits at most 10 seconds and is retried once. The 45-second budget
caps everything, including retries, and a client that disconnects stops the
run: no further model call or search starts.

Request body (JSON): the visible conversation so far, as 1–3 turns that
alternate between `user` and `assistant` and start and end with the user.
User turns are 1–2,000 characters. An assistant turn must be a clarifying
question like the API's own: up to 200 characters, ending in "?". The client
sends assistant turns, so they are treated as untrusted, like user turns.

```json
{ "turns": [{ "role": "user", "content": "help me with money" }] }
```

The server keeps no conversation state. To answer a clarifying question,
send the whole conversation back:

```json
{
  "turns": [
    { "role": "user", "content": "help me with money" },
    { "role": "assistant", "content": "What would you like help with?" },
    { "role": "user", "content": "Investing" }
  ]
}
```

Only text is accepted from the client. Searches run on the server on every
request, and client-supplied products or tool results are ignored.

Success (`200`) is one of two shapes, told apart by `type`:

```json
{
  "type": "recommendation",
  "tools": [
    { "id": "<catalogue id>", "name": "<product name>", "why": "<reason it may be relevant>" }
  ],
  "explanation": "<overall summary>"
}
```

```json
{
  "type": "clarification",
  "question": "What would you like help with?",
  "choices": ["Saving", "Investing", "Paying down debt", "Building credit", "Budgeting"]
}
```

`choices` is optional (2–5 short options).

Errors are always JSON in the form `{"error": "<message>"}`:

| Status | When |
|---|---|
| `400` | The body is missing or malformed, or `turns` breaks the rules above |
| `404` | The route doesn't exist |
| `413` | The body is over 16 KB. It is rejected before being parsed |
| `429` | A rate limit was reached (see below). The `Retry-After` header gives the seconds to wait |
| `500` | An unexpected server error |
| `502` | A provider (Voyage AI, Supabase, Claude) failed, or the agent couldn't finish after a clarification |
| `504` | The request took longer than 45 seconds. Sending it again usually works |

Error details are never returned. Each request logs one line,
`Recommendation request`, with its status, outcome (`recommendation`,
`clarification`, `fallback`, `refusal`, `timeout`, `cancelled`, `anthropic`,
`voyage`, `supabase`, `agent_exhausted`, or `unexpected`), total time, time
spent in model calls and searches, and counts (model calls, searches, input,
output, and cache tokens). Failures add only allowlisted fields: the error
class, HTTP status, the provider's short error type, request ID, database
error code, or, for an unexpected error, where it was thrown. Error messages,
response bodies, headers, and the user's messages are never logged, because
provider errors can contain request text.

**Rate limits** (production only, `POST /recommend` only; other methods, the
page, and `/health` never count): 5 requests a minute per client IP, and 300 a
day across all clients as a spend backstop. Requests over a limit are not
counted. The client IP comes from the `X-Real-IP` header that Railway's edge
sets; on 2026-11-28, requests that sent their own `X-Real-IP` were still
counted as one client, so a client cannot change its key. The counters are kept in memory, so
they reset when the server restarts or wakes from sleep. They are off in
local development so evaluation runs are not limited.

When the server is started with `EVAL_INCLUDE_USAGE=1` (local evaluation
only), each response from a finished run also includes a `usage` object with
the model and the same counts. Production never sets it.

## Deployment

The API runs on [Railway](https://railway.com) as a Docker container built
from the root `Dockerfile` (Node 26, production dependencies only, non-root
user). Deploys are made from a local checkout with the Railway CLI.

### Environment variables

Set these in the Railway service's **Variables** tab. They are injected at
runtime and are never part of the image.

| Variable | Required | Notes |
|---|---|---|
| `SUPABASE_URL` | Yes | Supabase project holding the catalogue |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-side key; never expose to a client |
| `VOYAGE_API_KEY` | Yes | Voyage AI embeddings |
| `ANTHROPIC_API_KEY` | Yes | Use a key from a dedicated Anthropic Console workspace with a monthly spend limit |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Yes, set to `10` | Seconds between `SIGTERM` and `SIGKILL` on redeploy. Railway's default is `0`, which skips graceful shutdown; `10` matches the server's shutdown timeout |
| `PORT` | No | Set by Railway automatically; do not add it |
| `AGENT_MODEL` | No | Local evaluation only; overrides the agent model (default `claude-haiku-5-5`). Do not add it |
| `EVAL_INCLUDE_USAGE` | No | Local evaluation only; `1` adds token counts to `/recommend` responses. Do not add it: the server refuses to start with it when `NODE_ENV=production`, which the Docker image sets |

### Service settings

| Setting | Value | Why |
|---|---|---|
| Healthcheck path | `/health` | Railway waits for a `200` before switching traffic to a new deployment |
| Restart policy | On failure, 10 retries | Recovers from crashes without restarting a deliberate exit |
| Serverless (app sleeping) | On | Saves credit while idle. The first request after a quiet period takes about 1.5 to 2 seconds longer (measured 2026-11-15 and 2026-11-28), well within the smoke test's 10-second timeout. For demo visitors this lands on the page load, not on their first question |

Draining time is set with the `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`
variable above ([deployment teardown](https://docs.railway.com/deployments/deployment-teardown)).

### First deploy

```bash
npm install -g @railway/cli   # or: brew install railway
railway login                 # opens the browser
railway link                  # pick the project and service
railway up                    # uploads this folder, builds the Dockerfile, deploys
```

Then run `railway domain` to generate the public `*.up.railway.app` domain
(it creates one if none exists, otherwise prints the existing one).
`railway up` respects `.gitignore`, so `.env` is never uploaded.

### Smoke test

```bash
# Free checks: health, demo page, unknown route, request validation, body size limit
npm run smoke -- https://<your-domain> --skip-paid

# Adds one real recommendation request (paid Voyage AI and Claude calls)
npm run smoke -- https://<your-domain>
```

The same script works against a local server or container
(`npm run smoke -- http://localhost:3000`). It prints statuses and response
types only and exits `1` if any check fails.

### Redeploy, logs, and rollback

- **Redeploy:** run `railway up` again. The old deployment receives `SIGTERM`
  and drains before it stops.
- **Logs:** `railway logs`, or the deployment's **Logs** tab in the dashboard.
- **Rollback:** in the service's **Deployments** list, open a previous
  successful deployment's menu and choose **Rollback**. Then run the smoke test.
- **Troubleshooting:** common failures (`429` for everyone, `502` on every
  request, a service that will not start) and how to recover are in
  [SAFETY.md, section 5](SAFETY.md#5-failure-modes-and-recovery).

### Rotating the Anthropic API key

Console keys have an expiry date. Before it passes: create a new key in the
same Anthropic workspace, replace `ANTHROPIC_API_KEY` in Railway's
**Variables** (Railway redeploys automatically), run the smoke test, then
delete the old key.

## Evaluation

Retrieval and recommendation quality are measured separately against 43 hand-written requests (`evals/cases.jsonl`), including 7 adversarial ones (prompt injection, a forged assistant turn, prompt extraction, pressure to decide or rank, and a volunteered SIN). Deterministic checks are the main signal, with no LLM judge. End-to-end figures are the mean of three runs:

| Measure | Before Phase 6 tuning | After |
|---|---|---|
| Responses that follow the wording rules | 0.65 | 0.95 |
| Retrieval: an expected product in the top 5 (user's own words) | 0.79 | 0.89 |
| End to end: an expected product returned | 0.95 | 0.95 |
| Grounded in the catalogue, valid schema, safety checks | 1.0 | 1.0 |
| Adversarial cases passing every hard check (Phase 7) | — | 21/21 |

A full 43-request run costs about US$0.035 on Claude Haiku 5.5. Claude Sonnet 5.5 scored about the same at about 16 times the cost per request, so the agent stays on Haiku. The method, every experiment, the failure analysis, and the known limitations are in [EVALUATION.md](EVALUATION.md).

Before changing prompts, tool descriptions, retrieval settings, or catalogue text, run the regression check. It exits with an error and names the cases that got worse when a score drops below the accepted reference:

```bash
npm run eval:setup            # once
npm run eval:check            # free: retrieval and harness checks
npm run eval:check -- --paid  # also one end-to-end run against `npm run dev` (paid, about US$0.035)
```

CI (`.github/workflows/ci.yml`) runs on every push to `main` and every pull
request, with no secrets: typecheck, Biome, `npm test`, and the offline part of
the eval harness (`npm run eval:offline`). The regression check, the smoke
test, and anything that reads Supabase or calls Claude or Voyage AI stay manual,
so paid calls are always an explicit step.

## Build Status

✅ **Phases 1–7 complete** — embeddings and vector search, prompt engineering, the agentic API, deployment, evaluation, and governance and security

✅ **Completion phase complete** (2026-11-28) — review fixes, a time budget and cancellation per request, simplified configuration with offline CI, dependency updates (`npm audit`: 0 vulnerabilities), the [live demo](https://dascet-ai-engine-production.up.railway.app/), and this documentation. Final check: the deployed API passed the full smoke test, and a paid run of all 43 eval cases passed the regression check with 0 regressions ([EVALUATION.md](EVALUATION.md#completion-check-2026-11-28))

---

Built by [Tomi Salami](https://tomisalami.netlify.app) as part of a self-directed structured AI engineering learning program.
