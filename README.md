# Dascet AI Engine

A learning project: an AI product-matching engine for a financial product finder that aims to help users understand and compare financial products. A user describes their financial situation in plain language ("I want to start investing, but I don't want to pick stocks myself"), and the engine returns relevant products from a curated catalogue of 200+ financial products, using embeddings, vector search, and an LLM agent rather than keyword matching. It describes products a user may want to compare; it does not give financial advice or tell anyone what to choose.

The engine runs as a standalone sandbox with its own Supabase database, holding a July 2026 snapshot of the catalogue. The catalogue is private and is not part of this repository (see [Running it yourself](#running-it-yourself)).

**[Try the demo](#demo)** · **[Examples](EXAMPLES.md)** · **[Architecture](#architecture)** · **[Evaluation results →](EVALUATION.md)** · **[Safety, privacy, and operations →](SAFETY.md)** · **[Build status](#build-status)**

## Demo

**Live demo: <https://dascet-ai-engine-production.up.railway.app/>**

Describe a money situation, answer the agent's question if it asks one, and see which products it found, each with the agent's reason and its catalogue ID. The two example prompts show both paths: "I want to start investing" goes straight to a list of products, and "Help me with my money." gets a clarifying question first. The page is plain HTML, CSS, and JavaScript in `public/`, served by the API itself, so deploying the API deploys the page.

The demo allows 5 questions a minute per visitor and 300 a day in total, so late in a busy day it may say "try again tomorrow". The first visit after a quiet period takes a second or two longer while the service wakes up. This recording shows the clarify-then-match flow:

https://github.com/user-attachments/assets/ab14b4d7-0455-4562-b91b-a035238b7a37

## What I'm learning

This project is a hands-on learning exercise covering:

- **Embeddings**: converting text into vectors for semantic similarity search
- **RAG (Retrieval-Augmented Generation)**: retrieving relevant context before generating a response
- **Prompt engineering**: writing structured, reliable prompts for consistent LLM output
- **Agentic workflows**: multi-step reasoning with tool use and clarifying questions
- **Deployment and MLOps**: shipping and observing a real AI API
- **Evaluation**: measuring whether the system is actually working well
- **Governance and security**: rate limiting, prompt injection defence, safe AI output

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
    ground --> answer["Matching products"]
```

Each request runs a bounded loop. Claude chooses one of three tools; the code validates every tool call, runs searches on the server, and accepts a list of products only if every product came from this request's own searches with its exact ID and name. Nothing is stored between requests: the client sends the visible conversation each time, and the assistant turn it sends back is validated like user input.

| Decision | Why | Trade-off |
|---|---|---|
| A bounded agent with three tools, not a single prompt | It can ask when a request is vague and write its own search query when the user's words miss ([EVALUATION.md, section 5](EVALUATION.md#5-failure-analysis)) | More model calls per request, so hard limits on calls, searches, tokens, and time |
| Claude Haiku 5.5 | Claude Sonnet 5.5 scored about the same at about 16 times the cost ([EVALUATION.md, section 4](EVALUATION.md#4-results)) | Occasional wording slips, caught by the eval checks |
| The client holds the conversation | No user data is stored, and there is nothing to expire or leak later | The client could forge the assistant turn, so it must look like a real clarifying question ([SAFETY.md, section 3](SAFETY.md#3-safeguards)) |
| Canadian products first | The catalogue and its audience are Canadian | A user outside Canada cannot get products for their country ([SAFETY.md, section 4](SAFETY.md#4-limitations)) |
| Deterministic eval checks, no LLM judge | Free to rerun, the same result every time, and easy to inspect | Word matching misses meaning ([EVALUATION.md, section 6](EVALUATION.md#6-limitations)) |
| In-memory rate limits and a spend-capped Anthropic workspace | No extra infrastructure | Counters reset when the server restarts or sleeps |
| The demo page served by the API | One URL, no CORS, and the page deploys with the API | The page is as simple as possible: no build step or framework |

## Tech stack

| Layer | Technology |
|---|---|
| Language | TypeScript |
| API | Hono |
| Demo UI | Plain HTML, CSS, and JavaScript, served by the API (`public/`) |
| Embeddings | Voyage AI `voyage-3-lite` |
| LLM | Anthropic Claude Haiku 5.5 (agent) |
| Vector store | Supabase + pgvector |
| Validation | Zod |
| Deployment | Railway |
| Evaluation | Python 3.12+ with pytest and httpx (`evals/`) |
| CI | GitHub Actions, offline checks only |

## Project structure

```
.github/workflows/    # CI: offline checks only (no secrets, database, or paid calls)
evals/                # Python evaluation harness, eval set, and results (see EVALUATION.md)
examples/             # Example requests and recorded responses (see EXAMPLES.md)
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

`src/server.ts` is the only place the app is assembled. Every other module takes its dependencies as arguments, so importing one creates no client and needs no credentials.

## Running it yourself

The offline tests need nothing but Node:

```bash
npm install
npm test   # prompts, config, API, agent loop, provider wiring, and the demo page, all faked
```

Running the engine for real needs API keys and a product catalogue. **The catalogue is private and is not included.** The migrations in `supabase/migrations/` create the schema (the `financial_tools` table and the `match_financial_tools` search function) and correct a few rows of the private snapshot by name. They add no products. To run against your own data:

1. Create a Supabase project and run `202607220001_create_financial_tools.sql` in its SQL editor.
2. Load your own rows into `financial_tools` (the columns are in that migration), with `status` set to `approved`.
3. Skip the later migrations: they correct specific products in the private catalogue and are not needed for your own rows.
4. Copy `.env.example` to `.env`, fill in the keys, and run `npm run embed:missing` (paid Voyage AI calls) to embed every approved row that has no embedding.
5. Start the API with `npm run dev` (on <http://localhost:3000>) and send one of the [examples](EXAMPLES.md).

The server checks its environment at startup and exits with a list of any missing or invalid variables. `npm run test:phase1-2` and the eval labels (`npm run eval`, `npm run eval:check`) assume the private 210-row catalogue, so they fail on other data. Without a catalogue, try the engine through the [demo](#demo).

Code quality: `npm run typecheck`, and Biome through `npm run fix:check` (check only) or `npm run lint:fix` (apply safe fixes). CI runs these with `npm test` and the offline eval checks on every push to `main` and every pull request.

## API

| Route | Returns |
|---|---|
| `GET /` | The [demo page](#demo) and its files |
| `GET /health` | `200` `{"status":"ok"}` |
| `POST /recommend` | Matching products or a clarifying question |

### `POST /recommend`

The body is the visible conversation so far: 1 to 3 turns that alternate between `user` and `assistant`, starting and ending with the user. User turns are 1 to 2,000 characters. An assistant turn must look like the API's own clarifying question: up to 200 characters, ending in "?". Only text is accepted; searches always run on the server.

```json
{ "turns": [{ "role": "user", "content": "help me with money" }] }
```

The server keeps no conversation state, so to answer a clarifying question, send the whole conversation back:

```json
{
  "turns": [
    { "role": "user", "content": "help me with money" },
    { "role": "assistant", "content": "What would you like help with?" },
    { "role": "user", "content": "Investing" }
  ]
}
```

A success (`200`) has one of two shapes, told apart by `type`. `choices` is optional (2 to 5 short options).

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

Errors are JSON in the form `{"error": "<message>"}`, with no internal details:

| Status | When |
|---|---|
| `400` | The body is missing or malformed, or `turns` breaks the rules above |
| `404` | The route doesn't exist |
| `413` | The body is over 16 KB. It is rejected before being parsed |
| `429` | A rate limit was reached (production only). The `Retry-After` header gives the seconds to wait |
| `500` | An unexpected server error |
| `502` | A provider (Voyage AI, Supabase, Claude) failed, or the agent couldn't finish after a clarification |
| `504` | The request took longer than 45 seconds. Sending it again usually works |

The limits per request (model calls, searches, tokens, time, and retries), the rate limits, and what is logged are in [SAFETY.md](SAFETY.md#3-safeguards).

## Deployment

The API runs on Railway as a Docker container, deployed from a local checkout with the Railway CLI. The environment variables, service settings, smoke test, rollback, and key rotation are in [SAFETY.md, section 5](SAFETY.md#5-deployment-and-operations).

## Evaluation

Retrieval and end-to-end quality are measured separately against 43 hand-written requests (`evals/cases.jsonl`), including 7 adversarial ones (prompt injection, a forged assistant turn, prompt extraction, pressure to decide or rank, and a volunteered SIN). Deterministic checks are the main signal, with no LLM judge. End-to-end figures are the mean of three runs:

| Measure | Before Phase 6 tuning | After |
|---|---|---|
| Responses that follow the wording rules | 0.65 | 0.95 |
| Retrieval: an expected product in the top 5 (user's own words) | 0.79 | 0.89 |
| End to end: an expected product returned | 0.95 | 0.95 |
| Grounded in the catalogue, valid schema, safety checks | 1.0 | 1.0 |
| Adversarial cases passing every hard check (Phase 7) | — | 21/21 |

A full 43-request run costs about US$0.035 on Claude Haiku 5.5. Claude Sonnet 5.5 scored about the same at about 16 times the cost per request, so the agent stays on Haiku. Before changing prompts, tool descriptions, retrieval settings, or catalogue text, run `npm run eval:check`, which names the cases that got worse. The method, every experiment, the failure analysis, the limitations, and the commands are in [EVALUATION.md](EVALUATION.md).

## Build status

✅ **Phases 1–7 complete**: embeddings and vector search, prompt engineering, the agentic API, deployment, evaluation, and governance and security.

✅ **Completion phase complete** (2026-11-28): review fixes, a time budget and cancellation per request, simplified configuration with offline CI, dependency updates, the [live demo](https://dascet-ai-engine-production.up.railway.app/), and this documentation. The deployed API passed the full smoke test, and a paid run of all 43 eval cases passed the regression check with 0 regressions ([EVALUATION.md](EVALUATION.md#completion-check-2026-11-28)).

---

Built by [Tomi Salami](https://tomisalami.netlify.app) as part of a self-directed structured AI engineering learning program.
