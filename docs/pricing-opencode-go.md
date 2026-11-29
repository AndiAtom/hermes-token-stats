# Pricing — OpenCode Console / Go

- **29 OpenCode Console / Go catalog models** at LIST prices, model IDs
  verified against the Console docs (2026-11-28). Wired as
  `PRICES_PROVIDER['opencode-go']` — exact match with the
  `billing_provider` the gateway writes into `state.db`.
- Dotted OpenCode IDs `glm-5.3` / `glm-5.3-flash` are model-only aliases
  too, so legacy provider-less rows price identically.

## List prices, sales documented

OpenCode runs a **60% launch discount** on GLM 5.3 ($0.56/$0.104/$1.76)
and DeepSeek V4.1 Flash ($0.12/$0.0024/$0.48). The table enters them at
their **list prices** ($1.40/$0.26/$4.40 and $0.30/$0.006/$1.20) — the
conservative call: the sale is temporary marketing, the list price is the
number the table stays honest with. The discounted rates live in the table
comments and can be layered per-user via `user_prices.json` overrides.

## v1.1.5 re-pricing (2026-11-29): gemini-4-argon

OpenCode re-priced **Gemini 4 Argon** in the Go API: the catalog had
carried a planned **×2 multiplier effective 2026-12-01** — that multiplier
is now gone and the base prices were rolled up to the effective amount two
days early. The table follows the API:

| | before | now |
|---|---|---|
| Input / 1M | $2.00 | **$4.00** |
| Output / 1M | $10.00 | **$20.00** |
| Cache read | $0.10 | **$0.20** |

The OpenCode Console listing still shows the old $2/$10 (statically built
page, lags behind) — the table follows the API listing. Everything else in
the catalog was diffed against the live API: **no other price moved.**

## DeepSeek off-peak note

DeepSeek V4 Pro / V4.1 Flash API bases carry **weekday off-peak pricing
with ×2 peak multipliers** (Mon–Fri 01:00–04:00 + 06:00–10:00 UTC).
Base ×2 = the list prices already in the table — a "API lower than
Console" mismatch on these two is **not drift**.
