/**
 * Token Stats — Hermes Web-Dashboard plugin entry (companion to the
 * desktop plugin.js in AndiAtom/hermes-token-stats).
 *
 * @version v1.5.0.261230
 *
 * Port of the desktop pane design to the web dashboard plugin SDK
 * (window.__HERMES_PLUGIN_SDK__ + window.__HERMES_PLUGINS__.register).
 * Live data comes from the known-ledger backend
 * (/api/plugins/token-stats/ledger, plugin_api.py in this repo) via
 * sdk.fetchJSON — same data the desktop pane shows, ~15 s daemon lag.
 *
 * Scope vs. desktop pane:
 *   ✔ Presets 1d/5d/7d/30d/∞ (calendar windows, windowFor ported 1:1)
 *   ✔ Summary card + ⚡ Cache-Hit bar
 *   ✔ Mini histogram with 🪙/€ metric toggle (1d preset: hidden)
 *   ✔ Session list with day separators + per-day totals, collapsible
 *     day groups (today expanded, others collapsed), ⚠ anomaly flags
 *   ✔ Sortable columns (In / ⚡ / Out / 💰 / activity)
 *   ✔ Column drag-resize (desktop parity; widths persist in localStorage)
 *   ✔ Footer breakdowns: Models / Subagents / Aux-Tasks (cost columns,
 *     relative inline size bars — ported verbatim)
 *   ✔ I18N + currency (v5.0.0 parity): EN/DE/FR/NL/IT + €/$ segmented
 *     toggles in the pane header; I18N table + helpers ported VERBATIM
 *     from the desktop plugin.js (commit 36c84b5); localStorage keys
 *     shared with the desktop chip (maintainer-decision 13.10.2026 — one
 *     user, one preference across surfaces)
 *   ✖ no statusbar chip, no live-usage overlay (web has no session
 *     event stream; the ledger's known counters are the floor).
 *
 * Styling: the web build ships a FIXED compiled Tailwind CSS — utilities
 * it doesn't itself use don't exist (same failure class as the desktop
 * arbitrary-utility lessons, but systemic). This entry therefore injects
 * its own <style> block with .ts-* classes built on the dashboard theme
 * variables (--midground-base etc.), which ThemeProvider rewrites live —
 * no Tailwind classes are used at all.
 *
 * Deploy: ~/.hermes/plugins/token-stats/dashboard/{web-entry.js,manifest.json}
 * (repo copy in plugin_pkg/token-stats/dashboard/ is the source of truth).
 * After changes: restart the dashboard process (plugin manifest + asset
 * cache are per-process), then hard-reload the browser tab.
 */
