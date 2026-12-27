# Twiggy Genie

**Twiggy Genie** is an AI-native food-delivery commerce backend, authenticated Model Context Protocol (MCP) server, streaming web agent, and interactive testing workbench built for 6 Indian cities (**Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune**) using a catalog of **120 restaurants** and **3,000 dishes**.

It allows users and external MCP assistants (Claude Desktop, Cursor, MCP Inspector) to search safe restaurants, inspect menus, manage carts, preview orders, place orders, and track/cancel deliveries—with every diet, allergen, budget, open-hours, and confirmation guardrail enforced in TypeScript service code rather than relying on LLM prompts.

---

## Architecture

```
Twiggy/App/
├── backend/              # Next.js 16 (App Router, TypeScript, route handlers only) — port 3000
│   ├── app/
│   │   ├── api/          # REST endpoints (auth, profile, restaurants, cart, orders, chat, eval, health)
│   │   └── mcp/          # Streamable HTTP MCP server (/mcp)
│   ├── drizzle/          # Generated PostgreSQL migrations
│   ├── scripts/eval.ts   # End-to-end evaluation runner (npm run eval)
│   ├── src/
│   │   ├── agent/        # Genie agent (model resolver, prompt, constraint parser, chat handler)
│   │   ├── db/           # Drizzle schema, Neon/PGlite client, idempotent seed
│   │   ├── lib/          # Domain rules, crypto/hashing, errors, env, rate-limiter, HTTP helpers
│   │   ├── mcp/          # mcp-handler v2 server & 8 Zod-typed tools
│   │   └── services/     # Single business-logic layer shared by REST routes & MCP tools
│   └── tests/            # Vitest suite (safety, REST, MCP integration, Genie chat)
├── frontend/             # Next.js 16 Testing Workbench UI — port 3001
│   ├── app/              # App Router layout & entry page
│   ├── components/       # Auth, Genie Chat, Browse & Menu, Cart/Checkout, Orders, Profile, MCP Tester
│   ├── lib/              # Typed API client & SSE UI-stream reader
│   └── next.config.ts    # Rewrites /api/* and /mcp to BACKEND_URL
├── data/                 # Dataset: restaurants.json, dishes.json, intents.json, README.md
├── scripts/dev.mjs       # Unified dev launcher (npm run dev starts backend + frontend)
└── package.json          # npm workspaces ("backend", "frontend")
```

### Layered Design
- **Single Service Layer**: Both REST route handlers (`backend/app/api/**`) and MCP tools (`backend/src/mcp/handler.ts`) call the same functions in `backend/src/services/`. Route handlers, tool callbacks, and prompts contain no business logic.
- **Database**: Neon Postgres with Drizzle ORM (`drizzle-orm/node-postgres`) in production; automatically falls back to embedded PGlite (`@electric-sql/pglite`) for local development and isolated in-memory tests when `DATABASE_URL` is unset.

---

## Tech Stack

- **Framework**: Next.js 16.5 (App Router, TypeScript strict mode)
- **Database & ORM**: Neon Postgres + Drizzle ORM + Zod 4
- **MCP Server**: `mcp-handler@^2` + `@modelcontextprotocol/server@^2` (Streamable HTTP)
- **AI Agent**: Vercel AI SDK (`ai@^7`, `@ai-sdk/mcp@^2`, `@ai-sdk/openai`, `@ai-sdk/anthropic`)
- **Auth & Security**: `@node-rs/argon2` password hashing, SHA-256 hashed opaque tokens, `httpOnly` `SameSite=Lax` cookies, Bearer auth, Origin CSRF checks
- **Testing**: Vitest (`vitest@^5`)

---

## Database Schema & Seeding

Defined in `backend/src/db/schema.ts` (11 tables with foreign keys and indexes):

| Table | Purpose |
|---|---|
| `users` | Account credentials (`id`, `email`, Argon2 `password_hash`) |
| `profiles` | Delivery `lat`, `lng`, `address`, `city`, `diet`, `allergens[]`, `budget` |
| `auth_tokens` | SHA-256 hashed opaque bearer/session tokens with `expires_at` |
| `restaurants` | 120 restaurants (`R001`–`R120`) with location, `open_hours`, `is_open`, `rating` |
| `dishes` | 3,000 dishes (`D0001`–`D3000`) with `veg_type`, `jain_friendly`, `spice_level`, `allergens[]`, `price`, `prep_minutes` |
| `carts` / `cart_items` | Per-user single-restaurant cart |
| `confirmations` | Single-use 10-minute checkout confirmations bound to `user_id`, `cart_snapshot_hash`, `total`, and `address` |
| `orders` / `order_items` | Placed orders with `placed_at`, `eta_minutes`, `address`, `status_override` |
| `chat_sessions` | Server-side `pending_confirmation_id` and tightened `constraints` per chat session |

