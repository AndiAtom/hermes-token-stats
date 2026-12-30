# Pricing — Mistral (La Plateforme)

Covers every token-billed model ID returned by the Vibe proxy catalog
(38/38 IDs on 2026-12-30), plus documented La Plateforme models and retained
legacy/provider-less aliases. Prices are USD list price per 1M tokens
(input / cached / output). The built-in `PRICES` table in `plugin.js`
carries 58 entries including fixed-version aliases.

Verified against <https://docs.mistral.ai/inference/pricing> and the linked
official model pages on 2026-12-30. Model IDs were cross-checked against the
live Vibe proxy `/v1/models` catalog the same day. The
`deepseek-v4-1-flash-1214` alias remains based on the 2026-12-14 OpenCode
API cost-node verification because Mistral's docs still list the 1017 preview.

| Family | Model | Input | Cached | Output |
|---|---|---|---|---|
| Generalist | Mistral 5 Nano (`mistral-5-nano`, `mistral-5-0-nano`) | 0.105 | 0.0125 | 0.30 |
| | Mistral 5 Flash (`mistral-5-flash`, `mistral-5-0-flash`) | 0.21 | 0.025 | 0.60 |
| | Mistral Large 4 (`mistral-large-4`, `mistral-large-4-0`, `mistral-large-latest`)² | 0.70 | 0.07 | 2.10 |
| | Mistral Large 3 (`mistral-large-2512`, deprecated legacy tier) | 0.50 | 0.05 | 1.50 |
| | Mistral Medium 3.5 (`mistral-medium-latest`, `mistral-medium-2604`, `mistral-medium-3-5`, `mistral-medium-3.5`, `mistral-medium`) | 1.50 | 0.15¹ | 7.50 |
| | Mistral Medium 3 (`mistral-medium-3`, retired legacy tier) | 0.40 | 0.04¹ | 2.00 |
| | Mistral Small 4 (`mistral-small-latest`, `mistral-small-2603`) | 0.15 | 0.015¹ | 0.60 |
| Edge | Ministral 3 14B / 8B / 3B (`ministral-*-latest`, `ministral-*-2512`) | 0.20 / 0.15 / 0.10 | 10% of input¹ | = input |
| Code | Codestral (`codestral-latest`, `codestral-2508`) + `mistral-code-*` / `mistral-vibe-cli-*` | 0.30 | 0.03¹ | 0.90 |
| Reasoning | Magistral Medium (`magistral-medium-latest`) | 2.00 | 0.20¹ | 5.00 |
| | Magistral Small (`magistral-small-latest`) | 0.50 | 0.05¹ | 1.50 |
| Audio | Voxtral Small (`voxtral-small-latest`, `voxtral-small-2507`), **text input only**³ | 0.10 | 0.01¹ | 0.30 |
| Third-party | GLM-5.4 (`zai-glm-5-4`) | 1.40 | 0.18 | 4.40 |
| | GLM 5.3 (`zai-glm-latest`, `zai-glm-5-3`, `zai-glm-5`, `glm-5-latest`, `glm-5-latest-short`) | 1.40 | 0.14 | 4.40 |
| | GLM 5.2 legacy aliases (`zai-glm-5-2`, `glm-5-2`) | 1.40 | 0.14¹ | 4.40 |
| | GLM 5.3 Flash (`zai-glm-5-3-flash`) | 0.15 | 0.03 | 0.50 |
| | DeepSeek V4.1 Flash 1017 (`deepseek-v4-1-flash-1017`) | 0.30 | 0.007 | 1.20 |
| | DeepSeek V4.1 Flash 1214 (`deepseek-v4-1-flash-1214`)⁴ | 0.30 | 0.007 | 1.20 |
| Embeddings | Codestral Embed (`codestral-embed`, `codestral-embed-2505`) | 0.15 | 0.015¹ | — (input-only) |
| | Mistral Embed (`mistral-embed`, `mistral-embed-2312`) | 0.10 | 0.01¹ | — (input-only) |
| Free | Leanstral 1.5, Mistral Moderation 2 | 0.00 | 0.00 | 0.00 |

The existing Large 4 checkpoint aliases (`mistral-large-4-0-8` and
`mistral-large-4-0-8-fp4`) remain at the Large 4 list price. The same table
also carries provider-less/OpenCode IDs (`glm-5.3`, `glm-5.3-flash`,
`deepseek-v4.1-flash`), the Nous-style `z-ai/glm-5.3` alias and one OpenRouter
free-tier key; these mirror their respective provider list prices so rows with
an empty or custom `billing_provider` still resolve. Total: **58 entries**.

¹ *Legacy cache rates:* where the current official model page publishes no
cached-input price, the existing 10%-of-input estimates are retained for
backward compatibility rather than silently changed to zero. They are not
newly verified cache rates. Current official cache prices are used wherever
published (Mistral 5, Large 4, GLM 5.3/5.4, GLM 5.3 Flash, DeepSeek).

² *`mistral-large-latest` now resolves to Large 4.* Mistral's Large 4 model
page lists `mistral-large-latest` among its API model IDs; Large 3 documents
only `mistral-large-2512`. The `latest` entry therefore moved from the old
Large 3 price ($0.50/$0.05/$1.50) to Large 4 ($0.70/$0.07/$2.10) on
2026-12-30. The fixed `2512` key keeps the legacy Large 3 price for old rows.

³ *Voxtral Small has mixed billing units.* Its model page lists text input at
$0.10/M tokens and output at $0.30/M tokens, but audio input at $0.004/minute.
The token table covers only the text-token path; audio minutes are not tracked
by the ledger and are deliberately not converted into a fabricated token price.

⁴ *DeepSeek V4.1 Flash 1214 is the GA refresh of the 1017 Public Preview
(12.12.2026).* Mistral's docs build still lists 1017, so the 1017 list carries
over; OpenCode's API cost-node confirms input/output unchanged. Re-verify the
cache rate when Mistral's listing rolls to 1214 — OpenCode Console lists
$0.006 cached-read versus Mistral's $0.007 for 1017.

**Not priced / no key fabricated:**

- Non-token billing: Mistral OCR ($/1000 pages), Voxtral Mini Transcribe and
  Realtime ($/minute), Voxtral TTS ($/M characters). `estimateCost()` → `null`
  → pane shows `—`.
- Voxtral Small **audio minutes** (see ³); only its text-token path is priced.
- Mistral 7B appears on the pricing page at $0.25/$0.25 per 1M tokens, but its
  model page documents no API model ID and it is absent from the proxy catalog.
  Without a real billing ID there is no table key to add.
- Clipstral and Timestral are self-hosted/weight offerings without a La
  Plateforme token-billing ID in the checked catalog. Devstral is retired.

Cost math note: the gateway's `input` already **excludes** cached tokens
(`input = prompt_total − cache_read − cache_write`), so the estimate is
`input×in + cache_read×cached + output×out`, EUR = USD × 0.85
(Mistral's own GLM listing: $1.40 ↔ €1.19).
