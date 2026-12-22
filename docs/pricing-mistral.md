# Pricing — Mistral (La Plateforme)

Full coverage of all token-billed models on La Plateforme, cross-checked
against the live `/v1/models` API. Prices are USD list price per 1M tokens
(input / cached / output). The built-in `PRICES` table in `plugin.js`
carries 51 entries including fixed-version aliases.

Verified against <https://docs.mistral.ai/inference/pricing> (2026-10-28;
the `deepseek-v4-1-flash-1214` alias was re-verified 2026-12-14 via OpenCode's
API cost-node — Mistral's docs build lags and still lists the 1017 preview).

| Family | Model | Input | Cached | Output |
|---|---|---|---|---|
| Premier | Mistral Large 4 (`mistral-large-4`, `mistral-large-4-0`, `mistral-large-4-0-8`(-`fp4`))² | 0.70 | 0.07 | 2.10 |
| | Mistral Large 3 (`mistral-large-latest`) | 0.50 | 0.05 | 1.50 |
| | Mistral Medium 3.5 (`mistral-medium-latest`) | 1.50 | 0.15 | 7.50 |
| | Mistral Small 4 (`mistral-small-latest`) | 0.15 | 0.015 | 0.60 |
| Edge | Ministral 3 14B / 8B / 3B (`ministral-*-latest`) | 0.20 / 0.15 / 0.10 | 10% of input | = input |
| Code | Codestral (`codestral-latest`) + `mistral-code-*` / `mistral-vibe-cli-*` | 0.30 | 0.03 | 0.90 |
| Reasoning | Magistral Medium (`magistral-medium-latest`)¹ | 2.00 | 0.20 | 5.00 |
| | Magistral Small (`magistral-small-latest`)¹ | 0.50 | 0.05 | 1.50 |
| Audio | Voxtral Small (`voxtral-small-latest`)¹ | 0.10 | 0.01 | 0.30 |
| Third-party | Z.ai GLM 5.3 / 5.2 (`zai-glm-latest`) | 1.40 | 0.14 | 4.40 |
| | Z.ai GLM 5.3 Flash (`zai-glm-5-3-flash`) | 0.15 | 0.03 | 0.50 |
| | DeepSeek V4.1 Flash 1017 (`deepseek-v4-1-flash-1017`) | 0.30 | 0.007 | 1.20 |
| | DeepSeek V4.1 Flash 1214 (`deepseek-v4-1-flash-1214`)³ | 0.30 | 0.007 | 1.20 |
| Embeddings | Codestral Embed / Mistral Embed | 0.15 / 0.10 | 10% of input | — (input-only) |
| Free | Leanstral 1.5, Mistral Moderation 2 | 0.00 | 0.00 | 0.00 |

Fixed-version API aliases (e.g. `mistral-medium-2604`, `ministral-8b-2512`,
`codestral-2508`, `zai-glm-5-3`) are priced identically to their `-latest`
aliases — 51 entries total in `PRICES`. The same table carries the dotted
OpenCode-ID aliases (`glm-5.3`, `glm-5.3-flash`, `deepseek-v4.1-flash`) so
provider-less rows still price — they mirror the `PRICES_OPENCODE_GO` list
prices (see [pricing-opencode-go.md](pricing-opencode-go.md)).

¹ *Magistral is deprecated on the API (replacements: Medium 3.5 / Small 4) —
legacy list prices, no longer on the official page. Voxtral Small likewise
removed from the page; last verified list price (Sep 2026).*

² *Mistral Large 4 is in public preview with a temporary sale price
($0.68/$0.07/$2.09). We deliberately track the regular list price instead:
the estimate is a PAYG-equivalent, not a mirror of a time-limited discount —
preview pricing expires, list prices don't.*

³ *DeepSeek V4.1 Flash 1214 is the GA refresh of the 1017 Public Preview
(12.12.2026). Mistral's docs build lags and still lists 1017 at the time of
writing, so the 1017 list carries over; OpenCode's API cost-node confirms
input/output unchanged. Re-verify against the Mistral listing once it rolls
to 1214 — the OpenCode console cache-read list ($0.006) differs slightly from
Mistral's ($0.007).*

**Not priced** (non-token billing, `estimateCost()` → `null` → pane shows `—`):
Voxtral Mini Transcribe ($/min), Voxtral TTS ($/M chars), Mistral OCR ($/1000
pages). Devstral was fully retired from the API and is absent.

Cost math note: the gateway's `input` already **excludes** cached tokens
(`input = prompt_total − cache_read − cache_write`), so the estimate is
`input×in + cache_read×cached + output×out`, EUR = USD × 0.85
(Mistral's own GLM listing: $1.40 ↔ €1.19).