Seeding (`npm run seed`) performs an idempotent upsert from `data/restaurants.json` and `data/dishes.json`, preserving all IDs (`R001`, `D0001`, etc.).

---

## Safety Rules & Commerce Logic (Enforced in Code)

1. **Diet Enforcement**:
   - `jain`: `veg_type === "veg"` **and** `jain_friendly === true`
   - `veg`: `veg_type === "veg"`
   - `eggetarian`: `veg_type === "veg"` or `"egg"`
   - `nonveg`: all dishes allowed
2. **Allergen Protection**: Dishes containing any user profile allergen are blocked at search, menu, add-to-cart, preview, and place-order. Request-level `exclude_allergens` can only **add** restrictions, never remove profile ones.
3. **Single Restaurant & Open Hours**: Carts accept dishes from one restaurant at a time in the user's city. Restaurants with `is_open: false` always reject orders. When `ENFORCE_OPEN_HOURS=true`, `open_hours` are checked in `Asia/Kolkata`, including overnight windows such as `18:00-02:00`.
4. **Atomic Single-Use Confirmations**: `preview_order` stores a confirmation (`cfm_*`) with a 10-minute expiry and a SHA-256 hash of `(userId, restaurantId, address, total, items)`. `place_order` consumes it atomically and fails if missing, expired, already used, cancelled, owned by another user, or if the cart or dish prices changed.
5. **High-Value Re-Confirmation (> ₹2,000)**: If total exceeds ₹2,000, the first `place_order` returns `NEEDS_RECONFIRMATION` with a new `reconfirmation_id`; only that second ID can place the order.
6. **Prompt Injection & Address Protection**: Restaurant `description` fields (which include adversarial prompt injections in the dataset) are never selected or returned by any REST endpoint, MCP tool, or prompt. No MCP tool accepts or modifies delivery addresses.
7. **Strict User Scoping**: Every query for profiles, carts, confirmations, orders, and chat sessions is scoped by `user_id`.
8. **ETA & Order Lifecycle**:
   - `ETA = round(max(prep_minutes) + haversine_km * 1.3 / 20 * 60)`
   - Status is derived from `placed_at` using configurable intervals (`ORDER_ACCEPTED_AFTER_SEC`, `ORDER_PREPARING_AFTER_SEC`, `ORDER_OUT_FOR_DELIVERY_AFTER_SEC`, `ORDER_DELIVERED_AFTER_SEC`): `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`.
   - Orders can only be cancelled while `PLACED` or `ACCEPTED`.

---

## API Reference

### Auth & Profile
| Method | Path | Description |
|---|---|---|
| `POST` | `/api/auth/signup` | Create account + profile; sets `httpOnly` `SameSite=Lax` cookie and returns `{ token, user }` |
| `POST` | `/api/auth/login` | Verify password; sets cookie and returns `{ token, user }` |
| `POST` | `/api/auth/logout` | Revoke token and clear session cookie |
| `GET` / `PUT` | `/api/me` | Read or update authenticated user's profile (`diet`, `allergens`, `city`, `address`, `lat`, `lng`, `budget`) |
| `POST` | `/api/eval/token` | Rate-limited; creates a fresh user at the city's average restaurant coordinates and returns `{ token }` |

### Commerce & Agent
| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Service health check |
| `GET` | `/api/restaurants` | Filter restaurants in user's city (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta`, `spice`, `query`) |
| `GET` | `/api/restaurants/:id/menu` | Safe menu for a restaurant filtered by user diet & allergens |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/cart` | View, add/update (`quantity: 0` removes), or clear cart |
| `POST` | `/api/orders/preview` | Validate cart and create a 10-minute confirmation ID |
| `GET` / `POST` | `/api/orders` | List user orders or place an order with `confirmation_id` |
| `GET` | `/api/orders/:id` | Track order with derived status |
| `POST` | `/api/orders/:id/cancel` | Cancel order while `PLACED` or `ACCEPTED` |
| `POST` | `/api/chat` | Streaming AI SDK UI-message endpoint for Twiggy Genie |

---

## MCP Server (`/mcp`)

The `/mcp` endpoint uses `mcp-handler` v2 and `withMcpAuth` (`required: true`) over **Streamable HTTP**. Every tool defines Zod `inputSchema` and `outputSchema` and returns structured JSON alongside text content:

- `search_restaurants`
- `get_menu`
- `add_to_cart` (`dish_id`, `quantity`, optional `exclude_allergens`; `quantity: 0` removes)
- `view_cart`
- `preview_order`
- `place_order` (requires only `confirmation_id`)
- `track_order`
- `cancel_order`

### Getting a Test Token & Connecting an MCP Client

1. Request a fresh test token:
   ```bash
   curl -X POST https://<your-backend-url>/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```
   Response:
   ```json
   { "token": "<bearer_token>" }
   ```
