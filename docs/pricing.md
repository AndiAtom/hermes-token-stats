# Pricing

## Pricing table

### Custom prices (v1.0.0)

Models missing from the built-in tables (own gateway, unlisted model)
don't have to stay `—`. Two ways to maintain your own prices — both
merge OVER the built-ins (your keys win, unknown keys add; the built-in
tables stay as fallback and stay curated here):

**1. `prices.json` next to the plugin** (desktop):

```json
{
  "prices": {
    "my-gateway/model-x": { "input": 0.5, "cached": 0.05, "output": 1.5 }
  },
  "providerPrices": {
    "mistral": {
      "my-internal-alias": { "input": 0.3, "cached": 0.03, "output": 0.9 }
    }
  }
}
```

Place it at `~/.hermes/desktop-plugins/token-stats/prices.json`. Rates
are USD per 1M tokens; missing rates default to 0.

**2. Backend route** (works for both surfaces):

```bash
curl -X PUT http://<dashboard-host>:9119/api/plugins/token-stats/prices \
  -H 'Content-Type: application/json' \
  -d '{"prices": {"my-gateway/model-x": {"input": 0.5, "cached": 0.05, "output": 1.5}}}'
```

Stored next to the deployed backend; `GET` on the same route reads it
back. The web pane picks it up on reload, the desktop plugin on plugin
reload.

Lookup precedence, most specific first: provider-scoped user →
provider-scoped built-in → model-only user → model-only built-in. The EU
region factor applies to your overrides like to built-ins. Invalid
entries (negative, non-numeric) are dropped silently — check the
browser/devtools console for the `[token-stats]` warning listing them.

> Recommendation: store the **regular list price**, not a temporary sale
> price — the purpose is a pay-as-you-go equivalent over time. Missing a
> built-in price that SHOULD be in the curated tables? Open an issue with
> the *Provider pricing request* template — user overrides are yours,
> the built-ins are everyone's.

`cost_usd` never arrives from the gateway for `custom:` providers
(`billing_mode=unknown`, `estimated_cost_usd` stays 0.0), so the plugin prices
locally. **v4.5.0: provider-aware three-level lookup** — the estimate depends
on WHERE a model ran, not only on its name:

1. `PRICES_PROVIDER[billing_provider][model]` — exact provider match
2. `PRICES[model]` — model-only fallback (provider unknown/other)
3. `null` → pane shows `—` — never a fabricated number

The `billing_provider` comes from the ledger backend (`model_usage` rows carry
their grain's provider; session rows carry state.db's). Provider keys match
**exactly** (`openrouter`, `nous`, `opencode-go`) — `custom:mistral` deliberately
falls through to the model-only path, because a custom provider relay can bill
differently.

Covered providers — the full lists live in their own docs, the README only
tracks the catalog:

| Provider | Table | Full list | Source (verified) |
|---|---|---|---|
| Mistral (La Plateforme) | `PRICES` (58 entries) | [docs/pricing-mistral.md ](pricing-mistral.md) | <https://docs.mistral.ai/inference/pricing> + official model pages (full re-check 2026-12-30; +Mistral 5 Nano/Flash IDs, +GLM-5.4, +glm-5-latest/-short; `mistral-large-latest` moved to Large 4; earlier: +deepseek-v4-1-flash-1214 alias 2026-12-14, +deepseek-v4.1-flash Go-ID alias 2026-12-22) |
| OpenRouter | `PRICES_OPENROUTER` (459 curated) | [docs/pricing-openrouter.md ](pricing-openrouter.md) | `openrouter.ai/api/v1/models` (generated 2026-10-04) |
| OpenCode Console / Go | `PRICES_OPENCODE_GO` (49 models + 7 helper entries) | [docs/pricing-opencode-go.md ](pricing-opencode-go.md) | <https://opencode.ai/console/models> + live API (2026-11-28; re-priced 2026-11-29; +step-5/+hy4-flash 2026-11-30; beam→contributor swap + muse-spark tiers + 'hy4' alias 2026-12-01/02; +glm-5.4 +minimax-m4 2026-12-03; +subq-savant-1.4-free 2026-12-06; +muse-ember-1.1-free 2026-12-09; +deepseek-v4.1-flash-fast 2026-12-16; muse-ember-1.1-free→paid muse-ember-1.1 2026-12-16; +glm-5.3-fast +kimi-k3.1-pro(+fast) 2026-12-20; +9 Go-catalog backfill entries: gpt-5.6-luna, mimo-v2.6-flash/-pro, minimax-m3.1-flash, qwen3.7-plus, qwen3.8-max, qwen4-max, longcat-2.5, iceman-contributor-free 2026-12-20; +kimi-k3.2-flash 2026-12-22; +subq-savant-1.4 +subq-savant-1.5 2026-12-24; +qwen3-embedding-8b embedding helper 2026-12-29) |
| Nous | `PRICES_PROVIDER.nous` | [docs/pricing-openrouter.md ](pricing-openrouter.md) | OpenRouter catalog — Nous publishes no machine-readable list |

> **Your provider is missing?** The catalog tables currently cover Mistral,
> OpenRouter, Nous (via the OpenRouter catalog) and OpenCode Console / Go. If
> you run models through another provider and want correct cost estimates,
> **open an issue** — use the *Provider pricing request* template. Provider
> tables are small, exact-match additions are welcome (source must be the
> provider's own price list).
