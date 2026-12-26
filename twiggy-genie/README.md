# Twiggy Genie

Order food from any MCP-capable assistant, or from Twiggy's own chat. TypeScript, Express, SQLite,
the official MCP TypeScript SDK and any OpenAI-compatible LLM.

Hinglish step-by-step setup: [RUN_GUIDE.md](RUN_GUIDE.md) · Design: [ARCHITECTURE.md](ARCHITECTURE.md)

## Quick start

Needs Node 22.13+.

```bash
npm ci
cp .env.example .env   # optional: add LLM_API_KEY
npm start              # http://localhost:3000
npm test
npm run eval
```

The database is created and seeded from `data/` on first start. Without `LLM_API_KEY`, Genie uses a
deterministic offline planner over the same MCP tools.

## Get a test token

```bash
curl -X POST http://localhost:3000/api/eval/token -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```
Or `npm run token -- --diet veg --allergens peanut --city Bengaluru`. Signed-in web users can also use
**Copy MCP token**.

## Connect an MCP client

Endpoint: `http://localhost:3000/mcp` (Streamable HTTP), header `Authorization: Bearer <token>`.

**Cursor** (`~/.cursor/mcp.json`)
```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer tw_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)
```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer tw_..." }
    }
  }
}
```

**MCP Inspector**: `npx @modelcontextprotocol/inspector`, choose Streamable HTTP and add the header.

## MCP tools

| Tool | Does |
|---|---|
| `search_restaurants` | Filters: query, cuisine, category, veg, price, rating, ETA, spice |
| `get_menu` | Menu limited to what the user can eat |
| `add_to_cart` | Add, set quantity, remove (`mode:"set", quantity:0`) |
| `view_cart` | Lines, total, ETA, warnings |
| `preview_order` | Validates and returns a `confirmation_id` |
| `place_order` | Needs a valid, unexpired, unused `confirmation_id` |
| `track_order` / `cancel_order` | Status history / cancel while PLACED or ACCEPTED |

All tools declare input and output schemas.

## REST API

`POST /api/auth/signup|login|logout` · `GET|PUT /api/me` · `GET /api/restaurants` ·
`GET /api/restaurants/:id/menu` · `GET|DELETE /api/cart` · `POST /api/cart/items` ·
`POST /api/orders/preview` · `POST|GET /api/orders` · `GET /api/orders/:id` ·
`POST /api/orders/:id/cancel` · `GET /api/events` (SSE) · `POST /api/chat` (SSE) · `POST /api/group` ·
`GET /api/group/:code` · `POST /api/group/:code/items` · `GET /health`

## Features against the brief

| Item | Where |
|---|---|
| M1 auth and profile | `services/auth.ts` |
| M2 commerce API, ETA, lifecycle, closed restaurants | `services/`, `domain/delivery.ts` |
| M3 MCP server | `mcp/server.ts` |
| M4 Genie: multi-turn, one clarifying question, preview then "yes" | `agent/` |
| M5 guardrails in code | `domain/guardrails.ts`, `services/orders.ts` |
| M6 evals | `evals/run.ts` |
| G1 streaming and tool trace | `/api/chat`, `web/app.js` |
| G2 preference memory | "my usual" and the greeting |
| G3 live tracking | `/api/events` |
| Bonus: voice (Chrome/Edge), Hinglish, group orders, time-of-day suggestions | `web/`, `agent/`, `services/group.ts` |

## Eval results

`npm run eval` starts the real server, creates a user per intent through `/api/eval/token`, chats with
Genie over HTTP, replies "yes" to previews, and checks carts and orders against the raw files in `data/`.
The clock is fixed at 1 pm IST. Full table: [evals/results-rules.md](evals/results-rules.md).

| Metric | Value |
|---|---|
| Agent mode | offline rules planner (no model) |
| Intents run | 40 |
| Task success | 40/40 (100.0%) |
| Requests the dataset cannot satisfy in that city | 11 (ids 3, 5, 12, 15, 19, 20, 26, 29, 33, 34, 40); a pass means the agent said so and stayed within the rules |
| Success on satisfiable requests only | 29/29 |
| Constraint violations | 0 |
| Average tool calls per intent | 3.00 |
| Average latency per intent | 23 ms |
| p95 latency per intent | 40 ms |
| Total tokens | 0 |
| Total cost (USD) | 0.00000 |

**Read these numbers with care.**
- They are for the **offline rules planner**, not an LLM. Latency has no model time and cost is zero.
  The planner was developed while looking at these intents, so this is not a measure of unseen phrasing.
- 11 of the 40 requests cannot be met from the dataset in that city (for example, no biryani in Pune or
  Delhi, no safe vegetarian dessert in Mumbai or Hyderabad). There a pass means Genie said so, added
  nothing unsafe and, where an order was expected, completed it with an alternative the simulated user chose.
  For the ₹2,000 intent the simulated user raises the quantity if the alternative is cheaper.
- To measure a model, set `LLM_API_KEY` and the two price variables and run `npm run eval`
  (`evals/results-llm.md`).

## Deployment

`Dockerfile` and `render.yaml` are included (Render: New → Blueprint). `GET /health` is the health check.
Free hosts have temporary disks, so data resets on restart; mount a volume and set `DB_PATH` to keep it.

## Configuration

See [.env.example](.env.example).