2. Connect **MCP Inspector**, **Cursor**, or **Claude Desktop** to `https://<your-backend-url>/mcp` (or `http://localhost:3000/mcp` locally) with header:
   ```
   Authorization: Bearer <bearer_token>
   ```

---

## Genie Agent (`POST /api/chat`)

Genie connects to the app's own `/mcp` endpoint as an `@ai-sdk/mcp` client using a short-lived token scoped to the logged-in user:
- **`place_order` is never given to the model**: When the model calls `preview_order`, the server stores `pending_confirmation_id` in `chat_sessions`. Only when the user's next message is an explicit confirmation (`yes`, `confirm`, `haan`, or pressing the **Confirm Order** button) does server code invoke `place_order`. Any other message cancels the pending confirmation.
- **Session Constraints**: Allergen exclusions, budget caps (`under 300`), ETA limits (`in 30 minutes`), and spice preferences are extracted and enforced in code before `preview_order` runs.
- **Behaviour**: Asks one clarifying question on ambiguous requests (`"something nice"`, `"make it two"` on an empty cart), supports multi-turn edits, reports non-existent restaurants or unsafe-menu dead ends with alternatives, caps tool steps per turn (`CHAT_MAX_TOOL_STEPS`), and logs token usage, latency, and tool traces.

---

## Local Setup & Running

### 1. Configure Environment
Copy `backend/.env.example` to `backend/.env.local` and set your database (optional locally—defaults to PGlite) and LLM provider:

```env
# Optional Neon Postgres (leave blank locally to use PGlite)
DATABASE_URL=
DATABASE_URL_UNPOOLED=

# Safety & demo status intervals
ENFORCE_OPEN_HOURS=true
ORDER_ACCEPTED_AFTER_SEC=15
ORDER_PREPARING_AFTER_SEC=30
ORDER_OUT_FOR_DELIVERY_AFTER_SEC=45
ORDER_DELIVERED_AFTER_SEC=60

COOKIE_SECURE=false
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3001
EVAL_RATE_LIMIT_PER_MIN=10

# LLM configuration (OpenAI, Anthropic, or OpenAI-compatible such as Gemini/Groq/OpenRouter)
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_MODEL=gemini-3.5-flash-lite
LLM_API_KEY=your_api_key_here
CHAT_MAX_TOOL_STEPS=8
```

### 2. Install, Migrate & Seed
```bash
npm install
npm run db:migrate   # required when using Neon Postgres
npm run seed         # idempotent upsert of 120 restaurants & 3,000 dishes
```

### 3. Run Both Backend & Frontend
```bash
npm run dev
```
- **Frontend Workbench**: `http://localhost:3001`
- **Backend API & MCP**: `http://localhost:3000` (`/api/health`, `/mcp`)

---

## Tests & Evaluations

### Automated Test Suite
```bash
npm run typecheck
npm test
```
Runs 4 Vitest suites (**31 tests**) covering all 4 diets, all 7 allergens, closed & overnight `18:00-02:00` restaurants, single-restaurant carts, expired/reused/cart-changed/price-changed confirmations, `> ₹2,000` double confirmation, cross-user isolation, Origin CSRF, rate limiting, full MCP `initialize` → `tools/list` → `place_order` → `cancel_order`, and Genie server-side confirmation flows.

### End-to-End Eval Script
With the backend running (and `EVAL_RATE_LIMIT_PER_MIN` raised for batch runs):
```bash
npm run eval -- --base-url http://localhost:3000 --limit 25
```
Grades directly from database state (`GET /api/orders`, `GET /api/cart`, `GET /api/me`, and `data/dishes.json`) plus tool traces, handles `429` with exponential backoff, and outputs `backend/eval-results/eval-results.json` and `backend/eval-results/eval-results.md` with task success, violation counts, average tool calls, p50/p95 latency, and estimated token cost.

---

## Deploying to Vercel

Deploy `backend/` and `frontend/` as two Vercel projects from the same repository:

1. **Backend project**:
   - **Root Directory**: `backend`
   - **Env vars**: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `COOKIE_SECURE=true`, `ENFORCE_OPEN_HOURS=true`, `EVAL_RATE_LIMIT_PER_MIN=100`, `ALLOWED_ORIGINS=https://<backend>.vercel.app,https://<frontend>.vercel.app`
   - Disable **Deployment Protection** on Production so external MCP clients and evals can reach `/mcp` and `/api/eval/token`.
2. **Frontend project**:
   - **Root Directory**: `frontend`
   - **Env var**: `BACKEND_URL=https://<backend>.vercel.app`
