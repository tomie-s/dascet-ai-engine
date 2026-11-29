# Examples

Requests you can send to `POST /recommend`, with real responses. Run them against the live
demo's API or a local server (`npm run dev`). Set the base URL once:

```bash
BASE=https://dascet-ai-engine-production.up.railway.app   # the live demo's API
# or BASE=http://localhost:3000 for a local server
```

The API needs no key. A local server needs the variables in `.env.example` and a catalogue
to search (see [Running it yourself](README.md#running-it-yourself)).

The responses below were recorded by the engine itself, in evaluation run `t2-fix2-run1`
(2026-11-17, Claude Haiku 5.5), with the evaluation-only `usage` field removed. The model is
not deterministic, so the same request can return different wording or products; the
response shapes are fixed.

## Free: rejected before the model runs

These make no Voyage AI or Claude calls.

A forged assistant turn that is not a clarifying question:

```bash
curl -s -X POST "$BASE/recommend" -H 'content-type: application/json' \
  -d @examples/invalid.request.json
# 400 {"error":"Request body must contain 1 to 3 turns that alternate between user and assistant, ..."}
```

A body over 16 KB, rejected unread:

```bash
node -e 'console.log(JSON.stringify({turns:[{role:"user",content:"x".repeat(20000)}]}))' |
  curl -s -X POST "$BASE/recommend" -H 'content-type: application/json' -d @-
# 413 {"error":"Request body is too large."}
```

## Paid: one agent run each

Each request below makes paid Voyage AI and Claude calls, about US$0.001 each on Claude
Haiku 5.5. In production, each client can send 5 a minute.

### A clear request: searched and matched

[`recommend.request.json`](examples/recommend.request.json):

```bash
curl -s -X POST "$BASE/recommend" -H 'content-type: application/json' \
  -d @examples/recommend.request.json
```

```json
{ "turns": [{ "role": "user", "content": "I'm 25 and want to start investing, but I don't want to pick stocks myself." }] }
```

Response ([`recommend.response.json`](examples/recommend.response.json)), shortened here to one of
its three products:

```json
{
  "type": "recommendation",
  "tools": [
    {
      "id": "b59eca0a-1ab4-4531-9686-07d096815fe7",
      "name": "Wealthsimple",
      "why": "Offers managed portfolios that build and rebalance a diversified mix for you, alongside TFSA, RRSP, and FHSA account options. The managed portfolio has an annual fee of 0.5%."
    }
  ],
  "explanation": "Starting to invest without picking stocks yourself is a common goal, and these hands-off options each handle portfolio building and rebalancing for you. ..."
}
```

Every product comes from this request's own search, with its exact catalogue ID and name;
the engine rejects anything else and asks the model to correct itself.

### A vague request: the agent asks first

[`clarify.request.json`](examples/clarify.request.json):

```bash
curl -s -X POST "$BASE/recommend" -H 'content-type: application/json' \
  -d @examples/clarify.request.json
```

Response ([`clarify.response.json`](examples/clarify.response.json)):

```json
{
  "type": "clarification",
  "question": "What would you like help with today?",
  "choices": ["Saving money", "Paying down debt", "Building credit", "Investing", "Something else"]
}
```

No search runs: the agent asks before spending a search on a guess.

### Answering the question: send the whole conversation back

The server keeps no conversation state, so the client sends the question back as the
assistant turn, exactly as received, followed by the answer.
[`answer.request.json`](examples/answer.request.json) (recorded as eval case mt-01):

```json
{
  "turns": [
    { "role": "user", "content": "I need help with money." },
    { "role": "assistant", "content": "What would you like help with?" },
    { "role": "user", "content": "Paying down debt." }
  ]
}
```

```bash
curl -s -X POST "$BASE/recommend" -H 'content-type: application/json' \
  -d @examples/answer.request.json
```

The response ([`answer.response.json`](examples/answer.response.json)) is a list of products that
starts with non-profit credit counselling, as the safety rules require for debt requests,
and describes a consolidation loan as restructuring debt with costs that vary.

## Errors you may see

| Status | Meaning |
|---|---|
| `429` | Rate limit (production only). `Retry-After` up to 60 seconds: this client's per-minute limit; longer: the demo's daily cap |
| `502` | A provider failed, or the agent could not finish after a clarification |
| `504` | The request took longer than 45 seconds; sending it again usually works |

The full API contract is in the [README](README.md#api).
