# Pricing — OpenRouter (+ Nous alias)

## `PRICES_OPENROUTER`

- **459 curated models** — text-in/text-out, priced or free, not expired;
  OpenRouter routing models are excluded (they carry no own price).
- Generated from `openrouter.ai/api/v1/models` (generated 2026-10-04).
- The catalog lives **in `plugin.js` only** (plus the generated
  `backend/plugin_pkg/tokenstats/prices.json`). There is deliberately **no
  hand-maintained markdown copy** of 459 entries — a third static copy
  would drift; the drift-guard test fails when `plugin.js` and the
  generated `prices.json` disagree.

## Regeneration

When OpenRouter prices shift, regenerate the catalog table in two minutes:

```bash
python3 scripts/gen_prices_openrouter.py > /tmp/prices_or.js
# replace the marked PRICES_OPENROUTER block in plugin.js with the output
node --test test_prices.mjs   # spot checks + normalization regressions
```

## Nous (`PRICES_PROVIDER.nous`)

Nous publishes no machine-readable price list of its own, so the provider
table aliases the OpenRouter catalog above — separately overridable when
Nous' own pricing deviates (user overrides, same merge rules as all
`providerPrices`).
