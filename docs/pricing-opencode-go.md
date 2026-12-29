# Pricing — OpenCode Console / Go

- **49 OpenCode Console / Go catalog models** at LIST prices plus 7 helper
  entries (`beam-contributor` $0, `subq-savant-1.4-free` $0 beta,
  `iceman-contributor-free` $0 contributor, Muse Spark 1.2/1.3 Contributor
  tiers, `hy4` ledger-ID alias, `qwen3-embedding-8b` embedding $0.01/M
  input), model IDs verified against the Go API
  catalog (last full diff 2026-12-24; +qwen3-embedding-8b 2026-12-29). Wired as
  `PRICES_PROVIDER['opencode-go']` — exact match with the
  `billing_provider` the gateway writes into `state.db`.
- Dotted OpenCode IDs `glm-5.3` / `glm-5.3-flash` / `deepseek-v4.1-flash`
  are model-only aliases in `PRICES` too, so provider-less rows price
  identically.
- **'—' vs $0.00 policy (maintainer decision 2026-12-02):** known-$0 models
  (contributor / training tiers) ARE priced at 0 — the UI then shows
  $0.00. '—' stays reserved for genuinely unknown prices, so it can't be
  misread as "free".

## Full catalog (56 entries — USD list price per 1M tokens)

| Family | Model | Input | Cached | Output |
|---|---|---|---|---|
| Reflection | Beam Contributor (`beam-contributor`)⁶ | 0 | 0 | 0 |
| Anthropic | Claude Fable 5.1 (`claude-fable-5-1`) | 10 | 0.25 | 50 |
| | Claude Haiku 5.5 (`claude-haiku-5-5`) | 0.10 | 0.01 | 0.50 |
| | Claude Opus 5.5 (`claude-opus-5-5`) | 4 | 0.20 | 20 |
| | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 2 | 0.20 | 10 |
| DeepSeek | DeepSeek V4 Pro (`deepseek-v4-pro`) | 1.74 | 0.145 | 3.48 |
| | DeepSeek V4.1 Flash (`deepseek-v4.1-flash`)¹ | 0.30 | 0.006 | 1.20 |
| | DeepSeek V4.1 Flash Fast (`deepseek-v4.1-flash-fast`)¹² | 0.60 | 0.012 | 2.40 |
| Google | Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`) | 0.30 | 0.03 | 2.50 |
| | Gemini 3.8 Flash (`gemini-3.8-flash`) | 1.50 | 0.15 | 7.50 |
| | Gemini 4 Argon (`gemini-4-argon`)² | 4 | 0.20 | 20 |
| Z.ai | GLM 5.3 (`glm-5.3`)³ | 1.40 | 0.26 | 4.40 |
| | GLM 5.3 Fast (`glm-5.3-fast`)¹³ | 2.80 | 0.52 | 8.80 |
| | GLM 5.3 Flash (`glm-5.3-flash`) | 0.15 | 0.03 | 0.50 |
| | GLM 5.4 (`glm-5.4`)⁸ | 1.40 | 0.26 | 4.40 |
| xAI | Grok 4.7 (`grok-4.7`) | 2 | 0.50 | 6 |
| | Grok Build 0.1 (`grok-build-0.1`) | 1 | 0.20 | 2 |
| OpenAI | GPT-5.3 Codex (`gpt-5.3-codex`) | 1.75 | 0.175 | 14 |
| | GPT-5.3 Codex Spark (`gpt-5.3-codex-spark`) | 1.75 | 0.175 | 14 |
| | GPT-5.4 Mini (`gpt-5.4-mini`) | 0.75 | 0.075 | 4.50 |
| | GPT-5.4 Nano (`gpt-5.4-nano`) | 0.20 | 0.02 | 1.25 |
| | GPT-5.5 (`gpt-5.5`) | 5 | 0.50 | 30 |
| | GPT-5.5 Pro (`gpt-5.5-pro`) | 30 | 30 | 180 |
| | GPT-5.6 Luna (`gpt-5.6-luna`)¹⁶ | 0.20 | 0.02 | 1.20 |
| | GPT-5.6 Terra (`gpt-5.6-terra`) | 2 | 0.20 | 12 |
| | GPT-6 Astra (`gpt-6-astra`) | 10 | 1 | 50 |
| | GPT-6 Luna (`gpt-6-luna`) | 0.10 | 0.01 | 0.50 |
| | GPT-6.1 Sol (`gpt-6.1-sol`) | 2 | 0.10 | 10 |
| Moonshot | Kimi K2.7 Code (`kimi-k2.7-code`) | 0.95 | 0.19 | 4 |
| | Kimi K3 (`kimi-k3`) | 3 | 0.30 | 15 |
| | Kimi K3.1 Pro (`kimi-k3.1-pro`)¹⁴ | 2 | 0.20 | 10 |
| | Kimi K3.1 Pro Fast (`kimi-k3.1-pro-fast`)¹⁵ | 4 | 0.40 | 20 |
| | Kimi K3.2 Flash (`kimi-k3.2-flash`)¹⁷ | 0.30 | 0.006 | 1.20 |
| Meituan | LongCat-2.5 (`longcat-2.5`)¹⁶ | 0.30 | 0.006 | 1.20 |
| Xiaomi | MiMo-V2.6-Flash (`mimo-v2.6-flash`)¹⁶ | 0.14 | 0.0028 | 0.28 |
| | MiMo-V2.6-Pro (`mimo-v2.6-pro`)¹⁶ | 0.435 | 0.003625 | 0.87 |
| Iceman (stealth) | Iceman Contributor Free (`iceman-contributor-free`)¹⁶ | 0 | 0 | 0 |
| MiniMax | MiniMax M3 (`minimax-m3`) | 0.30 | 0.06 | 1.20 |
| | MiniMax M3.1 Flash (`minimax-m3.1-flash`)¹⁶ | 0.15 | 0.015 | 0.60 |
| | MiniMax M4 (`minimax-m4`)⁹ | 0.80 | 0.05 | 3.10 |
| Mistral | Mistral Large 4 (`mistral-large-4`)⁴ | 0.68 | 0.07 | 2.09 |
| Meta | Muse Spark 1.2 Contributor (`muse-spark-1.2-contributor`)⁶ | 0.10 | 0.002 | 0.20 |
| | Muse Spark 1.3 Contributor (`muse-spark-1.3-contributor`)⁶ | 0.10 | 0.002 | 0.20 |
| Muse | Muse Ember 1.1 (`muse-ember-1.1`)¹¹ | 0.07 | 0.002 | 0.35 |
| | Muse Wonder 1.0 (`muse-wonder-1.0`) | 4 | 0.20 | 20 |
| Qwen (Alibaba) | Qwen 3 Embedding 8B (`qwen3-embedding-8b`)¹⁹ | 0.01 | 0 | 0 |
| | Qwen 3.7 Plus (`qwen3.7-plus`)¹⁶ | 0.40 | 0.04 | 1.60 |
| | Qwen 3.8 Flash (`qwen3.8-flash`) | 0.15 | 0.016 | 0.47 |
| | Qwen 3.8 Max (`qwen3.8-max`)¹⁶ | 2 | 0.25 | 6 |
| | Qwen 4 Max (`qwen4-max`)¹⁶ | 1.5 | 0.075 | 4.5 |
| StepFun | Step 5 (`step-5`)⁵ | 1 | 0.10 | 2.70 |
| Subquadratic | SubQ Savant 1.4 (`subq-savant-1.4`)¹⁸ | 0.10 | 0.01 | 0.50 |
| | SubQ Savant 1.5 (`subq-savant-1.5`)¹⁸ | 0.10 | 0.01 | 0.50 |
| | SubQ Savant 1.4 Free (`subq-savant-1.4-free`)¹⁰ | 0 | 0 | 0 |
| Tencent | Hy4 Flash (`hy4-flash`)⁵ | 0.07 | 0.003 | 0.281 |
| | Hy4 (`hy4`)⁷ — ledger-ID alias of `hy4-flash` | 0.07 | 0.003 | 0.281 |

¹ *List price — active 60% launch sale: $0.12/$0.0024/$0.48 (documented in
the table comments, user-override-able). The API base carries weekday
off-peak pricing with ×2 peak multipliers — see the off-peak note below.*
² *Re-priced in v1.1.5 (2026-11-29) — see the re-pricing section below.*
³ *List price — active 60% launch sale: $0.56/$0.104/$1.76.*
⁴ *The OpenCode listing sits below Mistral's own GA price
($0.70/$0.07/$2.10).*
⁵ *New in the 2026-11-30 catalog diff: `step-5` is the GA of
`step-5-preview` (same price), `hy4-flash` replaces the free tier
`hy4-flash-free`. Prices taken from the Go API — the Console listing had
neither model yet (statically built page, lags behind). `hungerg-free`
left the catalog; it was never in the table.*
⁶ *Added in the 2026-12-02 price update (catalog diff 2026-12-01):
`beam-contributor` replaces the removed `beam-free` (same $0/$0,
reflection/beam-1.0 contributor tier, `training: true`) — priced $0 on
purpose, see the '—' vs $0.00 policy above. The Muse Spark Contributor
tiers look free by their suffix but are NOT: the Go API lists them at
$0.10/$0.002/$0.20 with `training: true`. The Console page lists none of
these three (statically built page, lags behind).*
⁷ *Ledger-ID alias: OpenCode billing rows report bare `hy4` while the
catalog ID is `hy4-flash` (ledger row observed 2026-12-02). Without the
alias that row would sit in the '—' bucket despite known prices.*
⁸ *New in the 2026-12-03 catalog diff (GA day). The Go API lists it at
GLM-5.3's prices ($1.40/$0.26/$4.40, no multiplier). The Console listing
doesn't carry it yet (statically built page, lags behind); the OpenCode
Data page shows $1.20/$4.18 — observed usage cost, not the Go list price.
Table follows the API. `open_weights: false` (unlike 5.3), multimodal
(text/image/pdf input), 1M context.*
⁹ *New in the 2026-12-03 evening catalog diff (GA day): MiniMax M4 —
natively multimodal flagship (text/image/gif/webp input, 1M context,
262k output, implicit cache, reasoning defaults to effort max).
Go API list $0.80/$0.05/$3.10, no multiplier. The Console listing
doesn't carry it yet — the static build still shows M3 at
$0.30/$0.06/$1.20. Table follows the API.*
¹⁰ *New in the 2026-12-06 catalog diff (beta): SubQ Savant 1.4 Free —
long-context reasoning model from Subquadratic (4M context, image/PDF
input, implicit cache). Go API lists $0/$0/$0 with no
`monthly_usage` Go allotment yet — priced $0 on purpose, see the
'—' vs $0.00 policy above. The Console listing doesn't carry it yet
(statically built page, lags behind); the `-free` suffix here matches
the actual API price ($0), unlike the Muse Spark Contributor tiers.*
¹¹ *New in the 2026-12-16 catalog diff: Muse Ember 1.1 — paid entry
replacing the free tier `muse-ember-1.1-free` (added 2026-12-09), which
left the API catalog. Go API list $0.07/$0.002/$0.35 with no
multiplier. The docs catalog still lists the free tier ('Free', limited
time, limited regions) and the Console listing doesn't carry the model
yet (statically built page, lags behind). The old free key was removed —
no ledger rows ever billed under it.*
¹² *New in the 2026-12-16 catalog diff: DeepSeek V4.1 Flash Fast — fast
serving tier of the base `deepseek-v4.1-flash` (same canonical model,
`deepseek/deepseek-v4.1-flash-1214`), released 2026-12-15. The Go API
basis is $0.30/$0.006/$1.20 and carries the base family's weekday ×2
peak multipliers (Mo–Fr 01:00–04:00 + 06:00–10:00 UTC), so the table
holds basis × 2 = list — the basis-to-list relation verified on the
base itself (console lists the base at $0.30/$0.006/$1.20). The
Console listing doesn't carry the Fast tier yet (statically built
page, lags behind). Same modalities/limits as the base; additionally
its reasoning can be toggled off entirely (`reasoning.toggle`), which
the base variant cannot. Go allowance: 80/month on Go Plus vs 200 for
the base — the fast tier burns allowance 2.5× faster for lower latency.*
¹³ *New in the 2026-12-20 catalog diff: GLM 5.3 Fast — fast serving tier
of `glm-5.3` (same canonical model `zhipuai/glm-5.3`, `cache.implicit`),
released 2026-12-20. Go API list $2.80/$8.80/$0.52 (no multiplier) = 2×
the base list; the Console listing and the docs catalog confirm those
numbers. The docs catalog marks the fast version as **temporary, limited
time** — if it disappears, the key stays (removed keys are not deleted,
maintainer decision 2026-12-18). Go allowance: 80/month on Go Plus vs 400 for
the base.*
¹⁴ *Backfill in the 2026-12-20 catalog check: Kimi K3.1 Pro sits in the Go
API catalog since 2026-10-23 — that is **before the watch baseline**
(2026-11-28), so it never produced a NEU alert and was missed in the
table (it is also the base of the new `-fast` tier). Go API list
$2/$10/$0.20 cache read (plus $2 cache write, not modelled — the usage
pipeline bills cache writes as fresh input); the Console listing and the
docs catalog confirm $2.00/$10.00/$0.20/$2.00. No ledger rows so far.*
¹⁵ *New in the 2026-12-20 catalog diff: Kimi K3.1 Pro Fast — fast serving
tier of `kimi-k3.1-pro` (same canonical model
`moonshotai/kimi-k3.1-pro`), released 2026-12-20. Go API list
$4/$20/$0.40 cache read (plus $4 cache write, not modelled), no
multiplier = 2× the base list; the Console listing and the docs catalog
confirm $4.00/$20.00/$0.40/$4.00. The docs catalog marks the fast version
as **temporary, limited time**. Go allowance: 80/month on Go Plus vs 120
for the base.*
¹⁶ *Backfill batch in the 2026-12-20 catalog check: nine chat models that sit
in the Go API catalog since before the model-watch baseline (2026-11-28) —
so they never produced a "new model" alert and were missing from the table.
Prices are the Go API cost nodes; confirmation status per model:*
- *`gpt-5.6-luna` (released 2026-07-09) — console + docs confirm
  $0.20/$0.02/$1.20; the >272K context override $0.40/$0.04/$1.80 and the
  30m/12h cache-write prices are not modelled (same as `gpt-6-luna`).
- *`mimo-v2.6-flash` / `mimo-v2.6-pro` (2026-09-22) — API-only: the docs
  catalog still lists only the free tier `mimo-v2.6-flash-free`, the Pro
  tier is listed nowhere; cache read 0.0028 / 0.003625.*
- *`minimax-m3.1-flash` (2026-10-19) — console + docs confirm
  $0.15/$0.015/$0.60.*
- *`qwen3.7-plus` (2026-06-02) — API-only; >256K context override
  $1.20/$0.12/$4.80 not modelled.*
- *`qwen3.8-max` (2026-08-03) — console + docs confirm $2/$0.25/$6
  (+$2.50 cache write, not modelled).*
- *`qwen4-max` (2026-11-16) — API-only; cache write 5m/1h not modelled.*
- *`longcat-2.5` (2026-11-02) — API-only (docs lists only LongCat-2.0 as
  deprecated); cache write $0.*
- *`iceman-contributor-free` (2026-10-24) — $0 contributor/training tier
  (`training: true`, no Go allotment), priced $0 so the UI shows $0.00; the
  docs catalog lists a different stealth id `iceman-free` ('Free'), the API
  catalog carries only this contributor id.*
¹⁷ *New in the 2026-12-22 catalog diff: Kimi K3.2 Flash — smaller, faster
multimodal Kimi flash tier (1M-token context, video input, always-on
reasoning, effort low/high/max), released 2026-12-22. Go API list
$0.30/$1.20/$0.006 cache read (+$0.30 cache write, not modelled — the
usage pipeline bills cache writes as fresh input), no multiplier; the
models.dev catalog confirms those numbers, the Console build does not
list it yet (statically built page, lags behind). `zdr: true`;
Go allowance: 60/month on Go Plus.*

¹⁸ *New in the 2026-12-24 catalog diff: SubQ Savant 1.4 + 1.5 — paid
long-context reasoning models from Subquadratic (4M context, image/PDF
input, implicit cache, status beta), Go catalog successors of the
`subq-savant-1.4-free` tier (its key stays in the table — 1 legacy ledger
row). Go API list $0.10/$0.01/$0.50, no multiplier; models.dev confirms
those numbers, the Console listing doesn't carry them yet (statically
built page, lags behind). 1.5 is the featured variant, same price. Go
allowance: 120/month on Go Plus.*

¹⁹ *Added 2026-12-29 for consumer tracking: `qwen3-embedding-8b` is an
embedding model (Go catalog `type: embedding`) — the Go API cost node
bills text input at $0.01/M, output $0. It surfaces via consumer rows
(Hindsight embeddings); the first entry of a non-chat model, kept
deliberately so consumer cost estimates are complete.*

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