(function () {
  'use strict'

  const SDK = window.__HERMES_PLUGIN_SDK__
  const React = SDK.React
  const { useState, useEffect, useMemo, useRef } = SDK.hooks
  const fetchJSON = SDK.fetchJSON
  const h = React.createElement
  const ID = 'token-stats'
  const VERSION = 'v1.5.0.261230'

  // ── Injected stylesheet (namespaced .ts-* classes) ─────────────────
  // Built on theme vars so the active dashboard theme flows through:
  // --midground-base = accent, --midground = primary text, --background-base
  // = canvas. All transparencies via color-mix (compiled-in, no runtime
  // utility generation involved — immune to the missing-utility class).
  const CSS = `
.tsweb{-webkit-font-smoothing:antialiased;--tsw-accent:var(--midground-base);
 --tsw-text:var(--midground);
 --tsw-t2:color-mix(in srgb, var(--midground-base) 80%, transparent);
 --tsw-t3:color-mix(in srgb, var(--midground-base) 65%, transparent);
 --tsw-t4:color-mix(in srgb, var(--midground-base) 45%, transparent);
 --tsw-stroke:color-mix(in srgb, var(--midground-base) 15%, transparent);
 --tsw-card:color-mix(in srgb, var(--midground-base) 4%, var(--background-base));
 display:flex;flex-direction:column;gap:.5rem;height:100%;
 min-height:0;overflow:hidden;padding:.75rem;
 box-sizing:border-box;font-size:.75rem;color:var(--tsw-t2)}
.tsweb *{box-sizing:border-box}
.ts-head{display:flex;align-items:center;justify-content:space-between;flex-shrink:0}
.ts-title{font-weight:600;font-size:.875rem;color:var(--tsw-text)}
.ts-headbtns{display:flex;align-items:center;gap:.375rem}
.ts-note{font-size:.625rem;color:#f59e0b}
.tsbtn{background:transparent;border:none;padding:.125rem .375rem;font-size:.625rem;
 color:var(--tsw-t4);cursor:pointer;border-radius:.25rem;font-family:inherit;line-height:1.4}
.tsbtn:hover{background:var(--tsw-stroke)}
.tsbtn.on{background:var(--tsw-accent);color:var(--background-base)}
.tsbtn.tint{background:color-mix(in srgb, var(--tsw-accent) 15%, transparent);
 color:var(--tsw-accent);font-weight:500}
.ts-segrow{display:flex;align-items:center;justify-content:flex-end;flex-shrink:0;
 gap:.375rem;flex-wrap:wrap}
.ts-seg{display:flex;align-items:center;gap:.125rem}
.ts-seg-btn{background:transparent;border:none;padding:.125rem .375rem;font-size:.625rem;
 color:var(--tsw-t4);cursor:pointer;border-radius:.25rem;font-family:inherit;line-height:1.4}
.ts-seg-btn:hover{background:var(--tsw-stroke);color:var(--tsw-t3)}
.ts-seg-btn.active{background:color-mix(in srgb, var(--midground-base) 25%, transparent);
 color:var(--midground-base);font-weight:500}
/* v5.1.1-web.1: inline region toggle in the summary box (compact twin of
 .ts-seg/.ts-seg-btn, sized for the quaternary Total label row) */
.ts-reg{display:inline-flex;align-items:center;gap:.125rem;margin-right:.25rem;vertical-align:middle}
.ts-reg-btn{background:transparent;border:none;padding:0;width:1rem;height:.875rem;line-height:.875rem;
 font-size:.5625rem;cursor:pointer;border-radius:.125rem;color:var(--tsw-q,inherit);
 text-align:center;vertical-align:middle}
.ts-reg-btn:hover{color:var(--midground)}
.ts-reg-btn.active{background:color-mix(in srgb, var(--midground-base) 25%, transparent);
 color:var(--midground-base);font-weight:500}
.ts-card{border:1px solid var(--tsw-stroke);border-radius:.375rem;
 padding:.375rem .5rem;flex-shrink:0}
.tstable{width:100%;table-layout:fixed;border-collapse:collapse}
.tsq{font-size:.625rem;text-transform:uppercase;color:var(--tsw-t4)}
.ts-num{font-variant-numeric:tabular-nums;text-align:right;
 padding:.25rem .25rem;white-space:nowrap}
.ts-acc{color:var(--tsw-accent)}
.ts-dim{color:var(--tsw-t4)}
.ts-chlab{display:flex;align-items:center;justify-content:space-between;
 font-size:.625rem;color:var(--tsw-t4);margin-bottom:.125rem}
.ts-chtrack{height:3px;width:100%;border-radius:9999px;overflow:hidden;
 background:var(--tsw-stroke)}
.ts-chfill{height:100%;background:var(--tsw-accent)}
.ts-hist{border:1px solid var(--tsw-stroke);border-radius:.375rem;
 padding:.375rem .5rem;flex-shrink:0}
.ts-hbars{display:flex;align-items:flex-end;gap:2px;height:2rem}
.ts-hcol{flex:1;display:flex;flex-direction:column;justify-content:end;height:100%}
.ts-hbar{width:100%;border-radius:.125rem}
.ts-scroll{flex:1;min-height:0;overflow:auto}
.ts-empty{color:var(--tsw-t4);text-align:center;padding:1rem 0}
.ts-th{font-size:.625rem;text-transform:uppercase;color:var(--tsw-t4);
 font-weight:400;padding:.25rem 0;cursor:pointer;user-select:none;
 border-bottom:1px solid var(--tsw-stroke)}
.ts-th:hover{color:var(--tsw-t3)}
.ts-th.l{text-align:left;padding-right:.5rem}
.ts-th.r{text-align:right;padding:0 .25rem}
.ts-thead{position:sticky;top:0;background:var(--tsw-card);z-index:10}
.ts-th{position:relative}
.ts-grip{position:absolute;top:0;bottom:0;right:0;width:6px;cursor:col-resize;z-index:20}
.ts-grip:hover{background:color-mix(in srgb, var(--tsw-accent) 50%, transparent)}
.ts-day{font-size:.625rem;color:var(--tsw-t4);cursor:pointer;
 border-bottom:1px solid color-mix(in srgb, var(--midground-base) 8%, transparent)}
.ts-day td{padding:.25rem .25rem;white-space:nowrap}
.ts-day .dl{font-weight:500;padding-right:.5rem;text-align:left}
.ts-tr{border-bottom:1px solid color-mix(in srgb, var(--midground-base) 8%, transparent)}
.ts-tdl{padding:.25rem .5rem .25rem 0;overflow:hidden;text-overflow:ellipsis;
 white-space:nowrap;max-width:100%}
.ts-outcell{position:relative;text-align:right}
.ts-outbar{position:absolute;top:3px;bottom:3px;right:0;border-radius:.125rem;
 background:color-mix(in srgb, var(--tsw-accent) 10%, transparent);z-index:0}
.ts-brkwrap{flex-shrink:0}
.ts-brkhead{display:flex;align-items:center;justify-content:space-between;
 font-size:.625rem;color:var(--tsw-t4);margin-bottom:.125rem;padding:0 .125rem}
.ts-brkhead .up{text-transform:uppercase}
.ts-brklist{border:1px solid var(--tsw-stroke);border-radius:.375rem;
 max-height:10rem;overflow:auto}
.ts-brkrow{position:relative;display:flex;align-items:center;
 justify-content:space-between;gap:.5rem;padding:.25rem .5rem;overflow:hidden;
 border-bottom:1px solid color-mix(in srgb, var(--midground-base) 8%, transparent)}
.ts-brkrow:last-child{border-bottom:none}
.ts-brkbar{position:absolute;top:3px;bottom:3px;left:0;border-radius:2px;
 background:var(--tsw-accent);opacity:.1}
.ts-brkname{display:flex;align-items:baseline;gap:.375rem;min-width:0;
 position:relative;z-index:1}
.ts-brkname .nm{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ts-brkname .mt{font-size:.625rem;color:var(--tsw-t4);flex-shrink:0}
.ts-brknum{display:flex;align-items:center;gap:.5rem;flex-shrink:0;position:relative;z-index:1;
 font-variant-numeric:tabular-nums;color:var(--tsw-t2)}
.ts-brknum .eur{color:var(--tsw-t4);min-width:3.5rem;text-align:right}
.ts-foot{flex-shrink:0;font-size:.625rem;color:var(--tsw-t4);text-align:center;padding-top:.25rem}
.tslink{background:transparent;border:none;padding:0;font:inherit;color:inherit;
 cursor:pointer;text-decoration:underline dotted var(--tsw-stroke);
 text-underline-offset:2px}
.tslink:hover,.tslink.on{color:var(--tsw-t3)}
.tslink.on{font-weight:500}
.ts-err{border:1px solid var(--tsw-stroke);border-radius:.375rem;padding:.75rem;
 color:var(--tsw-t3);font-size:.75rem;flex-shrink:0}
.ts-err .retry{margin-top:.5rem}
`

  function injectStyle() {
    if (document.getElementById('tsweb-style')) return
    const s = document.createElement('style')
    s.id = 'tsweb-style'
    s.textContent = CSS
    document.head.appendChild(s)
  }

  // ── Pricing table (USD per 1M tokens) ───────────────────────────────
  // VERBATIM PORT from the desktop plugin.js (v4.7.5). Keep both files in
  // sync — same keys, same policy (Mistral list prices, never sale prices;
  // OpenRouter catalog for foreign billing_provider; unpriced stays null).
  const PRICES = {
    // ── Mistral 5 Nano / Flash (Public Preview 17.12.2026; official list
    //    prices verified 30.12.2026 on Mistral's model + pricing pages) ──
    'mistral-5-nano': { input: 0.105, cached: 0.0125, output: 0.30 },
    'mistral-5-0-nano': { input: 0.105, cached: 0.0125, output: 0.30 },
    'mistral-5-flash': { input: 0.21, cached: 0.025, output: 0.60 },
    'mistral-5-0-flash': { input: 0.21, cached: 0.025, output: 0.60 },
    // ── Premier frontier (docs.mistral.ai/inference/pricing, verified 2026-09-19) ──
    // ── Mistral Large 4 "le Chonk" (open-weights GA 29.10.2026: list price cut from
    //    $1.36/$0.14/$4.18 to $0.7/$0.07/$2.1 — pricing page + Unite.AI weights-release coverage;
    //    launch sale $0.68/$0.07/$2.09 expired ~20.10.) ──
    'mistral-large-4-0': { input: 0.70, cached: 0.07, output: 2.10 },      // 1.05T MoE, 52B active
    'mistral-large-4': { input: 0.70, cached: 0.07, output: 2.10 },        // API alias → -0
    'mistral-large-4-0-8': { input: 0.70, cached: 0.07, output: 2.10 },    // ML4 4.0.8 "Patchstral" checkpoint, billing → mistral-large-4-0-a
    'mistral-large-4-0-8-fp4': { input: 0.70, cached: 0.07, output: 2.10 }, // NVFP4 variant, API alias of -0-8
    'mistral-large-latest': { input: 0.70, cached: 0.07, output: 2.10 },    // Large 4 API ID since 30.12.2026 docs check (previously Large 3)
    'mistral-large-2512': { input: 0.50, cached: 0.05, output: 1.50 },      // Large 3 legacy tier (deprecated 31.10.2026)
    'mistral-medium-latest': { input: 1.50, cached: 0.15, output: 7.50 },   // Mistral Medium 3.5
    'mistral-medium-2604': { input: 1.50, cached: 0.15, output: 7.50 },
    'mistral-medium-3-5': { input: 1.50, cached: 0.15, output: 7.50 },
    'mistral-medium-3.5': { input: 1.50, cached: 0.15, output: 7.50 },
    'mistral-medium': { input: 1.50, cached: 0.15, output: 7.50 },          // alias → 3.5
    'mistral-medium-3': { input: 0.40, cached: 0.04, output: 2.00 },         // Medium 3 legacy tier
    'mistral-small-latest': { input: 0.15, cached: 0.015, output: 0.60 },   // Mistral Small 4
    'mistral-small-2603': { input: 0.15, cached: 0.015, output: 0.60 },
    // ── Ministral 3 (official pricing page) ──
    'ministral-14b-latest': { input: 0.20, cached: 0.02, output: 0.20 },
    'ministral-14b-2512': { input: 0.20, cached: 0.02, output: 0.20 },
    'ministral-8b-latest': { input: 0.15, cached: 0.015, output: 0.15 },
    'ministral-8b-2512': { input: 0.15, cached: 0.015, output: 0.15 },
    'ministral-3b-latest': { input: 0.10, cached: 0.01, output: 0.10 },
    'ministral-3b-2512': { input: 0.10, cached: 0.01, output: 0.10 },
    // ── Codestral (official pricing page) ──
    'codestral-latest': { input: 0.30, cached: 0.03, output: 0.90 },
    'codestral-2508': { input: 0.30, cached: 0.03, output: 0.90 },
    'mistral-code-latest': { input: 0.30, cached: 0.03, output: 0.90 },     // Devstral-2-based
    'mistral-code-fim-latest': { input: 0.30, cached: 0.03, output: 0.90 }, // Codestral FIM
    'mistral-vibe-cli-latest': { input: 0.30, cached: 0.03, output: 0.90 }, // Devstral-2-based
    'mistral-vibe-cli-fast': { input: 0.30, cached: 0.03, output: 0.90 },
    'mistral-vibe-cli-with-tools': { input: 0.30, cached: 0.03, output: 0.90 },
    // ── Magistral (deprecated but live on the API; legacy list prices,
    //    no longer on the pricing page. Cache = 10% input, Mistral pattern) ──
    'magistral-medium-latest': { input: 2.00, cached: 0.20, output: 5.00 },
    'magistral-small-latest': { input: 0.50, cached: 0.05, output: 1.50 },
    // ── Third-party hosted on La Plateforme (official pricing page) ──
    'zai-glm-latest': { input: 1.40, cached: 0.14, output: 4.40 },  // Z.ai GLM 5.3/5.2 alias
    'zai-glm-5-4': { input: 1.40, cached: 0.18, output: 4.40 },    // GLM 5.4 GA 02.12.2026, official Mistral listing verified 30.12.2026
    'zai-glm-5-3': { input: 1.40, cached: 0.14, output: 4.40 },
    'zai-glm-5-2': { input: 1.40, cached: 0.14, output: 4.40 },
    'zai-glm-5': { input: 1.40, cached: 0.14, output: 4.40 },      // API alias, same listing
    'glm-5-latest': { input: 1.40, cached: 0.14, output: 4.40 },   // GLM 5.3 API alias, verified 30.12.2026
    'glm-5-latest-short': { input: 1.40, cached: 0.14, output: 4.40 }, // GLM 5.3 API alias, verified 30.12.2026
    'zai-glm-5-3-flash': { input: 0.15, cached: 0.03, output: 0.50 },  // Z.ai GLM 5.3 Flash, official listing 24.10.2026
    'deepseek-v4-1-flash-1017': { input: 0.30, cached: 0.007, output: 1.20 },  // DeepSeek V4.1 Flash 1017, official listing 28.10.2026 (Public Preview, regular list price — no sale)
    'deepseek-v4-1-flash-1214': { input: 0.30, cached: 0.007, output: 1.20 },  // DeepSeek V4.1 Flash 1214 (GA refresh of 1017, 12.12.2026) — Mistral docs build still lists 1017; same list assumed, OpenCode API cost-node confirms input/output unchanged (re-verified 14.12.2026). Re-verify cached when Mistral rolls its listing to 1214.
    'glm-5-2': { input: 1.40, cached: 0.14, output: 4.40 },
    // OpenCode Console model IDs (dotted style — Z.ai/La Plateforme serve the
    // hyphenated aliases above, so these IDs arrive ONLY from OpenCode traffic;
    // same prices as PRICES_OPENCODE_GO below, kept here so provider-less rows
    // (billing_provider empty/custom) still price. List prices — GLM 5.3 has
    // an active 60% launch sale ($0.56/$0.104/$1.76), see PRICES_OPENCODE_GO.)
    'glm-5.3': { input: 1.40, cached: 0.26, output: 4.40 },       // OpenCode Console list price 28.11.2026
    'glm-5.3-flash': { input: 0.15, cached: 0.03, output: 0.50 },  // OpenCode Console listing 28.11.2026
    'deepseek-v4.1-flash': { input: 0.30, cached: 0.006, output: 1.20 },  // OpenCode ID alias (dotted, same list as PRICES_OPENCODE_GO) — covers provider-less rows (vision-aux ledger row with empty billing_provider observed 22.12.2026); list price, active 60% launch sale $0.12/$0.0024/$0.48
    // Nous Inference API (inference-api.nousresearch.com) serves OpenRouter-style
    // model IDs. maintainer decision 2026-09-30: price with MISTRAL's own list prices,
    // not OpenRouter's. Where Mistral hosts the same model, use its La Plateforme
    // price (docs.mistral.ai/inference/pricing, verified 2026-09-30); models
    // Mistral does NOT host stay unpriced ('—', never fabricate a number):
    'z-ai/glm-5.3': { input: 1.40, cached: 0.14, output: 4.40 },  // = Z.ai GLM 5.3 hosted on La Plateforme
    // 'openai/gpt-6-astra-pro': not hosted by Mistral → no Mistral price → unpriced ('—').
    // Voxtral Small (audio→text, token-priced; legacy list, secondary source Sep 2026 —
    // no longer on the official pricing page)
    'voxtral-small-latest': { input: 0.10, cached: 0.01, output: 0.30 },
    'voxtral-small-2507': { input: 0.10, cached: 0.01, output: 0.30 },
    // Embeddings: input-only, per 1M tokens (output n/a)
    'codestral-embed': { input: 0.15, cached: 0.015, output: 0.00 },
    'codestral-embed-2505': { input: 0.15, cached: 0.015, output: 0.00 },
    'mistral-embed': { input: 0.10, cached: 0.01, output: 0.00 },   // legacy list price
    'mistral-embed-2312': { input: 0.10, cached: 0.01, output: 0.00 },
    // ── Free / research (API returns usage but costs 0) ──
    'labs-leanstral-1-5': { input: 0.00, cached: 0.00, output: 0.00 },
    'labs-leanstral-1-5-1': { input: 0.00, cached: 0.00, output: 0.00 },
    'mistral-moderation-2603': { input: 0.00, cached: 0.00, output: 0.00 },
    'stepfun/step-3.7-flash:free': { input: 0.00, cached: 0.00, output: 0.00 },  // OpenRouter free tier
    // NOT priced here (non-token billing, can't map to token usage):
    //   voxtral-mini-* / *-transcribe-* ($/min), voxtral-mini-tts-* ($/M chars),
    //   mistral-ocr-* ($/1000 pages). estimateCost() returns null → pane shows '—'.
  }

  // ── Provider-aware pricing (v4.5.0) ─────────────────────────────────
  // Lookup order in estimateCost():
  //   1. PRICES_PROVIDER[billing_provider][model]  — exact provider match
  //   2. PRICES[model]                              — model-only (provider unknown/other)
  //   3. null → '—'                                 — never guess
  // Provider keys match billing_provider from state.db EXACTLY ('openrouter',
  // 'nous', 'opencode-go') — no prefix matching (custom:mistral variants fall through to the
  // model-only path). Nous publishes no machine-readable price list; the
  // OpenRouter catalog is the best documented source.
  const PRICES_PROVIDER = {
    openrouter: null, // filled below with the generated OpenRouter catalog table
    nous: null,       // same source, separately maintained: Nous may deviate
    'opencode-go': null, // OpenCode Go subscription — Console list prices, table below
  }

  // ── OpenRouter catalog prices (source: openrouter.ai/api/v1/models,
  //    generated 2026-10-04 via scripts/gen_prices_openrouter.py —
  //    USD per 1M tokens; cached = input_cache_read; 0.00 = free tier.)
  //    459 curated models (text-in/text-out, priced or free, not expired,
  //    OR routing models excluded — they carry no own price).
  const PRICES_OPENROUTER = {
    'aion-labs/aion-2.0': { input: 0.8, cached: 0.2, output: 1.6 },
    'aion-labs/aion-3.0': { input: 3, cached: 0.75, output: 6 },
    'aion-labs/aion-3.0-mini': { input: 0.7, cached: 0.18, output: 1.4 },
    'aion-labs/aion-3.5': { input: 3, cached: 0.75, output: 6 },
    'aion-labs/aion-3.5-mini': { input: 0.7, cached: 0.18, output: 1.4 },
    'aion-labs/aion-rp-llama-3.1-8b': { input: 0.8, cached: 0, output: 1.6 },
    'amazon/nova-2-lite-v1': { input: 0.3, cached: 0, output: 2.5 },
    'amazon/nova-lite-v1': { input: 0.06, cached: 0, output: 0.24 },
    'amazon/nova-micro-v1': { input: 0.035, cached: 0, output: 0.14 },
    'amazon/nova-premier-v1': { input: 2.5, cached: 0.625, output: 12.5 },
    'amazon/nova-pro-v1': { input: 0.8, cached: 0, output: 3.2 },
    'anthracite-org/magnum-v4-72b': { input: 2.5, cached: 0, output: 5 },
    'anthropic/claude-fable-5': { input: 10, cached: 1, output: 50 },
    'anthropic/claude-fable-5.1': { input: 10, cached: 0.25, output: 50 },
    'anthropic/claude-fable-5.1:batch': { input: 5, cached: 0.125, output: 25 },
    'anthropic/claude-fable-5:batch': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-haiku-4.5': { input: 1, cached: 0.1, output: 5 },
    'anthropic/claude-haiku-4.5:batch': { input: 0.5, cached: 0.05, output: 2.5 },
    'anthropic/claude-opus-4.1': { input: 15, cached: 1.5, output: 75 },
    'anthropic/claude-opus-4.1:batch': { input: 7.5, cached: 0.75, output: 37.5 },
    'anthropic/claude-opus-4.5': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-opus-4.5:batch': { input: 2.5, cached: 0.25, output: 12.5 },
    'anthropic/claude-opus-4.6': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-opus-4.6:batch': { input: 2.5, cached: 0.25, output: 12.5 },
    'anthropic/claude-opus-4.7': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-opus-4.7:batch': { input: 2.5, cached: 0.25, output: 12.5 },
    'anthropic/claude-opus-4.8': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-opus-4.8:batch': { input: 2.5, cached: 0.25, output: 12.5 },
    'anthropic/claude-opus-5': { input: 5, cached: 0.5, output: 25 },
    'anthropic/claude-opus-5.5': { input: 4, cached: 0.2, output: 20 },
    'anthropic/claude-opus-5.5:batch': { input: 2, cached: 0.1, output: 10 },
    'anthropic/claude-opus-5:batch': { input: 2.5, cached: 0.25, output: 12.5 },
    'anthropic/claude-sonnet-4': { input: 3, cached: 0.3, output: 15 },
    'anthropic/claude-sonnet-4.5': { input: 3, cached: 0.3, output: 15 },
    'anthropic/claude-sonnet-4.5:batch': { input: 1.5, cached: 0.15, output: 7.5 },
    'anthropic/claude-sonnet-4.6': { input: 3, cached: 0.3, output: 15 },
    'anthropic/claude-sonnet-4.6:batch': { input: 1.5, cached: 0.15, output: 7.5 },
    'anthropic/claude-sonnet-5': { input: 2, cached: 0.2, output: 10 },
    'anthropic/claude-sonnet-5.5': { input: 2, cached: 0.2, output: 10 },
    'anthropic/claude-sonnet-5.5:batch': { input: 1, cached: 0.1, output: 5 },
    'anthropic/claude-sonnet-5:batch': { input: 1, cached: 0.1, output: 5 },
    'apodex/apodex-1.1-mini:free': { input: 0, cached: 0, output: 0 },
    'arcee-ai/trinity-large-thinking': { input: 0.25, cached: 0.06, output: 0.8 },
    'baidu/ernie-4.5-vl-424b-a47b': { input: 0.42, cached: 0, output: 1.25 },
    'bytedance/ui-tars-1.5-7b': { input: 0.1, cached: 0.1, output: 0.2 },
    'bytedance-seed/seed-1.6': { input: 0.25, cached: 0, output: 2 },
    'bytedance-seed/seed-1.6-flash': { input: 0.075, cached: 0, output: 0.3 },
    'bytedance-seed/seed-2-1-turbo': { input: 0.5, cached: 0, output: 2.5 },
    'bytedance-seed/seed-2.0-code': { input: 0.5, cached: 0, output: 3 },
    'bytedance-seed/seed-2.0-lite': { input: 0.25, cached: 0, output: 2 },
    'bytedance-seed/seed-2.0-mini': { input: 0.1, cached: 0, output: 0.4 },
    'cognitivecomputations/dolphin-mistral-24b-venice-edition': { input: 0.2, cached: 0, output: 0.9 },
    'cohere/command-a': { input: 2.5, cached: 0, output: 10 },
    'cohere/command-a-plus': { input: 0.3, cached: 0.15, output: 1.5 },
    'cohere/command-r-08-2024': { input: 0.15, cached: 0, output: 0.6 },
    'cohere/command-r-plus-08-2024': { input: 2.5, cached: 0, output: 10 },
    'cohere/command-r7b-12-2024': { input: 0.0375, cached: 0, output: 0.15 },
    'cohere/north-mini-code:free': { input: 0, cached: 0, output: 0 },
    'deepseek/deepseek-chat': { input: 0.2574, cached: 0, output: 1.0287 },
    'deepseek/deepseek-chat-v3-0324': { input: 0.25, cached: 0, output: 1 },
    'deepseek/deepseek-chat-v3.1': { input: 0.25, cached: 0.13, output: 0.95 },
    'deepseek/deepseek-r1': { input: 0.7, cached: 0, output: 2.5 },
    'deepseek/deepseek-r1-0528': { input: 0.5, cached: 0.35, output: 2.15 },
    'deepseek/deepseek-v3.1-terminus': { input: 0.27, cached: 0, output: 1 },
    'deepseek/deepseek-v3.2': { input: 0.28, cached: 0.028, output: 0.42 },
    'deepseek/deepseek-v3.2-exp': { input: 0.27, cached: 0, output: 0.41 },
    'deepseek/deepseek-v4-flash': { input: 0.0224, cached: 0.0224, output: 1.28 },
    'deepseek/deepseek-v4-flash-0731': { input: 0.0152, cached: 0.0152, output: 1.28 },
    'deepseek/deepseek-v4-flash-vision-exp': { input: 0.2156, cached: 0.00686, output: 0.6468 },
    'deepseek/deepseek-v4-pro': { input: 0.2088, cached: 0.0174, output: 0.4176 },
    'deepseek/deepseek-v4-pro-0813': { input: 0.85, cached: 0.7, output: 5 },
    'deepseek/deepseek-v4.1-flash': { input: 0.003, cached: 0.003, output: 2.4 },
    'deepseek/deepseek-v4.1-flash:batch': { input: 0.112, cached: 0.00336, output: 0.336 },
    'dots-studio/dots-3-note-preview:free': { input: 0, cached: 0, output: 0 },
    'fireworks/ember-1': { input: 3, cached: 0.3, output: 15 },
    'google/gemini-2.5-flash': { input: 0.3, cached: 0.03, output: 2.5 },
    'google/gemini-2.5-flash-image': { input: 0.3, cached: 0.03, output: 2.5 },
    'google/gemini-2.5-flash-lite': { input: 0.1, cached: 0.01, output: 0.4 },
    'google/gemini-2.5-flash-lite:batch': { input: 0.05, cached: 0.01, output: 0.2 },
    'google/gemini-2.5-flash:batch': { input: 0.15, cached: 0.03, output: 1.25 },
    'google/gemini-2.5-pro': { input: 1.25, cached: 0.125, output: 10 },
    'google/gemini-2.5-pro-preview': { input: 1.25, cached: 0.125, output: 10 },
    'google/gemini-2.5-pro:batch': { input: 0.625, cached: 0.125, output: 5 },
    'google/gemini-3-flash-preview': { input: 0.5, cached: 0.05, output: 3 },
    'google/gemini-3-flash-preview:batch': { input: 0.25, cached: 0, output: 1.5 },
    'google/gemini-3-pro-image': { input: 2, cached: 0.2, output: 12 },
    'google/gemini-3-pro-image-preview': { input: 2, cached: 0.2, output: 12 },
    'google/gemini-3.1-flash-image': { input: 0.5, cached: 0, output: 3 },
    'google/gemini-3.1-flash-image-preview': { input: 0.5, cached: 0, output: 3 },
    'google/gemini-3.1-flash-lite': { input: 0.25, cached: 0.025, output: 1.5 },
    'google/gemini-3.1-flash-lite-image': { input: 0.25, cached: 0, output: 1.5 },
    'google/gemini-3.1-flash-lite-preview': { input: 0.25, cached: 0.025, output: 1.5 },
    'google/gemini-3.1-flash-lite:batch': { input: 0.125, cached: 0.0125, output: 0.75 },
    'google/gemini-3.1-pro-preview': { input: 2, cached: 0.2, output: 12 },
    'google/gemini-3.1-pro-preview-customtools': { input: 2, cached: 0.2, output: 12 },
    'google/gemini-3.1-pro-preview:batch': { input: 1, cached: 0, output: 6 },
    'google/gemini-3.5-flash': { input: 1.5, cached: 0.15, output: 9 },
    'google/gemini-3.5-flash-lite': { input: 0.3, cached: 0.03, output: 2.5 },
    'google/gemini-3.5-flash-lite:batch': { input: 0.15, cached: 0.015, output: 1.25 },
    'google/gemini-3.5-flash:batch': { input: 0.75, cached: 0.075, output: 4.5 },
    'google/gemini-3.6-flash': { input: 0.75, cached: 0.075, output: 3.75 },
    'google/gemini-3.6-flash:batch': { input: 0.375, cached: 0.0375, output: 1.875 },
    'google/gemini-3.7-flash': { input: 0.75, cached: 0.075, output: 3.75 },
    'google/gemini-3.7-flash:batch': { input: 0.375, cached: 0.0375, output: 1.875 },
    'google/gemini-3.8-flash': { input: 0.75, cached: 0.075, output: 3.75 },
    'google/gemini-3.8-flash:batch': { input: 0.375, cached: 0.0375, output: 1.875 },
    'google/gemma-2-27b-it': { input: 0.65, cached: 0, output: 0.65 },
    'google/gemma-3-12b-it': { input: 0.05, cached: 0, output: 0.15 },
    'google/gemma-3-27b-it': { input: 0.08, cached: 0.04, output: 0.45 },
    'google/gemma-3-4b-it': { input: 0.05, cached: 0, output: 0.1 },
    'google/gemma-4-26b-a4b-it': { input: 0.0675, cached: 0.0375, output: 0.225 },
    'google/gemma-4-26b-a4b-it:free': { input: 0, cached: 0, output: 0 },
    'google/gemma-4-31b-it': { input: 0.09, cached: 0.05, output: 0.34 },
    'google/gemma-4-31b-it:free': { input: 0, cached: 0, output: 0 },
    'google/lyria-3-clip-preview': { input: 0, cached: 0, output: 0 },
    'google/lyria-3-pro-preview': { input: 0, cached: 0, output: 0 },
    'gryphe/mythomax-l2-13b': { input: 0.08, cached: 0, output: 0.11 },
    'ibm-granite/granite-4.0-h-micro': { input: 0.017, cached: 0, output: 0.112 },
    'ibm-granite/granite-4.2-8b': { input: 0.06, cached: 0.015, output: 0.25 },
    'inception/mercury-2': { input: 0.25, cached: 0.025, output: 0.75 },
    'inception/mercury-2.5': { input: 0.04, cached: 0.004, output: 0.15 },
    'inclusionai/ling-3.0-flash': { input: 0.021, cached: 0.0042, output: 0.063 },
    'inclusionai/ling-3.0-flash-fin': { input: 0.042, cached: 0.0084, output: 0.1232 },
    'inclusionai/ling-3.0-flash-sante:free': { input: 0, cached: 0, output: 0 },
    'inclusionai/ling-3.0-flash-vl': { input: 0.021, cached: 0.0042, output: 0.0616 },
    'inclusionai/ling-3.1-flash': { input: 0, cached: 0, output: 0 },
    'inference-net/schematron-v2-small': { input: 0.05, cached: 0.05, output: 0.23 },
    'inference-net/schematron-v2-turbo': { input: 0.03, cached: 0.03, output: 0.15 },
    'kwaipilot/kat-coder-pro-v2.5': { input: 0.74, cached: 0.15, output: 2.96 },
    'liquid/lfm-2.5-2.6b:free': { input: 0, cached: 0, output: 0 },
    'mancer/weaver': { input: 0.4, cached: 0, output: 0.75 },
    'meituan/longcat-2.0': { input: 0.3, cached: 0.006, output: 1.2 },
    'meta/muse-glimmer-30b': { input: 0.35, cached: 0.04, output: 1.5 },
    'meta/muse-spark-1.1': { input: 1.25, cached: 0.15, output: 4.25 },
    'meta/muse-spark-1.2': { input: 1.25, cached: 0.15, output: 4.25 },
    'meta/muse-spark-1.2-contributor': { input: 0.1, cached: 0.002, output: 0.2 },
    'meta/muse-spark-1.3': { input: 1.25, cached: 0.15, output: 4.25 },
    'meta/muse-spark-1.3-contributor': { input: 0.1, cached: 0.002, output: 0.2 },
    'meta-llama/llama-3.1-70b-instruct': { input: 0.4, cached: 0, output: 0.4 },
    'meta-llama/llama-3.1-8b-instruct': { input: 0.05, cached: 0.025, output: 0.08 },
    'meta-llama/llama-3.2-1b-instruct': { input: 0.027, cached: 0, output: 0.201 },
    'meta-llama/llama-3.2-3b-instruct': { input: 0.05, cached: 0, output: 0.33 },
    'meta-llama/llama-3.3-70b-instruct': { input: 0.22, cached: 0.11, output: 0.5 },
    'meta-llama/llama-4-maverick': { input: 0.1875, cached: 0, output: 0.6525 },
    'meta-llama/llama-4-scout': { input: 0.1, cached: 0, output: 0.3 },
    'meta-llama/llama-guard-4-12b': { input: 0.18, cached: 0, output: 0.18 },
    'microsoft/phi-4': { input: 0.07, cached: 0, output: 0.14 },
    'microsoft/wizardlm-2-8x22b': { input: 0.62, cached: 0, output: 0.62 },
    'minimax/minimax-01': { input: 0.2, cached: 0, output: 1.1 },
    'minimax/minimax-m1': { input: 0.55, cached: 0, output: 2.2 },
    'minimax/minimax-m2': { input: 0.3, cached: 0, output: 1.2 },
    'minimax/minimax-m2-her': { input: 0.3, cached: 0.03, output: 1.2 },
    'minimax/minimax-m2.1': { input: 0.3, cached: 0.03, output: 1.2 },
    'minimax/minimax-m2.5': { input: 0.27, cached: 0.027, output: 1.08 },
    'minimax/minimax-m2.7': { input: 0.21, cached: 0.042, output: 0.84 },
    'minimax/minimax-m3': { input: 0.3, cached: 0.06, output: 1.2 },
    'mistralai/codestral-2508': { input: 0.3, cached: 0.03, output: 0.9 },
    'mistralai/codestral-2508:batch': { input: 0.15, cached: 0.015, output: 0.45 },
    'mistralai/devstral-2512': { input: 0.4, cached: 0.04, output: 2 },
    'mistralai/ministral-14b-2512': { input: 0.2, cached: 0.02, output: 0.2 },
    'mistralai/ministral-3b-2512': { input: 0.1, cached: 0.01, output: 0.1 },
    'mistralai/ministral-8b-2512': { input: 0.15, cached: 0.015, output: 0.15 },
    'mistralai/ministral-8b-2512:batch': { input: 0.075, cached: 0.0075, output: 0.075 },
    'mistralai/mistral-large': { input: 2, cached: 0.2, output: 6 },
    'mistralai/mistral-large-2407': { input: 2, cached: 0.2, output: 6 },
    'mistralai/mistral-large-2512': { input: 0.5, cached: 0.05, output: 1.5 },
    'mistralai/mistral-large-2512:batch': { input: 0.25, cached: 0.025, output: 0.75 },
    'mistralai/mistral-medium-3': { input: 0.4, cached: 0.04, output: 2 },
    'mistralai/mistral-medium-3-5': { input: 1.5, cached: 0, output: 7.5 },
    'mistralai/mistral-medium-3-5:batch': { input: 0.75, cached: 0, output: 3.75 },
    'mistralai/mistral-medium-3.1': { input: 0.4, cached: 0.04, output: 2 },
    'mistralai/mistral-medium-3.1:batch': { input: 0.2, cached: 0.02, output: 1 },
    'mistralai/mistral-nemo': { input: 0.019, cached: 0, output: 0.03 },
    'mistralai/mistral-saba': { input: 0.2, cached: 0.02, output: 0.6 },
    'mistralai/mistral-small-24b-instruct-2501': { input: 0.05, cached: 0, output: 0.08 },
    'mistralai/mistral-small-2603': { input: 0.15, cached: 0.015, output: 0.6 },
    'mistralai/mistral-small-2603:batch': { input: 0.075, cached: 0.0075, output: 0.3 },
    'mistralai/mistral-small-3.1-24b-instruct': { input: 0.351, cached: 0, output: 0.555 },
    'mistralai/mistral-small-3.2-24b-instruct': { input: 0.09375, cached: 0, output: 0.25 },
    'mistralai/mixtral-8x22b-instruct': { input: 2, cached: 0.2, output: 6 },
    'mistralai/voxtral-small-24b-2507': { input: 0.1, cached: 0.01, output: 0.3 },
    'moonshotai/kimi-k2': { input: 0.57, cached: 0, output: 2.3 },
    'moonshotai/kimi-k2-0905': { input: 0.6, cached: 0, output: 2.5 },
    'moonshotai/kimi-k2-thinking': { input: 0.6, cached: 0, output: 2.5 },
    'moonshotai/kimi-k2.5': { input: 0.45, cached: 0.07, output: 2.25 },
    'moonshotai/kimi-k2.6': { input: 0.95, cached: 0.16, output: 4 },
    'moonshotai/kimi-k2.7-code': { input: 0.6712, cached: 0.18, output: 3.35 },
    'moonshotai/kimi-k3': { input: 0.72, cached: 0.7, output: 13 },
    'moonshotai/kimi-k3:batch': { input: 2.28, cached: 0.228, output: 11.4 },
    'morph/morph-v3-fast': { input: 0.8, cached: 0, output: 1.2 },
    'morph/morph-v3-large': { input: 0.9, cached: 0, output: 1.9 },
    'nex-agi/nex-n2.5-mini': { input: 0.025, cached: 0.0025, output: 0.1 },
    'nex-agi/nex-n2.5-pro': { input: 0.075, cached: 0.015, output: 0.25 },
    'nousresearch/hermes-3-llama-3.1-405b': { input: 1, cached: 0, output: 1 },
    'nousresearch/hermes-3-llama-3.1-70b': { input: 0.7, cached: 0, output: 0.7 },
    'nousresearch/hermes-4-405b': { input: 1, cached: 0, output: 3 },
    'nvidia/nemotron-3-nano-30b-a3b': { input: 0.05, cached: 0.03, output: 0.2 },
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': { input: 0, cached: 0, output: 0 },
    'nvidia/nemotron-3-super-120b-a12b': { input: 0.08, cached: 0, output: 0.45 },
    'nvidia/nemotron-3-super-120b-a12b:free': { input: 0, cached: 0, output: 0 },
    'nvidia/nemotron-3-ultra-550b-a55b': { input: 0.5, cached: 0.1, output: 2.2 },
    'nvidia/nemotron-3-ultra-550b-a55b:free': { input: 0, cached: 0, output: 0 },
    'nvidia/nemotron-3.5-content-safety': { input: 0.2, cached: 0, output: 0.2 },
    'nvidia/nemotron-3.5-content-safety:free': { input: 0, cached: 0, output: 0 },
    'nvidia/nemotron-3.5-lightning': { input: 0.0595, cached: 0.02975, output: 0.17 },
    'nvidia/nemotron-3.5-lightning:free': { input: 0, cached: 0, output: 0 },
    'openai/gpt-3.5-turbo': { input: 0.5, cached: 0, output: 1.5 },
    'openai/gpt-3.5-turbo-0613': { input: 1, cached: 0, output: 2 },
    'openai/gpt-3.5-turbo-16k': { input: 3, cached: 0, output: 4 },
    'openai/gpt-3.5-turbo-instruct': { input: 1.5, cached: 0, output: 2 },
    'openai/gpt-3.5-turbo:batch': { input: 0.25, cached: 0, output: 0.75 },
    'openai/gpt-4': { input: 30, cached: 0, output: 60 },
    'openai/gpt-4-turbo': { input: 10, cached: 0, output: 30 },
    'openai/gpt-4-turbo:batch': { input: 5, cached: 0, output: 15 },
    'openai/gpt-4.1': { input: 2, cached: 0.5, output: 8 },
    'openai/gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
    'openai/gpt-4.1-mini:batch': { input: 0.2, cached: 0.05, output: 0.8 },
    'openai/gpt-4.1-nano': { input: 0.1, cached: 0.025, output: 0.4 },
    'openai/gpt-4.1-nano:batch': { input: 0.05, cached: 0.0125, output: 0.2 },
    'openai/gpt-4.1:batch': { input: 1, cached: 0.25, output: 4 },
    'openai/gpt-4o': { input: 2.5, cached: 1.25, output: 10 },
    'openai/gpt-4o-2024-05-13': { input: 5, cached: 0, output: 15 },
    'openai/gpt-4o-2024-08-06': { input: 2.5, cached: 1.25, output: 10 },
    'openai/gpt-4o-2024-11-20': { input: 2.5, cached: 1.25, output: 10 },
    'openai/gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.6 },
    'openai/gpt-4o-mini-2024-07-18': { input: 0.15, cached: 0.075, output: 0.6 },
    'openai/gpt-4o-mini:batch': { input: 0.075, cached: 0.0375, output: 0.3 },
    'openai/gpt-4o:batch': { input: 1.25, cached: 0.625, output: 5 },
    'openai/gpt-5': { input: 1.25, cached: 0.125, output: 10 },
    'openai/gpt-5-image': { input: 10, cached: 1.25, output: 10 },
    'openai/gpt-5-image-mini': { input: 2.5, cached: 0.25, output: 2 },
    'openai/gpt-5-mini': { input: 0.25, cached: 0.025, output: 2 },
    'openai/gpt-5-mini:batch': { input: 0.125, cached: 0.0125, output: 1 },
    'openai/gpt-5-nano': { input: 0.05, cached: 0.005, output: 0.4 },
    'openai/gpt-5-nano:batch': { input: 0.025, cached: 0.0025, output: 0.2 },
    'openai/gpt-5-pro': { input: 15, cached: 0, output: 120 },
    'openai/gpt-5-pro:batch': { input: 7.5, cached: 0, output: 60 },
    'openai/gpt-5.1': { input: 1.25, cached: 0.125, output: 10 },
    'openai/gpt-5.1-codex': { input: 1.25, cached: 0.13, output: 10 },
    'openai/gpt-5.1-codex-max': { input: 1.25, cached: 0.125, output: 10 },
    'openai/gpt-5.1-codex-mini': { input: 0.25, cached: 0.03, output: 2 },
    'openai/gpt-5.1:batch': { input: 0.625, cached: 0.0625, output: 5 },
    'openai/gpt-5.2': { input: 1.75, cached: 0.175, output: 14 },
    'openai/gpt-5.2-chat': { input: 1.75, cached: 0.175, output: 14 },
    'openai/gpt-5.2-codex': { input: 1.75, cached: 0.175, output: 14 },
    'openai/gpt-5.2-pro': { input: 21, cached: 0, output: 168 },
    'openai/gpt-5.2-pro:batch': { input: 10.5, cached: 0, output: 84 },
    'openai/gpt-5.2:batch': { input: 0.875, cached: 0.0875, output: 7 },
    'openai/gpt-5.3-codex': { input: 1.75, cached: 0.175, output: 14 },
    'openai/gpt-5.4': { input: 2.5, cached: 0.25, output: 15 },
    'openai/gpt-5.4-image-2': { input: 8, cached: 2, output: 15 },
    'openai/gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
    'openai/gpt-5.4-mini:batch': { input: 0.375, cached: 0.0375, output: 2.25 },
    'openai/gpt-5.4-nano': { input: 0.2, cached: 0.02, output: 1.25 },
    'openai/gpt-5.4-nano:batch': { input: 0.1, cached: 0.01, output: 0.625 },
    'openai/gpt-5.4-pro': { input: 30, cached: 0, output: 180 },
    'openai/gpt-5.4-pro:batch': { input: 15, cached: 0, output: 90 },
    'openai/gpt-5.4:batch': { input: 1.25, cached: 0.125, output: 7.5 },
    'openai/gpt-5.5': { input: 5, cached: 0.5, output: 30 },
    'openai/gpt-5.5-pro': { input: 30, cached: 0, output: 180 },
    'openai/gpt-5.5-pro:batch': { input: 15, cached: 0, output: 90 },
    'openai/gpt-5.5:batch': { input: 2.5, cached: 0.25, output: 15 },
    'openai/gpt-5.6-luna': { input: 0.2, cached: 0.02, output: 1.2 },
    'openai/gpt-5.6-luna-pro': { input: 0.2, cached: 0.02, output: 1.2 },
    'openai/gpt-5.6-luna-pro:batch': { input: 0.1, cached: 0.01, output: 0.6 },
    'openai/gpt-5.6-luna:batch': { input: 0.1, cached: 0.01, output: 0.6 },
    'openai/gpt-5.6-sol': { input: 2, cached: 0.2, output: 10 },
    'openai/gpt-5.6-sol-pro': { input: 4, cached: 0.4, output: 20 },
    'openai/gpt-5.6-sol-pro:batch': { input: 1, cached: 0.1, output: 5 },
    'openai/gpt-5.6-sol:batch': { input: 1, cached: 0.1, output: 5 },
    'openai/gpt-5.6-terra': { input: 2, cached: 0.2, output: 12 },
    'openai/gpt-5.6-terra-pro': { input: 2, cached: 0.2, output: 12 },
    'openai/gpt-5.6-terra-pro:batch': { input: 1, cached: 0.1, output: 6 },
    'openai/gpt-5.6-terra:batch': { input: 1, cached: 0.1, output: 6 },
    'openai/gpt-5:batch': { input: 0.625, cached: 0.0625, output: 5 },
    'openai/gpt-6-astra': { input: 10, cached: 1, output: 50 },
    'openai/gpt-6-astra-pro': { input: 10, cached: 1, output: 50 },
    'openai/gpt-6-astra-pro:batch': { input: 5, cached: 0.5, output: 25 },
    'openai/gpt-6-astra:batch': { input: 5, cached: 0.5, output: 25 },
    'openai/gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
    'openai/gpt-6-luna-pro': { input: 0.1, cached: 0.01, output: 0.5 },
    'openai/gpt-6-luna-pro:batch': { input: 0.05, cached: 0.005, output: 0.25 },
    'openai/gpt-6-luna:batch': { input: 0.05, cached: 0.005, output: 0.25 },
    'openai/gpt-6-sol': { input: 2, cached: 0.2, output: 10 },
    'openai/gpt-6-sol-pro': { input: 2, cached: 0.2, output: 10 },
    'openai/gpt-6-sol-pro:batch': { input: 1, cached: 0.1, output: 5 },
    'openai/gpt-6-sol:batch': { input: 1, cached: 0.1, output: 5 },
    'openai/gpt-6.1-sol': { input: 2, cached: 0.1, output: 10 },
    'openai/gpt-6.1-sol-pro': { input: 2, cached: 0.1, output: 10 },
    'openai/gpt-audio': { input: 2.5, cached: 0, output: 10 },
    'openai/gpt-audio-mini': { input: 0.6, cached: 0, output: 2.4 },
    'openai/gpt-chat-latest': { input: 5, cached: 0.5, output: 30 },
    'openai/gpt-oss-120b': { input: 0.037, cached: 0, output: 0.17 },
    'openai/gpt-oss-120b:batch': { input: 0.0296, cached: 0, output: 0.136 },
    'openai/gpt-oss-20b': { input: 0.018, cached: 0.009, output: 0.09 },
    'openai/gpt-oss-20b:batch': { input: 0.024, cached: 0, output: 0.112 },
    'openai/gpt-oss-safeguard-20b': { input: 0.075, cached: 0.0375, output: 0.3 },
    'openai/o1': { input: 15, cached: 7.5, output: 60 },
    'openai/o1-pro': { input: 150, cached: 0, output: 600 },
    'openai/o3': { input: 2, cached: 0.5, output: 8 },
    'openai/o3-mini': { input: 1.1, cached: 0.55, output: 4.4 },
    'openai/o3-mini-high': { input: 1.1, cached: 0.55, output: 4.4 },
    'openai/o3-mini:batch': { input: 0.55, cached: 0.275, output: 2.2 },
    'openai/o3-pro': { input: 20, cached: 0, output: 80 },
    'openai/o3:batch': { input: 1, cached: 0.25, output: 4 },
    'openai/o4-mini': { input: 1.1, cached: 0.275, output: 4.4 },
    'openai/o4-mini-high': { input: 1.1, cached: 0.275, output: 4.4 },
    'openai/o4-mini:batch': { input: 0.55, cached: 0.1375, output: 2.2 },
    'openrouter/free': { input: 0, cached: 0, output: 0 },
    'perceptron/perceptron-mk1': { input: 0.15, cached: 0, output: 1.5 },
    'perceptron/perceptron-mk1.5': { input: 0.15, cached: 0, output: 1.5 },
    'perplexity/sonar': { input: 1, cached: 0, output: 1 },
    'perplexity/sonar-deep-research': { input: 2, cached: 0, output: 8 },
    'perplexity/sonar-pro': { input: 3, cached: 0, output: 15 },
    'perplexity/sonar-pro-search': { input: 3, cached: 0, output: 15 },
    'perplexity/sonar-reasoning-pro': { input: 2, cached: 0, output: 8 },
    'poolside/laguna-s-2.1': { input: 0.09, cached: 0.009, output: 0.18 },
    'poolside/laguna-s-2.1:free': { input: 0, cached: 0, output: 0 },
    'poolside/laguna-xs-2.1': { input: 0.06, cached: 0.03, output: 0.12 },
    'poolside/laguna-xs-2.1:free': { input: 0, cached: 0, output: 0 },
    'prism-ml/ternary-bonsai-2-27b': { input: 0.075, cached: 0.0375, output: 0.5 },
    'qwen/qwen-2.5-72b-instruct': { input: 0.36, cached: 0, output: 0.4 },
    'qwen/qwen-2.5-7b-instruct': { input: 0.1, cached: 0, output: 0.2 },
    'qwen/qwen-2.5-coder-32b-instruct': { input: 0.66, cached: 0, output: 1 },
    'qwen/qwen-plus': { input: 0.26, cached: 0.052, output: 0.78 },
    'qwen/qwen-plus-2025-07-28': { input: 0.26, cached: 0, output: 0.78 },
    'qwen/qwen2.5-vl-72b-instruct': { input: 0.8, cached: 0.4, output: 1 },
    'qwen/qwen3-14b': { input: 0.12, cached: 0, output: 0.24 },
    'qwen/qwen3-235b-a22b': { input: 0.455, cached: 0, output: 1.82 },
    'qwen/qwen3-235b-a22b-2507': { input: 0.0875, cached: 0.0175, output: 0.35 },
    'qwen/qwen3-235b-a22b-thinking-2507': { input: 0.23, cached: 0, output: 2.3 },
    'qwen/qwen3-30b-a3b': { input: 0.12, cached: 0, output: 0.5 },
    'qwen/qwen3-30b-a3b-instruct-2507': { input: 0.04815, cached: 0, output: 0.19305 },
    'qwen/qwen3-30b-a3b-thinking-2507': { input: 0.2, cached: 0, output: 2.4 },
    'qwen/qwen3-32b': { input: 0.08, cached: 0, output: 0.28 },
    'qwen/qwen3-8b': { input: 0.117, cached: 0, output: 0.455 },
    'qwen/qwen3-coder': { input: 0.3, cached: 0.1, output: 1 },
    'qwen/qwen3-coder-30b-a3b-instruct': { input: 0.07, cached: 0, output: 0.28 },
    'qwen/qwen3-coder-flash': { input: 0.195, cached: 0.039, output: 0.975 },
    'qwen/qwen3-coder-next': { input: 0.12, cached: 0.07, output: 0.8 },
    'qwen/qwen3-coder-plus': { input: 0.65, cached: 0.13, output: 3.25 },
    'qwen/qwen3-max': { input: 0.78, cached: 0.156, output: 3.9 },
    'qwen/qwen3-max-thinking': { input: 0.78, cached: 0, output: 3.9 },
    'qwen/qwen3-next-80b-a3b-instruct': { input: 0.1, cached: 0.07, output: 1.1 },
    'qwen/qwen3-next-80b-a3b-thinking': { input: 0.15, cached: 0, output: 1.2 },
    'qwen/qwen3-vl-235b-a22b-instruct': { input: 0.21, cached: 0.1, output: 1.9 },
    'qwen/qwen3-vl-235b-a22b-thinking': { input: 0.4, cached: 0, output: 4 },
    'qwen/qwen3-vl-30b-a3b-instruct': { input: 0.15, cached: 0, output: 0.6 },
    'qwen/qwen3-vl-30b-a3b-thinking': { input: 0.2, cached: 0, output: 2.4 },
    'qwen/qwen3-vl-32b-instruct': { input: 0.104, cached: 0, output: 0.416 },
    'qwen/qwen3-vl-8b-instruct': { input: 0.117, cached: 0, output: 0.455 },
    'qwen/qwen3-vl-8b-thinking': { input: 0.18, cached: 0, output: 2.1 },
    'qwen/qwen3.5-122b-a10b': { input: 0.26, cached: 0, output: 2.08 },
    'qwen/qwen3.5-27b': { input: 0.195, cached: 0, output: 1.56 },
    'qwen/qwen3.5-35b-a3b': { input: 0.15, cached: 0.05, output: 1 },
    'qwen/qwen3.5-397b-a17b': { input: 0.55, cached: 0.225, output: 3.5 },
    'qwen/qwen3.5-9b': { input: 0.1, cached: 0, output: 0.15 },
    'qwen/qwen3.5-flash-02-23': { input: 0.065, cached: 0, output: 0.26 },
    'qwen/qwen3.5-plus-02-15': { input: 0.26, cached: 0, output: 1.56 },
    'qwen/qwen3.5-plus-20260420': { input: 0.3, cached: 0, output: 1.8 },
    'qwen/qwen3.6-27b': { input: 0.32, cached: 0, output: 3.2 },
    'qwen/qwen3.6-35b-a3b': { input: 0.15, cached: 0.05, output: 1 },
    'qwen/qwen3.6-flash': { input: 0.1875, cached: 0, output: 1.125 },
    'qwen/qwen3.6-max-preview': { input: 1.027, cached: 0, output: 6.162 },
    'qwen/qwen3.6-plus': { input: 0.325, cached: 0, output: 1.95 },
    'qwen/qwen3.7-flash': { input: 0.03, cached: 0.006, output: 0.13 },
    'qwen/qwen3.7-max': { input: 1.475, cached: 0.295, output: 4.425 },
    'qwen/qwen3.7-plus': { input: 0.32, cached: 0.064, output: 1.28 },
    'qwen/qwen3.8-2.4t-a95b': { input: 2, cached: 0.25, output: 6 },
    'qwen/qwen3.8-27b': { input: 0.425, cached: 0.085, output: 2.55 },
    'qwen/qwen3.8-27b:free': { input: 0, cached: 0, output: 0 },
    'qwen/qwen3.8-flash': { input: 0.15, cached: 0.016, output: 0.47 },
    'qwen/qwen3.8-max-0902': { input: 2, cached: 0.25, output: 6 },
    'qwen/qwen3.8-max-prime': { input: 4, cached: 0.5, output: 12 },
    'qwen/qwen3.8-omni-flash': { input: 0.15, cached: 0.016, output: 0.47 },
    'rekaai/reka-edge': { input: 0.1, cached: 0, output: 0.1 },
    'rekaai/reka-flash-3': { input: 0.1, cached: 0, output: 0.2 },
    'relace/relace-apply-3': { input: 0.85, cached: 0, output: 1.25 },
    'relace/relace-search': { input: 1, cached: 0, output: 3 },
    'sakana/fugu-max': { input: 2, cached: 0.25, output: 6 },
    'sakana/fugu-ultra': { input: 5, cached: 0.5, output: 30 },
    'sakana/fugu-ultra-v2': { input: 5, cached: 0.5, output: 30 },
    'sakana/sakana-namazu': { input: 0.95, cached: 0.15, output: 4 },
    'sao10k/l3-lunaris-8b': { input: 0.04, cached: 0, output: 0.05 },
    'sao10k/l3.1-euryale-70b': { input: 0.85, cached: 0, output: 0.85 },
    'sao10k/l3.3-euryale-70b': { input: 0.65, cached: 0, output: 0.75 },
    'stealth/space-bunny-alpha': { input: 0, cached: 0, output: 0 },
    'stepfun/step-3.5-flash': { input: 0.1, cached: 0, output: 0.3 },
    'stepfun/step-3.7-flash': { input: 0.2, cached: 0.04, output: 1.15 },
    'tencent/hunyuan-a13b-instruct': { input: 0.14, cached: 0, output: 0.57 },
    'tencent/hy-mt2-1.8b': { input: 0.044, cached: 0, output: 0.177 },
    'tencent/hy-mt2-30b-a3b': { input: 0.074, cached: 0, output: 0.295 },
    'tencent/hy-mt2-7b': { input: 0.074, cached: 0, output: 0.295 },
    'tencent/hy3': { input: 0.132, cached: 0.033, output: 0.528 },
    'tencent/hy3-preview': { input: 0.18, cached: 0.06, output: 0.6 },
    'tencent/hy4-preview': { input: 0.834, cached: 0.042, output: 2.501 },
    'thedrummer/cydonia-24b-v4.1': { input: 0.3, cached: 0.15, output: 0.5 },
    'thedrummer/skyfall-36b-v2': { input: 0.55, cached: 0.25, output: 0.8 },
    'thedrummer/unslopnemo-12b': { input: 0.4, cached: 0, output: 0.4 },
    'thinkingmachines/inkling': { input: 0.95, cached: 0.16, output: 4.05 },
    'thinkingmachines/inkling-small': { input: 0.45, cached: 0.1, output: 1.2 },
    'thinkingmachines/inkling-small:free': { input: 0, cached: 0, output: 0 },
    'thinkingmachines/inkling:free': { input: 0, cached: 0, output: 0 },
    'unbiased/pareto': { input: 2.5, cached: 0.25, output: 7.5 },
    'unbiased/pareto-26.10-preview': { input: 0.8, cached: 0.03, output: 3.2 },
    'undi95/remm-slerp-l2-13b': { input: 0.35, cached: 0, output: 0.65 },
    'upstage/solar-mini4': { input: 0.05, cached: 0.005, output: 0.2 },
    'upstage/solar-pro-3': { input: 0.15, cached: 0.015, output: 0.6 },
    'upstage/solar-pro4': { input: 0.09, cached: 0.018, output: 0.36 },
    'writer/palmyra-x5': { input: 0.6, cached: 0, output: 6 },
    'x-ai/grok-4.20': { input: 1.25, cached: 0.2, output: 2.5 },
    'x-ai/grok-4.20-multi-agent': { input: 1.25, cached: 0.2, output: 2.5 },
    'x-ai/grok-4.3': { input: 1.25, cached: 0.2, output: 2.5 },
    'x-ai/grok-4.3:batch': { input: 1, cached: 0.16, output: 2 },
    'x-ai/grok-4.5': { input: 2, cached: 0.3, output: 6 },
    'x-ai/grok-4.6': { input: 2, cached: 0.5, output: 6 },
    'x-ai/grok-4.7': { input: 2, cached: 0.5, output: 6 },
    'x-ai/grok-build-0.1': { input: 1, cached: 0.2, output: 2 },
    'xiaomi/mimo-v2.5': { input: 0.14, cached: 0.0028, output: 0.28 },
    'xiaomi/mimo-v2.5-pro': { input: 0.435, cached: 0.0036, output: 0.87 },
    'xiaomi/mimo-v2.6-flash': { input: 0.14, cached: 0.0028, output: 0.28 },
    'xiaomi/mimo-v2.6-pro': { input: 0.435, cached: 0.0036, output: 0.87 },
    'xiaomi/mimo-v2.6-pro-ultraspeed': { input: 4.35, cached: 0.036, output: 8.7 },
    'z-ai/glm-4.5': { input: 0.6, cached: 0.11, output: 2.2 },
    'z-ai/glm-4.5-air': { input: 0.13, cached: 0.025, output: 0.85 },
    'z-ai/glm-4.5v': { input: 0.6, cached: 0.11, output: 1.8 },
    'z-ai/glm-4.6': { input: 0.43, cached: 0.08, output: 1.75 },
    'z-ai/glm-4.6v': { input: 0.3, cached: 0.05, output: 0.9 },
    'z-ai/glm-4.7': { input: 0.6, cached: 0.11, output: 2.2 },
    'z-ai/glm-4.7-flash': { input: 0.0605, cached: 0, output: 0.4 },
    'z-ai/glm-5': { input: 0.6, cached: 0.12, output: 1.92 },
    'z-ai/glm-5-turbo': { input: 1.2, cached: 0.24, output: 4 },
    'z-ai/glm-5.1': { input: 1.4, cached: 0.26, output: 4.4 },
    'z-ai/glm-5.2': { input: 0.38, cached: 0.26, output: 3.49 },
    'z-ai/glm-5.3': { input: 1.4, cached: 0.14, output: 4.4 },
    'z-ai/glm-5.3-flash': { input: 0.15, cached: 0.03, output: 0.5 },
    'z-ai/glm-5.3-flash:batch': { input: 0.06, cached: 0.012, output: 0.2 },
    'z-ai/glm-5.3-flashx': { input: 0.37, cached: 0.09, output: 1.25 },
    'z-ai/glm-5.3-prime': { input: 2.8, cached: 0.56, output: 8.8 },
    'z-ai/glm-5.3:batch': { input: 0.45, cached: 0.1, output: 2 },
    'z-ai/glm-5v-turbo': { input: 1.2, cached: 0.24, output: 4 },
    '~anthropic/claude-fable-latest': { input: 10, cached: 0.25, output: 50 },
    '~anthropic/claude-haiku-latest': { input: 1, cached: 0.1, output: 5 },
    '~anthropic/claude-opus-latest': { input: 4, cached: 0.2, output: 20 },
    '~anthropic/claude-sonnet-latest': { input: 2, cached: 0.2, output: 10 },
    '~deepseek/deepseek-flash-latest': { input: 0.003, cached: 0.003, output: 2.4 },
    '~deepseek/deepseek-pro-latest': { input: 0.1901, cached: 0.19, output: 4.2 },
    '~deepseek/deepseek-v4-flash-latest': { input: 0.0152, cached: 0.0152, output: 1.28 },
    '~google/gemini-flash-latest': { input: 0.75, cached: 0.075, output: 3.75 },
    '~google/gemini-pro-latest': { input: 2, cached: 0.2, output: 12 },
    '~moonshotai/kimi-latest': { input: 0.6756, cached: 0.45, output: 13 },
    '~openai/gpt-astra-latest': { input: 10, cached: 1, output: 50 },
    '~openai/gpt-luna-latest': { input: 0.1, cached: 0.01, output: 0.5 },
    '~openai/gpt-mini-latest': { input: 0.75, cached: 0.075, output: 4.5 },
    '~openai/gpt-sol-latest': { input: 2, cached: 0.1, output: 10 },
    '~openai/gpt-terra-latest': { input: 2, cached: 0.2, output: 12 },
    '~x-ai/grok-latest': { input: 2, cached: 0.5, output: 6 },
    '~z-ai/glm-flash-latest': { input: 0.0352, cached: 0.0352, output: 0.5 },
    '~z-ai/glm-latest': { input: 0.05, cached: 0.04, output: 5 },
  }

  // Wiring (after the table declaration — TDZ-safe):
  PRICES_PROVIDER.openrouter = PRICES_OPENROUTER
  PRICES_PROVIDER.nous = PRICES_OPENROUTER

  // ── OpenCode Console / Go catalog (source: opencode.ai/console/models,
  //    model IDs from opencode.ai/docs/console/models, both verified
  //    2026-11-28) — USD per 1M tokens; cached = cache read. Console also
  //    lists a separate cache-write price for some models; the usage pipeline
  //    bills cache writes as fresh input, so that column is not modelled.
  //    The Go subscription itself bills flat monthly — the Console per-token
  //    list prices serve as the cost reference, the same way a bundled plan
  //    is priced at list. GLM 5.3 + DeepSeek V4.1 Flash carry an ACTIVE 60%
  //    launch discount on the models page — entered at LIST prices (decision 2026-11-28: conservative, the sale is temporary); the
  //    discounted rates are documented on the entries and can be layered
  //    per-user via prices.json overrides if ever wanted.
  //    56 table entries (49 paid catalog models + qwen3-embedding-8b
  //    embedding helper, 2026-12-29 + beam-contributor,
  //    subq-savant-1.4-free and iceman-contributor-free at $0 +
  //    muse-spark-1.2/1.3-contributor + 'hy4' ledger-ID alias). Known-$0
  //    contributor models ARE priced at 0 so the UI shows $0.00 — '—'
  //    stays reserved for genuinely unknown prices (maintainer decision
  //    02.12.2026). Provider key 'opencode-go' matches billing_provider
  //    from state.db exactly
  //    (no prefix matching — provider-less rows fall through to the model-only
  //    glm-5.3 aliases in PRICES).
  const PRICES_OPENCODE_GO = {
    'beam-contributor': { input: 0, cached: 0, output: 0 },  // contributor/training model (reflection/beam-1.0); API list $0/$0 (01.12.2026) — priced $0 so the UI shows $0.00 instead of unpriced (replaces beam-free)
    'claude-fable-5-1': { input: 10, cached: 0.25, output: 50 },
    'claude-haiku-5-5': { input: 0.10, cached: 0.01, output: 0.50 },
    'claude-opus-5-5': { input: 4, cached: 0.20, output: 20 },
    'claude-sonnet-5-5': { input: 2, cached: 0.20, output: 10 },
    'deepseek-v4-pro': { input: 1.74, cached: 0.145, output: 3.48 },
    'deepseek-v4.1-flash': { input: 0.30, cached: 0.006, output: 1.20 },  // list price; active 60% launch sale: $0.12/$0.0024/$0.48
    'deepseek-v4.1-flash-fast': { input: 0.60, cached: 0.012, output: 2.40 },  // fast serving tier of deepseek-v4.1-flash (API list 16.12.2026); API basis $0.30/$0.006/$1.20 carries the base's weekday x2 peak multipliers — entered at list (basis x 2; relation verified on the base via console); console does not list it yet
    'gemini-3.5-flash-lite': { input: 0.30, cached: 0.03, output: 2.50 },
    'gemini-3.8-flash': { input: 1.50, cached: 0.15, output: 7.50 },
    'gemini-4-argon': { input: 4, cached: 0.20, output: 20 },  // API list 29.11.2026: planned 2x multiplier (from 2026-12-01) pre-rolled into base; console lags at $2/$10
    'glm-5.3': { input: 1.40, cached: 0.26, output: 4.40 },  // list price; active 60% launch sale: $0.56/$0.104/$1.76
    'glm-5.3-fast': { input: 2.80, cached: 0.52, output: 8.80 },  // API list 20.12.2026 — fast serving tier of glm-5.3 (same canonical model zhipuai/glm-5.3, 2x list, no multiplier); console + docs confirm $2.80/$8.80/$0.52; docs: temporary, limited time; Go-Plus allowance 80/month vs 400 for the base
    'glm-5.3-flash': { input: 0.15, cached: 0.03, output: 0.50 },
    'glm-5.4': { input: 1.40, cached: 0.26, output: 4.40 },  // API list 03.12.2026 (same as GLM-5.3); console does not list it yet — data page shows $1.20/$4.18 (observed, not Go list)
    'grok-4.7': { input: 2, cached: 0.50, output: 6 },
    'grok-build-0.1': { input: 1, cached: 0.20, output: 2 },
    'gpt-5.3-codex': { input: 1.75, cached: 0.175, output: 14 },
    'gpt-5.3-codex-spark': { input: 1.75, cached: 0.175, output: 14 },
    'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.50 },
    'gpt-5.4-nano': { input: 0.20, cached: 0.02, output: 1.25 },
    'gpt-5.5': { input: 5, cached: 0.50, output: 30 },
    'gpt-5.5-pro': { input: 30, cached: 30, output: 180 },
    'gpt-5.6-luna': { input: 0.20, cached: 0.02, output: 1.20 },  // backfill 20.12.2026 (Go catalog since 2026-07-09, pre-watch-baseline); console + docs confirm $0.20/$0.02/$1.20; context >272K override $0.40/$0.04/$1.80 not modelled (same as gpt-6-luna); cache write 30m/12h not modelled; Go-Plus allowance 60/month
    'gpt-5.6-terra': { input: 2, cached: 0.20, output: 12 },
    'gpt-6-astra': { input: 10, cached: 1, output: 50 },
    'gpt-6-luna': { input: 0.10, cached: 0.01, output: 0.50 },
    'gpt-6.1-sol': { input: 2, cached: 0.10, output: 10 },
    'hy4': { input: 0.07, cached: 0.003, output: 0.281 },  // ledger-ID alias of hy4-flash — OpenCode billing rows report bare 'hy4' (ledger row observed 02.12.2026)
    'hy4-flash': { input: 0.07, cached: 0.003, output: 0.281 },  // API list 30.11.2026, GA of hy4-flash-free; console does not list it yet
    'iceman-contributor-free': { input: 0, cached: 0, output: 0 },  // backfill 20.12.2026 (Go catalog since 2026-10-24, pre-watch-baseline); $0 contributor/training tier (training:true, no Go allotment) — priced $0 so the UI shows $0.00; docs lists 'Iceman Free' (iceman-free) as stealth free model — different id, API catalog carries only this contributor id
    'kimi-k2.7-code': { input: 0.95, cached: 0.19, output: 4 },
    'kimi-k3': { input: 3, cached: 0.30, output: 15 },
    'kimi-k3.1-pro': { input: 2, cached: 0.20, output: 10 },  // backfill 20.12.2026: in the Go API catalog since 2026-10-23 (pre-baseline of the watch, never alerted, missed in the table); console + docs confirm $2/$10/$0.20 (+$2 cache write, not modelled)
    'kimi-k3.1-pro-fast': { input: 4, cached: 0.40, output: 20 },  // API list 20.12.2026 — fast serving tier of kimi-k3.1-pro (same canonical model moonshotai/kimi-k3.1-pro, 2x list, no multiplier); console + docs confirm $4/$20/$0.40; docs: temporary, limited time; Go-Plus allowance 80/month vs 120 for the base
    'kimi-k3.2-flash': { input: 0.30, cached: 0.006, output: 1.20 },  // API list 22.12.2026 (GA day, release 2026-12-22) — smaller, faster multimodal Kimi flash tier (1M ctx, video input, reasoning effort low/high/max); models.dev catalog confirms $0.30/$1.20/$0.006 (+$0.30 cache write, not modelled); console build lags; zdr:true; Go-Plus allowance 60/month
    'longcat-2.5': { input: 0.30, cached: 0.006, output: 1.20 },  // backfill 20.12.2026 (Go catalog since 2026-11-02, pre-watch-baseline); API cost node is the only source (console/docs list only LongCat-2.0 as deprecated); cache write $0; Go-Plus allowance 240/month
    'minimax-m3': { input: 0.30, cached: 0.06, output: 1.20 },
    'minimax-m3.1-flash': { input: 0.15, cached: 0.015, output: 0.60 },  // backfill 20.12.2026 (Go catalog since 2026-10-19, pre-watch-baseline); console + docs confirm $0.15/$0.015/$0.60; Go-Plus allowance 80/month
    'minimax-m4': { input: 0.8, cached: 0.05, output: 3.1 },  // API list 03.12.2026 (GA day); console does not list it yet — static build still shows M3
    'mimo-v2.6-flash': { input: 0.14, cached: 0.0028, output: 0.28 },  // backfill 20.12.2026 (Go catalog since 2026-09-22, pre-watch-baseline); API cost node is the source — docs still lists only the free tier mimo-v2.6-flash-free; Go-Plus allowance 120/month
    'mimo-v2.6-pro': { input: 0.435, cached: 0.003625, output: 0.87 },  // backfill 20.12.2026 (Go catalog since 2026-09-22, pre-watch-baseline); API cost node is the only source (console + docs do not list the model); Go-Plus allowance 60/month
    'mistral-large-4': { input: 0.68, cached: 0.07, output: 2.09 },  // OpenCode listing sits below Mistral GA $0.70/$0.07/$2.10
    'muse-ember-1.1': { input: 0.07, cached: 0.002, output: 0.35 },  // API list 16.12.2026 — replaces the removed free tier muse-ember-1.1-free (no legacy ledger rows); no multiplier; docs catalog still lists 'Free', console does not list the model yet (static build lags)
    'muse-spark-1.2-contributor': { input: 0.1, cached: 0.002, output: 0.2 },  // contributor tier (training:true); API list 01.12.2026
    'muse-spark-1.3-contributor': { input: 0.1, cached: 0.002, output: 0.2 },
    'muse-wonder-1.0': { input: 4, cached: 0.20, output: 20 },
    'qwen3-embedding-8b': { input: 0.01, cached: 0, output: 0 },  // Go API cost node 29.12.2026: text input $0.01/M, output $0 — embedding model (type: embedding), bills input only; consumer-source model (Hindsight embeddings)
    'qwen3.7-plus': { input: 0.40, cached: 0.04, output: 1.60 },  // backfill 20.12.2026 (Go catalog since 2026-06-02, pre-watch-baseline); API cost node is the only source (console + docs do not list the model); context >256K override $1.20/$0.12/$4.80 not modelled; cache write not modelled; Go-Plus allowance 180/month
    'qwen3.8-flash': { input: 0.15, cached: 0.016, output: 0.47 },
    'qwen3.8-max': { input: 2, cached: 0.25, output: 6 },  // backfill 20.12.2026 (Go catalog since 2026-08-03, pre-watch-baseline); console + docs confirm $2/$0.25/$6 (+$2.50 cache write, not modelled); Go-Plus allowance 60/month
    'qwen4-max': { input: 1.5, cached: 0.075, output: 4.5 },  // backfill 20.12.2026 (Go catalog since 2026-11-16, pre-watch-baseline); API cost node is the only source (console + docs do not list the model); cache write 5m/1h not modelled; Go-Plus allowance 60/month
    'step-5': { input: 1, cached: 0.10, output: 2.70 },  // API list 30.11.2026, GA of step-5-preview (same price); console does not list it yet
    'subq-savant-1.4': { input: 0.1, cached: 0.01, output: 0.5 },  // API list 24.12.2026 (release 22.12., beta), long-context reasoning model (subquadratic, 4M ctx); console does not list it yet, models.dev confirms; Go-Plus allowance 120/month
    'subq-savant-1.4-free': { input: 0, cached: 0, output: 0 },  // beta long-context model (subquadratic, 4M ctx); API list $0/$0/$0 (06.12.2026) — priced $0 so the UI shows $0.00; console does not list it yet
    'subq-savant-1.5': { input: 0.1, cached: 0.01, output: 0.5 },  // API list 24.12.2026 (release 22.12., beta), featured variant of subq-savant-1.4 (same price); console does not list it yet, models.dev confirms; Go-Plus allowance 120/month
  }
  PRICES_PROVIDER['opencode-go'] = PRICES_OPENCODE_GO

  // USD → EUR conversion factor (Mistral La Plateforme lists GLM 5.2 at
  // $1.40 / €1.19 → 0.85). Update when the official EUR listing shifts.
  const EUR_RATE = 0.85
  // v5.1.0: EU-endpoint price toggle (region mode). Mistral's api.eu.mistral.ai
  // charges a flat 1.1× on all token prices (verified 2026-10-22). PRICES stay
  // at global list prices; the active region multiplies at this single
  // pricing choke point. _region is the module-level holder (web has no
  // atoms) written by the component on every render (same pattern as
  // _lang/_currency).
  const EU_FACTOR = 1.1
  let _region = 'global'
  function regionFactor() { return _region === 'eu' ? EU_FACTOR : 1 }

  // ── User price overrides (v1.0.0) — verbatim port from plugin.js ────
  // Same semantics: user keys override built-in keys at every level of
  // the specificity chain (provider-user → provider-built-in →
  // model-user → model-built-in). Loaded async from backend /prices;
  // holders stay empty (built-in behavior) until then. Validation drops
  // invalid entries silently — never crash the pane over a bad store.
  let _userPrices = {}          // model → {input, cached, output}
  let _userProviderPrices = {}  // provider → model → {input, cached, output}
  function _validateUserEntry(e) {
    if (!e || typeof e !== 'object') return null
    const rates = {}
    for (const k of ['input', 'cached', 'output']) {
      const v = Number(e[k])
      if (e[k] !== undefined && (!Number.isFinite(v) || v < 0)) return null
      rates[k] = e[k] === undefined ? 0 : v
    }
    if (e.input === undefined && e.cached === undefined && e.output === undefined) return null
    return rates
  }
  function applyUserOverrides(prices, providerPrices) {
    const rejected = []
    const clean = {}
    let applied = 0
    if (prices && typeof prices === 'object') {
      for (const [model, entry] of Object.entries(prices)) {
        const key = String(model || '').trim()
        const rates = _validateUserEntry(entry)
        if (!key || !rates) { if (key) rejected.push(key); continue }
        clean[key] = rates
        applied++
      }
    }
    const cleanProvider = {}
    let appliedProvider = 0
    if (providerPrices && typeof providerPrices === 'object') {
      for (const [provider, models] of Object.entries(providerPrices)) {
        const pKey = String(provider || '').trim().toLowerCase()
        if (!pKey || !models || typeof models !== 'object') continue
        const table = {}
        for (const [model, entry] of Object.entries(models)) {
          const key = String(model || '').trim()
          const rates = _validateUserEntry(entry)
          if (!key || !rates) { if (key) rejected.push(key); continue }
          table[key] = rates
          appliedProvider++
        }
        if (Object.keys(table).length) cleanProvider[pKey] = table
      }
    }
    _userPrices = clean
    _userProviderPrices = cleanProvider
    if (rejected.length) console.warn('[token-stats] user prices: dropped invalid entries:', rejected.join(', '))
    return { applied, appliedProvider, rejected }
  }


  // ── I18N + currency (v5.0.0) ───────────────────────────────────────
  // VERBATIM PORT from the desktop plugin.js (commit 36c84b5): same
  // dictionaries, same keys, same fallback chain — do NOT retranslate.
  // Language: DE/EN/FR/NL/IT, EN default (Reddit promise). Currency:
  // EUR default, USD optional. Both persist via localStorage
  // (write-through on every toggle) under the SAME keys the desktop
  // chip uses (token-stats:lang / token-stats:currency) — one user,
  // same machine, one preference across surfaces (maintainer-decision
  // 13.10.2026). Fachbegriffe (Tokens, Cache, Input, Output, Calls,
  // Ledger, Known-Ledger, Subagent, Aux-Tasks) stay untranslated by
  // repo convention. t(key, n): dict values may be plain strings or
  // (n) => … plural functions; fallback chain: active lang → en → de
  // → key. localStorage access is try/catch guarded (private mode /
  // unavailable storage must not crash the plugin — fall back instead).

  const LANGS = ['en', 'de', 'fr', 'nl', 'it']            // EN = default
  const LANG_LABELS = { en: 'EN', de: 'DE', fr: 'FR', nl: 'NL', it: 'IT' }
  const LOCALES = { en: 'en-US', de: 'de-DE', fr: 'fr-FR', nl: 'nl-NL', it: 'it-IT' }

  // localStorage read with validation. try/catch: private mode /
  // unavailable storage must not crash the plugin — fall back instead.
  function initLS(key, allowed, fallback) {
    try {
      const v = localStorage.getItem(key)
      return allowed.includes(v) ? v : fallback
    } catch (e) {
      return fallback
    }
  }
  function lsSet(key, val) {
    try { localStorage.setItem(key, val) } catch (e) { /* private mode */ }
  }

  // v1.2.3: numeric localStorage read with validation — same try/catch
  // shape as initLS (private mode / unavailable storage → fallback).
  function initLSNum(key, min, max, fallback) {
    try {
      const n = parseInt(localStorage.getItem(key), 10)
      return Number.isInteger(n) && n >= min && n <= max ? n : fallback
    } catch (e) {
      return fallback
    }
  }

  const I18N = {
    en: {
      show_tokens: '🪙 Tokens',
      show_cache: '⚡ Cache',
      show_context: '📊 Context',
      show_cost: '💰 Cost',
      show_calls: '🔁 API-Calls',
      menu_display: 'Display',
      menu_language: 'Language',
      menu_currency: 'Currency',
      menu_region: 'Region (EU endpoint +10%)',
      range_tip_day: 'Today (from 0:00)',
      range_tip_workweek: 'Current workweek: Mon 0:00 – Fri 23:59:59',
      range_tip_week: 'Current calendar week: Mon 0:00 – Sun 23:59:59',
      range_tip_month: 'Current 30d cycle (from the cycle start day, 0:00)',
      settingsCycle: '30d cycle start',
      cycleStartTip: 'Day of month the 30d window starts (1-28). Default: 1st = calendar month.',
      cycleStartWhy: 'Days 29-31 do not exist in every month — 28 is the highest safe anchor.',
      range_tip_all: 'Everything',
      today: 'Today',
      yesterday: 'Yesterday',
      windowAll: 'All time',
      windowFrom: (d) => 'from ' + d,
      empty_day: 'No sessions yet today',
      empty_workweek: 'No sessions in the workweek (Mon–Fri)',
      empty_week: 'No sessions in this calendar week',
      empty_month: 'No sessions this month',
      empty_all: 'No sessions in the ledger yet',
      knownLedger: 'Known-Ledger, monotonic',
      summaryTotal: 'Total',
      cacheHitLabel: '⚡ Cache-Hit',
      cacheHitTip: 'Share of prompt tokens served from the prompt cache (instead of recomputed)',
      cacheHitNumbers: (c, t) => `${c} of ${t} prompt tokens from cache`,
      histTokensPerDay: 'Tokens per day',
      histCostPerDay: (sym) => sym + ' per day',
      histTipTokens: 'Bar height = tokens per day',
      histTipCost: 'Bar height = estimated cost (PAYG equivalent) per day',
      histAxisTip: 'Daily bars: height relative to the strongest day in the window',
      histBarTip: (day, tokens, cost, sessions) => `${day} · ${tokens} Tokens · ≈ ${cost} · ${sessions}`,
      tokensWord: 'Tokens',
      grandTotalWord: 'Total:',
      sessions: (n) => n === 1 ? 'session' : 'sessions',
      oneSession: '1 session',
      sortActivity: 'Sort by: last activity',
      sortIn: 'Sort by: input tokens',
      sortOut: 'Sort by: output tokens',
      sortCached: 'Sort by: cache reads · Cached input tokens',
      sortCost: 'Sort by: estimated cost · Estimated cost (client-side pricing table)',
      outRelTip: (m) => `Output relative to the largest session (${m})`,
      expand: 'Expand',
      collapse: 'Collapse',
      expandAllDays: 'Expand all day groups',
      collapseAllDays: 'Collapse all day groups (totals rows stay visible)',
      dayInTotal: 'Input total:',
      dayCachedTotal: 'Cache reads total:',
      dayOutTotal: 'Output total:',
      estimated: 'Estimated',
      // Today's session-row tooltip header is 'Estimated:' in the DE UI too
      // (mixed EN/DE was the shipped text) — keep it byte-identical for de.
      estimatedRow: 'Estimated',
      estimatedCost: 'Estimated cost',
      unpricedExcluded: (n) => n === 1 ? 'unpriced session excluded' : 'unpriced sessions excluded',
      auxUnpricedNote: '(≈ — unpriced rows excluded)',
      noCostDay: 'No cost for this day',
      grandTotalTip: (cost) => `Known-Ledger, monotonic · Estimated: ${cost}`,
      windowSessions: 'Sessions in window',
      noPrice: 'no price',
      totalTokens: 'Total tokens',
      auxBgReview: 'Background review',
      auxCompression: 'Compression',
      auxVision: 'Vision',
      auxTitle: 'Title generation',
      auxApproval: 'Approval',
      models: (n) => n === 1 ? 'model' : 'models',
      subagents: (n) => n === 1 ? 'subagent' : 'subagents',
      auxTasks: (n) => n === 1 ? 'Aux-Task' : 'Aux-Tasks',
      modelsHeader: 'Models',
      subagentsHeader: 'Subagents',
      subagentParentTip: 'Spawned by parent session:',
      auxHeader: 'Aux-Tasks',
      modelsTipOpen: 'Expand model list (over the active window)',
      modelsTipClose: 'Collapse model list',
      subTipOpen: 'Expand subagent list (delegated tasks in the active window)',
      subTipClose: 'Collapse subagent list',
      auxTipOpen: 'Expand aux-task list (auxiliary calls: background review, compression, vision, title, approval — in the active window)',
      auxTipClose: 'Collapse aux-task list',
      consHeader: 'Consumers',
      consumers: (n) => n === 1 ? 'consumer' : 'consumers',
      consTipOpen: 'Expand consumer list (usage of non-Hermes services — e.g. Hindsight — in the active window)',
      consTipClose: 'Collapse consumer list',
      modelsColon: 'Models: ',
      dbReset: '⚠ DB reset detected — values from the known ledger (monotonic)',
      dbResetFlag: 'DB reset/anomaly recorded in the ledger — known values stay monotonic',
      errBackendDown: 'Ledger backend unreachable: ',
      errRetry: 'Retry',
      errCheckHint: 'Check: systemctl status token-stats-ledger · the dashboard process must have the plugin backend mounted (restart after deploy).',
      ledgerOnlyNote: '\n● Ledger-only (session deleted from state.db)',
      webPortTitle: 'Web port of the desktop pane',
      // v1.2.0: settings view + backend control section
      settingsOpen: 'Settings',
      settingsBack: 'Back to stats',
      settingsSort: 'Sort sessions by',
      sort_activity: 'Activity',
      sort_in: 'Input',
      sort_cached: 'Cache',
      sort_out: 'Output',
      sort_cost: 'Cost',
      sortDirTip: 'Sort direction',
      daemonSection: 'Backend control',
      daemonLast: 'Last poll',
      daemonNext: 'Next poll in',
      daemonNextNow: 'now',
      pollTrigger: 'Poll now',
      pollTriggerTip: 'Request an immediate daemon poll cycle (takes effect in ≤1 s)',
      pollRate: 'Polling rate',
      daemonDown: 'Ledger daemon not responding — check systemctl status token-stats-ledger',
      menuBackendMissing: 'Backend not available — token-stats plugin not loaded',
      pollRateCustom: 'Custom rate:',
    },
    de: {
      show_tokens: '🪙 Tokens',
      show_cache: '⚡ Cache',
      show_context: '📊 Context',
      show_cost: '💰 Cost',
      show_calls: '🔁 API-Calls',
      menu_display: 'Display',
      menu_language: 'Language',
      menu_currency: 'Currency',
      menu_region: 'Region (EU-Endpoint +10%)',
      range_tip_day: 'Heute (ab 0:00 Uhr)',
      range_tip_workweek: 'Laufende Arbeitswoche: Mo 0:00 – Fr 23:59:59',
      range_tip_week: 'Laufende Kalenderwoche: Mo 0:00 – So 23:59:59',
      range_tip_month: 'Laufender 30d-Zyklus (ab dem Zyklus-Starttag, 0:00 Uhr)',
      settingsCycle: '30d-Zyklusstart',
      cycleStartTip: 'Tag des Monats, an dem das 30d-Fenster startet (1-28). Standard: 1. = Kalendermonat.',
      cycleStartWhy: 'Tage 29-31 existieren nicht in jedem Monat — 28 ist der höchste sichere Anker.',
      range_tip_all: 'Alles',
      today: 'Heute',
      yesterday: 'Gestern',
      windowAll: 'Alle Zeit',
      windowFrom: (d) => 'ab ' + d,
      empty_day: 'Noch keine Sitzungen heute',
      empty_workweek: 'Keine Sitzungen in der Arbeitswoche (Mo–Fr)',
      empty_week: 'Keine Sitzungen in dieser Kalenderwoche',
      empty_month: 'Keine Sitzungen im laufenden Monat',
      empty_all: 'Noch keine Sitzungen im Ledger',
      knownLedger: 'Known-Ledger, monoton',
      summaryTotal: 'Total',
      cacheHitLabel: '⚡ Cache-Hit',
      cacheHitTip: 'Anteil der Prompt-Tokens, die aus dem Prompt-Cache kamen (statt neu berechnet)',
      cacheHitNumbers: (c, t) => `${c} von ${t} Prompt-Tokens aus dem Cache`,
      histTokensPerDay: 'Tokens pro Tag',
      histCostPerDay: (sym) => sym + ' pro Tag',
      histTipTokens: 'Balkenhöhe = Tokens pro Tag',
      histTipCost: 'Balkenhöhe = geschätzte Kosten (PAYG-Äquivalent) pro Tag',
      histAxisTip: 'Tages-Balken: Höhe relativ zum stärksten Tag im Fenster',
      histBarTip: (day, tokens, cost, sessions) => `${day} · ${tokens} Tokens · ≈ ${cost} · ${sessions}`,
      tokensWord: 'Tokens',
      grandTotalWord: 'Gesamt:',
      sessions: (n) => n === 1 ? 'Sitzung' : 'Sitzungen',
      oneSession: '1 Sitzung',
      sortActivity: 'Sortieren: letzte Aktivität',
      sortIn: 'Sortieren: Input-Tokens',
      sortOut: 'Sortieren: Output-Tokens',
      sortCached: 'Sortieren: Cache-Reads · Cached input tokens',
      sortCost: 'Sortieren: geschätzte Kosten · Estimated cost (client-side pricing table)',
      outRelTip: (m) => `Output relativ zur größten Session (${m})`,
      expand: 'Aufklappen',
      collapse: 'Zuklappen',
      expandAllDays: 'Alle Tagesgruppen aufklappen',
      collapseAllDays: 'Alle Tagesgruppen zuklappen (Summenzeilen bleiben sichtbar)',
      dayInTotal: 'Input gesamt:',
      dayCachedTotal: 'Cache-Reads gesamt:',
      dayOutTotal: 'Output gesamt:',
      estimated: 'Geschätzt',
      // Today's session-row tooltip header is 'Estimated:' in the DE UI too
      // (mixed EN/DE was the shipped text) — keep it byte-identical for de.
      estimatedRow: 'Estimated',
      estimatedCost: 'Geschätzte Kosten',
      unpricedExcluded: (n) => n === 1 ? 'unbepreiste Sitzung ausgeschlossen' : 'unbepreiste Sitzungen ausgeschlossen',
      // Today's DE aux tooltip carries this mixed EN/DE fragment — keep
      // byte-identical.
      auxUnpricedNote: '(≈ — unpriced Rows ausgeschlossen)',
      noCostDay: 'Keine Kosten für diesen Tag',
      // Today's DE summary tooltip is mixed ('Estimated:' stays English) —
      // byte-identical rule, do not germanize.
      grandTotalTip: (cost) => `Known-Ledger, monoton · Estimated: ${cost}`,
      windowSessions: 'Sitzungen im Fenster',
      noPrice: 'kein Preis',
      totalTokens: 'Gesamttokens',
      auxBgReview: 'Hintergrund-Review',
      auxCompression: 'Kompression',
      auxVision: 'Vision',
      auxTitle: 'Titel-Generierung',
      auxApproval: 'Approval',
      models: (n) => n === 1 ? 'Modell' : 'Modelle',
      subagents: (n) => n === 1 ? 'Subagent' : 'Subagenten',
      auxTasks: (n) => n === 1 ? 'Aux-Task' : 'Aux-Tasks',
      modelsHeader: 'Modelle',
      subagentsHeader: 'Subagenten',
      subagentParentTip: 'Gestartet von Parent-Session:',
      auxHeader: 'Aux-Tasks',
      modelsTipOpen: 'Modell-Liste aufklappen (auf- und absteigend über das aktive Fenster)',
      modelsTipClose: 'Modell-Liste zuklappen',
      subTipOpen: 'Subagenten-Liste aufklappen (delegierte Tasks im aktiven Fenster)',
      subTipClose: 'Subagenten-Liste zuklappen',
      auxTipOpen: 'Aux-Task-Liste aufklappen (Auxiliary-Calls: Hintergrund-Review, Kompression, Vision, Titel, Approval — im aktiven Fenster)',
      auxTipClose: 'Aux-Task-Liste zuklappen',
      consHeader: 'Consumers',
      consumers: (n) => n === 1 ? 'Consumer' : 'Consumers',
      consTipOpen: 'Consumer-Liste aufklappen (Nutzung von Diensten außerhalb von Hermes — z. B. Hindsight — im aktiven Fenster)',
      consTipClose: 'Consumer-Liste zuklappen',
      modelsColon: 'Modelle: ',
      dbReset: '⚠ DB-Reset erkannt — Werte aus dem Known-Ledger (monoton)',
      dbResetFlag: 'DB-Reset/Anomalie im Ledger verzeichnet — known-Werte bleiben monoton',
      errBackendDown: 'Ledger-Backend nicht erreichbar: ',
      errRetry: 'Erneut versuchen',
      errCheckHint: 'Prüfen: systemctl status token-stats-ledger · Dashboard-Prozess muss das Plugin-Backend gemountet haben (Restart nach Deploy).',
      ledgerOnlyNote: '\n● Nur im Ledger (Session aus state.db gelöscht)',
      webPortTitle: 'Web-Port der Desktop-Pane',
      // v1.2.0: settings view + backend control section
      settingsOpen: 'Einstellungen',
      settingsBack: 'Zurück zu den Stats',
      settingsSort: 'Sessions sortieren nach',
      sort_activity: 'Aktivität',
      sort_in: 'Input',
      sort_cached: 'Cache',
      sort_out: 'Output',
      sort_cost: 'Kosten',
      sortDirTip: 'Sortierrichtung',
      daemonSection: 'Backend-Steuerung',
      daemonLast: 'Letzter Poll',
      daemonNext: 'Nächster Poll in',
      daemonNextNow: 'jetzt',
      pollTrigger: 'Jetzt pollen',
      pollTriggerTip: 'Sofortigen Daemon-Poll anfordern (wirkt in ≤1 s)',
      pollRate: 'Polling-Rate',
      daemonDown: 'Ledger-Daemon antwortet nicht — systemctl status token-stats-ledger prüfen',
      menuBackendMissing: 'Backend nicht verfügbar — token-stats-Plugin nicht geladen',
      pollRateCustom: 'Eigene Rate:',
    },
    fr: {
      show_tokens: '🪙 Tokens',
      show_cache: '⚡ Cache',
      show_context: '📊 Contexte',
      show_cost: '💰 Coût',
      show_calls: '🔁 Appels API',
      menu_display: 'Display',
      menu_language: 'Language',
      menu_currency: 'Currency',
      menu_region: 'Région (endpoint UE +10%)',
      range_tip_day: 'Aujourd\u2019hui (à partir de 0:00)',
      range_tip_workweek: 'Semaine de travail en cours : lun. 0:00 – ven. 23:59:59',
      range_tip_week: 'Semaine calendaire en cours : lun. 0:00 – dim. 23:59:59',
      range_tip_month: 'Cycle de 30 j en cours (à partir du jour de départ du cycle, 0:00)',
      settingsCycle: 'Début du cycle 30 j',
      cycleStartTip: 'Jour du mois où la fenêtre de 30 j démarre (1-28). Par défaut : le 1er = mois calendaire.',
      cycleStartWhy: 'Les jours 29-31 n\u2019existent pas tous les mois — 28 est la plus haute ancre fiable.',
      range_tip_all: 'Tout',
      today: 'Aujourd\u2019hui',
      yesterday: 'Hier',
      windowAll: 'Tout l\u2019historique',
      windowFrom: (d) => 'depuis ' + d,
      empty_day: 'Pas encore de sessions aujourd\u2019hui',
      empty_workweek: 'Aucune session dans la semaine de travail (lun.–ven.)',
      empty_week: 'Aucune session dans cette semaine calendaire',
      empty_month: 'Aucune session ce mois-ci',
      empty_all: 'Pas encore de sessions dans le ledger',
      knownLedger: 'Known-Ledger, monotone',
      summaryTotal: 'Total',
      cacheHitLabel: '⚡ Cache-Hit',
      cacheHitTip: 'Part des prompt tokens issus du prompt cache (au lieu d\u2019être recalculés)',
      cacheHitNumbers: (c, t) => `${c} prompt tokens sur ${t} issus du cache`,
      histTokensPerDay: 'Tokens par jour',
      histCostPerDay: (sym) => sym + ' par jour',
      histTipTokens: 'Hauteur des barres = tokens par jour',
      histTipCost: 'Hauteur des barres = coût estimé (équivalent PAYG) par jour',
      histAxisTip: 'Barres quotidiennes : hauteur relative au jour le plus actif de la fenêtre',
      histBarTip: (day, tokens, cost, sessions) => `${day} · ${tokens} Tokens · ≈ ${cost} · ${sessions}`,
      tokensWord: 'Tokens',
      grandTotalWord: 'Total :',
      sessions: (n) => n === 1 ? 'session' : 'sessions',
      oneSession: '1 session',
      sortActivity: 'Trier : dernière activité',
      sortIn: 'Trier : input tokens',
      sortOut: 'Trier : output tokens',
      sortCached: 'Trier : cache reads · Cached input tokens',
      sortCost: 'Trier : coût estimé · Estimated cost (client-side pricing table)',
      outRelTip: (m) => `Output relatif à la plus grande session (${m})`,
      expand: 'Déplier',
      collapse: 'Replier',
      expandAllDays: 'Déplier tous les groupes de jours',
      collapseAllDays: 'Replier tous les groupes de jours (les lignes de totaux restent visibles)',
      dayInTotal: 'Input total :',
      dayCachedTotal: 'Cache reads total :',
      dayOutTotal: 'Output total :',
      estimated: 'Estimé',
      estimatedRow: 'Estimated',
      estimatedCost: 'Coût estimé',
      unpricedExcluded: (n) => n === 1 ? 'session non tarifée exclue' : 'sessions non tarifées exclues',
      auxUnpricedNote: '(≈ — lignes non tarifées exclues)',
      noCostDay: 'Aucun coût pour ce jour',
      grandTotalTip: (cost) => `Known-Ledger, monotone · Estimé : ${cost}`,
      windowSessions: 'Sessions dans la fenêtre',
      noPrice: 'pas de prix',
      totalTokens: 'Total tokens',
      auxBgReview: 'Revue en arrière-plan',
      auxCompression: 'Compression',
      auxVision: 'Vision',
      auxTitle: 'Génération de titre',
      auxApproval: 'Approval',
      models: (n) => n === 1 ? 'modèle' : 'modèles',
      subagents: (n) => n === 1 ? 'subagent' : 'subagents',
      auxTasks: (n) => n === 1 ? 'Aux-Task' : 'Aux-Tasks',
      modelsHeader: 'Modèles',
      subagentsHeader: 'Subagents',
      subagentParentTip: 'Lancé par la session parente :',
      auxHeader: 'Aux-Tasks',
      modelsTipOpen: 'Déplier la liste des modèles (sur la fenêtre active)',
      modelsTipClose: 'Replier la liste des modèles',
      subTipOpen: 'Déplier la liste des subagents (tâches déléguées dans la fenêtre active)',
      subTipClose: 'Replier la liste des subagents',
      auxTipOpen: 'Déplier la liste des Aux-Tasks (appels auxiliaires : revue en arrière-plan, compression, vision, titre, approval — dans la fenêtre active)',
      auxTipClose: 'Replier la liste des Aux-Tasks',
      consHeader: 'Consumers',
      consumers: (n) => n === 1 ? 'consumer' : 'consumers',
      consTipOpen: 'Déplier la liste des consumers (usage de services hors Hermes — p. ex. Hindsight — dans la fenêtre active)',
      consTipClose: 'Replier la liste des consumers',
      modelsColon: 'Modèles : ',
      dbReset: '⚠ Réinitialisation DB détectée — valeurs issues du Known-Ledger (monotone)',
      dbResetFlag: 'Réinitialisation/anomalie DB enregistrée dans le ledger — les valeurs known restent monotones',
      errBackendDown: 'Backend du ledger inaccessible : ',
      errRetry: 'Réessayer',
      errCheckHint: 'Vérifier : systemctl status token-stats-ledger · le processus du dashboard doit avoir monté le plugin backend (redémarrage après déploiement).',
      ledgerOnlyNote: '\n● Ledger uniquement (session supprimée de state.db)',
      webPortTitle: 'Portage web de la pane desktop',
      // v1.2.0: settings view + backend control section
      settingsOpen: 'Réglages',
      settingsBack: 'Retour aux stats',
      settingsSort: 'Trier les sessions par',
      sort_activity: 'Activité',
      sort_in: 'Input',
      sort_cached: 'Cache',
      sort_out: 'Output',
      sort_cost: 'Coût',
      sortDirTip: 'Sens du tri',
      daemonSection: 'Contrôle du backend',
      daemonLast: 'Dernier poll',
      daemonNext: 'Prochain poll dans',
      daemonNextNow: 'maintenant',
      pollTrigger: 'Poll maintenant',
      pollTriggerTip: 'Demander un poll immédiat du daemon (effet ≤ 1 s)',
      pollRate: 'Polling rate',
      daemonDown: 'Le daemon du ledger ne répond pas — vérifier systemctl status token-stats-ledger',
      menuBackendMissing: 'Backend indisponible — plugin token-stats non chargé',
      pollRateCustom: 'Taux personnalisé :',
    },
    nl: {
      show_tokens: '🪙 Tokens',
      show_cache: '⚡ Cache',
      show_context: '📊 Context',
      show_cost: '💰 Kosten',
      show_calls: '🔁 API-calls',
      menu_display: 'Display',
      menu_language: 'Language',
      menu_currency: 'Currency',
      menu_region: 'Regio (EU-endpoint +10%)',
      range_tip_day: 'Vandaag (vanaf 0:00)',
      range_tip_workweek: 'Lopende werkweek: ma 0:00 – vr 23:59:59',
      range_tip_week: 'Lopende kalenderweek: ma 0:00 – zo 23:59:59',
      range_tip_month: 'Lopende 30d-cyclus (vanaf de startdag van de cyclus, 0:00)',
      settingsCycle: '30d-cyclusstart',
      cycleStartTip: 'Dag van de maand waarop het 30d-venster start (1-28). Standaard: de 1e = kalendermaand.',
      cycleStartWhy: 'Dagen 29-31 bestaan niet in elke maand — 28 is het hoogst veilige anker.',
      range_tip_all: 'Alles',
      today: 'Vandaag',
      yesterday: 'Gisteren',
      windowAll: 'Alle tijd',
      windowFrom: (d) => 'vanaf ' + d,
      empty_day: 'Nog geen sessies vandaag',
      empty_workweek: 'Geen sessies in de werkweek (ma–vr)',
      empty_week: 'Geen sessies in deze kalenderweek',
      empty_month: 'Geen sessies deze maand',
      empty_all: 'Nog geen sessies in het ledger',
      knownLedger: 'Known-Ledger, monotonic',
      summaryTotal: 'Totaal',
      cacheHitLabel: '⚡ Cache-Hit',
      cacheHitTip: 'Aandeel prompt tokens dat uit de prompt cache kwam (in plaats van herberekend)',
      cacheHitNumbers: (c, t) => `${c} van ${t} prompt tokens uit de cache`,
      histTokensPerDay: 'Tokens per dag',
      histCostPerDay: (sym) => sym + ' per dag',
      histTipTokens: 'Balkhoogte = tokens per dag',
      histTipCost: 'Balkhoogte = geschatte kosten (PAYG-equivalent) per dag',
      histAxisTip: 'Dagelijkse balken: hoogte relatief aan de sterkste dag in het venster',
      histBarTip: (day, tokens, cost, sessions) => `${day} · ${tokens} Tokens · ≈ ${cost} · ${sessions}`,
      tokensWord: 'Tokens',
      grandTotalWord: 'Totaal:',
      sessions: (n) => n === 1 ? 'sessie' : 'sessies',
      oneSession: '1 sessie',
      sortActivity: 'Sorteren: laatste activiteit',
      sortIn: 'Sorteren: input tokens',
      sortOut: 'Sorteren: output tokens',
      sortCached: 'Sorteren: cache reads · Cached input tokens',
      sortCost: 'Sorteren: geschatte kosten · Estimated cost (client-side pricing table)',
      outRelTip: (m) => `Output relatief aan de grootste sessie (${m})`,
      expand: 'Uitklappen',
      collapse: 'Inklappen',
      expandAllDays: 'Alle daggroepen uitklappen',
      collapseAllDays: 'Alle daggroepen inklappen (totalenrijen blijven zichtbaar)',
      dayInTotal: 'Input totaal:',
      dayCachedTotal: 'Cache reads totaal:',
      dayOutTotal: 'Output totaal:',
      estimated: 'Geschat',
      estimatedRow: 'Estimated',
      estimatedCost: 'Geschatte kosten',
      unpricedExcluded: (n) => n === 1 ? 'unpriced sessie uitgesloten' : 'unpriced sessies uitgesloten',
      auxUnpricedNote: '(≈ — unpriced rijen uitgesloten)',
      noCostDay: 'Geen kosten voor deze dag',
      grandTotalTip: (cost) => `Known-Ledger, monotonic · Geschat: ${cost}`,
      windowSessions: 'Sessies in venster',
      noPrice: 'geen prijs',
      totalTokens: 'Totaal tokens',
      auxBgReview: 'Achtergrondreview',
      auxCompression: 'Compressie',
      auxVision: 'Vision',
      auxTitle: 'Titelgeneratie',
      auxApproval: 'Approval',
      models: (n) => n === 1 ? 'model' : 'modellen',
      subagents: (n) => n === 1 ? 'subagent' : 'subagents',
      auxTasks: (n) => n === 1 ? 'Aux-Task' : 'Aux-Tasks',
      modelsHeader: 'Modellen',
      subagentsHeader: 'Subagents',
      subagentParentTip: 'Gestart door bovenliggende sessie:',
      auxHeader: 'Aux-Tasks',
      modelsTipOpen: 'Modellenlijst uitklappen (over het actieve venster)',
      modelsTipClose: 'Modellenlijst inklappen',
      subTipOpen: 'Subagentslijst uitklappen (gedelegeerde taken in het actieve venster)',
      subTipClose: 'Subagentslijst inklappen',
      auxTipOpen: 'Aux-Task-lijst uitklappen (auxiliary calls: achtergrondreview, compressie, vision, titel, approval — in het actieve venster)',
      auxTipClose: 'Aux-Task-lijst inklappen',
      consHeader: 'Consumers',
      consumers: (n) => n === 1 ? 'consumer' : 'consumers',
      consTipOpen: 'Consumer-lijst uitklappen (gebruik van diensten buiten Hermes — bijv. Hindsight — in het actieve venster)',
      consTipClose: 'Consumer-lijst inklappen',
      modelsColon: 'Modellen: ',
      dbReset: '⚠ DB-reset gedetecteerd — waarden uit de Known-Ledger (monotonic)',
      dbResetFlag: 'DB-reset/anomalie geregistreerd in het ledger — known-waarden blijven monotoon',
      errBackendDown: 'Ledger-backend niet bereikbaar: ',
      errRetry: 'Opnieuw proberen',
      errCheckHint: 'Controleer: systemctl status token-stats-ledger · het dashboard-proces moet de plugin-backend gemount hebben (herstart na deploy).',
      ledgerOnlyNote: '\n● Alleen in het ledger (sessie verwijderd uit state.db)',
      webPortTitle: 'Web-port van de desktop-pane',
      // v1.2.0: settings view + backend control section
      settingsOpen: 'Instellingen',
      settingsBack: 'Terug naar stats',
      settingsSort: 'Sessions sorteren op',
      sort_activity: 'Activiteit',
      sort_in: 'Input',
      sort_cached: 'Cache',
      sort_out: 'Output',
      sort_cost: 'Kosten',
      sortDirTip: 'Sorteerrichting',
      daemonSection: 'Backend-besturing',
      daemonLast: 'Laatste poll',
      daemonNext: 'Volgende poll over',
      daemonNextNow: 'nu',
      pollTrigger: 'Poll nu',
      pollTriggerTip: 'Directe daemon-poll aanvragen (effect ≤ 1 s)',
      pollRate: 'Polling rate',
      daemonDown: 'Ledger-daemon reageert niet — systemctl status token-stats-ledger controleren',
      menuBackendMissing: 'Backend niet beschikbaar — token-stats-plugin niet geladen',
      pollRateCustom: 'Eigen rate:',
    },
    it: {
      show_tokens: '🪙 Tokens',
      show_cache: '⚡ Cache',
      show_context: '📊 Contesto',
      show_cost: '💰 Costo',
      show_calls: '🔁 Chiamate API',
      menu_display: 'Display',
      menu_language: 'Language',
      menu_currency: 'Currency',
      menu_region: 'Regione (endpoint UE +10%)',
      range_tip_day: 'Oggi (dalle 0:00)',
      range_tip_workweek: 'Settimana lavorativa corrente: lun 0:00 – ven 23:59:59',
      range_tip_week: 'Settimana di calendario corrente: lun 0:00 – dom 23:59:59',
      range_tip_month: 'Ciclo 30d in corso (dal giorno di inizio del ciclo, 0:00)',
      settingsCycle: 'Inizio ciclo 30d',
      cycleStartTip: 'Giorno del mese in cui inizia la finestra 30d (1-28). Predefinito: 1 = mese solare.',
      cycleStartWhy: 'I giorni 29-31 non esistono ogni mese — 28 è l\u2019ancoraggio più alto affidabile.',
      range_tip_all: 'Tutto',
      today: 'Oggi',
      yesterday: 'Ieri',
      windowAll: 'Tutto il periodo',
      windowFrom: (d) => 'dal ' + d,
      empty_day: 'Ancora nessuna sessione oggi',
      empty_workweek: 'Nessuna sessione nella settimana lavorativa (lun–ven)',
      empty_week: 'Nessuna sessione in questa settimana di calendario',
      empty_month: 'Nessuna sessione in questo mese',
      empty_all: 'Ancora nessuna sessione nel ledger',
      knownLedger: 'Known-Ledger, monotono',
      summaryTotal: 'Totale',
      cacheHitLabel: '⚡ Cache-Hit',
      cacheHitTip: 'Quota di prompt tokens servita dalla prompt cache (invece di ricalcolata)',
      cacheHitNumbers: (c, t) => `${c} di ${t} prompt tokens dalla cache`,
      histTokensPerDay: 'Tokens al giorno',
      histCostPerDay: (sym) => sym + ' al giorno',
      histTipTokens: 'Altezza barre = tokens al giorno',
      histTipCost: 'Altezza barre = costo stimato (equivalente PAYG) al giorno',
      histAxisTip: 'Barre giornaliere: altezza relativa al giorno più intenso della finestra',
      histBarTip: (day, tokens, cost, sessions) => `${day} · ${tokens} Tokens · ≈ ${cost} · ${sessions}`,
      tokensWord: 'Tokens',
      grandTotalWord: 'Totale:',
      sessions: (n) => n === 1 ? 'sessione' : 'sessioni',
      oneSession: '1 sessione',
      sortActivity: 'Ordina: ultima attività',
      sortIn: 'Ordina: input tokens',
      sortOut: 'Ordina: output tokens',
      sortCached: 'Ordina: cache reads · Cached input tokens',
      sortCost: 'Ordina: costo stimato · Estimated cost (client-side pricing table)',
      outRelTip: (m) => `Output relativo alla sessione più grande (${m})`,
      expand: 'Espandi',
      collapse: 'Comprimi',
      expandAllDays: 'Espandi tutti i gruppi di giorni',
      collapseAllDays: 'Comprimi tutti i gruppi di giorni (le righe dei totali restano visibili)',
      dayInTotal: 'Input totale:',
      dayCachedTotal: 'Cache reads totale:',
      dayOutTotal: 'Output totale:',
      estimated: 'Stimato',
      estimatedRow: 'Estimated',
      estimatedCost: 'Costo stimato',
      unpricedExcluded: (n) => n === 1 ? 'sessione non prezzata esclusa' : 'sessioni non prezzate escluse',
      auxUnpricedNote: '(≈ — righe non prezzate escluse)',
      noCostDay: 'Nessun costo per questo giorno',
      grandTotalTip: (cost) => `Known-Ledger, monotono · Stimato: ${cost}`,
      windowSessions: 'Sessioni nella finestra',
      noPrice: 'nessun prezzo',
      totalTokens: 'Tokens totali',
      auxBgReview: 'Revisione in background',
      auxCompression: 'Compressione',
      auxVision: 'Vision',
      auxTitle: 'Generazione titolo',
      auxApproval: 'Approval',
      models: (n) => n === 1 ? 'modello' : 'modelli',
      subagents: (n) => n === 1 ? 'subagent' : 'subagents',
      auxTasks: (n) => n === 1 ? 'Aux-Task' : 'Aux-Tasks',
      modelsHeader: 'Modelli',
      subagentsHeader: 'Subagents',
      subagentParentTip: 'Avviato dalla sessione padre:',
      auxHeader: 'Aux-Tasks',
      modelsTipOpen: 'Espandi lista modelli (sulla finestra attiva)',
      modelsTipClose: 'Comprimi lista modelli',
      subTipOpen: 'Espandi lista subagent (attività delegate nella finestra attiva)',
      subTipClose: 'Comprimi lista subagent',
      auxTipOpen: 'Espandi lista Aux-Tasks (chiamate ausiliarie: revisione in background, compressione, vision, titolo, approval — nella finestra attiva)',
      auxTipClose: 'Comprimi lista Aux-Tasks',
      consHeader: 'Consumers',
      consumers: (n) => n === 1 ? 'consumer' : 'consumers',
      consTipOpen: 'Espandi la lista consumer (utilizzo di servizi fuori Hermes — es. Hindsight — nella finestra attiva)',
      consTipClose: 'Comprimi la lista consumer',
      modelsColon: 'Modelli: ',
      dbReset: '⚠ Reset DB rilevato — valori dal Known-Ledger (monotono)',
      dbResetFlag: 'Reset/anomalia DB registrata nel ledger — i valori known restano monotoni',
      errBackendDown: 'Backend del ledger non raggiungibile: ',
      errRetry: 'Riprova',
      errCheckHint: 'Verifica: systemctl status token-stats-ledger · il processo dashboard deve aver montato il plugin backend (riavvio dopo il deploy).',
      ledgerOnlyNote: '\n● Solo nel ledger (sessione eliminata da state.db)',
      webPortTitle: 'Port web della pane desktop',
      // v1.2.0: settings view + backend control section
      settingsOpen: 'Impostazioni',
      settingsBack: 'Torna alle stats',
      settingsSort: 'Ordina le session per',
      sort_activity: 'Attività',
      sort_in: 'Input',
      sort_cached: 'Cache',
      sort_out: 'Output',
      sort_cost: 'Costo',
      sortDirTip: 'Direzione di ordinamento',
      daemonSection: 'Controllo backend',
      daemonLast: 'Ultimo poll',
      daemonNext: 'Prossimo poll tra',
      daemonNextNow: 'ora',
      pollTrigger: 'Poll ora',
      pollTriggerTip: 'Richiedi un poll immediato del daemon (effetto ≤ 1 s)',
      pollRate: 'Polling rate',
      daemonDown: 'Il daemon del ledger non risponde — controllare systemctl status token-stats-ledger',
      menuBackendMissing: 'Backend non disponibile — plugin token-stats non caricato',
      pollRateCustom: 'Frequenza personalizzata:',
    },
  }

  // Module-level mutable holders (web adaptation of the desktop's
  // LANG/CURRENCY atoms — the web SDK exposes useState only): the
  // TokenStatsWeb component writes its current lang/currency React
  // state into them at the top of every render, so tRaw()/fmtCost()
  // and the other plain helper functions read the values that belong
  // to the render in flight. Same pattern philosophy as LANG.get().
  let _lang = 'en'
  let _currency = 'EUR'
  // v1.2.3: monthly cycle start day (1-28, default 1) — published from
  // the TokenStatsWeb state like _lang/_currency; windowFor('month')
  // reads it. MONTH_START_OPTIONS feeds the settings select (28 days,
  // February-safe cap).
  let _monthStart = 1
  const MONTH_START_OPTIONS = Array.from({ length: 28 }, (_, i) => i + 1)

  function localeFor(lang) { return LOCALES[lang] || 'en-US' }

  function tRaw(key) {
    const d = I18N[_lang] || {}
    return d[key] ?? I18N.en[key] ?? I18N.de[key] ?? key
  }

  // t(key, ...args): value functions receive args (plural n, composed
  // fragments); plain strings are returned as-is.
  function t(key, ...args) {
    const v = tRaw(key)
    return typeof v === 'function' ? v(...args) : v
  }

  // fmtCost(usd, opts) — the ONLY cost-rendering path. EUR (default):
  // usd*EUR_RATE via Intl (active locale); USD: '$' + same format.
  // opts.full appends ' (USD X.XX)' — ONLY when currency is EUR.
  // opts.numOnly returns the bare number (desktop chip splits number
  // and the faint ' €' suffix span; kept for desktop parity).
  function fmtCost(usd, opts = {}) {
    const nf = new Intl.NumberFormat(localeFor(_lang), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    if (_currency === 'USD') return '$' + nf.format(usd)
    const num = nf.format(usd * EUR_RATE)
    if (opts.numOnly) return num
    let s = num + ' €'
    if (opts.full) s += ` (USD ${usd.toFixed(2)})`
    return s
  }


  // Estimate session cost from usage fields. Returns null when the model is
  // unpriced (never fabricate a number) or usage is missing.
  // Provider-aware lookup — exact billing_provider match first
  // (PRICES_PROVIDER), then model-only (PRICES).
  // v1.0.0: user overrides merge OVER the built-ins — same specificity
  // chain, user layer first at every level.
  function estimateCost(u) {
    if (!u) return null
    const model = String(u.model || '').trim()
    let p = null
    const provider = String(u.billing_provider || '').trim().toLowerCase()
    if (provider && _userProviderPrices[provider]) {
      p = _userProviderPrices[provider][model] || null
    }
    if (!p && provider && PRICES_PROVIDER[provider]) {
      p = PRICES_PROVIDER[provider][model] || null
    }
    if (!p && _userPrices[model]) p = _userPrices[model]
    if (!p) p = PRICES[model] || null
    if (!p) return null
    const input = Number(u.input) || 0
    const cached = Number(u.cache_read) || 0
    const output = Number(u.output) || 0
    if (!input && !cached && !output) return null
    // "input" from the gateway excludes cache reads (CanonicalUsage.input_tokens
    // is fresh input); bill cached tokens at the cheaper cache-read rate.
    // v5.1.0: EU-region premium applies to the resolved price (all three
    // rates) — factor at the single choke point, like the desktop.
    const cost = (input * p.input + cached * p.cached + output * p.output) * regionFactor() / 1_000_000
    return cost
  }

  // ── Helpers (ported 1:1 from the desktop pane) ───────────────────────

  function fmt(n) {
    if (n == null || isNaN(n)) return '—'
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
    if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
    return String(n)
  }

  function fmtFull(n) {
    if (n == null || isNaN(n)) return '—'
    return n.toLocaleString(localeFor(_lang))
  }

  // v1.1.3: CLI-parity provider labels — `model@provider` when the grain
  // carries a provider, plain model otherwise (legacy RPC / unknown).
  // Mirrors _model_label() in the backend usage plugin: never truncate the
  // provider suffix — a truncated provider reads as a different one.
  function providerLabel(model, provider) {
    const m = String(model || '')
    const p = String(provider || '').trim()
    return p ? `${m}@${p}` : m
  }

  function fmtDate(ts) {
    if (!ts) return ''
    const d = new Date(ts * 1000)
    return d.toLocaleDateString(localeFor(_lang), { day: '2-digit', month: '2-digit' })
  }

  // History range presets — CALENDAR windows, not rolling:
  //   day      = today 0:00 → open
  //   workweek = Mon 0:00 → Sat 0:00 (exclusive, i.e. Mon–Fri 23:59:59)
  //   week     = Mon 0:00 → open (full Mon–Sun calendar week)
  //   month    = 1st of month 0:00 → open
  //   all      = everything
  // tip = I18N key (render site resolves via t(p.tip)).
  const RANGE_PRESETS = [
    { key: 'day', label: '1d', tip: 'range_tip_day' },
    { key: 'workweek', label: '5d', tip: 'range_tip_workweek' },
    { key: 'week', label: '7d', tip: 'range_tip_week' },
    { key: 'month', label: '30d', tip: 'range_tip_month' },
    { key: 'all', label: '∞', tip: 'range_tip_all' },
  ]

  // Compute the calendar window for a preset in LOCAL time.
  // Returns { since, until } — epoch seconds, `since` inclusive,
  // `until` EXCLUSIVE (0 = open-ended).
  function windowFor(key) {
    const p = RANGE_PRESETS.find(p => p.key === key) || RANGE_PRESETS[3]
    if (p.key === 'all') return { since: 0, until: 0 }
    const now = new Date()
    const y = now.getFullYear(), mo = now.getMonth(), d = now.getDate()
    if (p.key === 'day') {
      return { since: Math.floor(new Date(y, mo, d).getTime() / 1000), until: 0 }
    }
    if (p.key === 'month') {
      // v1.2.3: cycle anchored to the configurable start day (settings,
      // default 1 = calendar month). Before the start day → the cycle
      // began on that day LAST month (Date rolls month underflow itself).
      const ms = _monthStart
      return { since: Math.floor(new Date(y, mo + (d < ms ? -1 : 0), ms).getTime() / 1000), until: 0 }
    }
    // week / workweek: start of the current calendar week (Monday 0:00)
    const dow = (now.getDay() + 6) % 7 // Mon=0 … Sun=6
    const since = Math.floor(new Date(y, mo, d - dow).getTime() / 1000)
    if (p.key === 'workweek') {
      // Mon 0:00 → Sat 0:00 (exclusive) = Mon–Fri 23:59:59
      const until = Math.floor(new Date(y, mo, d - dow + 5).getTime() / 1000)
      return { since, until }
    }
    return { since, until: 0 } // full week, open-ended
  }

  function _pad(n) { return String(n).padStart(2, '0') }
  function dayKeyDate(d) {
    return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate())
  }
  function dayKeyTs(ts) { return dayKeyDate(new Date(ts * 1000)) }

  function dayLabel(key) {
    const now = new Date()
    if (key === dayKeyDate(now)) return t('today')
    if (key === dayKeyDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return t('yesterday')
    const [y, m, d] = key.split('-').map(Number)
    return new Date(y, m - 1, d).toLocaleDateString(localeFor(_lang), { weekday: 'short', day: '2-digit', month: '2-digit' })
  }

  function windowLabel(range) {
    const win = windowFor(range)
    if (!win.since) return t('windowAll')
    const since = new Date(win.since * 1000)
    const loc = localeFor(_lang)
    const f = d => d.toLocaleDateString(loc, { weekday: 'short', day: '2-digit', month: '2-digit' })
    if (range === 'day') return t('today')
    if (range === 'workweek') return f(since) + ' – ' + f(new Date((win.until - 1) * 1000))
    if (range === 'week') return t('windowFrom', f(since))
    return t('windowFrom', since.toLocaleDateString(loc, { day: '2-digit', month: '2-digit' }))
  }

  // Aux task name → I18N key; unknown tasks fall back to the raw code.
  const AUX_KEYS = {
    background_review: 'auxBgReview',
    compression: 'auxCompression',
    vision: 'auxVision',
    title_generation: 'auxTitle',
    approval: 'auxApproval',
  }
  const auxLabel = (task) => (task in AUX_KEYS ? t(AUX_KEYS[task]) : task)

  const SORTS = {
    activity: { dir: 'desc', val: r => (r.lastActive == null ? -Infinity : r.lastActive) },
    in: { dir: 'desc', val: r => r.u.input || 0 },
    cached: { dir: 'desc', val: r => r.u.cache_read || 0 },
    out: { dir: 'desc', val: r => r.u.output || 0 },
    cost: { dir: 'desc', val: r => r.cost != null ? r.cost : -Infinity },
  }

  // v1.2.0: polling-rate presets for the settings section (pane parity).
  const RATE_PRESETS = [15, 30, 60, 120, 300]

  // ── Column widths (drag-resize, persisted) ──────────────────────────
  // Port of the desktop colWidths atom: percentages, sum 100, both pane
  // tables (summary + session list) read the same state so they stay
  // column-aligned. Persisted in localStorage (web equivalent of the
  // desktop plugin's ctx.storage).
  const DEFAULT_COLW = [48, 14, 14, 13, 11]
  const MIN_COLW = 5
  const COLW_KEY = 'token-stats:colWidths'

  function loadColWidths() {
    try {
      const saved = JSON.parse(localStorage.getItem(COLW_KEY))
      if (Array.isArray(saved) && saved.length === DEFAULT_COLW.length
          && saved.every(n => Number.isFinite(n))) {
        return saved.map(Number)
      }
    } catch (e) { /* corrupted entry -> defaults */ }
    return DEFAULT_COLW.map(Number)
  }

  function saveColWidths(w) {
    try { localStorage.setItem(COLW_KEY, JSON.stringify(w)) } catch (e) { /* private mode */ }
  }

  // Drag state lives outside React (module scope, like the desktop's
  // plain colDrag object): native document listeners drive the drag,
  // no hook churn, no re-render per pointermove.
  let colDrag = null
  let sortSuppressClick = false
  function startColDrag(e, i, tableW, onWidths) {
    e.preventDefault()
    e.stopPropagation()
    colDrag = {
      i,
      startX: e.clientX,
      startW: loadColWidths().map(Number),
      tableW: tableW || 540,
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const move = (ev) => {
      if (!colDrag) return
      let delta = ((ev.clientX - colDrag.startX) / colDrag.tableW) * 100
      // Clamp so neither side drops below MIN_COLW (sum stays 100)
      delta = Math.max(MIN_COLW - colDrag.startW[colDrag.i],
              Math.min(colDrag.startW[colDrag.i + 1] - MIN_COLW, delta))
      const next = [...colDrag.startW]
      next[colDrag.i] += delta
      next[colDrag.i + 1] -= delta
      onWidths(next)
    }
    const up = () => {
      colDrag = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }

  // Per-day token totals over the window, for the mini histogram. A
  // session's tokens are attributed to its last-active day. Capped at 30
  // bars. Each bucket also carries the day's estimated PAYG-equivalent
  // cost (same estimateCost as everywhere; null-cost rows contribute 0).
  function buildHistogram(rows, range) {
    const win = windowFor(range)
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const end = win.until
      ? new Date(Math.min(today.getTime(), (win.until - 1) * 1000))
      : today
    const start = new Date(Math.max(
      win.since ? win.since * 1000 : end - 29 * 86400000,
      end - 29 * 86400000))
    const buckets = []
    const idx = {}
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = dayKeyDate(d)
      if (key in idx) continue // DST edge: 86400s steps can repeat a local day
      idx[key] = buckets.length
      buckets.push({ key, tokens: 0, cost: 0, sessions: 0 })
    }
    const todayKey = dayKeyDate(new Date())
    for (const r of rows) {
      const key = r.lastActive != null ? dayKeyTs(r.lastActive) : todayKey
      const i = idx[key]
      if (i == null) continue
      buckets[i].tokens += (r.u.input || 0) + (r.u.cache_read || 0) + (r.u.output || 0)
      const c = estimateCost({ input: r.u.input, cache_read: r.u.cache_read, output: r.u.output, model: r.u.model, billing_provider: r.u.billing_provider })
      if (c != null) buckets[i].cost += c
      buckets[i].sessions++
    }
    return buckets
  }

  // ── Data hooks ──────────────────────────────────────────────────────

  // v1.0.0: user price overrides — one fetch per pane mount. populated
  // is a guard so the cost lines keep referencing the ledger state (and
  // re-render) after the overrides land; ESTIMATE_COST version stays a
  // synchronous holder read. Legacy/backends without the route: the
  // catch leaves the holders empty = built-in prices, silently.
  function useUserPrices() {
    const [populated, setPopulated] = useState(false)
    useEffect(() => {
      let dead = false
      fetchJSON('/api/plugins/token-stats/prices')
        .then(j => {
          if (dead) return
          if (j && (j.prices || j.providerPrices)) {
            applyUserOverrides(j.prices, j.providerPrices)
            setPopulated(true)
          }
        })
        .catch(() => {})
      return () => { dead = true }
    }, [])
    return populated
  }

  // Known-ledger fetch: monotonic per-session totals + per-model rows,
  // same calendar-window params the desktop pane sends. 30 s poll.
  function useLedger(range, reload) {
    const win = windowFor(range)
    const since = win.since, until = win.until
    const [state, setState] = useState(null) // {ok:true,res} | {ok:false,error} | null
    useEffect(() => {
      let dead = false
      const load = async () => {
        try {
          const res = await fetchJSON(
            `/api/plugins/token-stats/ledger?since=${since}&until=${until}&days=0&limit=2000&totals=1`)
          if (!dead) setState({ ok: true, res })
        } catch (e) {
          if (!dead) setState({ ok: false, error: String(e && e.message ? e.message : e) })
        }
      }
      load()
      const iv = setInterval(load, 30_000)
      return () => { dead = true; clearInterval(iv) }
    }, [range, since, until, reload])
    return state
  }

  // v1.5.0: consumer usage (optional backend feature): services that run
  // models outside Hermes (e.g. Hindsight). null when the backend has no
  // consumers configured (feature off) or the route fails.
  function useConsumers(range, reload) {
    const win = windowFor(range)
    const since = win.since, until = win.until
    const [state, setState] = useState(null)
    useEffect(() => {
      let dead = false
      const load = async () => {
        try {
          const res = await fetchJSON(
            `/api/plugins/token-stats/consumers?since=${since}&until=${until}&days=0`)
          if (!dead) setState(res && res.configured ? res : null)
        } catch (e) {
          if (!dead) setState(null)
        }
      }
      load()
      const iv = setInterval(load, 30_000)
      return () => { dead = true; clearInterval(iv) }
    }, [range, since, until, reload])
    return state
  }

  // Anomaly lookup: /events per session (once per session-ID set, capped
  // at 60 lookups) → Set of session IDs with at least one decrease event.
  function useAnomalies(sids) {
    const [flags, setFlags] = useState({})
    const key = sids.slice(0, 60).join(',')
    useEffect(() => {
      if (!key) return
      let dead = false
      ;(async () => {
        const out = {}
        for (const sid of sids.slice(0, 60)) {
          try {
            const ev = await fetchJSON(
              `/api/plugins/token-stats/events?session_id=${encodeURIComponent(sid)}&limit=10`)
            out[sid] = Boolean(ev && Array.isArray(ev.events)
              && ev.events.some(e => e.kind === 'decrease'))
          } catch (e) {
            out[sid] = false
          }
        }
        if (!dead) setFlags(out)
      })()
      return () => { dead = true }
    }, [key])
    const set = new Set()
    for (const [sid, bad] of Object.entries(flags)) if (bad) set.add(sid)
    return set
  }

  // ── Component ───────────────────────────────────────────────────────

  // v1.2.0: backend /health poll for the settings section (interval,
  // next_poll, ok) — same style as useLedger: dead-guarded async load +
  // interval, only while the settings view is open (active gate). tick
  // bumps after a trigger / rate change → immediate refetch. Legacy
  // backends without the route: fetchJSON throws → { ok: false } → the
  // section degrades to '—' + the daemonDown hint.
  function usePluginHealth(active, tick) {
    const [state, setState] = useState(null) // {ok:true,res} | {ok:false} | null
    useEffect(() => {
      if (!active) return
      let dead = false
      const load = async () => {
        try {
          const res = await fetchJSON('/api/plugins/token-stats/health')
          if (!dead) setState({ ok: true, res })
        } catch (e) {
          if (!dead) setState({ ok: false })
        }
      }
      load()
      const iv = setInterval(load, 10_000)
      return () => { dead = true; clearInterval(iv) }
    }, [active, tick])
    return state
  }

  // Mobile default (20.12.2026): same rule as the desktop plugin — below
  // the 640px narrow breakpoint the breakdown lists start collapsed, wide
  // screens start expanded. Initial value only (state stays session-local).
  const NARROW_INIT = typeof window !== 'undefined' && window.innerWidth < 640

  function TokenStatsWeb() {
    injectStyle()
    const [range, setRange] = useState('month')
    const [sortBy, setSortBy] = useState('activity') // activity | in | cached | out | cost
    const [sortDir, setSortDir] = useState('desc')
    const [collapsedDays, setCollapsedDays] = useState({})
    const [modelOpen, setModelOpen] = useState(!NARROW_INIT) // expanded desktop, collapsed narrow
    const [subOpen, setSubOpen] = useState(!NARROW_INIT)
    const [auxOpen, setAuxOpen] = useState(!NARROW_INIT)
    const [consOpen, setConsOpen] = useState(!NARROW_INIT)
    // v1.5.0: expanded consumer rows (per-model breakdown) — {cid: true}
    const [consExpanded, setConsExpanded] = useState({})
    const toggleConsExpand = (cid) => setConsExpanded(prev => {
      const next = { ...prev }
      if (next[cid]) delete next[cid]
      else next[cid] = true
      return next
    })
    const [histMetric, setHistMetric] = useState('tokens') // 'tokens' | 'cost'
    const [reload, setReload] = useState(0)
    // v1.2.0: settings view (pane parity) — flips the body stack for the
    // settings section; healthTick bumps after a poll trigger / rate
    // change so usePluginHealth refetches immediately.
    const [showSettings, setShowSettings] = useState(false)
    const [healthTick, setHealthTick] = useState(0)
    const [colWidths, setColWidths] = useState(loadColWidths)
    // I18N + currency (v5.0.0): persisted under the SAME localStorage
    // keys the desktop chip uses (token-stats:lang / token-stats:currency)
    // — one user, one preference across surfaces. Hooks unconditional
    // (repo rule). Write-through on every toggle.
    const [lang, setLangState] = useState(initLS('token-stats:lang', LANGS, 'en'))
    const [currency, setCurrencyState] = useState(initLS('token-stats:currency', ['EUR', 'USD'], 'EUR'))
    const setLang = (l) => { setLangState(l); lsSet('token-stats:lang', l) }
    const setCurrency = (c) => { setCurrencyState(c); lsSet('token-stats:currency', c) }
    // v5.1.0: region mode (global vs. Mistral EU endpoint at 1.1×) — same
    // localStorage key convention as lang/currency, same web pattern.
    const [region, setRegionState] = useState(initLS('token-stats:region', ['global', 'eu'], 'global'))
    const setRegion = (r) => { setRegionState(r); lsSet('token-stats:region', r) }
    // v1.2.3: monthly cycle start day (pane parity) — same localStorage
    // key convention, same web pattern. The module holder _monthStart
    // feeds windowFor(); useLedger refetches automatically because the
    // `since` dependency changes with it.
    const [monthStart, setMonthStartState] = useState(initLSNum('token-stats:month_start', 1, 28, 1))
    const setMonthStart = (n) => {
      if (!Number.isInteger(n) || n < 1 || n > 28) return
      setMonthStartState(n)
      lsSet('token-stats:month_start', String(n))
    }
    // Publish the current React state to the module-level holders BEFORE
    // any helper call below — t()/fmtCost()/fmtFull()/dayLabel()/estimateCost()
    // read these (web equivalent of the desktop atoms' LANG.get()).
    _lang = lang
    _currency = currency
    _region = region
    _monthStart = monthStart
    const tableRef = useRef(null)
    const setAndSaveColWidths = (w) => { setColWidths(w); saveColWidths(w) }

    // v1.0.0: user price overrides (module holders populated async at
    // mount — populated flips state so cost lines re-render with the
    // override prices once they land)
    const overridesReady = useUserPrices()

    const ledger = useLedger(range, reload)
    const ledgerOk = ledger && ledger.ok
    const histSessions = ledgerOk ? (ledger.res.sessions || []) : []
    const histByModel = ledgerOk ? (ledger.res.model_usage || []) : []
    // v1.5.0: consumer usage (optional) — null when not configured
    const consumers = useConsumers(range, reload)

    // v1.2.0: backend control for the settings section — health only
    // polls while the settings view is open; the countdown ticker (now)
    // likewise only ticks there. Hooks stay unconditional (repo rule),
    // the intervals are activity-gated inside the effects.
    const health = usePluginHealth(showSettings, healthTick)
    const [now, setNow] = useState(Math.floor(Date.now() / 1000))
    useEffect(() => {
      if (!showSettings) return
      const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
      return () => clearInterval(id)
    }, [showSettings])
    // Clean verbs — the browser can do everything, no desktop-style
    // POST→GET compat fallback needed here. Route prefix follows the
    // existing /ledger + /prices + /events fetches (full plugin path).
    // Fire-and-forget: the healthTick bump refetches /health, the UI
    // reflects the measured answer, not the assumption.
    const triggerPollNow = async () => {
      try {
        await fetch('/api/plugins/token-stats/poll', { method: 'POST' })
      } catch (e) { /* backend without the route — health stays the authority */ }
      setHealthTick(healthTick + 1)
    }
    const setPollRate = async (seconds) => {
      try {
        await fetch('/api/plugins/token-stats/poll-rate', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seconds }),
        })
      } catch (e) { /* backend without the route — health stays the authority */ }
      setHealthTick(healthTick + 1)
    }

    // model_usage rows → { [sid]: [modelRows] }
    const modelRowsBySid = {}
    for (const r of histByModel) {
      const sid = r.session_id
      if (!modelRowsBySid[sid]) modelRowsBySid[sid] = []
      modelRowsBySid[sid].push(r)
    }

    // Per-model aggregate over the active window (footer model list).
    // Same counter semantics as the desktop: known counters, max'd with
    // the ledger's last-db-snapshot live values.
    const modelAgg = {}
    for (const r of histByModel) {
      // v1.1.3: grain = (model, billing_provider) — the same model via two
      // providers stays two rows (costs were per-row all along; a merged
      // single row would carry a lying label).
      const bp = String(r.billing_provider || '').trim()
      const key = r.model + '|' + bp
      const m = modelAgg[key] || (modelAgg[key] = {
        model: r.model,
        billing_provider: bp,
        in: 0, cached: 0, out: 0, calls: 0, sessions: new Set(), cost: 0, unpriced: false,
      })
      m.in += Math.max(r.input_tokens || 0, r.live_in || 0)
      m.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
      m.out += Math.max(r.output_tokens || 0, r.live_out || 0)
      m.calls += Math.max(r.api_calls || 0, r.live_calls || 0)
      m.sessions.add(r.session_id)
      const c = estimateCost({ input: r.input_tokens, cache_read: r.cache_read_tokens, output: r.output_tokens, model: r.model, billing_provider: r.billing_provider })
      if (c != null) m.cost += c; else if ((r.input_tokens || 0) + (r.output_tokens || 0) > 0) m.unpriced = true
    }
    const modelAggList = Object.values(modelAgg)
      .sort((a, b) => ((b.in + b.cached + b.out) - (a.in + a.cached + a.out)))
    const maxModelTotal = modelAggList.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)

    // Subagent rows over the active window (ledger sessions flagged by
    // the backend via source='subagent' / $._delegate_from).
    const subRows = histSessions
      .filter(s => s.is_subagent)
      .map(s => ({
        id: s.id,
        title: s.title || s.id.slice(0, 12),
        parent: s.parent_session_id || null,
        in: s.input_tokens || 0,
        cached: s.cache_read_tokens || 0,
        out: s.output_tokens || 0,
        calls: s.api_call_count || 0,
        cost: 0, unpriced: false,
        models: new Map(), // v1.1.3: model|provider → totals, for the row tooltip
      }))
    // Subagent costs: price each ledger model-row individually (a
    // subagent may use several models), using the same max'd counters.
    const subById = Object.fromEntries(subRows.map(s => [s.id, s]))
    for (const r of histByModel) {
      const s = subById[r.session_id]
      if (!s) continue
      const c = estimateCost({
        input: Math.max(r.input_tokens || 0, r.live_in || 0),
        cache_read: Math.max(r.cache_read_tokens || 0, r.live_cached || 0),
        output: Math.max(r.output_tokens || 0, r.live_out || 0),
        model: r.model, billing_provider: r.billing_provider,
      })
      if (c != null) s.cost += c
      else if ((r.input_tokens || 0) + (r.output_tokens || 0) > 0) s.unpriced = true
      // v1.1.3: per-model breakdown (with provider) for the row tooltip —
      // same shape as the aux models map. Key = model|provider composite so
      // the same model via two providers stays two lines.
      const mk = r.model + '|' + (r.billing_provider || '')
      const mo = s.models.get(mk) || { in: 0, cached: 0, out: 0 }
      mo.in += Math.max(r.input_tokens || 0, r.live_in || 0)
      mo.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
      mo.out += Math.max(r.output_tokens || 0, r.live_out || 0)
      s.models.set(mk, mo)
    }
    const maxSubTotal = subRows.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)

    // Aux-task aggregate over the active window: model rows with
    // task != '' grouped by task. Pure VIEW over data that already counts
    // in the session totals — no filtering.
    const auxAgg = {}
    for (const r of histByModel) {
      if (!r.task) continue
      const a = auxAgg[r.task] || (auxAgg[r.task] = {
        task: r.task,
        in: 0, cached: 0, out: 0, calls: 0, sessions: new Set(),
        cost: 0, unpriced: false,
        models: new Map(),
      })
      a.in += Math.max(r.input_tokens || 0, r.live_in || 0)
      a.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
      a.out += Math.max(r.output_tokens || 0, r.live_out || 0)
      a.calls += Math.max(r.api_calls || 0, r.live_calls || 0)
      a.sessions.add(r.session_id)
      const c = estimateCost({
        input: Math.max(r.input_tokens || 0, r.live_in || 0),
        cache_read: Math.max(r.cache_read_tokens || 0, r.live_cached || 0),
        output: Math.max(r.output_tokens || 0, r.live_out || 0),
        model: r.model, billing_provider: r.billing_provider,
      })
      if (c != null) a.cost += c; else if ((r.input_tokens || 0) + (r.output_tokens || 0) > 0) a.unpriced = true
      // v1.1.3: composite key model|provider for the aux models map so the
      // tooltip shows the provider grain (CLI parity).
      const mk = r.model + '|' + (r.billing_provider || '')
      const mo = a.models.get(mk) || { in: 0, cached: 0, out: 0, calls: 0 }
      mo.in += Math.max(r.input_tokens || 0, r.live_in || 0)
      mo.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
      mo.out += Math.max(r.output_tokens || 0, r.live_out || 0)
      mo.calls += Math.max(r.api_calls || 0, r.live_calls || 0)
      a.models.set(mk, mo)
    }
    const auxAggList = Object.values(auxAgg)
      .sort((a, b) => ((b.in + b.cached + b.out) - (a.in + a.cached + a.out)))
    const maxAuxTotal = auxAggList.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)

    // v1.5.0: consumer aggregate (footer "N Consumers" toggle) — usage of
    // services that run models OUTSIDE Hermes (Hindsight, …). Same row
    // shape as the aux-task list (relative bars, tokens, estimated cost)
    // but a SEPARATE bucket: it never counts into the session totals.
    const consAgg = {}
    const consUsage = consumers && Array.isArray(consumers.usage) ? consumers.usage : []
    for (const u of consUsage) {
      const a = consAgg[u.consumer_id] || (consAgg[u.consumer_id] = {
        cid: u.consumer_id, in: 0, cached: 0, out: 0, calls: 0, errors: 0,
        cost: 0, unpriced: false, models: new Map(),
      })
      const uIn = u.input_tokens || 0
      const uCached = u.cache_read_tokens || 0
      const uOut = u.output_tokens || 0
      a.in += uIn
      a.cached += uCached
      a.out += uOut
      a.calls += u.api_calls || 0
      a.errors += u.error_calls || 0
      const c = estimateCost({
        input: uIn, cache_read: uCached, output: uOut,
        model: u.model, billing_provider: u.provider,
      })
      if (c != null) a.cost += c
      else if ((uIn + uOut) > 0) a.unpriced = true
      const mk = (u.model || '') + '|' + (u.provider || '')
      const mo = a.models.get(mk) || { in: 0, cached: 0, out: 0, calls: 0, cost: 0, unpriced: false }
      mo.in += uIn
      mo.cached += uCached
      mo.out += uOut
      mo.calls += u.api_calls || 0
      // per-model cost (v1.5.0 click-to-expand breakdown)
      if (c != null) mo.cost += c
      else if ((uIn + uOut) > 0) mo.unpriced = true
      a.models.set(mk, mo)
    }
    const consAggList = Object.values(consAgg)
      .sort((a, b) => ((b.in + b.cached + b.out) - (a.in + a.cached + a.out)))
    const maxConsTotal = consAggList.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)
    const consMeta = {}
    for (const c of (consumers && Array.isArray(consumers.consumers) ? consumers.consumers : [])) {
      consMeta[c.id] = c
    }
    const consLabel = (cid) => { const m = consMeta[cid]; return m && m.name ? m.name : cid }

    // Anomaly flags (⚠ DB-Reset), fetched once per session-ID set.
    const anomalySids = useAnomalies(ledgerOk ? histSessions.map(s => s.id) : [])

    // Unified row set (no live overlay — web has no usage event stream;
    // the ledger's known counters are the floor, ≤15 s daemon lag).
    const rows = histSessions.map(h => ({
      id: h.id,
      title: h.title || h.id.slice(0, 12),
      hadReset: anomalySids.has(h.id),
      lastActive: h.last_active,
      ledgerOnly: Boolean(h.ledger_only),
      modelRows: modelRowsBySid[h.id] || [],
      u: {
        input: h.input_tokens != null ? h.input_tokens : (h.input || 0),
        cache_read: h.cache_read_tokens != null ? h.cache_read_tokens : (h.cache_read || 0),
        output: h.output_tokens != null ? h.output_tokens : (h.output || 0),
        model: h.model || '',
        billing_provider: h.billing_provider || '',
      },
    }))
    for (const r of rows) {
      // v1.1.3 grain fix: price each model row of the session at ITS model's
      // price and sum — the consolidated view priced aux-row tokens
      // (background review, title gen — cheaper models) at the primary
      // model's rate and drifted ~36% high on real sessions (21.11.2026).
      // CLI /tokenstats has always priced grain-exact; this aligns chip+pane.
      if (r.modelRows.length) {
        let rCost = null, rUnpriced = false
        for (const mr of r.modelRows) {
          const c = estimateCost({ input: mr.input_tokens, cache_read: mr.cache_read_tokens, output: mr.output_tokens, model: mr.model, billing_provider: mr.billing_provider })
          if (c != null) { rCost = (rCost || 0) + c }
          else if ((mr.input_tokens || 0) + (mr.output_tokens || 0) > 0) rUnpriced = true
        }
        r.cost = rCost
        r.costUnpriced = rUnpriced
      } else {
        // No grain rows (live-only session / legacy RPC source) — the old
        // consolidated estimate is better than '—'.
        r.cost = estimateCost({ input: r.u.input, cache_read: r.u.cache_read, output: r.u.output, model: r.u.model, billing_provider: r.u.billing_provider })
        r.costUnpriced = false
      }
    }

    // Sorted view (activity = server order + day separators).
    const sortedRows = (() => {
      if (sortBy === 'activity') {
        // Server order IS last-activity desc (+ live-only rows appended).
        // asc reverses only the timed rows so day groups stay contiguous.
        // (Before 20.12.2026 `rows` was returned unconditionally — the
        // SESSION header flipped the arrow but never reordered anything.)
        if (sortDir !== 'asc') return rows
        const timed = rows.filter(r => r.lastActive != null).reverse()
        const untimed = rows.filter(r => r.lastActive == null)
        return [...timed, ...untimed]
      }
      const val = SORTS[sortBy].val
      const s = [...rows].sort((a, b) => val(a) - val(b))
      return sortDir === 'asc' ? s : s.reverse()
    })()

    // Resolved collapse state: explicit override if set, else default
    // (today expanded, every other day collapsed).
    const todayKey = dayKeyDate(new Date())
    const isDayCollapsed = (k) => (k in collapsedDays ? Boolean(collapsedDays[k]) : k !== todayKey)
    const dayKeys = []
    {
      const seen = new Set()
      for (const r of rows) {
        if (r.lastActive == null) continue
        const k = dayKeyTs(r.lastActive)
        if (!seen.has(k)) { seen.add(k); dayKeys.push(k) }
      }
    }
    const allDaysCollapsed = dayKeys.length > 0 && dayKeys.every(k => isDayCollapsed(k))

    const toggleDayCollapse = (key) => {
      // Flip the RESOLVED state, then write an explicit override — a
      // naive "set true" is a no-op for default-collapsed days.
      setCollapsedDays(prev => {
        const resolved = (key in prev) ? Boolean(prev[key]) : (key !== todayKey)
        return { ...prev, [key]: !resolved }
      })
    }

    // Mini-histogram: both maxima precomputed so the metric toggle needs
    // no rebuild; tooltip always shows both values.
    const histBuckets = buildHistogram(rows, range)
    const histMaxTokens = histBuckets.reduce((m, b) => Math.max(m, b.tokens), 0)
    const histMaxCost = histBuckets.reduce((m, b) => Math.max(m, b.cost), 0)
    const histMax = histMetric === 'cost' ? histMaxCost : histMaxTokens

    // Aggregates over the unified rows.
    // v5.2.0-web: with totals=1 the backend aggregates the FULL window
    // server-side (limit-independent). Server totals win; the local
    // rows-reduce stays as fallback for old backends without the param.
    const ledTotals = ledgerOk && ledger.res.totals ? ledger.res.totals : null
    // v1.5.0: consumer totals (services outside Hermes, e.g. Hindsight)
    // count INTO the summary grand totals — real spend of the window.
    const consGrand = consAggList.reduce((acc, a) => {
      acc.in += a.in; acc.cached += a.cached; acc.out += a.out
      acc.cost += a.cost; acc.unpriced = acc.unpriced || a.unpriced
      return acc
    }, { in: 0, cached: 0, out: 0, cost: 0, unpriced: false })
    const grandInput = (ledTotals ? ledTotals.input_tokens
      : rows.reduce((s, r) => s + (r.u.input || 0), 0)) + consGrand.in
    const grandCached = (ledTotals ? ledTotals.cache_read_tokens
      : rows.reduce((s, r) => s + (r.u.cache_read || 0), 0)) + consGrand.cached
    const grandOutput = (ledTotals ? ledTotals.output_tokens
      : rows.reduce((s, r) => s + (r.u.output || 0), 0)) + consGrand.out
    let grandCost = 0
    let unpricedRows = 0
    if (ledTotals) {
      for (const m of (ledTotals.by_model || [])) {
        const c = estimateCost({
          input: m.input_tokens, cache_read: m.cache_read_tokens,
          output: m.output_tokens, model: m.model,
          billing_provider: m.billing_provider,
        })
        if (c != null) grandCost += c
        else if ((m.input_tokens || 0) + (m.output_tokens || 0) > 0) unpricedRows++
      }
    } else {
      for (const r of rows) {
        if (r.cost != null) grandCost += r.cost
        else if ((r.u.input || 0) + (r.u.output || 0) > 0) unpricedRows++
      }
    }
    // v1.5.0: consumer cost joins the summary total (see consGrand above)
    grandCost += consGrand.cost
    const grandUnpricedAny = unpricedRows > 0 || consGrand.unpriced

    const onSortHeader = (key) => {
      if (sortBy === key) {
        setSortDir(sortDir === 'asc' ? 'desc' : 'asc')
      } else {
        setSortBy(key)
        setSortDir(SORTS[key].dir)
      }
    }

    const Th = (i, cls, children, title, sortKey) => {
      const active = Boolean(sortKey) && sortBy === sortKey
      const arrow = active ? h('span', { style: { fontSize: '0.5rem' } }, sortDir === 'asc' ? '▲' : '▼') : null
      return h('th', {
        className: 'ts-th ' + cls,
        style: { width: colWidths[i] + '%' },
        title,
        ...(sortKey ? { onClick: () => {
          // a pointerdown on the resize grip precedes the click —
          // swallow the sort toggle when the click was actually a drag
          if (sortSuppressClick) { sortSuppressClick = false; return }
          onSortHeader(sortKey)
        } } : {}),
      },
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '0.125rem' } }, children, arrow),
        // resize grip on the right edge of every column but the last
        i < colWidths.length - 1
          ? h('span', {
              className: 'ts-grip',
              onPointerDown: (e) => {
                sortSuppressClick = true
                const tw = tableRef.current
                  ? tableRef.current.getBoundingClientRect().width : 540
                startColDrag(e, i, tw, setAndSaveColWidths)
              },
            })
          : null)
    }

    // ── v1.2.0 settings helpers (pane parity) ─────────────────────────
    // Segmented rows reuse the existing .ts-seg/.ts-seg-btn classes —
    // the web surface ships compiled CSS, so no desktop-style INLINE
    // accent workaround is needed here.
    const segBtn = (label, active, onClick, title) => h('button', {
      type: 'button',
      className: 'ts-seg-btn' + (active ? ' active' : ''),
      title: title || undefined,
      onClick: () => onClick(),
    }, label)
    const setHead = (key) => h('div', {
      className: 'tsq',
      style: { padding: '0.125rem 0.25rem' },
    }, t(key))
    const setSeg = (children) => h('div', {
      className: 'ts-segrow',
      style: { justifyContent: 'flex-start' },
    }, children)
    // /health derivations for the backend-control section.
    const hState = health && health.ok ? health.res : null
    const hInterval = hState && hState.interval ? hState.interval : 15
    const lastPollStr = hState && hState.last_poll
      ? new Date(hState.last_poll * 1000).toLocaleTimeString(localeFor(lang))
      : '—'
    const nextIn = hState && hState.next_poll
      ? Math.max(0, Math.round(hState.next_poll - now))
      : null
    const daemonDown = !hState || hState.ok === false

    // ── Render ────────────────────────────────────────────────────────
    return h('div', { className: 'tsweb', title: `Token Stats ${VERSION} · ${t('webPortTitle')}` },
      // Header + history window selector
      h('div', { className: 'ts-head' },
        h('span', { className: 'ts-title' }, 'Token Stats Ledger'),
        h('div', { className: 'ts-headbtns' },
          // v1.2.0: view swap in the header — settings shows only the ←
          // back button; stats keeps the existing controls plus the new
          // ⚙ opener (pane parity).
          ...(showSettings
            ? [h('button', {
                type: 'button',
                className: 'tsbtn',
                // v1.2.0: sized like the ⚙ opener (29.11.2026).
                style: { fontSize: '0.875rem' },
                title: t('settingsBack'),
                onClick: () => setShowSettings(false),
              }, '←')]
            : [
          ledger && !ledgerOk
            ? h('span', {
                className: 'ts-note',
                title: 'Ledger-Backend nicht erreichbar.\nBackend: ~/.hermes/plugins/token-stats/ (plugin_api.py)\nDaemon: systemctl status token-stats-ledger',
              }, 'Backend?')
            : null,
          sortBy === 'activity' && dayKeys.length > 0
            ? h('button', {
                type: 'button',
                className: 'tsbtn',
                title: allDaysCollapsed
                  ? t('expandAllDays')
                  : t('collapseAllDays'),
                onClick: () => {
                  const next = {}
                  // allDaysCollapsed → explicitly EXPAND every day
                  // (clearing the map would restore the default, which
                  // keeps non-today days collapsed); else collapse all.
                  for (const k of dayKeys) next[k] = !allDaysCollapsed
                  setCollapsedDays(next)
                },
              }, allDaysCollapsed ? '▸▸' : '▾▾')
            : null,
          ...RANGE_PRESETS.map(p => h('button', {
              type: 'button',
              className: 'tsbtn' + (p.key === range ? ' on' : ''),
              // v1.2.3: the 30d preset shows its actual cycle anchor —
              // the start day is configurable, a static "from the 1st"
              // tip would lie whenever it isn't the 1st.
              title: p.key === 'month' ? t(p.tip) + ' · ' + windowLabel('month') : t(p.tip),
              onClick: () => setRange(p.key),
            }, p.label)),
          h('button', {
            type: 'button',
            className: 'tsbtn',
            // v1.2.0: bigger than the presets so the opener is easier
            // to spot (29.11.2026).
            style: { fontSize: '0.875rem' },
            title: t('settingsOpen'),
            onClick: () => setShowSettings(true),
          }, '⚙'),
              ]),
        ),
      ),

      // v1.2.0: settings section (pane parity) — replaces the stats body
      // while showSettings is on. Language/currency/region/sort drive the
      // SAME React states the stats view reads; the backend-control rows
      // come from the /health hook.
      showSettings
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '0.5rem', paddingTop: '0.25rem', paddingBottom: '1rem' } },
            setHead('menu_language'),
            setSeg(LANGS.map(l => segBtn(LANG_LABELS[l], lang === l, () => setLang(l)))),
            setHead('menu_currency'),
            setSeg([
              segBtn('€', currency === 'EUR', () => setCurrency('EUR')),
              segBtn('$', currency === 'USD', () => setCurrency('USD')),
            ]),
            setHead('menu_region'),
            setSeg([
              segBtn('🌐', region === 'global', () => setRegion('global')),
              segBtn('EU', region === 'eu', () => setRegion('eu')),
            ]),
            // v1.2.3: 30d cycle start — native select (28 days would wrap
            // over two segmented rows); the trailing span mirrors the
            // footer wording so the chosen day's effect is visible live.
            setHead('settingsCycle'),
            setSeg([
              h('select', {
                className: 'tsbtn',
                style: { fontSize: '0.625rem', padding: '0.125rem 0.25rem', border: '1px solid var(--tsw-stroke)', background: 'transparent' },
                title: t('cycleStartTip'),
                value: monthStart,
                onChange: (e) => { setMonthStart(Number(e.target.value)) },
              }, MONTH_START_OPTIONS.map(n => h('option', { key: n, value: n }, _pad(n) + '.'))),
              h('span', { style: { fontSize: '0.625rem', color: 'var(--tsw-t2)' } }, windowLabel('month')),
            ]),
            // v1.2.3: cap rationale on the page — tooltips are hover-only,
            // the "why does this stop at 28?" answer belongs next to the
            // control that raises the question.
            h('div', { style: { fontSize: '0.625rem', color: 'var(--tsw-t2)', padding: '0 0.25rem' } },
              t('cycleStartWhy')),
            setHead('settingsSort'),
            setSeg([
              ...Object.keys(SORTS).map(key => segBtn(t('sort_' + key), sortBy === key,
                () => { setSortBy(key); setSortDir(SORTS[key].dir) })),
              segBtn(sortDir === 'asc' ? '↑' : '↓', true,
                () => setSortDir(sortDir === 'asc' ? 'desc' : 'asc'), t('sortDirTip')),
            ]),
            setHead('daemonSection'),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '0.25rem', padding: '0 0.25rem' } },
              h('div', { className: 'ts-chlab', style: { marginBottom: 0 } },
                h('span', {}, t('daemonLast') + ':'),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 500, color: 'var(--tsw-t2)' } },
                  lastPollStr)),
              h('div', { className: 'ts-chlab', style: { marginBottom: 0 } },
                h('span', {}, t('daemonNext') + ':'),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 500, color: 'var(--tsw-accent)' } },
                  nextIn == null ? '—' : (nextIn === 0 ? t('daemonNextNow') : nextIn + ' s'))),
              h('button', {
                type: 'button',
                className: 'tsbtn tint',
                style: { alignSelf: 'flex-start', border: '1px solid var(--tsw-stroke)', borderRadius: '0.25rem', marginTop: '0.25rem', padding: '0.25rem 0.5rem' },
                title: t('pollTriggerTip'),
                onClick: () => { triggerPollNow() },
              }, '⟳ ' + t('pollTrigger')),
              daemonDown
                ? h('div', { className: 'ts-note' }, t('daemonDown'))
                : null,
              h('div', { className: 'ts-chlab', style: { marginBottom: 0, marginTop: '0.25rem' } },
                h('span', {}, t('pollRate') + ':'),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--tsw-t4)' } },
                  hInterval + ' s')),
              setSeg(RATE_PRESETS.map(sec => segBtn(
                sec >= 60 ? (sec / 60) + 'm' : sec + 's',
                hInterval === sec,
                () => { setPollRate(sec) }))),
              hInterval !== 15 && !RATE_PRESETS.includes(hInterval)
                ? h('div', { style: { fontSize: '0.625rem', color: 'var(--tsw-t4)' } },
                    t('pollRateCustom') + ' ' + hInterval + ' s')
                : null))
        : null,

      // Stats body — the elements stay byte-identical, the spread is
      // gated on the view (v1.2.0).
      ...(!showSettings ? [
      // v1.2.0: language/currency controls MOVED to the settings view
      // (29.11.2026 — migrated controls leave the stats body). This
      // was the v5.0.0 header segment row.

      // Backend error card (fetch failed entirely — show a retry).
      ledger && !ledgerOk
        ? h('div', { className: 'ts-err' },
            t('errBackendDown') + (ledger.error || '—'),
            h('div', { className: 'retry' },
              h('button', {
                type: 'button', className: 'tsbtn tint',
                onClick: () => setReload(reload + 1),
              }, t('errRetry'))),
            h('div', { style: { marginTop: '0.5rem', fontSize: '0.625rem' } },
              t('errCheckHint')))
        : null,

      // Aggregate summary — column-aligned with the session table.
      ledgerOk
        ? h('div', { className: 'ts-card' },
            h('table', { className: 'tstable' },
              h('tbody', {},
                h('tr', { className: 'tsq' },
                  // v1.2.0: the region toggle moved to the settings view
                  // (29.11.2026 — migrated controls leave the stats
                  // body; v5.1.1-web.1 had put it inline here). Plain
                  // text label stays — MEASURED 0.00px alignment
                  // (Playwright, DOM-range).
                  h('td', { style: { width: colWidths[0] + '%' } },
                    'Total'),
                  h('td', { className: 'ts-num', style: { width: colWidths[1] + '%', fontWeight: 500 } }, fmt(grandInput)),
                  h('td', {
                    className: 'ts-num ts-acc', style: { width: colWidths[2] + '%', fontWeight: 500 },
                    title: grandCached > 0 && grandInput + grandCached > 0
                      ? `${fmtFull(grandCached)} of ${fmtFull(grandInput + grandCached)} prompt tokens served from cache (${Math.round(grandCached / (grandInput + grandCached) * 100)}%)`
                      : undefined,
                  }, fmt(grandCached)),
                  h('td', { className: 'ts-num', style: { width: colWidths[3] + '%', fontWeight: 500 } }, fmt(grandOutput)),
                  h('td', {
                    className: 'ts-num', style: { width: colWidths[4] + '%', fontWeight: 500 },
                    title: grandCost > 0
                      // The trailing fragment stays literal EN — the desktop
                      // port kept it untranslated here (byte-identical rule);
                      // t('unpricedExcluded') is only used in day-separator
                      // and chip contexts on the desktop side.
                      ? `${t('grandTotalTip', fmtCost(grandCost, { full: true }))}${unpricedRows > 0 ? ` — ${unpricedRows} unpriced session(s) excluded` : ''}${consAggList.length > 0 ? ` · incl. consumers: ${fmtCost(consGrand.cost, { full: true })}` : ''}`
                      : t('knownLedger'),
                  }, grandCost > 0
                    ? `${grandUnpricedAny ? '≈ ' : ''}${fmtCost(grandCost)}`
                    : '—'),
                ))))
        : null,

      // Cache-hit bar: visual share of cached vs. uncached prompt tokens.
      ledgerOk && grandInput + grandCached > 0
        ? h('div', { className: 'ts-card' },
            h('div', { className: 'ts-chlab' },
              h('span', { title: t('cacheHitTip') }, t('cacheHitLabel')),
              h('span', { title: t('cacheHitNumbers', fmt(grandCached), fmt(grandInput + grandCached)) },
                Math.round(grandCached / (grandInput + grandCached) * 100) + '%')),
            h('div', { className: 'ts-chtrack' },
              h('div', { className: 'ts-chfill', style: { width: Math.min(100, grandCached / (grandInput + grandCached) * 100) + '%' } })))
        : null,

      // Mini histogram: tokens (or cost) per day. Skipped ONLY for the
      // 1d preset — other presets render even with a single bucket
      // (calendar windows legitimately span one day; geometry-based
      // hiding bit us once already on the desktop side).
      ledgerOk && rows.length > 0 && range !== 'day'
        ? h('div', { className: 'ts-hist' },
            h('div', { className: 'ts-chlab' },
              h('span', { title: t('histAxisTip') },
                histMetric === 'cost' ? t('histCostPerDay', _currency === 'USD' ? '$' : '€') : t('histTokensPerDay')),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '0.125rem' } },
                h('button', {
                  type: 'button',
                  className: 'tsbtn' + (histMetric !== 'cost' ? ' tint' : ''),
                  title: t('histTipTokens'),
                  onClick: () => setHistMetric('tokens'),
                }, '🪙'),
                h('button', {
                  type: 'button',
                  className: 'tsbtn' + (histMetric === 'cost' ? ' tint' : ''),
                  title: t('histTipCost'),
                  onClick: () => setHistMetric('cost'),
                }, _currency === 'USD' ? '$' : '€'))),
            h('div', { className: 'ts-hbars' },
              histBuckets.map(b => {
                const v = histMetric === 'cost' ? b.cost : b.tokens
                const hgt = histMax ? Math.max(4, Math.round(v / histMax * 100)) : 0
                return h('div', {
                  className: 'ts-hcol',
                  key: b.key,
                  title: t('histBarTip', dayLabel(b.key), `${fmt(b.tokens)} ${t('tokensWord')}`, fmtCost(b.cost), `${b.sessions} ${t('sessions', b.sessions)}`),
                }, h('div', {
                  className: 'ts-hbar',
                  style: {
                    height: (v === 0 ? 3 : hgt) + '%',
                    background: v === 0
                      ? 'color-mix(in srgb, var(--tsw-accent) 30%, transparent)'
                      : 'var(--tsw-accent)',
                  },
                }))
              })))
        : null,

      // Session list
      h('div', { className: 'ts-scroll' },
        !ledgerOk
          ? null
          : rows.length === 0
            ? h('div', { className: 'ts-empty' },
                h('div', { style: { fontSize: '1rem', marginBottom: '0.25rem' } }, '🌫️'),
                t('empty_' + range))
            : h('table', { className: 'tstable', ref: tableRef },
                h('thead', { className: 'ts-thead' },
                  h('tr', {},
                    Th(0, 'l', 'Session', t('sortActivity'), 'activity'),
                    Th(1, 'r', 'In', t('sortIn'), 'in'),
                    Th(2, 'r', '⚡', t('sortCached'), 'cached'),
                    Th(3, 'r', 'Out', t('sortOut'), 'out'),
                    Th(4, 'r', '💰', t('sortCost'), 'cost'))),
                h('tbody', {}, (() => {
                  // Day separators (with per-day totals) only in the
                  // default activity sort — any other sort interleaves
                  // days, separators would lie.
                  const showDays = sortBy === 'activity'
                  const out = []
                  let lastDay = null
                  const maxOut = sortedRows.reduce((m, r) => Math.max(m, r.u.output || 0), 0)
                  const dayAgg = {}
                  if (showDays) {
                    for (const row of sortedRows) {
                      if (row.lastActive == null) continue
                      const k = dayKeyTs(row.lastActive)
                      const a = dayAgg[k] || (dayAgg[k] = { in: 0, cached: 0, out: 0, cost: 0, unpriced: 0 })
                      a.in += row.u.input || 0
                      a.cached += row.u.cache_read || 0
                      a.out += row.u.output || 0
                      if (row.cost != null) a.cost += row.cost
                      else if ((row.u.input || 0) + (row.u.output || 0) > 0) a.unpriced++
                    }
                  }
                  for (const row of sortedRows) {
                    if (showDays && row.lastActive != null) {
                      const key = dayKeyTs(row.lastActive)
                      if (key !== lastDay) {
                        lastDay = key
                        const a = dayAgg[key]
                        const daySessions = sortedRows.filter(r => r.lastActive != null && dayKeyTs(r.lastActive) === key).length
                        const isCollapsed = isDayCollapsed(key)
                        out.push(h('tr', {
                          className: 'ts-day',
                          key: 'day-' + key,
                          onClick: () => toggleDayCollapse(key),
                          title: `${dayLabel(key)} — ${fmtFull(a.in)} in · ${fmtFull(a.cached)} ⚡ · ${fmtFull(a.out)} out${a.cost > 0 ? ` · ${fmtCost(a.cost)}` : ''}\n${isCollapsed ? t('expand') : t('collapse')} (${daySessions} ${t('sessions', daySessions)})`,
                        },
                          h('td', { className: 'dl' },
                            h('span', { style: { display: 'inline-block', width: '0.5rem', marginRight: '0.25rem', fontSize: '0.5rem' } }, isCollapsed ? '▸' : '▾'),
                            dayLabel(key),
                            isCollapsed ? h('span', { style: { marginLeft: '0.25rem', fontWeight: 400 } }, `(${daySessions})`) : null),
                          h('td', { className: 'ts-num', title: `${t('dayInTotal')} ${fmtFull(a.in)}` }, fmt(a.in)),
                          h('td', { className: 'ts-num ts-acc', title: `${t('dayCachedTotal')} ${fmtFull(a.cached)}` }, fmt(a.cached)),
                          h('td', { className: 'ts-num', title: `${t('dayOutTotal')} ${fmtFull(a.out)}` }, fmt(a.out)),
                          h('td', {
                            className: 'ts-num',
                            title: a.cost > 0
                              ? `${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced > 0 ? ` — ${a.unpriced} ${t('unpricedExcluded', a.unpriced)}` : ''}`
                              : t('noCostDay'),
                          }, a.cost > 0
                            ? `${a.unpriced > 0 ? '≈ ' : ''}${fmtCost(a.cost)}`
                            : '—')))
                      }
                    }
                    // Skip session rows of collapsed day groups
                    if (showDays && row.lastActive != null && isDayCollapsed(dayKeyTs(row.lastActive))) continue
                    const u = row.u
                    const cached = u.cache_read || 0
                    // v1.1.3 grain fix: cell shows the row-level grain cost —
                    // each model row priced at its own model, like the CLI.
                    const cost = row.cost
                    const costApprox = row.costUnpriced
                    const modelTip = row.modelRows.length
                      ? '\n' + t('modelsColon') + row.modelRows
                          .map(m => `${providerLabel(m.model, m.billing_provider)}${m.task ? ' (' + m.task + ')' : ''}: in ${fmt(m.input_tokens)}, ⚡ ${fmt(m.cache_read_tokens)}, out ${fmt(m.output_tokens)}`)
                          .join(' · ')
                      : ''
                    const resetTip = row.hadReset
                      ? '\n' + t('dbReset')
                      : ''
                    const ledgerOnlyTip = row.ledgerOnly
                      ? t('ledgerOnlyNote')
                      : ''
                    const outBar = maxOut > 0 && (u.output || 0) > 0
                      ? h('div', {
                          className: 'ts-outbar',
                          style: { width: Math.max(4, (u.output / maxOut) * 100) + '%' },
                        })
                      : null
                    out.push(h('tr', { className: 'ts-tr', key: row.id },
                      h('td', {
                        className: 'ts-tdl',
                        title: (row.title || row.id) + (row.lastActive ? ` (${fmtDate(row.lastActive)})` : '') + resetTip + ledgerOnlyTip + modelTip,
                      },
                        row.hadReset
                          ? h('span', { style: { color: '#f59e0b', marginRight: '0.25rem' }, title: t('dbResetFlag') }, '⚠')
                          : null,
                        row.ledgerOnly
                          ? h('span', { className: 'ts-dim', style: { marginRight: '0.25rem' }, title: t('ledgerOnlyNote').replace(/^\n● /, '') }, '●')
                          : null,
                        row.title || row.id.slice(0, 12)),
                      h('td', { className: 'ts-num' }, fmt(u.input || 0)),
                      h('td', {
                        className: 'ts-num',
                        title: cached > 0 ? `Cached: ${fmtFull(cached)}` : undefined,
                      }, cached > 0
                        ? h('span', { className: 'ts-acc' }, fmt(cached))
                        : h('span', { className: 'ts-dim' }, '—')),
                      h('td', {
                        className: 'ts-num ts-outcell',
                        title: maxOut > 0 ? t('outRelTip', fmt(maxOut)) : undefined,
                      }, outBar, h('span', { style: { position: 'relative', zIndex: 1 } }, fmt(u.output || 0))),
                      h('td', {
                        className: 'ts-num ts-dim',
                        title: cost != null
                          ? `${t('estimatedRow')}: ${fmtCost(cost, { full: true })}${costApprox ? ' — ≈: unpriced models included' : ''}${modelTip}`
                          : 'No price for ' + (u.model || 'this model'),
                      }, cost != null
                        ? (costApprox ? '≈ ' : '') + fmtCost(cost)
                        : '—')))
                  }
                  return out
                })()))),

      // Per-model breakdown (footer toggle) — compact total-token rows
      // with relative size bars, breakdown in the tooltip.
      modelOpen && ledgerOk && modelAggList.length > 0
        ? h('div', { className: 'ts-brkwrap' },
            h('div', { className: 'ts-brkhead' },
              h('span', { className: 'up' }, t('modelsHeader')),
              h('span', {}, `${modelAggList.length} ${t('models', modelAggList.length)}`)),
            h('div', { className: 'ts-brklist' },
              modelAggList.map(m => {
                const total = m.in + m.cached + m.out
                const mCost = m.cost > 0 ? fmtCost(m.cost) : null
                const tip = m.sessions.size === 1 ? t('oneSession') : `${m.sessions.size} ${t('sessions', m.sessions.size)}`
                // v1.1.3: CLI-parity label with the provider grain.
                const mLabel = providerLabel(m.model, m.billing_provider)
                const bar = maxModelTotal > 0 && total > 0
                  ? h('div', { className: 'ts-brkbar', style: { width: Math.max(4, total / maxModelTotal * 100) + '%' } })
                  : null
                return h('div', {
                  className: 'ts-brkrow',
                  key: m.model + '|' + m.billing_provider,
                  title: `${mLabel}\nIn: ${fmtFull(m.in)} · ⚡: ${fmtFull(m.cached)} · Out: ${fmtFull(m.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(m.calls)} · ${tip}${mCost != null ? ` · ${t('estimated')}: ${fmtCost(m.cost, { full: true })}` : (m.unpriced ? ' · ' + t('noPrice') : '')}`,
                },
                  bar,
                  h('div', { className: 'ts-brkname' },
                    h('span', { className: 'nm' }, mLabel),
                    h('span', { className: 'mt' }, tip)),
                  h('div', { className: 'ts-brknum' },
                    h('span', { title: `${t('totalTokens')}: ${fmtFull(total)}` }, fmt(total)),
                    h('span', { className: 'eur' }, mCost != null ? (m.unpriced ? '≈ ' : '') + mCost : '—')))
              })))
        : null,

      // Subagent breakdown (footer toggle)
      subOpen && ledgerOk && subRows.length > 0
        ? h('div', { className: 'ts-brkwrap' },
            h('div', { className: 'ts-brkhead' },
              h('span', { className: 'up' }, t('subagentsHeader')),
              h('span', {}, `${subRows.length} ${t('subagents', subRows.length)}`)),
            h('div', { className: 'ts-brklist' },
              subRows.map(sr => {
                const total = sr.in + sr.cached + sr.out
                // v1.1.3: per-model tooltip — always shown, even for a
                // single model (provider grain visible everywhere).
                const srModelTip = sr.models.size > 0
                  ? '\n' + t('modelsColon') + [...sr.models.entries()]
                      .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                      .join(' · ')
                  : ''
                const bar = maxSubTotal > 0 && total > 0
                  ? h('div', { className: 'ts-brkbar', style: { width: Math.max(4, total / maxSubTotal * 100) + '%' } })
                  : null
                return h('div', {
                  className: 'ts-brkrow',
                  key: sr.id,
                  title: `${sr.title}\n${sr.id}\nIn: ${fmtFull(sr.in)} · ⚡: ${fmtFull(sr.cached)} · Out: ${fmtFull(sr.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(sr.calls)}${srModelTip}`,
                },
                  bar,
                  h('div', { className: 'ts-brkname' },
                    h('span', { className: 'nm' }, sr.title),
                    // v1.0.0 lockstep: badge becomes the hover target for
                    // the parent id (row tooltip dropped the hardcoded
                    // English "Parent:" line)
                    sr.parent ? h('span', { className: 'mt', title: `${t('subagentParentTip')}\n${sr.parent}` }, '↳ Parent') : null),
                  h('div', { className: 'ts-brknum' },
                    h('span', { title: `${t('totalTokens')}: ${fmtFull(total)}` }, fmt(total)),
                    h('span', {
                      className: 'eur',
                      title: sr.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(sr.cost, { full: true })}` : undefined,
                    }, sr.cost > 0 ? (sr.unpriced ? '≈ ' : '') + fmtCost(sr.cost) : '—')))
              })))
        : null,

      // Aux-task breakdown (footer toggle)
      auxOpen && ledgerOk && auxAggList.length > 0
        ? h('div', { className: 'ts-brkwrap' },
            h('div', { className: 'ts-brkhead' },
              h('span', { className: 'up' }, t('auxHeader')),
              h('span', {}, `${auxAggList.length} ${t('auxTasks', auxAggList.length)}`)),
            h('div', { className: 'ts-brklist' },
              auxAggList.map(a => {
                const total = a.in + a.cached + a.out
                const tip = a.sessions.size === 1 ? t('oneSession') : `${a.sessions.size} ${t('sessions', a.sessions.size)}`
                const bar = maxAuxTotal > 0 && total > 0
                  ? h('div', { className: 'ts-brkbar', style: { width: Math.max(4, total / maxAuxTotal * 100) + '%' } })
                  : null
                const modelTip = a.models.size > 0
                  ? '\n' + t('modelsColon') + [...a.models.entries()]
                      .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                      .join(' · ')
                  : ''
                return h('div', {
                  className: 'ts-brkrow',
                  key: a.task,
                  title: `${auxLabel(a.task)} (${a.task})\nIn: ${fmtFull(a.in)} · ⚡: ${fmtFull(a.cached)} · Out: ${fmtFull(a.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(a.calls)} · ${tip}${a.cost > 0 ? ` · ${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced ? ' ' + t('auxUnpricedNote') : ''}` : ''}${modelTip}`,
                },
                  bar,
                  h('div', { className: 'ts-brkname' },
                    h('span', { className: 'nm' }, auxLabel(a.task)),
                    h('span', { className: 'mt' }, tip)),
                  h('div', { className: 'ts-brknum' },
                    h('span', { title: `${t('totalTokens')}: ${fmtFull(total)}` }, fmt(total)),
                    h('span', {
                      className: 'eur',
                      title: a.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(a.cost, { full: true })}` : undefined,
                    }, a.cost > 0 ? (a.unpriced ? '≈ ' : '') + fmtCost(a.cost) : '—')))
              })))
        : null,

      // v1.5.0: consumer breakdown (footer "N Consumers" toggle) — same
      // pattern as the aux-task list; a SEPARATE bucket (never in the
      // session totals above).
      consOpen && consAggList.length > 0
        ? h('div', { className: 'ts-brkwrap' },
            h('div', { className: 'ts-brkhead' },
              h('span', { className: 'up' }, t('consHeader')),
              h('span', {}, `${consAggList.length} ${t('consumers', consAggList.length)}`)),
            h('div', { className: 'ts-brklist' },
              consAggList.flatMap(a => {
                const total = a.in + a.cached + a.out
                const meta = consMeta[a.cid] || {}
                const open = Boolean(consExpanded[a.cid])
                const bar = maxConsTotal > 0 && total > 0
                  ? h('div', { className: 'ts-brkbar', style: { width: Math.max(4, total / maxConsTotal * 100) + '%' } })
                  : null
                const modelTip = a.models.size > 0
                  ? '\n' + t('modelsColon') + [...a.models.entries()]
                      .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                      .join(' · ')
                  : ''
                const errTip = meta.last_error ? ` · ⚠ ${meta.last_error}` : ''
                const els = [h('div', {
                  className: 'ts-brkrow',
                  key: 'cons-' + a.cid,
                  style: { cursor: 'pointer' },
                  title: `${consLabel(a.cid)} (${a.cid})\nIn: ${fmtFull(a.in)} · ⚡: ${fmtFull(a.cached)} · Out: ${fmtFull(a.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(a.calls)}${a.errors > 0 ? ` · ⚠ ${a.errors}` : ''}${a.cost > 0 ? ` · ${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced ? ' ' + t('auxUnpricedNote') : ''}` : ''}${modelTip}${errTip}`,
                  onClick: () => toggleConsExpand(a.cid),
                },
                  bar,
                  h('div', { className: 'ts-brkname' },
                    h('span', { className: 'mt' }, open ? '▾' : '▸'),
                    h('span', { className: 'nm' }, consLabel(a.cid)),
                    h('span', { className: 'mt' }, t('consumers', 1))),
                  h('div', { className: 'ts-brknum' },
                    h('span', { title: `${t('totalTokens')}: ${fmtFull(total)}` }, fmt(total)),
                    h('span', {
                      className: 'eur',
                      title: a.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(a.cost, { full: true })}` : undefined,
                    }, a.cost > 0 ? (a.unpriced ? '≈ ' : '') + fmtCost(a.cost) : '—')))]
                // v1.5.0: click-to-expand — per-model breakdown under the row
                if (open) {
                  const ms = [...a.models.entries()].sort(
                    (x, y) => ((y[1].in + y[1].cached + y[1].out) - (x[1].in + x[1].cached + x[1].out)))
                  for (const [mk, v] of ms) {
                    const mt = v.in + v.cached + v.out
                    els.push(h('div', {
                      key: 'cons-' + a.cid + '-m-' + mk,
                      style: {
                        display: 'flex', justifyContent: 'space-between', gap: 8,
                        padding: '2px 8px 2px 20px', fontSize: '0.625rem',
                        color: 'var(--ui-text-secondary)',
                      },
                      title: `${providerLabel(...mk.split('|'))}\nIn: ${fmtFull(v.in)} · ⚡: ${fmtFull(v.cached)} · Out: ${fmtFull(v.out)}\n${t('grandTotalWord')} ${fmtFull(mt)} ${t('tokensWord')} · Calls: ${fmtFull(v.calls)}`,
                    },
                      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        providerLabel(...mk.split('|'))),
                      h('span', { style: { display: 'flex', gap: 8, flexShrink: 0, fontVariantNumeric: 'tabular-nums' } },
                        h('span', {}, fmt(mt)),
                        h('span', {
                          style: { color: 'var(--ui-text-quaternary)', minWidth: '3.5rem', textAlign: 'right' },
                        }, v.cost > 0 ? (v.unpriced ? '≈ ' : '') + fmtCost(v.cost) : '—'))))
                  }
                }
                return els
              })))
        : null,

      // Footer: session/model counts + active calendar window.
      // v5.2.0-web: session count covers the FULL window (totals.sessions).
      ledgerOk
        ? h('div', { className: 'ts-foot' },
            h('span', {
              title: ledTotals ? t('windowSessions') : undefined,
            }, `${ledTotals ? ledTotals.sessions : rows.length} ${t('sessions', ledTotals ? ledTotals.sessions : rows.length)} · `),
            h('button', {
              type: 'button',
              className: 'tslink' + (modelOpen ? ' on' : ''),
              title: modelOpen
                ? t('modelsTipClose')
                : t('modelsTipOpen'),
              onClick: () => setModelOpen(!modelOpen),
            }, `${modelAggList.length} ${t('models', modelAggList.length)}`),
            subRows.length > 0
              ? [' · ',
                 h('button', {
                   type: 'button',
                   className: 'tslink' + (subOpen ? ' on' : ''),
                   title: subOpen
                     ? t('subTipClose')
                     : t('subTipOpen'),
                   onClick: () => setSubOpen(!subOpen),
                 }, `${subRows.length} ${t('subagents', subRows.length)}`)]
              : null,
            auxAggList.length > 0
              ? [' · ',
                 h('button', {
                   type: 'button',
                   className: 'tslink' + (auxOpen ? ' on' : ''),
                   title: auxOpen
                     ? t('auxTipClose')
                     : t('auxTipOpen'),
                   onClick: () => setAuxOpen(!auxOpen),
                 }, `${auxAggList.length} ${t('auxTasks', auxAggList.length)}`)]
              : null,
            consAggList.length > 0
              ? [' · ',
                 h('button', {
                   type: 'button',
                   className: 'tslink' + (consOpen ? ' on' : ''),
                   title: consOpen
                     ? t('consTipClose')
                     : t('consTipOpen'),
                   onClick: () => setConsOpen(!consOpen),
                 }, `${consAggList.length} ${t('consumers', consAggList.length)}`)]
              : null,
            ` · ${windowLabel(range)}`)
        : null,
      ] : []),
    )
  }

  // ── Register with the dashboard host ────────────────────────────────
  if (window.__HERMES_PLUGINS__ && window.__HERMES_PLUGINS__.register) {
    window.__HERMES_PLUGINS__.register(ID, TokenStatsWeb)
  } else {
    console.warn('[token-stats] __HERMES_PLUGINS__.register unavailable — SDK host mismatch')
  }
})()
