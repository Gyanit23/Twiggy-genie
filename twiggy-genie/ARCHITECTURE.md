# Architecture

```
 Browser (web/)                 Claude Desktop / Cursor / Inspector
   | chat (SSE), cart, orders          |
   v                                   | Streamable HTTP + Bearer token
 Express app (src/app.ts) ---- Genie (src/agent) ----> /mcp (src/mcp)
   |  REST commerce API                                  |
   +----------------------> services (auth, catalog, cart, orders, group)
                                   |            |
                              domain rules    SQLite  <--- seeded from data/
                                              ^
                                    order simulator (1 s tick)
```

One Node process serves all three pieces. Genie does not call the services for actions: it is an MCP
client of the same `/mcp` endpoint that external assistants use, with the user's own token.

## Where each rule is enforced

| Rule | Place | Why there |
|---|---|---|
| Diet and allergens | `domain/guardrails.ts`, called by search, menu, add, preview, place | Holds for web, REST and every MCP client |
| Rules can only get stricter | `mergeConstraints` | A tool argument or model output cannot loosen the profile |
| Closed restaurant | `cart.add`, `orders.preview/place` | Re-checked at order time |
| Confirmation id | `orders.place` | Single use, expires, bound to user, cart, prices, address and restrictions |
| Above ₹2,000 | `orders.place` | The first call returns a new id and never orders |
| "yes" before ordering | `agent/genie.ts` | `place_order` is not offered to the model; code calls it after an affirmative message |
| Per-user isolation | every query filters by `user_id` | No tool takes a user id or an address |
| Injected restaurant text | `db.ts` sanitises on load; descriptions are never returned by any tool or API | Text that is never sent cannot be obeyed |

## Data model

`users` 1-n `tokens`; `users` 1-1 `carts` 1-n `cart_items`; `users` 1-n `confirmations` 1-1 `orders`
1-n `order_items`, `order_events`; `users` 1-n `groups`; `restaurants` 1-n `dishes`.

## Agent

Each turn: `understand()` extracts stated rules in code, then either the LLM tool loop (`llm.ts`) or the
offline planner (`planner.ts`) builds the cart, then code previews any changed cart. Stated rules are
injected into every tool call by `Genie.guard`.

## Decisions and limits

- **SQLite (`node:sqlite`)**: no database server or native build. Data access is inside `services/`,
  so moving to Postgres is contained there.
- **Passwords**: scrypt with a random salt. **Tokens**: 256-bit random, only the SHA-256 is stored, 30 days.
- **Stateless MCP**: a new server per request, so no session is shared between users.
- **ETA**: straight-line distance x 1.3 at 25 km/h, plus the dish prep time. A cart uses its slowest dish.
- **Dish categories** (dessert, light, chinese, side) are derived from dish names; the dataset has none.
- **External MCP clients**: the server guarantees a preview before an order, but it cannot prove that a
  third-party assistant showed it to a human. Such clients should keep tool approval on for `place_order`.
- **Single instance**: chat sessions, SSE listeners and rate limits live in memory.
- **Offline planner**: keyword based (English and common Hinglish). A model handles free phrasing better.
- `/api/eval/token` is unauthenticated because the test contract requires it. Disable it outside grading
  with `EVAL_TOKEN_ENABLED=false`.
