/**
 * Token Stats — statusbar chip + page showing per-session token usage.
 *
 * @version v1.5.0.261230
 *
 * Chip: compact live readout of the focused session. Every metric (tokens,
 * cache, context, cost, calls) is toggleable via a click menu on the chip;
 * the selection persists via ctx.storage across app restarts.
 *
 * Table: all sessions with token totals, updated via session.usage events.
 * Mounted as the full page at /token-stats with a row in the leftmost
 * sidebar/rail (ROUTES_AREA + SIDEBAR_NAV_AREA, same pattern as the quota
 * plugin) — the former docked right pane is gone.
 *
 * Saves to: ~/.hermes/desktop-plugins/token-stats/plugin.js
 * Reload: ⌘K → "Reload desktop plugins"
 */

import { host, useValue, useQuery, atom, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'token-stats'

// ── Context breakdown (RPC) ─────────────────────────────────────────
// The streamed usage carries context fields only after a turn ran in THIS
// process (the gateway's compressor ledger); a resumed session reports none.
// The app's own statusbar gauge therefore merges session.context_breakdown
// over the streamed usage — we do the same. Read-only estimate, no provider
// call, no cache impact.
function useContextBreakdown(enabled) {
  // Both hooks MUST run unconditionally — an `||` between two useValue calls
  // short-circuits the second one whenever the first is truthy, changing the
  // hook count between renders ("Rendered more hooks than during the previous
  // render"), which crashes the chip on session switches.
  const focused = useValue(host.state.focusedSessionId)
  const active = useValue(host.state.activeSessionId)
  const focusedSid = focused || active
  const query = useQuery({
    queryKey: [ID, 'ctx', focusedSid],
    queryFn: async () => {
      try {
        const res = await host.request('session.context_breakdown', { session_id: focusedSid })
        return { ok: true, res }
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) }
      }
    },
    // NO busy gate — the user looks at the statusbar exactly while a turn runs;
    // blocking the fetch then hid the context readout precisely when it mattered.
    enabled: enabled && Boolean(focusedSid),
    refetchInterval: 15_000,
    retry: false,
  })
  if (query.data && query.data.ok) return query.data.res
  return null
}

// ── Chip config (persisted via ctx.storage) ─────────────────────────

const SHOW_KEYS = ['tokens', 'cache', 'context', 'cost', 'calls']
// Labels live in the I18N table (show_tokens, show_cache, …) since v5.0.0.
const DEFAULT_SHOW = { tokens: true, cache: true, context: true, cost: false, calls: false }

// Reactive visibility map; seeded from storage in register() below.
const showMap = atom({ ...DEFAULT_SHOW })

// Local menu-open flag (NOT persisted — just UI state).
const menuOpenMap = atom(false)

function toggleShow(key) {
  const next = { ...showMap.get() }
  next[key] = !next[key]
  // Never allow hiding everything — a fully hidden chip is undiscoverable.
  if (!SHOW_KEYS.some(k => next[k])) return
  showMap.set(next)
}

// ── Pane column widths (drag-resize, persisted) ─────────────────────
// Percentages, sum 100. Both pane tables (summary + session list) read the
// same atom so they stay column-aligned. Drag the handle at a header cell's
// right edge; native document listeners drive the drag, no hook churn.
const DEFAULT_COLW = [48, 14, 14, 13, 11]
const MIN_COLW = 5
const colWidths = atom(DEFAULT_COLW.map(Number))

let colDrag = null
function startColDrag(e, i) {
  e.preventDefault()
  e.stopPropagation()
  const table = e.currentTarget && e.currentTarget.closest ? e.currentTarget.closest('table') : null
  colDrag = {
    i,
    startX: e.clientX,
    startW: colWidths.get().map(Number),
    tableW: table ? table.getBoundingClientRect().width : 380,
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
    colWidths.set(next)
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

// Header cell with a drag handle on its right edge (all but the last column).
// Reads the atom directly — TokenPane subscribes via useValue, so renders are
// always fresh. With a sortKey, the header also sorts: click toggles the
// direction; a pointerdown on the resize handle suppresses the sort click.
function Th(i, className, children, title, sortKey) {
  const W = colWidths.get()
  const active = Boolean(sortKey) && sortBy.get() === sortKey
  const dir = sortDir.get()
  const arrow = active
    ? jsx('span', { className: 'text-[0.5rem] leading-none', children: dir === 'asc' ? '▲' : '▼' })
    : null
  return jsxs('th', {
    className: className + ' relative' + (sortKey ? ' cursor-pointer select-none' : ''),
    style: { width: W[i] + '%' },
    title,
    ...(sortKey
      ? { onClick: () => {
          if (sortSuppressClick) { sortSuppressClick = false; return }
          onSortHeader(sortKey)
        } }
      : {}),
    children: [
      sortKey
        ? jsxs('span', { className: 'inline-flex items-center gap-0.5', children: [children, arrow] })
        : children,
      i < W.length - 1
        ? jsx('span', {
            className: 'absolute inset-y-0 right-0 w-[4px] cursor-col-resize z-20 hover:bg-(--ui-accent)/50',
            onPointerDown: (e) => { sortSuppressClick = true; startColDrag(e, i) },
          })
        : null,
    ],
  })
}

// ── Pricing table (USD per 1M tokens) ───────────────────────────────
// Client-side cost estimate — the gateway's pricing snapshot has no entry for
// custom providers (billing_mode=unknown), so we price locally. Extend the
// table when switching models. Cache reads are billed instead of full input.
const PRICES = {
  // ── Mistral 5 Nano / Flash (Public Preview 17.12.2026; official list
  //    prices verified 30.12.2026 on Mistral's model + pricing pages) ──
  'mistral-5-nano': { input: 0.105, cached: 0.0125, output: 0.30 },
  'mistral-5-0-nano': { input: 0.105, cached: 0.0125, output: 0.30 },
  'mistral-5-flash': { input: 0.21, cached: 0.025, output: 0.60 },
  'mistral-5-0-flash': { input: 0.21, cached: 0.025, output: 0.60 },
  // ── Premier frontier (docs.mistral.ai/inference/pricing, verified 2026-09-19) ──
  // ── Mistral Large 4 "le Chonk" (open-weights GA 29.10.2026: list price cut from
  //    $1.36/$0.14/$4.18 to $0.7/$0.07/$2.1 — verified on pricing page (no
  //    strikethrough) + Unite.AI release coverage of the weights drop; launch
  //    sale was $0.68/$0.07/$2.09, expired ~20.10.) ──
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
// A user running zai-glm-latest through OpenRouter gets the OpenRouter
// price (it differs from Mistral's), not the Mistral list price from the
// model-only table. Provider keys match billing_provider from state.db
// EXACTLY ('openrouter', 'nous') — no prefix matching (custom:mistral
// variants must fall through to the model-only path).
//
// Nous does not publish a machine-readable price list (their portal API
// docs carry no pricing table); the Inference API serves OpenRouter-
// catalog-style model IDs. PRICES_NOUS documents the OpenRouter catalog
// price at generation time as the best available source — same policy as
// the GLM/Nous entry above. For models where Nous' own pricing deviates,
// override the entry here.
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
// Nous: Inference API serves OR-catalog-style IDs; the OR catalog price is
// the best documented source (Nous publishes no machine-readable list).
// Override individual entries in a separate PRICES_NOUS table when Nous'
// own pricing deviates.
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
//    from state.db exactly (no prefix matching — provider-less rows fall
//    through to the model-only glm-5.3 aliases in PRICES).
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
// v5.1.0: EU-endpoint price toggle. Mistral's api.eu.mistral.ai charges a
// flat 1.1× on all token prices (verified 2026-10-22, docs.mistral.ai —
// same ~10% premium OpenAI charges for eu.api.openai.com). The factor is
// deliberately NOT baked into PRICES: the table stays at global list
// prices, the active region mode multiplies at the single pricing choke
// point (estimateCost) so every cost surface (chip, summary, histogram,
// day separators, lists) flips together.
const EU_FACTOR = 1.1
// Active region mode ('global' | 'eu'). Atom (desktop) — the pricing layer
// must stay SDK-free for test_prices.mjs extraction (it evals everything
// from `const PRICES = {` to the Helpers marker WITHOUT the plugin-sdk
// imports; atom() in that range kills the suite). The region is read via
// a mutable holder that the atom write-through keeps current (same
// pattern philosophy as the web entry's _lang/_currency holders).
let _region = 'global'
function regionFactor() { return _region === 'eu' ? EU_FACTOR : 1 }

// ── User price overrides (v1.0.0) ────────────────────────────────────
// Users can maintain their own prices (e.g. for models the built-in
// tables don't cover — own gateways, unlisted models). The user file
// merges OVER the built-in tables: user keys override built-in keys,
// new keys add. Lookup precedence, most specific first:
//   provider-scoped user → provider-scoped built-in →
//   model-only user      → model-only built-in
// The holders stay empty until an async load (file fetch / backend
// route) fills them — estimateCost is synchronous and reads only the
// holders (same pattern as _region). applyUserOverrides validates and
// normalizes: rates must be finite numbers ≥ 0, missing rates default
// to 0, invalid entries are dropped silently (reported in the return
// value for console warnings — never crash the plugin over a bad file).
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
  // An entry with all rates undefined ({} or no numbers at all) carries no
  // information — treat as invalid, not as a free model (use explicit 0s).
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
        if (!key || !rates) { if (key) rejected.push(`${pKey}/${key}`); continue }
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

// Estimate session cost from usage fields. Returns null when the model is
// unpriced (never fabricate a number) or usage is missing.
// v4.5.0: provider-aware lookup — exact billing_provider match first
// (PRICES_PROVIDER), then model-only (PRICES). Callers pass
// u.billing_provider when known (ledger rows + session meta carry it).
// v5.1.0: region-aware — the EU-endpoint premium (EU_FACTOR) applies to
// the resolved price BEFORE usage is multiplied in. Unpriced rows stay
// null (factor never fabricates a price), 0.00 stays 0.00.
// v1.0.0: user overrides (prices.json / backend /prices) merge OVER the
// built-ins — same specificity chain, user layer consulted first at
// every level: provider-user → provider-built-in → model-user →
// model-built-in. Region factor applies to overrides like to built-ins.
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
  // rates) — factor BEFORE usage, so the region toggle flips every cost
  // surface at once.
  const cost = (input * p.input + cached * p.cached + output * p.output) * regionFactor() / 1_000_000
  return cost
}

// ── Helpers ────────────────────────────────────────────────────────

// ── I18N + currency (v5.0.0) ───────────────────────────────────────
// Language: DE/EN/FR/NL/IT, EN default (Reddit promise). Currency: EUR
// default, USD optional. Both persist via localStorage (write-through on
// every toggle). Fachbegriffe (Tokens, Cache, Input, Output, Calls,
// Ledger, Known-Ledger, Subagent, Aux-Tasks) stay untranslated by repo
// convention. t(key, n): dict values may be plain strings or (n) => …
// plural functions; fallback chain: active lang → en → de → key.
// NOTE: this block MUST stay below the Helpers-marker comment above —
// the pricing test evals everything from the PRICES declaration up to
// that marker WITHOUT the plugin-sdk imports, and this block uses atom().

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

const LANG = atom(initLS('token-stats:lang', LANGS, 'en'))
const CURRENCY = atom(initLS('token-stats:currency', ['EUR', 'USD'], 'EUR'))
// v5.1.0: region mode (global list price vs. Mistral EU-endpoint price
// with the 1.1× premium). Persisted like lang/currency (write-through on
// toggle) — maintainer decision: this is a display preference, not a
// session-local toggle. Write-through ALSO updates the pricing-layer
// holder _region (SDK-free read in estimateCost → the pricing test can
// eval the section without atoms). default 'global'.
const REGION = atom(initLS('token-stats:region', ['global', 'eu'], 'global'))
_region = REGION.get()

function setLang(l) { LANG.set(l); lsSet('token-stats:lang', l) }
function setCurrency(c) { CURRENCY.set(c); lsSet('token-stats:currency', c) }
function setRegion(r) { REGION.set(r); lsSet('token-stats:region', r); _region = r }

// v1.2.3: monthly cycle start day (1-28), default 1 = calendar month
// (the pre-v1.2.3 behavior). 29-31 rejected on purpose: anchoring to a day
// February doesn't have has no honest semantic (new Date(y, 1, 29+) would
// silently roll into March). Persisted like lang/currency/region
// (write-through on every change). Scope: pane + web surfaces — the
// /tokenstats CLI deliberately keeps its own calendar-month window.
function initLSNum(key, min, max, fallback) {
  try {
    const n = parseInt(localStorage.getItem(key), 10)
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback
  } catch (e) { return fallback }
}
const MONTH_START = atom(initLSNum('token-stats:month_start', 1, 28, 1))
const MONTH_START_OPTIONS = Array.from({ length: 28 }, (_, i) => i + 1)
function setMonthStart(n) {
  if (!Number.isInteger(n) || n < 1 || n > 28) return
  MONTH_START.set(n)
  lsSet('token-stats:month_start', String(n))
}

function localeFor(lang) { return LOCALES[lang] || 'en-US' }

function tRaw(key) {
  const d = I18N[LANG.get()] || {}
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
// opts.numOnly returns the bare number (chip splits number and the
// faint ' €' suffix span, so it needs the value without the unit).
function fmtCost(usd, opts = {}) {
  const nf = new Intl.NumberFormat(localeFor(LANG.get()), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (CURRENCY.get() === 'USD') return '$' + nf.format(usd)
  const num = nf.format(usd * EUR_RATE)
  if (opts.numOnly) return num
  let s = num + ' €'
  if (opts.full) s += ` (USD ${usd.toFixed(2)})`
  return s
}

function fmt(n) {
  if (n == null || isNaN(n)) return '—'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
  return String(n)
}

function fmtFull(n) {
  if (n == null || isNaN(n)) return '—'
  return n.toLocaleString(localeFor(LANG.get()))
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

// Per-session usage store: { [sessionId]: { input, output, total, cache_read, ... } }
// Updated by session.usage events; seeded by session.list + session.info.
const usageMap = atom({})

function mergeUsage(sid, usage) {
  if (!sid || !usage) return
  const cur = usageMap.get()[sid] || {}
  usageMap.set({ ...usageMap.get(), [sid]: { ...cur, ...usage } })
}

// History range presets for the pane — CALENDAR windows, not rolling:
//   day      = today 0:00 → open
//   workweek = Mon 0:00 → Sat 0:00 (exclusive, i.e. Mon–Fri 23:59:59)
//   week     = Mon 0:00 → open (full Mon–Sun calendar week)
//   month    = cycle start day (settings, default 1st) 0:00 → open
//   all      = everything
// rollingDays maps each preset to the legacy usage.history fallback,
// which only understands rolling day windows.
// tip = I18N key (this table sits inside the test_prices.mjs extraction
// zone — no t() calls here; the render site resolves via t(p.tip)).
const RANGE_PRESETS = [
  { key: 'day', label: '1d', rollingDays: 1,
    tip: 'range_tip_day' },
  { key: 'workweek', label: '5d', rollingDays: 5,
    tip: 'range_tip_workweek' },
  { key: 'week', label: '7d', rollingDays: 7,
    tip: 'range_tip_week' },
  { key: 'month', label: '30d', rollingDays: 30,
    tip: 'range_tip_month' },
  { key: 'all', label: '∞', rollingDays: 0,
    tip: 'range_tip_all' },
]
const historyRange = atom('month')
// v1.0.0: bumps when user price overrides land (async load) — HistoryQuery
// subscribes to it as a query key so the pane re-fetches/re-renders with
// the override prices. Without this the first render (pre-load) kept
// showing built-in costs forever (review finding 18.11.2026: 0,10 € row
// never updated after the override arrived).
const pricesVersion = atom(0)

// Compute the calendar window for a preset in LOCAL time.
// Returns { since, until, rollingDays } — since/until epoch seconds,
// `since` inclusive, `until` EXCLUSIVE (0 = open-ended).
function windowFor(key) {
  const p = RANGE_PRESETS.find(p => p.key === key) || RANGE_PRESETS[3]
  if (p.key === 'all') return { since: 0, until: 0, rollingDays: 0 }
  const now = new Date()
  const y = now.getFullYear(), mo = now.getMonth(), d = now.getDate()
  if (p.key === 'day') {
    return { since: Math.floor(new Date(y, mo, d).getTime() / 1000),
             until: 0, rollingDays: 1 }
  }
  if (p.key === 'month') {
    // v1.2.3: cycle anchored to the configurable start day (settings).
    // ms = 1 → calendar month (previous behavior). If today's date is
    // before the start day, the current cycle began on that day LAST
    // month — Date rolls month underflow by itself (mo - 1 < 0 → Dec y-1).
    const ms = MONTH_START.get()
    return { since: Math.floor(new Date(y, mo + (d < ms ? -1 : 0), ms).getTime() / 1000),
             until: 0, rollingDays: 30 }
  }
  // week / workweek: start of the current calendar week (Monday 0:00)
  const dow = (now.getDay() + 6) % 7 // Mon=0 … Sun=6
  const since = Math.floor(new Date(y, mo, d - dow).getTime() / 1000)
  if (p.key === 'workweek') {
    // Mon 0:00 → Sat 0:00 (exclusive) = Mon–Fri 23:59:59
    const until = Math.floor(new Date(y, mo, d - dow + 5).getTime() / 1000)
    return { since, until, rollingDays: 5 }
  }
  return { since, until: 0, rollingDays: 7 } // full week, open-ended
}

// ── Pane sort state ─────────────────────────────────────────────────
// Default: 'activity' desc (= server order, with day separators).
// Clicking a column header sorts by it; clicking again flips direction.
const sortBy = atom('activity') // activity | in | cached | out | cost
const sortDir = atom('desc')

// Collapsed day groups (activity sort): { dayKey: true }. Toggled by
// clicking a day separator row; the separator (with its totals) stays
// visible, only the group's session rows are hidden. Session-local.
const collapsedDays = atom({})

// Mobile default (20.12.2026, WebApp v1.4.0): the narrow viewport
// (phone browser / narrow desktop window — host.state.viewport.narrow,
// < 640px in both shells) starts with the three breakdown lists COLLAPSED
// so the session table stays on screen; wide/desktop keeps them expanded.
// Read once at module load: this is the initial default only — the footer
// links still toggle per session and the state stays session-local.
const narrowAtLoad = (() => {
  try { return Boolean(host.state.viewport.get().narrow) } catch (e) { return false }
})()
const defaultListsOpen = !narrowAtLoad

// Model list (footer toggle): true → the pane renders the per-model
// breakdown table above the session list. Session-local, default ON on
// desktop, OFF on narrow/mobile (20.12.2026 — footer link toggles).
const modelListOpen = atom(defaultListsOpen)

// Subagent list (footer toggle): same UX as the model list — bottom-pinned
// breakdown over the active window. Session-local, same default.
const subListOpen = atom(defaultListsOpen)

// Aux-task list (footer toggle): same UX as the model list — bottom-pinned
// breakdown of auxiliary API calls (task != '', e.g. background_review,
// compression, vision, title_generation, approval) over the active window.
// Session-local, same default.
const auxListOpen = atom(defaultListsOpen)

// v1.5.0: consumer list (footer toggle): usage of services that run models
// OUTSIDE Hermes (Hindsight, …) — same UX as the aux-task list. These rows
// are NOT part of the session totals above. Session-local, same default.
const consListOpen = atom(defaultListsOpen)

// v1.5.0: expanded consumer rows — {consumerId: true} shows that
// consumer's per-model breakdown under the row (click toggles).
// Session-local, like the other list states.
const consExpanded = atom({})

function toggleConsExpand(cid) {
  const next = { ...consExpanded.get() }
  if (next[cid]) delete next[cid]
  else next[cid] = true
  consExpanded.set(next)
}

// Histogram metric (pane): 'tokens' | 'cost' — what the bar heights measure.
// Session-local, default tokens. Tooltip always shows BOTH values.
const histMetric = atom('tokens')

// Settings view (v1.2.0): 'stats' | 'settings'. Session-local. The chip
// menu stays as-is (mirror surface — same atoms, always in sync);
// this view is the editable twin, not a replacement.
const paneView = atom('stats')
// Bump after a poll trigger / rate change → HealthQuery refetches.
const pollTick = atom(0)

function toggleDayCollapse(key) {
  // Flip the RESOLVED state, not the raw override: default-collapsed
  // days (everything except today) have no entry yet, so a naive
  // "set true" would be a no-op and the day could never be expanded.
  const next = { ...collapsedDays.get() }
  const todayKey = dayKeyDate(new Date())
  const resolved = (key in next) ? Boolean(next[key]) : (key !== todayKey)
  next[key] = !resolved // always an explicit override
  collapsedDays.set(next)
}

const SORTS = {
  activity: { dir: 'desc', val: r => (r.lastActive == null ? -Infinity : r.lastActive) },
  in: { dir: 'desc', val: r => r.u.input || 0 },
  cached: { dir: 'desc', val: r => r.u.cache_read || 0 },
  out: { dir: 'desc', val: r => r.u.output || 0 },
  cost: { dir: 'desc', val: r => r.cost != null ? r.cost : -Infinity },
}

function onSortHeader(key) {
  if (sortBy.get() === key) {
    sortDir.set(sortDir.get() === 'asc' ? 'desc' : 'asc')
  } else {
    sortBy.set(key)
    sortDir.set(SORTS[key].dir)
  }
}

// Suppress a sort toggle when the click was actually a column-drag
// (pointerdown on the resize handle precedes the click event).
let sortSuppressClick = false

// ── Calendar-day helpers (local time) ───────────────────────────────
function _pad(n) { return String(n).padStart(2, '0') }
function dayKeyDate(d) {
  return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate())
}
function dayKeyTs(ts) { return dayKeyDate(new Date(ts * 1000)) }

// Label for a calendar-day key relative to today.
function dayLabel(key) {
  const now = new Date()
  if (key === dayKeyDate(now)) return t('today')
  if (key === dayKeyDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return t('yesterday')
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(localeFor(LANG.get()), { weekday: 'short', day: '2-digit', month: '2-digit' })
}

// Footer description of the active range preset's calendar window.
function windowLabel(range) {
  const win = windowFor(range)
  if (!win.since) return t('windowAll')
  const since = new Date(win.since * 1000)
  const loc = localeFor(LANG.get())
  const f = d => d.toLocaleDateString(loc, { weekday: 'short', day: '2-digit', month: '2-digit' })
  if (range === 'day') return t('today')
  if (range === 'workweek') return f(since) + ' – ' + f(new Date((win.until - 1) * 1000))
  if (range === 'week') return t('windowFrom', f(since))
  return t('windowFrom', since.toLocaleDateString(loc, { day: '2-digit', month: '2-digit' }))
}

// Per-day token totals over the window, for the mini histogram. A
// session's tokens are attributed to its last-active day (visual
// estimate — exact per-day splits would need per-message data).
// Live-only rows (no lastActive) count towards today. Capped at 30 bars.
// Each bucket also carries the day's estimated PAYG-equivalent cost
// (same estimateCost as everywhere; null-cost rows contribute 0).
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

// ctx.rest handle — set once in register(ctx); null = backend unavailable
// (plugin not loaded yet, OAuth remote → ctx.rest is a no-op there).
let restApi = null

// Ledger backend: fetch known (monotonic) data via ctx.rest. Returns
// null when the backend is unreachable → caller falls back to the
// usage.history RPC. ctx.rest throws/errors on: backend not enabled,
// remote OAuth host, gateway without plugin support.
async function fetchLedger(params) {
  if (!restApi) return null
  try {
    const q = Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    return await restApi(`/ledger${q ? '?' + q : ''}`)
  } catch (e) {
    return null
  }
}

// ── Chip menu (popover) ─────────────────────────────────────────────

function ChipMenu() {
  const show = useValue(showMap)
  const lang = useValue(LANG)
  const currency = useValue(CURRENCY)
  // v5.1.0: region toggle in the chip menu (same atom as the pane header).
  const region = useValue(REGION)
  // Segmented-control row (language / currency). Active button gets an
  // INLINE accent background — opacity-modified CSS-var utilities and
  // arbitrary-value utilities do NOT paint in the desktop runtime
  // (documented failure class, v4.6.3/4 + v4.7.4). Inactive: transparent,
  // quaternary text. stopPropagation keeps the menu open so the switch
  // is visible live.
  const segButton = (label, active, onClick) => jsx('button', {
    type: 'button',
    className: 'flex-1 px-1.5 py-0.5 rounded-sm text-[0.625rem] cursor-pointer text-center'
      + (active ? ' font-medium' : ' text-(--ui-text-quaternary) hover:text-(--ui-text-secondary)'),
    style: active
      ? {
          background: 'color-mix(in srgb, var(--ui-accent) 25%, transparent)',
          color: 'var(--ui-accent)',
        }
      : undefined,
    onClick: (e) => { e.stopPropagation(); onClick() },
    children: label,
  })
  return jsxs('div', {
    className: 'flex flex-col gap-0.5 p-1.5 rounded-md border border-(--ui-stroke-secondary) shadow-lg text-[0.75rem]',
    // INLINE minWidth: arbitrary-value utilities (min-w-[170px]) don't
    // reliably paint in the desktop runtime (same failure class as
    // h-[3px]/inset-y — v4.6.3/4). A menu narrower than its longest label
    // wraps rows on narrow (empty-session) chips. 220px fits the 5-button
    // language row on one line (v5.0.0).
    // INLINE background: bg-(--card) maps to --dt-card, which goes
    // translucent in glass mode (window translucency buries surface
    // tokens under the native material). --ui-bg-editor is an opaque
    // color-mix of the skin seeds — popup stays undurchsichtig in every
    // mode while still following the active skin.
    style: { minWidth: '220px', background: 'var(--ui-bg-editor)' },
    // stopPropagation so the chip's own onClick doesn't re-toggle the menu
    onClick: (e) => { e.stopPropagation() },
    children: [
      jsx('div', { className: 'px-2 py-1 text-[0.625rem] uppercase text-(--ui-text-quaternary)', children: t('menu_display') }),
      ...SHOW_KEYS.map(key => jsxs('button', {
        type: 'button',
        className: 'flex items-center justify-between gap-2 px-2 py-1 rounded-sm hover:bg-(--ui-stroke-secondary) text-left text-(--ui-text-secondary) cursor-pointer w-full',
        style: { whiteSpace: 'nowrap' },
        onClick: () => { toggleShow(key) },
        children: [
          jsx('span', { children: t('show_' + key) }),
          jsx('span', {
            className: show[key] ? 'text-(--ui-accent)' : 'text-(--ui-text-quaternary)',
            children: show[key] ? '●' : '○',
          }),
        ],
      })),
      jsx('div', { className: 'px-2 py-1 mt-1 text-[0.625rem] uppercase text-(--ui-text-quaternary)', children: t('menu_language') }),
      jsx('div', { className: 'flex items-center gap-0.5 px-1', children: LANGS.map(l => segButton(LANG_LABELS[l], lang === l, () => setLang(l))) }),
      jsx('div', { className: 'px-2 py-1 mt-1 text-[0.625rem] uppercase text-(--ui-text-quaternary)', children: t('menu_currency') }),
      jsx('div', { className: 'flex items-center gap-0.5 px-1', children: [
        segButton('€', currency === 'EUR', () => setCurrency('EUR')),
        segButton('$', currency === 'USD', () => setCurrency('USD')),
      ] }),
      // v5.1.0: region toggle (global list price vs. Mistral EU endpoint
      // with the 1.1× premium) — same segmented style as currency.
      jsx('div', { className: 'px-2 py-1 mt-1 text-[0.625rem] uppercase text-(--ui-text-quaternary)', children: t('menu_region') }),
      jsx('div', { className: 'flex items-center gap-0.5 px-1', children: [
        segButton('🌐', region === 'global', () => setRegion('global')),
        segButton('EU', region === 'eu', () => setRegion('eu')),
      ] }),
    ],
  })
}

// ── Pane settings view (v1.2.0) ─────────────────────────────────────
// Segmented-control helper for the settings sections. DELIBERATE
// duplicate of ChipMenu's local segButton (same INLINE accent style —
// active buttons: color-mix background + var(--ui-accent), because
// opacity-modified CSS-var utilities don't paint in the desktop
// runtime): the chip menu is the verified mirror surface and stays
// byte-frozen (maintainer decision 29.11.2026) — refactoring it to share this
// helper would edit that block, so the few lines are duplicated instead.
function segControl(label, active, onClick, title) {
  return jsx('button', {
    type: 'button',
    className: 'flex-1 px-1.5 py-0.5 rounded-sm text-[0.625rem] cursor-pointer text-center'
      + (active ? ' font-medium' : ' text-(--ui-text-quaternary) hover:text-(--ui-text-secondary)'),
    style: active ? {
      background: 'color-mix(in srgb, var(--ui-accent) 25%, transparent)',
      color: 'var(--ui-accent)',
    } : undefined,
    title: title || undefined,
    onClick: (e) => { e.stopPropagation(); onClick() },
    children: label,
  })
}

function settingsSectionHeader(key) {
  return jsx('div', {
    className: 'px-0.5 py-1 text-[0.625rem] uppercase text-(--ui-text-quaternary)',
    children: t(key),
  })
}

const RATE_PRESETS = [15, 30, 60, 120, 300]

// Backend /health poll for the settings view (interval, next_poll, ok).
// pollTick bumps after a trigger / rate change → the queryKey changes →
// immediate refetch. restApi === null (backend not mounted / OAuth remote)
// → query disabled, data stays null → controls degrade like "live only".
function HealthQuery(enabled) {
  const tick = useValue(pollTick)
  return useQuery({
    queryKey: [ID, 'health', tick],
    queryFn: async () => {
      if (!restApi) return null
      try { return await restApi('/health') } catch (e) { return null }
    },
    enabled: enabled && Boolean(restApi),
    refetchInterval: 10_000,
    retry: false,
  })
}

// Fire-and-forget poll trigger with POST→GET fallback: ctx.rest's verb
// support is unverified, so the backend routes are dual-verb on purpose
// (documented concession). The tick bump refetches health either way —
// the countdown resets from the measured answer, not the assumption.
async function triggerPollNow() {
  if (!restApi) return
  try { await restApi('/poll', { method: 'POST' }) }
  catch (e) {
    try { await restApi('/poll') } catch (e2) { /* GET-compat path */ }
  }
  pollTick.set(pollTick.get() + 1)
}

async function setPollRate(seconds) {
  if (!restApi) return
  try { await restApi(`/poll-rate?seconds=${seconds}`, { method: 'POST' }) }
  catch (e) {
    try { await restApi(`/poll-rate?seconds=${seconds}`) } catch (e2) { /* GET-compat */ }
  }
  pollTick.set(pollTick.get() + 1)
}

function SettingsView() {
  // ALL hooks unconditionally first (repo rule).
  const lang = useValue(LANG)
  const currency = useValue(CURRENCY)
  const region = useValue(REGION)
  // v1.2.3: cycle start day (drives windowFor('month') + the select).
  const monthStart = useValue(MONTH_START)
  const sort = useValue(sortBy)
  const dir = useValue(sortDir)
  const health = HealthQuery(true)
  const [now, setNow] = useState(Math.floor(Date.now() / 1000))
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(id)
  }, [])

  const h = health.data
  const interval = h && h.interval ? h.interval : 15
  const lastPollStr = h && h.last_poll
    ? new Date(h.last_poll * 1000).toLocaleTimeString(localeFor(lang))
    : '—'
  const nextIn = h && h.next_poll ? Math.max(0, Math.round(h.next_poll - now)) : null
  const daemonDown = !h || h.ok === false

  return jsxs('div', {
    className: 'flex flex-col gap-2 pt-2 pb-4',
    children: [
      // ── Language (reuses the menu_language header key) ──
      settingsSectionHeader('menu_language'),
      jsxs('div', { className: 'flex items-center gap-0.5 px-1',
        children: LANGS.map(l => segControl(LANG_LABELS[l], lang === l, () => setLang(l))) }),
      // ── Currency ──
      settingsSectionHeader('menu_currency'),
      jsxs('div', { className: 'flex items-center gap-0.5 px-1', children: [
        segControl('€', currency === 'EUR', () => setCurrency('EUR')),
        segControl('$', currency === 'USD', () => setCurrency('USD')),
      ] }),
      // ── Region = Inference API Location ──
      settingsSectionHeader('menu_region'),
      jsxs('div', { className: 'flex items-center gap-0.5 px-1', children: [
        segControl('🌐', region === 'global', () => setRegion('global')),
        segControl('EU', region === 'eu', () => setRegion('eu')),
      ] }),
      // ── 30d cycle start (v1.2.3) ──
      settingsSectionHeader('settingsCycle'),
      jsxs('div', { className: 'flex items-center gap-1.5 px-1', children: [
        // Native <select>: the 28 options would need 2 wrapped rows as
        // segmented controls — one control, all days, pane stays calm.
        // INLINE border/background: arbitrary-value utilities don't
        // reliably paint in the desktop runtime (documented failure
        // class). The span mirrors the footer wording so the effect of
        // the chosen day is visible right in the settings.
        jsx('select', {
          className: 'px-1 py-0.5 rounded-sm text-[0.625rem] cursor-pointer text-(--ui-text-secondary)',
          style: { border: '1px solid var(--ui-stroke-secondary)', background: 'transparent' },
          title: t('cycleStartTip'),
          value: monthStart,
          onChange: (e) => { setMonthStart(Number(e.target.value)) },
          children: MONTH_START_OPTIONS.map(n =>
            jsx('option', { value: n, children: _pad(n) + '.' })),
        }),
        jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary)',
          children: windowLabel('month') }),
      ] }),
      // v1.2.3: cap rationale visible on the page — tooltips are
      // hover-only, and a user wondering "why does this stop at 28?"
      // gets the answer right where the question arises.
      jsx('div', { className: 'px-1 text-[0.625rem] text-(--ui-text-quaternary)',
        children: t('cycleStartWhy') }),
      // ── Sort ──
      settingsSectionHeader('settingsSort'),
      jsxs('div', { className: 'flex items-center gap-0.5 px-1', children: [
        ...Object.keys(SORTS).map(key => segControl(t('sort_' + key), sort === key,
          () => { sortBy.set(key); sortDir.set(SORTS[key].dir) })),
        segControl(dir === 'asc' ? '↑' : '↓', true, () => {
          sortDir.set(dir === 'asc' ? 'desc' : 'asc')
        }, t('sortDirTip')),
      ] }),
      // ── Backend control ──
      settingsSectionHeader('daemonSection'),
      jsxs('div', { className: 'px-1 flex flex-col gap-1', children: [
        jsxs('div', { className: 'flex items-center justify-between text-[0.6875rem] text-(--ui-text-secondary)', children: [
          jsx('span', { children: t('daemonLast') + ':' }),
          jsx('span', { className: 'tabular-nums font-medium', children: lastPollStr }),
        ] }),
        jsxs('div', { className: 'flex items-center justify-between text-[0.6875rem] text-(--ui-text-secondary)', children: [
          jsx('span', { children: t('daemonNext') + ':' }),
          jsx('span', { className: 'tabular-nums font-medium text-(--ui-accent)', children:
            nextIn == null ? '—' : (nextIn === 0 ? t('daemonNextNow') : nextIn + ' s') }),
        ] }),
        jsx('button', {
          type: 'button',
          className: 'mt-1 px-2 py-1 rounded-sm text-[0.6875rem] cursor-pointer'
            + (restApi ? ' hover:bg-(--ui-stroke-secondary) text-(--ui-text-secondary)'
                       : ' text-(--ui-text-quaternary) cursor-default'),
          style: restApi ? { border: '1px solid var(--ui-stroke-secondary)' } : undefined,
          title: restApi ? t('pollTriggerTip') : t('menuBackendMissing'),
          disabled: !restApi,
          onClick: () => { triggerPollNow() },
          children: '⟳ ' + t('pollTrigger'),
        }),
        daemonDown && restApi
          ? jsx('div', { className: 'text-[0.625rem] text-amber-500', children: t('daemonDown') })
          : null,
        // ── Polling rate ──
        jsxs('div', { className: 'flex items-center justify-between gap-2 mt-1', children: [
          jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-secondary)',
            children: t('pollRate') + ':' }),
          jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary) tabular-nums',
            children: interval + ' s' }),
        ] }),
        jsxs('div', { className: 'flex items-center gap-0.5', children: [
          ...RATE_PRESETS.map(sec => segControl(
            sec >= 60 ? (sec / 60) + 'm' : sec + 's',
            interval === sec,
            () => { setPollRate(sec) })),
        ] }),
        interval !== 15 && !RATE_PRESETS.includes(interval)
          ? jsx('div', { className: 'text-[0.625rem] text-(--ui-text-quaternary)',
              children: t('pollRateCustom') + ' ' + interval + ' s' })
          : null,
      ] }),
    ],
  })
}

// Persistent fallback for the chip: when the focused session has no live
// usage yet (old/resumed session, agent not loaded), fetch its totals
// from the KNOWN-LEDGER backend (monotonic, compression-safe). Falls back
// to the legacy usage.history deep-dive when the backend is unavailable.
// Runs only when needed.
function usePersistedUsage(enabled, sid) {
  const query = useQuery({
    queryKey: [ID, 'known', sid],
    queryFn: async () => {
      // 1st choice: known-ledger backend (ctx.rest namespace)
      const led = await fetchLedger({ session_id: sid, days: 0, limit: 1 })
      if (led && Array.isArray(led.sessions) && led.sessions.length) {
        return { ok: true, res: led, source: 'ledger' }
      }
      // 2nd choice: legacy usage.history RPC (old gateway / OAuth remote)
      try {
        const res = await host.request('usage.history', { session_id: sid, models: true })
        return { ok: true, res, source: 'rpc' }
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) }
      }
    },
    enabled: enabled && Boolean(sid),
    refetchInterval: 60_000,
    retry: false,
  })
  if (query.data && query.data.ok) {
    const s = (query.data.res.sessions || [])[0]
    if (!s) return null
    return {
      input: s.input_tokens || 0,
      cache_read: s.cache_read_tokens || 0,
      output: s.output_tokens || 0,
      calls: s.api_call_count || 0,
      model: s.model || '',
      // v1.1.3: grain rows for the chip's grain-exact session cost — the
      // session-scoped /ledger call returns model_usage[] (models default
      // on) scoped to this one session. Empty on the legacy RPC source;
      // callers fall back to the consolidated estimate then.
      modelRows: query.data.res.model_usage || [],
      persisted: true,
    }
  }
  return null
}

// ── Statusbar Chip ─────────────────────────────────────────────────

function TokenChip() {
  // ALL hooks unconditionally first (short-circuiting between hooks changes
  // the hook count between renders → React crash on session switches).
  const usage = useValue(host.state.focusedUsage)
  // DURABLE session id (matches state.db / ledger rows) — NOT the runtime id!
  // host.state.focusedSessionId is the runtime id (key for session.* RPCs,
  // e.g. '5e0bef37'), which the ledger backend has never heard of. The chip
  // merges live usage with ledger KNOWN totals, so it must ask the ledger
  // with the stored id. (Bug v4.7.2: asking with the runtime id made every
  // known-merge silently fall back to live-only.)
  const focusedStored = useValue(host.state.focusedStoredSessionId)
  const focusedSid = useValue(host.state.focusedSessionId)
  const activeSid = useValue(host.state.activeSessionId)
  const breakdown = useContextBreakdown(true)
  const show = useValue(showMap)
  const menuOpen = useValue(menuOpenMap)
  const currency = useValue(CURRENCY)
  const sid = focusedStored || focusedSid || activeSid
  // Live usage covers sessions that ran a turn in THIS process. Older
  // sessions report nothing live — fall back to persistent DB totals.
  const hasLive = Boolean(usage && (usage.total || usage.input || usage.output || usage.calls))
  // After context compression the live ledger underflows (input =
  // prompt_total − cache_read − cache_write < 0 when pre-compaction cache
  // reads exceed the post-compaction prompt). Negative counters are garbage
  // — treat them like no-live and fall back to the cumulative DB totals.
  const negLive = hasLive && (
    (Number(usage.input) || 0) < 0 || (Number(usage.cache_read) || 0) < 0 ||
    (Number(usage.output) || 0) < 0 || (Number(usage.total) || 0) < 0)
  // Always fetch the persisted totals for the focused session — the
  // cumulative-monotonic merge below needs them even when live looks sane
  // (post-compaction live can be small-but-positive while the DB holds the
  // full cumulative history of the session).
  const persisted = usePersistedUsage(true, sid)
  // The breakdown wins whenever we have one — it reports the MEASURED
  // occupancy once the backend has it and is keyed to this session; the
  // streamed usage only carries context fields after a turn ran here.
  const u = breakdown
    ? { ...(usage || {}), ...breakdown }
    : (usage || {})
  // Merge — cumulative-monotonic: DB totals are cumulative and survive
  // compression; live counters are fresher but underflow/reset at compaction.
  // Take the LARGER of the two per field: live wins while it is genuinely
  // ahead (mid-turn), persisted wins after a compaction reset.
  const isPersisted = Boolean(persisted) && (
    (persisted.input || 0) > Math.max(0, Number(u.input) || 0) ||
    (persisted.cache_read || 0) > Math.max(0, Number(u.cache_read) || 0) ||
    (persisted.output || 0) > Math.max(0, Number(u.output) || 0) ||
    (persisted.calls || 0) > Math.max(0, Number(u.calls) || 0))
  const input = Math.max(Math.max(0, Number(u.input) || 0), persisted ? persisted.input : 0)
  const cached = Math.max(Math.max(0, Number(u.cache_read) || 0), persisted ? persisted.cache_read : 0)
  const out = Math.max(Math.max(0, Number(u.output) || 0), persisted ? persisted.output : 0)
  const calls = Math.max(Math.max(0, Number(u.calls) || 0), persisted ? persisted.calls : 0)
  const model = u.model || (persisted ? persisted.model : '')
  const total = Math.max(Math.max(0, Number(u.total) || 0), input + cached + out)
  const hitPctRaw = Number(u.cache_hit_pct)
  const hitPct = Number.isFinite(hitPctRaw) && hitPctRaw >= 0 ? hitPctRaw : null
  const ctxPct = u.context_percent
  const ctxUsed = u.context_used
  const ctxMax = u.context_max
  // v1.1.3 grain fix (chip): sum each model row at ITS price — matches
  // /tokenstats session and the pane session row. Fallback to the
  // consolidated estimate when no grain rows exist (legacy RPC source).
  let cost = null
  if (persisted && persisted.modelRows && persisted.modelRows.length) {
    for (const mr of persisted.modelRows) {
      const c = estimateCost({ input: mr.input_tokens, cache_read: mr.cache_read_tokens, output: mr.output_tokens, model: mr.model, billing_provider: mr.billing_provider })
      if (c != null) cost = (cost || 0) + c
    }
  } else {
    cost = estimateCost({ input, cache_read: cached, output: out, model, billing_provider: u.billing_provider })
  }

  return jsxs('div', {
    className: 'relative inline-flex h-full items-center',
    children: [
      jsxs('button', {
        type: 'button',
        className: 'inline-flex h-full items-center gap-1.5 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) tabular-nums cursor-pointer hover:text-(--ui-text-secondary)',
        title: `Token Stats Ledger v1.5.0.261230 · Click: configure display · drag header edges to resize pane columns${isPersisted ? ' · 📚 Known-Ledger values (monotonic)' : ''}\n\nInput: ${fmtFull(input)} · Cached: ${fmtFull(cached)}${hitPct != null ? ` (${hitPct}%)` : ''} · Output: ${fmtFull(out)} · Total: ${fmtFull(total)}`
          + (ctxPct != null && ctxMax > 0 ? `\nContext: ${fmtFull(ctxUsed)} / ${fmtFull(ctxMax)} tokens (${ctxPct}%)` : '')
          + (cost != null ? `\nCost: ${fmtCost(cost)}` : '')
          + (calls > 0 ? `\nAPI calls: ${fmtFull(calls)}` : ''),
        onClick: (e) => { e.stopPropagation(); menuOpenMap.set(!menuOpen) },
        children: [
          show.tokens
            ? jsxs('span', { children: [
                jsx('span', { className: 'text-(--ui-text-quaternary)', children: '🪙' }),
                total > 0
                  ? jsxs('span', { children: [
                      fmt(total),
                      jsx('span', { className: 'text-(--ui-text-quaternary) ml-0.5', children: 'tok' }),
                    ]})
                  : jsx('span', { className: 'text-(--ui-text-quaternary)', children: '—' }),
              ]})
            : null,
          show.cache && cached > 0
            ? jsxs('span', {
                className: 'ml-1',
                title: `Cached input: ${fmtFull(cached)} tokens${hitPct != null ? ` · Hit rate: ${hitPct}%` : ''}`,
                // Icon keeps its accent, the NUMBER inherits the button color
                // (same strength as the token count — numbers uniform, units faint).
                children: [
                  jsx('span', { className: 'text-(--ui-accent)', children: '⚡' }),
                  hitPct != null ? `${hitPct}%` : fmt(cached),
                ],
              })
            : null,
          show.context && ctxPct != null && ctxMax > 0
            ? jsxs('span', {
                className: 'ml-1',
                title: `Context window: ${fmtFull(ctxUsed)} / ${fmtFull(ctxMax)} tokens (${ctxPct}%)${u.context_estimated ? ' · estimate' : ' · provider usage'}`,
                children: [
                  jsx('span', { className: 'text-(--ui-text-quaternary)', children: '📊' }),
                  jsx('span', {
                    // warning colors stay functional; the default inherits
                    // the button color so the number matches the token count
                    className: ctxPct >= 90 ? 'text-red-400' : ctxPct >= 75 ? 'text-amber-400' : undefined,
                    children: `${ctxPct}%`,
                  }),
                ],
              })
            : null,
          show.cost && cost != null
            ? jsxs('span', {
                className: 'ml-1',
                title: `Estimated cost: ${fmtCost(cost, { full: true })}`,
                // number inherits the button color; icon + currency unit stay faint
                children: [
                  jsx('span', { className: 'text-(--ui-text-quaternary)', children: '💰' }),
                  // USD carries the '$' on the number; EUR keeps the faint ' €' suffix span
                  currency === 'USD'
                    ? fmtCost(cost)
                    : jsxs('span', { children: [
                        fmtCost(cost, { numOnly: true }),
                        jsx('span', { className: 'text-(--ui-text-quaternary)', children: ' €' }),
                      ] }),
                ],
              })
            : null,
          show.calls && calls > 0
            ? jsxs('span', {
                className: 'ml-1',
                title: `API calls: ${fmtFull(calls)}`,
                // number inherits the button color; icon stays faint
                children: [
                  jsx('span', { className: 'text-(--ui-text-quaternary)', children: '🔁' }),
                  String(calls),
                ],
              })
            : null,
        ],
      }),
      menuOpen
        ? jsx('div', {
            // left-0 (not right-0): the chip is pinned at the LEFT edge of
            // the statusbar — on an empty session the chip is ~30px wide and
            // a right-aligned 170px menu would overflow the window's left
            // edge (labels cut off). Anchoring left keeps the menu inside
            // the viewport for any chip width.
            className: 'absolute bottom-full left-0 mb-2 z-50',
            children: jsx(ChipMenu, {}),
          })
        : null,
    ],
  })
}

// ── Pane ───────────────────────────────────────────────────────────
// Data model: the pane is backed by the KNOWN-LEDGER backend (monotonic
// known counters per session — compression/rewind-safe, delivered via
// ctx.rest from the token-stats plugin_api.py). Live session.usage events
// overlay the focused session. Fallback chain: legacy usage.history RPC
// (old gateway, OAuth remote) → live-event map only ("live only").
// Anomalies (DB resets) are flagged per session via /events (⚠ DB-Reset).

function HistoryQuery(range) {
  // Monotonic per-session totals + per-model rows from the ledger.
  // Calendar windows: since/until (epoch secs, until exclusive) to the
  // ledger backend; the legacy usage.history fallback only understands
  // rolling `days`, so it gets the preset's rollingDays approximation.
  const win = windowFor(range)
  // v1.0.0: pricesVersion in the queryKey — when user price overrides
  // land (async backend/file load), the bump re-runs this query and the
  // pane re-renders with override costs instead of keeping the
  // pre-load built-in snapshot (review finding 18.11.2026).
  const pricesV = useValue(pricesVersion)
  return useQuery({
    queryKey: [ID, 'knownHistory', win.since, win.until, pricesV],
    queryFn: async () => {
      // 1st choice: known-ledger backend (ctx.rest namespace).
      // v5.2.0: totals=1 — the backend aggregates the FULL window
      // server-side (BEFORE the limit cut), so the summary grand totals
      // no longer shrink when new sessions push old ones out of the
      // top-200 display list.
      // v5.2.1: limit 200 → 2000 — the display list itself was silently
      // dropping the oldest days of a busy window (18 sessions of Oct 1
      // invisible: the activity-sorted cut fell INSIDE the window, so
      // the day group vanished and the histogram undercounted). 2000
      // covers months of sessions; sessions[] is only the display list.
      const led = await fetchLedger({ since: win.since, until: win.until, days: 0, limit: 2000, totals: 1 })
      if (led && Array.isArray(led.sessions)) {
        return { ok: true, res: led, source: 'ledger' }
      }
      // 2nd choice: legacy usage.history RPC
      try {
        const res = await host.request('usage.history', { days: win.rollingDays, limit: 200, models: true })
        return { ok: true, res, source: 'rpc' }
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) }
      }
    },
    refetchInterval: 30_000,
    retry: false,
  })
}

// v1.5.0: consumer usage (optional backend feature): services that run
// models outside Hermes (e.g. Hindsight). Backend-only — no RPC fallback
// exists; when the backend has no consumers configured (or the route
// errors) this resolves to null/configured:false and the list stays hidden.
function ConsumersQuery(range) {
  const win = windowFor(range)
  const pricesV = useValue(pricesVersion)
  return useQuery({
    queryKey: [ID, 'consumers', win.since, win.until, pricesV],
    queryFn: async () => {
      if (!restApi) return null
      try {
        const res = await restApi(`/consumers?since=${win.since || 0}&until=${win.until || 0}&days=0`)
        return res && res.configured ? res : null
      } catch (e) {
        return null
      }
    },
    refetchInterval: 30_000,
    retry: false,
  })
}

function fmtDate(ts) {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  return d.toLocaleDateString(localeFor(LANG.get()), { day: '2-digit', month: '2-digit' })
}

// Anomaly lookup: polls /events per session (once, cached by queryKey) and
// returns a Set of session IDs that have at least one decrease event.
// Only runs against the ledger backend; empty Set on fallback/legacy.
function useAnomalies(sids) {
  const [cache, setCache] = useState({})

  useEffect(() => {
    if (!restApi) return
    let cancelled = false
    ;(async () => {
      const next = {}
      for (const sid of sids) {
        if (sid in cache) { next[sid] = cache[sid]; continue }
        try {
          const q = `session_id=${encodeURIComponent(sid)}&limit=10`
          const ev = await restApi(`/events?${q}`)
          next[sid] = Boolean(ev && Array.isArray(ev.events)
            && ev.events.some(e => e.kind === 'decrease'))
        } catch (e) {
          next[sid] = false
        }
      }
      if (!cancelled) setCache(next)
    })()
    return () => { cancelled = true }
    // sids identity changes every render; depend on a stable join instead
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sids.join(',')])

  const out = new Set()
  for (const [sid, bad] of Object.entries(cache)) if (bad) out.add(sid)
  return out
}

// `page` mounts the table as a full page (left-rail route, like the quota
// plugin) instead of the former docked right pane tile: same body, centered
// column with a max width so the percentage columns don't stretch across an
// ultrawide window. Everything inside takes its width from the container, so
// the only page-mode difference is this wrapper.
function TokenPane({ page = false } = {}) {
  // Durable focused id (ledger rows carry state.db ids) for the focused-row
  // highlight + breakdown overlay. The runtime id never matched a ledger row,
  // so the highlight silently never fired — fixed alongside the chip bug.
  const focusedSid = useValue(host.state.focusedStoredSessionId)
  const allUsage = useValue(usageMap)
  const range = useValue(historyRange)
  const breakdown = useContextBreakdown(true)
  const W = useValue(colWidths)
  // Language + currency for the pane-header toggle row (v5.0.1) — same
  // atoms the chip menu drives; unconditional hooks (repo rule).
  const paneLang = useValue(LANG)
  const paneCurrency = useValue(CURRENCY)
  // v5.1.0: region toggle (same atom the chip menu drives — both surfaces
  // stay in sync; unconditional hook per repo rule).
  const paneRegion = useValue(REGION)
  // v1.2.3: cycle start day — windowFor('month') reads MONTH_START, so the
  // pane (HistoryQuery since-key, histogram, footer label) needs this
  // re-render trigger when the setting moves.
  const paneMonthStart = useValue(MONTH_START)
  // v1.2.0: settings view swap ('stats' | 'settings') — unconditional
  // hook per repo rule.
  const view = useValue(paneView)

  const hist = HistoryQuery(range)
  const histOk = hist.data && hist.data.ok
  // v1.5.0: consumer usage (optional) — independently fetched; null when
  // no consumers are configured (feature off) or the backend is unreachable.
  const consQ = ConsumersQuery(range)
  const consData = consQ.data || null
  const histSessions = histOk ? (hist.data.res.sessions || []) : []
  const histByModel = histOk ? (hist.data.res.model_usage || []) : []
  // model_usage rows → { [sid]: [modelRows] }
  const modelRowsBySid = {}
  for (const r of histByModel) {
    const sid = r.session_id
    if (!modelRowsBySid[sid]) modelRowsBySid[sid] = []
    modelRowsBySid[sid].push(r)
  }

  // Per-model aggregate over the active window (footer model list).
  // liveIn/liveCached/liveOut are the ledger's last-db-snapshot counters —
  // max'd against zero but NOT against live in-memory usage (no per-model
  // live mapping exists outside modelRows; window totals elsewhere in the
  // pane stay the authority). Sessions counted per distinct model.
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
  // Scale for the per-model relative bars (largest model in view = 100%)
  const maxModelTotal = modelAggList.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)

  // Subagent rows over the active window (ledger sessions flagged by the
  // backend via source='subagent' / $._delegate_from). Same display
  // semantics as the model list: known counters (already max'd with the
  // ledger's live-db snapshot per row inside the merge above).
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
  // Subagent costs: price each ledger model-row of the session individually
  // (a subagent may use several models), using the SAME max'd counter values
  // the row displays — so shown tokens and cost always match.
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
  // Subagent scale for the relative bars (largest subagent = 100%)
  const maxSubTotal = subRows.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)

  // Aux-task aggregate over the active window (footer aux list): rows with
  // task != '' grouped by task. Same counter semantics as the model list
  // (known counters, max'd with the live-db snapshot). This is a VIEW over
  // data that already counts fully in the session totals — no filtering.
  const auxAgg = {}
  for (const r of histByModel) {
    if (!r.task) continue
    const a = auxAgg[r.task] || (auxAgg[r.task] = {
      task: r.task,
      in: 0, cached: 0, out: 0, calls: 0, sessions: new Set(),
      cost: 0, unpriced: false,
      models: new Map(), // model → totals, for the tooltip
    })
    a.in += Math.max(r.input_tokens || 0, r.live_in || 0)
    a.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
    a.out += Math.max(r.output_tokens || 0, r.live_out || 0)
    a.calls += Math.max(r.api_calls || 0, r.live_calls || 0)
    a.sessions.add(r.session_id)
    // v1.1.3: composite key model|provider for the aux models map so the
    // tooltip shows the provider grain (CLI parity).
    const mk = r.model + '|' + (r.billing_provider || '')
    // PAYG-equivalent cost per aux row (per-model priced, like the model list)
    const c = estimateCost({
      input: Math.max(r.input_tokens || 0, r.live_in || 0),
      cache_read: Math.max(r.cache_read_tokens || 0, r.live_cached || 0),
      output: Math.max(r.output_tokens || 0, r.live_out || 0),
      model: r.model, billing_provider: r.billing_provider,
    })
    if (c != null) a.cost += c; else if ((r.input_tokens || 0) + (r.output_tokens || 0) > 0) a.unpriced = true
    const mo = a.models.get(mk) || { in: 0, cached: 0, out: 0, calls: 0 }
    mo.in += Math.max(r.input_tokens || 0, r.live_in || 0)
    mo.cached += Math.max(r.cache_read_tokens || 0, r.live_cached || 0)
    mo.out += Math.max(r.output_tokens || 0, r.live_out || 0)
    mo.calls += Math.max(r.api_calls || 0, r.live_calls || 0)
    a.models.set(mk, mo)
  }
  const auxAggList = Object.values(auxAgg)
    .sort((a, b) => ((b.in + b.cached + b.out) - (a.in + a.cached + a.out)))
  // Aux scale for the relative bars (largest task in view = 100%)
  const maxAuxTotal = auxAggList.reduce((m, e) => Math.max(m, e.in + e.cached + e.out), 0)
  // Human-readable aux task names for list rows + toggle label
  const AUX_KEYS = {
    background_review: 'auxBgReview',
    compression: 'auxCompression',
    vision: 'auxVision',
    title_generation: 'auxTitle',
    approval: 'auxApproval',
  }
  const auxLabel = (k) => (k in AUX_KEYS ? t(AUX_KEYS[k]) : k)

  // v1.5.0: consumer aggregate (footer "N Consumers" toggle) — usage of
  // services that run models OUTSIDE Hermes (Hindsight, …). Same row
  // shape as the aux-task list (relative bars, tokens, estimated cost)
  // but a SEPARATE bucket: it never counts into the session totals.
  const consAgg = {}
  const consUsage = consData && Array.isArray(consData.usage) ? consData.usage : []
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
  for (const c of (consData && Array.isArray(consData.consumers) ? consData.consumers : [])) {
    consMeta[c.id] = c
  }
  const consLabel = (cid) => { const m = consMeta[cid]; return m && m.name ? m.name : cid }

  const { data: sessionList } = useQuery({
    queryKey: [ID, 'sessions'],
    queryFn: () => host.request('session.list', { limit: 200 }),
    refetchInterval: 10_000,
  })

  // Anomaly flags: fetched once per session ID (not per cell). A session
  // with a decrease event (DB reset/rewind) shows a ⚠ marker in the pane.
  const anomalySids = useAnomalies(histOk && hist.data.source === 'ledger'
    ? histSessions.map(s => s.id) : [])

  // Build the unified row set: persistent rows first (source of truth),
  // then any live session not yet in the history window appended live-only.
  const sessionTitles = {}
  for (const s of (sessionList?.sessions || [])) sessionTitles[s.id] = s.title

  const rows = []
  const seenIds = new Set()
  for (const h of histSessions) {
    const live = allUsage[h.id]
    // Live in-memory values are the freshest for a RUNNING session; the
    // ledger's known values are the monotonic floor. Merge per field:
    // max(known, live) — a live compression reset must never hide tokens
    // the ledger already knows (same semantics as the chip merge).
    const u = live
      ? {
          ...h,
          input_tokens: Math.max(h.input_tokens || 0, Number(live.input) || 0),
          cache_read_tokens: Math.max(h.cache_read_tokens || 0, Number(live.cache_read) || 0),
          output_tokens: Math.max(h.output_tokens || 0, Number(live.output) || 0),
          model: h.model || live.model,
          context_percent: live.context_percent,
          context_used: live.context_used,
          context_max: live.context_max,
          context_estimated: live.context_estimated,
          cache_hit_pct: live.cache_hit_pct,
        }
      : h
    rows.push({
      id: h.id,
      title: sessionTitles[h.id] || h.title || h.id.slice(0, 12),
      isLiveOnly: false,
      hadReset: anomalySids.has(h.id),
      lastActive: h.last_active,
      modelRows: modelRowsBySid[h.id] || [],
      u: {
        input: u.input_tokens != null ? u.input_tokens : (u.input || 0),
        cache_read: u.cache_read_tokens != null ? u.cache_read_tokens : (u.cache_read || 0),
        output: u.output_tokens != null ? u.output_tokens : (u.output || 0),
        context_percent: u.context_percent,
        context_used: u.context_used,
        context_max: u.context_max,
        context_estimated: u.context_estimated,
        cache_hit_pct: u.cache_hit_pct,
        model: u.model || '',
        billing_provider: h.billing_provider || '',
      },
    })
    seenIds.add(h.id)
  }
  for (const s of (sessionList?.sessions || [])) {
    if (seenIds.has(s.id)) continue
    const live = allUsage[s.id]
    if (!live) continue
    rows.push({
      id: s.id,
      title: s.title || s.id.slice(0, 12),
      isLiveOnly: true,
      lastActive: null,
      modelRows: [],
      u: {
        input: live.input || 0,
        cache_read: live.cache_read || 0,
        output: live.output || 0,
        context_percent: live.context_percent,
        context_used: live.context_used,
        context_max: live.context_max,
        context_estimated: live.context_estimated,
        cache_hit_pct: live.cache_hit_pct,
        model: live.model || '',
        billing_provider: live.billing_provider || '',
      },
    })
  }

  const usageFor = (row) => {
    if (row.id === focusedSid && breakdown) return { ...row.u, ...breakdown }
    return row.u
  }

  // Per-row cost (needed for the cost sort key; same estimate as the cell).
  // v1.1.3 grain fix: price each model row of the session at ITS model's
  // price and sum — the consolidated view priced aux-row tokens
  // (background review, title gen — cheaper models) at the primary
  // model's rate and drifted ~36% high on real sessions (21.11.2026).
  // CLI /tokenstats has always priced grain-exact; this aligns chip+pane.
  for (const r of rows) {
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

  // Sorted view (SORTS defaults = server's activity order).
  const curSort = useValue(sortBy)
  const curDir = useValue(sortDir)
  const dayCollapse = useValue(collapsedDays)
  const modelListOpenVal = useValue(modelListOpen)
  const subListOpenVal = useValue(subListOpen)
  const auxListOpenVal = useValue(auxListOpen)
  const consListOpenVal = useValue(consListOpen)
  const consExpandedVal = useValue(consExpanded)
  // Resolved collapse state: explicit override if set, else default
  // (today expanded, every other day collapsed)
  const todayKey = dayKeyDate(new Date())
  const isDayCollapsed = (k) => (k in dayCollapse ? Boolean(dayCollapse[k]) : k !== todayKey)
  // Day keys in view (for the collapse-all toggle in the header)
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
  const sortedRows = (() => {
    if (curSort === 'activity') {
      // Server order IS last-activity desc (+ live-only rows appended).
      // Flipping to asc reverses only the timed rows: rows stay contiguous
      // per day either way, so the day separators keep telling the truth.
      // (Until 20.12.2026 this returned `rows` unconditionally, so the
      // SESSION header toggled the arrow but never reordered anything.)
      if (curDir !== 'asc') return rows
      const timed = rows.filter(r => r.lastActive != null).reverse()
      const untimed = rows.filter(r => r.lastActive == null)
      return [...timed, ...untimed]
    }
    const val = SORTS[curSort].val
    const s = [...rows].sort((a, b) => val(a) - val(b))
    return curDir === 'asc' ? s : s.reverse()
  })()

  // Mini-histogram scale: max daily token total in the window.
  const histBuckets = buildHistogram(rows, range)
  const histMetricVal = useValue(histMetric)
  // Both maxima are computed (cheap) so switching the metric never needs
  // a rebuild — and the tooltip can always show both values.
  const histMaxTokens = histBuckets.reduce((m, b) => Math.max(m, b.tokens), 0)
  const histMaxCost = histBuckets.reduce((m, b) => Math.max(m, b.cost), 0)
  const histMax = histMetricVal === 'cost' ? histMaxCost : histMaxTokens

  // Aggregate over the unified rows (persistent = all rows in window).
  // v5.2.0: with the ledger backend's totals=1 the server has already
  // aggregated the FULL window (limit-independent — the display list is
  // capped at 200 sessions, the window is not). Server totals win;
  // the local rows-reduce stays as the fallback (RPC mode / old backend
  // versions without the totals param).
  const ledTotals = histOk && hist.data.source === 'ledger'
    && hist.data.res.totals ? hist.data.res.totals : null
  // v1.5.0: consumer totals (services outside Hermes, e.g. Hindsight) count
  // INTO the summary grand totals — they are real spend of the window. The
  // session table / day groups / chip stay Hermes-only.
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
  // Sum of per-row cost estimates (null-safe: unpriced models contribute 0,
  // but we remember whether ANY row was unpriced so the total can show a ≈).
  // v5.2.0: priced from the server's by_model breakdown (limit-independent,
  // same estimateCost choke point — region/currency toggles apply as usual).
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
      const c = estimateCost({ input: r.u.input, cache_read: r.u.cache_read, output: r.u.output, model: r.u.model, billing_provider: r.u.billing_provider })
      if (c != null) grandCost += c; else if ((r.u.input || 0) + (r.u.output || 0) > 0) unpricedRows++
    }
  }
  // v1.5.0: consumer cost joins the summary total (see consGrand above)
  grandCost += consGrand.cost
  const grandUnpricedAny = unpricedRows > 0 || consGrand.unpriced

  return jsxs('div', {
    className: 'flex h-full flex-col gap-2 p-3 text-xs overflow-hidden',
    'data-token-stats-layout': page ? 'page' : 'pane',
    // Page mode: centered column capped at a readable width (the page tile is
    // the full workspace width; the docked pane was 380px by design).
    ...(page ? { style: { width: '100%', maxWidth: '1100px', marginInline: 'auto', boxSizing: 'border-box' } } : {}),
    children: [
      // Header + history window selector
      jsxs('div', {
        className: 'flex items-center justify-between shrink-0',
        children: [
          jsx('span', { className: 'font-medium text-sm', children: 'Token Stats Ledger' }),
          jsxs('div', { className: 'flex items-center gap-1.5', children: [
            // v1.2.0: view swap in Row 1 — settings shows only the ←
            // back button; stats keeps the existing controls plus the
            // new ⚙ opener.
            ...(view === 'settings'
              ? [jsx('button', {
                  type: 'button',
                  title: t('settingsBack'),
                  // v1.2.0: sized like the ⚙ opener so the way back reads
                  // as the same control (29.11.2026).
                  className: 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary) hover:text-(--ui-text-secondary) rounded-sm px-2 py-0.5 text-[0.875rem] cursor-pointer',
                  onClick: () => { paneView.set('stats') },
                  children: '←',
                }, 'settingsBack')]
              : [
            histOk === false
              ? jsx('span', {
                  className: 'text-[0.625rem] text-amber-500',
                  title: 'Ledger backend AND usage.history RPC unavailable — live sessions only.\nBackend: ~/.hermes/plugins/token-stats/ (plugin_api.py) + daemon: systemctl status token-stats-ledger',
                  children: 'live only' })
              : null,
            curSort === 'activity' && dayKeys.length > 0
              ? jsx('button', {
                  type: 'button',
                  title: allDaysCollapsed
                    ? t('expandAllDays')
                    : t('collapseAllDays'),
                  className: 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary) rounded-sm px-1.5 py-0.5 text-[0.625rem] cursor-pointer mr-1',
                  onClick: () => {
                    const next = {}
                    // allDaysCollapsed → explicitly EXPAND every day
                    // (setting {} would restore the default, which keeps
                    // non-today days collapsed); else collapse all.
                    for (const k of dayKeys) next[k] = !allDaysCollapsed
                    collapsedDays.set(next)
                  },
                  children: allDaysCollapsed ? '▸▸' : '▾▾',
                }, 'collapseAll')
              : null,
            ...RANGE_PRESETS.map(p => jsx('button', {
              type: 'button',
              // v1.2.3: the 30d preset shows its actual cycle anchor —
              // the start day is configurable, a static "from the 1st"
              // tip would lie whenever it isn't the 1st.
              title: p.key === 'month' ? t(p.tip) + ' · ' + windowLabel('month') : t(p.tip),
              className: (p.key === range
                ? 'bg-(--ui-accent) text-(--card)'
                : 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary)') +
                ' rounded-sm px-1.5 py-0.5 text-[0.625rem] cursor-pointer',
              onClick: () => { historyRange.set(p.key) },
              children: p.label,
            }, p.key)),
            jsx('button', {
              type: 'button',
              title: t('settingsOpen'),
              // v1.2.0: bigger than the range presets so the opener is
              // easier to spot (29.11.2026).
              className: 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary) hover:text-(--ui-text-secondary) rounded-sm px-2 py-0.5 text-[0.875rem] cursor-pointer',
              onClick: () => { paneView.set('settings') },
              children: '⚙',
            }, 'settingsOpen'),
              ]),
          ]}),
        ]
      }),
      // v1.2.0: settings view swap — 'settings' renders SettingsView and
      // skips the complete stats body below; the body elements themselves
      // stay byte-identical, only the array spread is gated on the view.
      view === 'settings'
        ? jsx(SettingsView, {})
        : null,
      ...(view === 'stats' ? [
      // v1.2.0: language/currency controls MOVED to the settings view
      // (29.11.2026 — migrated controls leave the stats body). This
      // was the v5.0.1 pane-header toggle row; same atoms, so the
      // useValue(LANG/CURRENCY/REGION) hooks in TokenPane stay — they are
      // the re-render triggers keeping the stats body live when the
      // settings view flips the atoms.
      // Aggregate summary — aligned to the session table below (same
      // table-fixed column widths), so each value sits over its column.
      jsx('div', {
        className: 'shrink-0 rounded-md border border-(--ui-stroke-secondary) px-2 py-1.5',
        children: jsxs('table', {
          className: 'w-full table-fixed border-collapse',
          children: [
            jsx('tbody', {
              children: [
                jsxs('tr', { className: 'text-(--ui-text-quaternary) text-[0.625rem] uppercase', children: [
                  // v1.2.0: the region toggle moved to the settings view
                  // (29.11.2026 — migrated controls leave the stats
                  // body; v5.1.1 had put it inline here). The label keeps
                  // its middle-aligned inline-block from the v1.0.0
                  // baseline fix — verified paint path, geometry still
                  // correct without the buttons.
                  jsxs('td', {
                    style: { width: W[0] + '%' },
                    children: [
                      jsx('span', {
                        style: {
                          display: 'inline-block',
                          verticalAlign: 'middle',
                          lineHeight: '14px',
                        },
                        children: t('summaryTotal'),
                      }),
                    ] }),
                  jsx('td', { className: 'text-right px-1 tabular-nums font-medium', style: { width: W[1] + '%' }, children: fmt(grandInput) }),
                  jsx('td', {
                    className: 'text-right px-1 tabular-nums font-medium text-(--ui-accent)', style: { width: W[2] + '%' },
                    title: grandCached > 0 && grandInput + grandCached > 0
                      ? `${grandCached} of ${grandInput + grandCached} prompt tokens served from cache (${Math.round(grandCached / (grandInput + grandCached) * 100)}%)`
                      : undefined,
                    children: fmt(grandCached) }),
                  jsx('td', { className: 'text-right px-1 tabular-nums font-medium', style: { width: W[3] + '%' }, children: fmt(grandOutput) }),
                  jsx('td', {
                    className: 'text-right pl-1 tabular-nums font-medium', style: { width: W[4] + '%' },
                    title: grandCost > 0
                      ? `${t('grandTotalTip', fmtCost(grandCost, { full: true }))}${unpricedRows > 0 ? ` — ${unpricedRows} unpriced session(s) excluded` : ''}${consAggList.length > 0 ? ` · incl. consumers: ${fmtCost(consGrand.cost, { full: true })}` : ''}`
                      : t('knownLedger'),
                    children: grandCost > 0
                      ? `${grandUnpricedAny ? '≈ ' : ''}${fmtCost(grandCost)}`
                      : '—' }),
                ]}),
              ]
            })
          ]
        })
      }),
      // Cache-hit bar: visual share of cached vs. uncached prompt tokens.
      // Geometry/colors as INLINE STYLES — the desktop runtime's utility
      // generation proved unreliable for this element's class set
      // (h-[3px] et al. rendered nothing; inline styles always paint).
      grandInput + grandCached > 0
        ? jsx('div', {
            className: 'shrink-0',
            style: { marginTop: '-2px', paddingLeft: 8, paddingRight: 8 },
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5',
                children: [
                  jsx('span', {
                    title: t('cacheHitTip'),
                    children: t('cacheHitLabel') }),
                  jsx('span', {
                    className: 'tabular-nums',
                    title: t('cacheHitNumbers', fmt(grandCached), fmt(grandInput + grandCached)),
                    children: Math.round(grandCached / (grandInput + grandCached) * 100) + '%' }),
                ],
              }),
              jsx('div', {
                style: {
                  height: 3,
                  width: '100%',
                  borderRadius: 9999,
                  overflow: 'hidden',
                  background: 'var(--ui-stroke-secondary)',
                  display: 'flex',
                },
                children: jsx('div', {
                  style: {
                    height: '100%',
                    background: 'var(--ui-accent)',
                    width: Math.min(100, grandCached / (grandInput + grandCached) * 100) + '%',
                  },
                }),
              }),
            ],
          })
        : null,
      // Mini histogram: tokens (or cost) per day over the active window.
      // Skipped ONLY for the 1d preset (range === 'day' — one bar at 100%
      // carries no information). Other presets always render, even when
      // the window currently spans a single day (e.g. 5d/7d on a Monday:
      // their calendar windows start today 0:00).
      // Metric toggle (🪙/€): bar heights measure tokens or estimated
      // PAYG-equivalent cost; the tooltip always shows both.
      histOk && rows.length > 0 && range !== 'day'
        ? jsxs('div', {
            className: 'shrink-0',
            children: [
            jsxs('div', {
              className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5',
              children: [
                jsx('span', {
                  title: t('histAxisTip'),
                  children: histMetricVal === 'cost' ? t('histCostPerDay', CURRENCY.get() === 'USD' ? '$' : '€') : t('histTokensPerDay') }),
                jsxs('div', { className: 'flex items-center gap-0.5', children: [
                  jsx('button', {
                    type: 'button',
                    title: t('histTipTokens'),
                    // Selected: subtle accent tint. INLINE STYLES — the runtime's
                    // utility generation proved unreliable for exotic class sets
                    // (opacity-modified CSS-var utilities may not paint at all;
                    // lesson from the cache-hit bar). color-mix is supported by
                    // the app's Chromium. Emoji can't be recolored — a 15% tint
                    // keeps the glyph readable while marking the active state.
                    className: (histMetricVal !== 'cost'
                      ? ''
                      : 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary)') +
                      ' rounded-sm px-1 py-0 text-[0.625rem] cursor-pointer',
                    style: histMetricVal !== 'cost' ? {
                      background: 'color-mix(in srgb, var(--ui-accent) 15%, transparent)',
                      color: 'var(--ui-accent)',
                      fontWeight: 500,
                    } : undefined,
                    onClick: () => { histMetric.set('tokens') },
                    children: '🪙' }, 'histTok'),
                  jsx('button', {
                    type: 'button',
                    title: t('histTipCost'),
                    className: (histMetricVal === 'cost'
                      ? ''
                      : 'text-(--ui-text-quaternary) hover:bg-(--ui-stroke-secondary)') +
                      ' rounded-sm px-1 py-0 text-[0.625rem] cursor-pointer',
                    style: histMetricVal === 'cost' ? {
                      background: 'color-mix(in srgb, var(--ui-accent) 15%, transparent)',
                      color: 'var(--ui-accent)',
                      fontWeight: 500,
                    } : undefined,
                    onClick: () => { histMetric.set('cost') },
                    children: CURRENCY.get() === 'USD' ? '$' : '€' }, 'histCost'),
                ]}),
              ],
            }),
            jsx('div', {
            className: 'rounded-md border border-(--ui-stroke-secondary) px-2 py-1.5',
            children: jsxs('div', {
              className: 'flex items-end gap-[2px] h-8',
              children: histBuckets.map(b => {
                const v = histMetricVal === 'cost' ? b.cost : b.tokens
                const h = histMax ? Math.max(4, Math.round(v / histMax * 100)) : 0
                return jsx('div', {
                  className: 'flex-1 flex flex-col justify-end h-full',
                  title: t('histBarTip', dayLabel(b.key), `${fmt(b.tokens)} ${t('tokensWord')}`, fmtCost(b.cost), `${b.sessions} ${t('sessions', b.sessions)}`),
                  children: jsx('div', {
                    className: 'w-full rounded-sm',
                    style: {
                      height: (v === 0 ? 3 : h) + '%',
                      background: v === 0
                        ? 'color-mix(in srgb, var(--ui-accent) 30%, transparent)'
                        : 'var(--ui-accent)',
                    },
                  }),
                }, b.key)
              }),
            }),
          }),
          ],
          })
        : null,

      // Session list — min-h-0 so it can shrink when the model list below
      // takes vertical space.
      jsx('div', {
        className: 'flex-1 min-h-0 overflow-auto',
        children: rows.length === 0
          ? jsxs('div', {
              className: 'text-(--ui-text-quaternary) text-center py-4',
              children: [
                jsx('div', { className: 'text-base mb-1', children: '🌫️' }),
                t('empty_' + range),
              ],
            })
          : jsxs('table', {
              className: 'w-full table-fixed border-collapse',
              children: [
                jsxs('thead', {
                  className: 'sticky top-0 bg-(--card) z-10',
                  children: [
                    jsxs('tr', { className: 'text-(--ui-text-quaternary) text-[0.625rem] uppercase', children: [
                      Th(0, 'text-left py-1 pr-2 font-normal truncate', 'Session', t('sortActivity'), 'activity'),
                      Th(1, 'text-right py-1 px-1 font-normal', 'In', t('sortIn'), 'in'),
                      Th(2, 'text-right py-1 px-1 font-normal', '⚡', t('sortCached'), 'cached'),
                      Th(3, 'text-right py-1 px-1 font-normal', 'Out', t('sortOut'), 'out'),
                      Th(4, 'text-right py-1 pl-1 font-normal', '💰', t('sortCost'), 'cost'),
                    ]})
                  ]
                }),
                jsx('tbody', {
                  children: (() => {
                    // Day separators (with per-day totals) only in the
                    // default activity sort — any other sort interleaves
                    // days, separators would lie.
                    const showDays = curSort === 'activity'
                    const out = []
                    let lastDay = null
                    const maxOut = sortedRows.reduce((m, r) => Math.max(m, r.u.output || 0), 0)
                    // Per-day aggregates for the separator totals row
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
                          out.push(jsxs('tr', {
                            className: 'text-[0.625rem] text-(--ui-text-quaternary) border-b border-(--ui-stroke-secondary)/50 cursor-pointer select-none',
                            onClick: () => toggleDayCollapse(key),
                            title: `${dayLabel(key)} — ${fmtFull(a.in)} in · ${fmtFull(a.cached)} ⚡ · ${fmtFull(a.out)} out${a.cost > 0 ? ` · ${fmtCost(a.cost)}` : ''}\n${isCollapsed ? t('expand') : t('collapse')} (${daySessions} ${t('sessions', daySessions)})`,
                            children: [
                              jsxs('td', {
                                className: 'py-1 pr-2 font-medium',
                                children: [
                                  jsx('span', { className: 'inline-block w-2 mr-1 text-[0.5rem] leading-none', children: isCollapsed ? '▸' : '▾' }),
                                  dayLabel(key),
                                  isCollapsed
                                    ? jsx('span', { className: 'ml-1 font-normal', children: `(${daySessions})` })
                                    : null,
                                ] }),
                              jsx('td', { className: 'text-right px-1 py-1 tabular-nums', title: `${t('dayInTotal')} ${fmtFull(a.in)}`, children: fmt(a.in) }),
                              jsx('td', { className: 'text-right px-1 py-1 tabular-nums text-(--ui-accent)', title: `${t('dayCachedTotal')} ${fmtFull(a.cached)}`, children: fmt(a.cached) }),
                              jsx('td', { className: 'text-right px-1 py-1 tabular-nums', title: `${t('dayOutTotal')} ${fmtFull(a.out)}`, children: fmt(a.out) }),
                              jsx('td', {
                                className: 'text-right pl-1 py-1 tabular-nums',
                                title: a.cost > 0
                                  ? `${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced > 0 ? ` — ${a.unpriced} ${t('unpricedExcluded', a.unpriced)}` : ''}`
                                  : t('noCostDay'),
                                children: a.cost > 0
                                  ? `${a.unpriced > 0 ? '≈ ' : ''}${fmtCost(a.cost)}`
                                  : '—' }),
                            ],
                          }, 'day-' + key))
                        }
                      }
                      // Skip session rows of collapsed day groups
                      if (showDays && row.lastActive != null && isDayCollapsed(dayKeyTs(row.lastActive))) continue
                      const u = usageFor(row)
                      const isFocused = row.id === focusedSid
                      const cached = u.cache_read || 0
                      // v1.1.3 grain fix: the cell shows the row-level grain
                      // cost (computed above) — each model row priced at its
                      // own model, like the CLI session view.
                      const cost = row.cost
                      const costApprox = row.costUnpriced
                      // Per-model tooltip from persistent model rows (when present)
                      const modelTip = row.modelRows.length
                        ? '\n' + t('modelsColon') + row.modelRows
                            .map(m => `${providerLabel(m.model, m.billing_provider)}${m.task ? ' (' + m.task + ')' : ''}: in ${fmt(m.input_tokens)}, ⚡ ${fmt(m.cache_read_tokens)}, out ${fmt(m.output_tokens)}`)
                            .join(' · ')
                        : ''
                      const resetTip = row.hadReset
                        ? '\n' + t('dbReset')
                        : ''
                      // Relative-size bar behind the Out cell (vs. the
                      // largest session in view). INLINE STYLES — opacity-
                      // modified CSS-var utilities don't reliably paint in
                      // the desktop runtime (same lesson as cache-hit bar).
                      const outBar = maxOut > 0 && (u.output || 0) > 0
                        ? jsx('div', {
                            // Geometry INLINE as well — inset-y-[3px] is an
                            // arbitrary-value utility; when the runtime doesn't
                            // generate it, the absolute div has top/bottom unset
                            // → height 0 → invisible regardless of background.
                            className: 'absolute right-0 rounded-sm z-0',
                            style: {
                              top: 3,
                              bottom: 3,
                              width: Math.max(4, (u.output / maxOut) * 100) + '%',
                              background: 'color-mix(in srgb, var(--ui-accent) 10%, transparent)',
                            },
                          })
                        : null
                      out.push(jsxs('tr', {
                        className: isFocused
                          ? 'border-l-2 border-(--ui-accent)'
                          : 'border-b border-(--ui-stroke-secondary)/50',
                        // Focused-row tint as INLINE STYLE — the /10 opacity
                        // utility doesn't reliably paint (same lesson).
                        style: isFocused
                          ? { background: 'color-mix(in srgb, var(--ui-accent) 10%, transparent)' }
                          : undefined,
                        children: [
                          jsxs('td', {
                            className: 'py-1 pr-2 truncate',
                            title: (row.title || row.id) + (row.lastActive ? ` (${fmtDate(row.lastActive)})` : '') + resetTip + modelTip,
                            children: [
                              row.hadReset
                                ? jsx('span', { className: 'text-amber-500 mr-1', title: t('dbResetFlag'), children: '⚠' })
                                : null,
                              row.isLiveOnly
                                ? jsx('span', { className: 'text-(--ui-text-quaternary) mr-1', title: 'Live session (not yet persisted)', children: '●' })
                                : null,
                              row.title || row.id.slice(0, 12),
                            ]
                          }),
                          jsx('td', { className: 'text-right py-1 px-1 tabular-nums text-(--ui-text-secondary)', children: fmt(u.input || 0) }),
                          jsx('td', {
                            className: 'text-right py-1 px-1 tabular-nums text-(--ui-text-secondary)',
                            title: cached > 0
                              ? `Cached: ${fmtFull(cached)}${u.cache_hit_pct != null ? ` · Hit: ${u.cache_hit_pct}%` : ''}`
                              : undefined,
                            children: cached > 0
                              ? jsx('span', { className: 'text-(--ui-accent)', children: fmt(cached) })
                              : jsx('span', { className: 'text-(--ui-text-quaternary)', children: '—' }),
                          }),
                          jsxs('td', {
                            className: 'relative text-right py-1 px-1 tabular-nums text-(--ui-text-secondary)',
                            title: maxOut > 0 ? t('outRelTip', fmt(maxOut)) : undefined,
                            children: [
                              outBar,
                              jsx('span', { className: 'relative z-10', children: fmt(u.output || 0) }),
                            ]
                          }),
                          jsx('td', {
                            className: 'text-right py-1 pl-1 tabular-nums text-(--ui-text-quaternary)',
                            title: cost != null
                              ? `${t('estimatedRow')}: ${fmtCost(cost, { full: true })}${costApprox ? ' — ≈: unpriced models included' : ''}${modelTip}`
                              : 'No price for ' + (u.model || 'this model'),
                            children: cost != null
                              ? (costApprox ? '≈ ' : '') + fmtCost(cost)
                              : jsx('span', { className: 'text-(--ui-text-quaternary)', children: '—' }),
                          }),
                        ]
                      }, row.id))
                    }
                    return out
                  })()
                })
              ]
            })
      }),
      // Per-model breakdown (footer "N Modelle" toggle). Pinned to the
      // BOTTOM of the pane, directly above the footer — the session list
      // above shrinks instead. Compact rows: one total-token number (the
      // breakdown ⚡/In/Out lives in the tooltip).
      modelListOpenVal && histOk && modelAggList.length > 0
        ? jsxs('div', {
            className: 'shrink-0',
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5 px-0.5',
                children: [
                  jsx('span', { className: 'uppercase', children: t('modelsHeader') }),
                  jsx('span', { className: 'tabular-nums', children: `${modelAggList.length} ${t('models', modelAggList.length)}` }),
                ],
              }),
              jsxs('div', {
                className: 'rounded-md border border-(--ui-stroke-secondary) divide-y divide-(--ui-stroke-secondary)/50 max-h-40 overflow-auto',
                children: modelAggList.map(m => {
                  const total = m.in + m.cached + m.out
                  const mCost = m.cost > 0 ? fmtCost(m.cost) : null
                  const tip = m.sessions.size === 1 ? t('oneSession') : `${m.sessions.size} ${t('sessions', m.sessions.size)}`
                  // v1.1.3: CLI-parity label with the provider grain.
                  const mLabel = providerLabel(m.model, m.billing_provider)
                  // Relative-size bar behind the row (vs. the largest model
                  // in view) — same visual as the session-table Out bars.
                  // INLINE-STYLES (thin deco element, see AI-HELPER lesson).
                  const bar = maxModelTotal > 0 && total > 0
                    ? jsx('div', {
                        style: {
                          position: 'absolute', top: 3, bottom: 3, left: 0,
                          borderRadius: 2,
                          background: 'var(--ui-accent)', opacity: 0.1,
                          width: Math.max(4, total / maxModelTotal * 100) + '%',
                        },
                      })
                    : null
                  return jsxs('div', {
                    className: 'relative flex items-center justify-between gap-2 px-2 py-1 overflow-hidden',
                    title: `${mLabel}\nIn: ${fmtFull(m.in)} · ⚡: ${fmtFull(m.cached)} · Out: ${fmtFull(m.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(m.calls)} · ${tip}${mCost != null ? ` · ${t('estimated')}: ${fmtCost(m.cost, { full: true })}` : (m.unpriced ? ' · ' + t('noPrice') : '')}`,
                    children: [
                      bar,
                      jsxs('div', { className: 'relative z-10 flex items-baseline gap-1.5 min-w-0', children: [
                        jsx('span', { className: 'truncate font-medium', children: mLabel }),
                        jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary) shrink-0', children: tip }),
                      ]}),
                      jsxs('div', { className: 'relative z-10 flex items-center gap-2 shrink-0 tabular-nums text-(--ui-text-secondary)', children: [
                        jsx('span', { title: `${t('totalTokens')}: ${fmtFull(total)}`, children: fmt(total) }),
                        jsx('span', {
                          className: 'text-(--ui-text-quaternary) min-w-[3.5rem] text-right',
                          children: mCost != null ? (m.unpriced ? '≈ ' : '') + mCost : '—',
                        }),
                      ]}),
                    ],
                  }, m.model + '|' + m.billing_provider)
                }),
              }),
            ],
          })
        : null,

      // Subagent breakdown (footer "N Subagenten" toggle). Same pattern as
      // the model list: bottom-pinned, compact total-token rows with
      // relative bars, breakdown in the tooltip.
      subListOpenVal && histOk && subRows.length > 0
        ? jsxs('div', {
            className: 'shrink-0',
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5 px-0.5',
                children: [
                  jsx('span', { className: 'uppercase', children: t('subagentsHeader') }),
                  jsx('span', { className: 'tabular-nums', children: `${subRows.length} ${t('subagents', subRows.length)}` }),
                ],
              }),
              jsxs('div', {
                className: 'rounded-md border border-(--ui-stroke-secondary) divide-y divide-(--ui-stroke-secondary)/50 max-h-40 overflow-auto',
                children: subRows.map(sr => {
                  const total = sr.in + sr.cached + sr.out
                  // v1.1.3: per-model tooltip — always shown, even for a
                  // single model (provider grain visible everywhere).
                  const srModelTip = sr.models.size > 0
                    ? '\n' + t('modelsColon') + [...sr.models.entries()]
                        .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                        .join(' · ')
                    : ''
                  const bar = maxSubTotal > 0 && total > 0
                    ? jsx('div', {
                        style: {
                          position: 'absolute', top: 3, bottom: 3, left: 0,
                          borderRadius: 2,
                          background: 'var(--ui-accent)', opacity: 0.1,
                          width: Math.max(4, total / maxSubTotal * 100) + '%',
                        },
                      })
                    : null
                  return jsxs('div', {
                    className: 'relative flex items-center justify-between gap-2 px-2 py-1 overflow-hidden',
                    title: `${sr.title}\n${sr.id}\nIn: ${fmtFull(sr.in)} · ⚡: ${fmtFull(sr.cached)} · Out: ${fmtFull(sr.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(sr.calls)}${srModelTip}`,
                    children: [
                      bar,
                      jsxs('div', { className: 'relative z-10 flex items-baseline gap-1.5 min-w-0', children: [
                        jsx('span', { className: 'truncate font-medium', children: sr.title }),
                        sr.parent ? jsx('span', {
                          className: 'text-[0.625rem] text-(--ui-text-quaternary) shrink-0 cursor-help',
                          // v1.0.0: the badge is the hover target for the
                          // parent id — before, the row tooltip carried a
                          // hardcoded English "Parent: <id>" line while the
                          // badge itself had no tooltip at all (review
                          // finding 18.11.2026: "Parent" Schriftzug ohne
                          // erkennbare Funktion).
                          title: `${t('subagentParentTip')}\n${sr.parent}`,
                          children: '↳ Parent',
                        }) : null,
                      ]}),
                      jsxs('div', { className: 'relative z-10 flex items-center gap-2 shrink-0 tabular-nums text-(--ui-text-secondary)', children: [
                        jsx('span', { title: `${t('totalTokens')}: ${fmtFull(total)}`, children: fmt(total) }),
                        jsx('span', {
                          className: 'text-(--ui-text-quaternary) min-w-[3.5rem] text-right',
                          title: sr.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(sr.cost, { full: true })}` : undefined,
                          children: sr.cost > 0 ? (sr.unpriced ? '≈ ' : '') + fmtCost(sr.cost) : '—',
                        }),
                      ]}),
                    ],
                  }, sr.id)
                }),
              }),
            ],
          })
        : null,

      // Aux-task breakdown (footer "N Aux" toggle). Same pattern as the
      // model list: bottom-pinned, compact total-token rows with relative
      // bars, breakdown + per-model detail in the tooltip. View over data
      // that already counts in the session totals — no filtering.
      auxListOpenVal && histOk && auxAggList.length > 0
        ? jsxs('div', {
            className: 'shrink-0',
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5 px-0.5',
                children: [
                  jsx('span', { className: 'uppercase', children: t('auxHeader') }),
                  jsx('span', { className: 'tabular-nums', children: `${auxAggList.length} ${t('auxTasks', auxAggList.length)}` }),
                ],
              }),
              jsxs('div', {
                className: 'rounded-md border border-(--ui-stroke-secondary) divide-y divide-(--ui-stroke-secondary)/50 max-h-40 overflow-auto',
                children: auxAggList.map(a => {
                  const total = a.in + a.cached + a.out
                  const tip = a.sessions.size === 1 ? t('oneSession') : `${a.sessions.size} ${t('sessions', a.sessions.size)}`
                  const bar = maxAuxTotal > 0 && total > 0
                    ? jsx('div', {
                        style: {
                          position: 'absolute', top: 3, bottom: 3, left: 0,
                          borderRadius: 2,
                          background: 'var(--ui-accent)', opacity: 0.1,
                          width: Math.max(4, total / maxAuxTotal * 100) + '%',
                        },
                      })
                    : null
                  // v1.1.3: per-model tooltip — always shown, even for a
                  // single model (21.11.2026: the provider grain must be
                  // visible in every aux/tooltip, not only from 2 models).
                  const modelTip = a.models.size > 0
                    ? '\n' + t('modelsColon') + [...a.models.entries()]
                        .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                        .join(' · ')
                    : ''
                  return jsxs('div', {
                    className: 'relative flex items-center justify-between gap-2 px-2 py-1 overflow-hidden',
                    title: `${auxLabel(a.task)} (${a.task})\nIn: ${fmtFull(a.in)} · ⚡: ${fmtFull(a.cached)} · Out: ${fmtFull(a.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(a.calls)} · ${tip}${a.cost > 0 ? ` · ${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced ? ' ' + t('auxUnpricedNote') : ''}` : ''}${modelTip}`,
                    children: [
                      bar,
                      jsxs('div', { className: 'relative z-10 flex items-baseline gap-1.5 min-w-0', children: [
                        jsx('span', { className: 'truncate font-medium', children: auxLabel(a.task) }),
                        jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary) shrink-0', children: tip }),
                      ]}),
                      jsxs('div', { className: 'relative z-10 flex items-center gap-2 shrink-0 tabular-nums text-(--ui-text-secondary)', children: [
                        jsx('span', { title: `${t('totalTokens')}: ${fmtFull(total)}`, children: fmt(total) }),
                        jsx('span', {
                          className: 'text-(--ui-text-quaternary) min-w-[3.5rem] text-right',
                          title: a.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(a.cost, { full: true })}` : undefined,
                          children: a.cost > 0 ? (a.unpriced ? '≈ ' : '') + fmtCost(a.cost) : '—',
                        }),
                      ]}),
                    ],
                  }, a.task)
                }),
              }),
            ],
          })
        : null,

      // v1.5.0: consumer breakdown (footer "N Consumers" toggle) — same
      // pattern as the aux-task list. Non-Hermes usage (Hindsight, …):
      // a SEPARATE bucket, never part of the session totals above.
      // Priced via estimateCost (model@provider) like every other row.
      consListOpenVal && consAggList.length > 0
        ? jsxs('div', {
            className: 'shrink-0',
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between text-[0.625rem] text-(--ui-text-quaternary) mb-0.5 px-0.5',
                children: [
                  jsx('span', { className: 'uppercase', children: t('consHeader') }),
                  jsx('span', { className: 'tabular-nums', children: `${consAggList.length} ${t('consumers', consAggList.length)}` }),
                ],
              }),
              jsxs('div', {
                className: 'rounded-md border border-(--ui-stroke-secondary) divide-y divide-(--ui-stroke-secondary)/50 max-h-40 overflow-auto',
                children: consAggList.flatMap(a => {
                  const total = a.in + a.cached + a.out
                  const meta = consMeta[a.cid] || {}
                  const open = Boolean(consExpandedVal[a.cid])
                  const bar = maxConsTotal > 0 && total > 0
                    ? jsx('div', {
                        style: {
                          position: 'absolute', top: 3, bottom: 3, left: 0,
                          borderRadius: 2,
                          background: 'var(--ui-accent)', opacity: 0.1,
                          width: Math.max(4, total / maxConsTotal * 100) + '%',
                        },
                      })
                    : null
                  const modelTip = a.models.size > 0
                    ? '\n' + t('modelsColon') + [...a.models.entries()]
                        .map(([mk, v]) => `${providerLabel(...mk.split('|'))}: in ${fmt(v.in)}, ⚡ ${fmt(v.cached)}, out ${fmt(v.out)}`)
                        .join(' · ')
                    : ''
                  const errTip = meta.last_error ? ` · ⚠ ${meta.last_error}` : ''
                  const els = [jsxs('div', {
                    className: 'relative flex items-center justify-between gap-2 px-2 py-1 overflow-hidden cursor-pointer',
                    title: `${consLabel(a.cid)} (${a.cid})\nIn: ${fmtFull(a.in)} · ⚡: ${fmtFull(a.cached)} · Out: ${fmtFull(a.out)}\n${t('grandTotalWord')} ${fmtFull(total)} ${t('tokensWord')} · Calls: ${fmtFull(a.calls)}${a.errors > 0 ? ` · ⚠ ${a.errors}` : ''}${a.cost > 0 ? ` · ${t('estimated')}: ${fmtCost(a.cost, { full: true })}${a.unpriced ? ' ' + t('auxUnpricedNote') : ''}` : ''}${modelTip}${errTip}`,
                    onClick: () => toggleConsExpand(a.cid),
                    children: [
                      bar,
                      jsxs('div', { className: 'relative z-10 flex items-baseline gap-1.5 min-w-0', children: [
                        jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary) shrink-0', children: open ? '▾' : '▸' }),
                        jsx('span', { className: 'truncate font-medium', children: consLabel(a.cid) }),
                        jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary) shrink-0', children: t('consumers', 1) }),
                      ]}),
                      jsxs('div', { className: 'relative z-10 flex items-center gap-2 shrink-0 tabular-nums text-(--ui-text-secondary)', children: [
                        jsx('span', { title: `${t('totalTokens')}: ${fmtFull(total)}`, children: fmt(total) }),
                        jsx('span', {
                          className: 'text-(--ui-text-quaternary) min-w-[3.5rem] text-right',
                          title: a.cost > 0 ? `${t('estimatedCost')}: ${fmtCost(a.cost, { full: true })}` : undefined,
                          children: a.cost > 0 ? (a.unpriced ? '≈ ' : '') + fmtCost(a.cost) : '—',
                        }),
                      ]}),
                    ],
                  }, 'cons-' + a.cid)]
                  // v1.5.0: click-to-expand — per-model breakdown under the row
                  if (open) {
                    const ms = [...a.models.entries()].sort(
                      (x, y) => ((y[1].in + y[1].cached + y[1].out) - (x[1].in + x[1].cached + x[1].out)))
                    for (const [mk, v] of ms) {
                      const mt = v.in + v.cached + v.out
                      els.push(jsxs('div', {
                        className: 'flex items-center justify-between gap-2 pl-5 pr-2 py-0.5 text-[0.625rem] text-(--ui-text-secondary)',
                        title: `${providerLabel(...mk.split('|'))}\nIn: ${fmtFull(v.in)} · ⚡: ${fmtFull(v.cached)} · Out: ${fmtFull(v.out)}\n${t('grandTotalWord')} ${fmtFull(mt)} ${t('tokensWord')} · Calls: ${fmtFull(v.calls)}`,
                        children: [
                          jsx('span', { className: 'truncate', children: providerLabel(...mk.split('|')) }),
                          jsxs('span', { className: 'flex items-center gap-2 shrink-0 tabular-nums', children: [
                            jsx('span', { children: fmt(mt) }),
                            jsx('span', {
                              className: 'text-(--ui-text-quaternary) min-w-[3.5rem] text-right',
                              children: v.cost > 0 ? (v.unpriced ? '≈ ' : '') + fmtCost(v.cost) : '—',
                            }),
                          ]}),
                        ],
                      }, 'cons-' + a.cid + '-m-' + mk))
                    }
                  }
                  return els
                }),
              }),
            ],
          })
        : null,

      // Footer: session/model counts + active calendar window. The model
      // count is a toggle for the per-model list above.
      // v5.2.0: with ledger totals the session count covers the FULL
      // window (totals.sessions), not just the limited display list.
      jsxs('div', {
        className: 'shrink-0 text-[0.625rem] text-(--ui-text-quaternary) text-center pt-1',
        children: [
          jsxs('span', {
            title: ledTotals ? t('windowSessions') : undefined,
            children: `${ledTotals ? ledTotals.sessions : rows.length} ${t('sessions', ledTotals ? ledTotals.sessions : rows.length)} · `,
          }, 'sessionCount'),
          jsxs('button', {
            type: 'button',
            title: modelListOpenVal
              ? t('modelsTipClose')
              : t('modelsTipOpen'),
            className: (modelListOpenVal
              ? 'text-(--ui-text-secondary) font-medium'
              : 'hover:text-(--ui-text-secondary)') +
              ' cursor-pointer underline decoration-(--ui-stroke-secondary) decoration-dotted underline-offset-2',
            onClick: () => { modelListOpen.set(!modelListOpenVal) },
            children: `${modelAggList.length} ${t('models', modelAggList.length)}`,
          }, 'modelToggle'),
          subRows.length > 0
            ? [' · ',
               jsxs('button', {
                 type: 'button',
                 title: subListOpenVal
                   ? t('subTipClose')
                   : t('subTipOpen'),
                 className: (subListOpenVal
                   ? 'text-(--ui-text-secondary) font-medium'
                   : 'hover:text-(--ui-text-secondary)') +
                   ' cursor-pointer underline decoration-(--ui-stroke-secondary) decoration-dotted underline-offset-2',
                 onClick: () => { subListOpen.set(!subListOpenVal) },
                 children: `${subRows.length} ${t('subagents', subRows.length)}`,
               }, 'subToggle')]
            : null,
          auxAggList.length > 0
            ? [' · ',
               jsxs('button', {
                 type: 'button',
                 title: auxListOpenVal
                   ? t('auxTipClose')
                   : t('auxTipOpen'),
                 className: (auxListOpenVal
                   ? 'text-(--ui-text-secondary) font-medium'
                   : 'hover:text-(--ui-text-secondary)') +
                   ' cursor-pointer underline decoration-(--ui-stroke-secondary) decoration-dotted underline-offset-2',
                 onClick: () => { auxListOpen.set(!auxListOpenVal) },
                 children: `${auxAggList.length} ${t('auxTasks', auxAggList.length)}`,
               }, 'auxToggle')]
            : null,
          consAggList.length > 0
            ? [' · ',
               jsxs('button', {
                 type: 'button',
                 title: consListOpenVal
                   ? t('consTipClose')
                   : t('consTipOpen'),
                 className: (consListOpenVal
                   ? 'text-(--ui-text-secondary) font-medium'
                   : 'hover:text-(--ui-text-secondary)') +
                   ' cursor-pointer underline decoration-(--ui-stroke-secondary) decoration-dotted underline-offset-2',
                 onClick: () => { consListOpen.set(!consListOpenVal) },
                 children: `${consAggList.length} ${t('consumers', consAggList.length)}`,
               }, 'consToggle')]
            : null,
          histOk ? ` · ${windowLabel(range)}` : '',
        ],
      }),
      ] : []),
    ]
  })
}

// ── Rail icon (20.12.2026) ──────────────────────────────────────────
// The nav row's `codicon` is a NAME, and in the redesigned portal shell
// `graph` (what we had) and the quota plugin's `pulse` BOTH resolve to
// pixelarticons' "chart-line" — the two rail rows looked identical (20.12.2026). We register a plugin-unique name (`token-stats`, which
// Codicon leaves as a plain <i class="codicon codicon-token-stats">) and
// paint the glyph with a CSS mask: the README motif (open book + rising
// step line) redrawn on the pixelarticons grid the redesign uses for
// every other rail glyph — 24×24 viewBox, 2-unit blocks, crisp 90° steps.
// `background-color: currentColor` keeps hover/active theming automatic.
// Source SVG: docs/token-stats-nav-icon.svg — keep its path data in sync
// with NAV_ICON_URI.
const NAV_CODICON = 'token-stats'
const NAV_ICON_URI = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23000' fill-rule='evenodd' d='M2 3h9v2H2zM0 19h11v2H0zM13 3h9v2h-9zM13 19h11v2H13zM11 5h2v18h-2zM0 5h2v14H0zm22 0h2v14h-2zM4 15h2v2H4zM6 13h2v2H6zM14 12h2v2h-2zM16 10h2v2h-2zM18 8h2v2h-2z'/%3E%3C/svg%3E"
const NAV_ICON_CSS = `.codicon.codicon-token-stats{display:inline-block;inline-size:1em;block-size:1em;background-color:currentColor;-webkit-mask:url("${NAV_ICON_URI}") center/contain no-repeat;mask:url("${NAV_ICON_URI}") center/contain no-repeat;font-style:normal}.codicon.codicon-token-stats::before{content:none}`
let navIconStyleEl = null
function ensureNavIconStyle() {
  try {
    if (typeof document === 'undefined' || !document.head) return
    if (navIconStyleEl && navIconStyleEl.isConnected) return
    navIconStyleEl = document.getElementById('token-stats-rail-icon')
    if (!navIconStyleEl) {
      navIconStyleEl = document.createElement('style')
      navIconStyleEl.id = 'token-stats-rail-icon'
      document.head.appendChild(navIconStyleEl)
    }
    navIconStyleEl.textContent = NAV_ICON_CSS
  } catch (e) { /* non-DOM host */ }
}

// ── Plugin export ───────────────────────────────────────────────────

export default {
  id: ID,
  name: 'Token Stats Ledger',
  register(ctx) {
    // Known-ledger backend handle (namespace /api/plugins/token-stats/ —
    // our own ID, so ctx.rest can reach it). Null-safe: fetchLedger falls
    // back to the usage.history RPC when this is unset or errors (OAuth
    // remotes resolve ctx.rest to a no-op).
    restApi = (path, opts) => ctx.rest(path, opts)

    // v1.0.0: user price overrides — try prices.json NEXT TO this plugin
    // file first (desktop layout: ~/.hermes/desktop-plugins/token-stats/),
    // then the backend /prices route (web-oriented, but harmless on the
    // desktop when the backend is installed). Both loads are async and
    // fire-and-forget: overrides stay empty (built-in prices) until they
    // land; every render after the load recomputes retroactively since
    // estimateCost reads the holders synchronously. Soft model: a missing
    // file (404) is the NORMAL case — no warning, no error.
    try {
      fetch(new URL('prices.json', import.meta.url).href)
        .then(r => (r.ok ? r.json() : null))
        .then(j => {
          if (!j) return
          const res = applyUserOverrides(j.prices, j.providerPrices)
          // re-render: bump the query key so the pane recomputes costs
          if (res && (res.applied || res.appliedProvider)) pricesVersion.set(pricesVersion.get() + 1)
        })
        .catch(() => {})
    } catch (e) { /* import.meta.url unsupported in this host — skip silently */ }
    if (restApi) {
      restApi('/prices')
        .then(j => {
          if (!j || !(j.prices || j.providerPrices)) return
          const res = applyUserOverrides(j.prices, j.providerPrices)
          if (res && (res.applied || res.appliedProvider)) pricesVersion.set(pricesVersion.get() + 1)
        })
        .catch(() => {})
    }

    // Load persisted chip visibility (sync seed before first render)
    const saved = ctx.storage.get('chipShow', null)
    if (saved && typeof saved === 'object') {
      const next = { ...DEFAULT_SHOW }
      for (const k of SHOW_KEYS) if (k in saved) next[k] = Boolean(saved[k])
      showMap.set(next)
    }
    // Persist on every toggle
    showMap.listen(map => { ctx.storage.set('chipShow', map) })

    // Column widths: seed from storage, persist on change
    const savedW = ctx.storage.get('colWidths', null)
    if (Array.isArray(savedW) && savedW.length === DEFAULT_COLW.length && savedW.every(n => Number.isFinite(n))) {
      colWidths.set(savedW.map(Number))
    }
    colWidths.listen(w => { ctx.storage.set('colWidths', w) })

    // Seed usage from session.info events (covers sessions that have been active)
    host.onEvent('session.info', (ev) => {
      const sid = ev?.session_id
      const usage = ev?.payload?.usage
      if (sid && usage) mergeUsage(sid, usage)
    })

    // Live usage updates during turns
    host.onEvent('session.usage', (ev) => {
      const sid = ev?.session_id
      const usage = ev?.payload?.usage
      if (sid && usage) mergeUsage(sid, usage)
    })

    // Also listen to message.complete for final usage of a turn
    host.onEvent('message.complete', (ev) => {
      const sid = ev?.session_id
      const usage = ev?.payload?.usage
      if (sid && usage) mergeUsage(sid, usage)
    })

    // Statusbar chip — compact live token counter with config menu
    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 120,
      render: () => jsx(TokenChip, {})
    })

    // Full page at /token-stats + a row in the leftmost sidebar/rail
    // (SIDEBAR_NAV_AREA) — the same pattern the quota plugin uses. The old
    // docked right pane ('panes', placement 'right') is gone: the table is
    // now a page destination, not a sidebar tile (20.12.2026).
    ctx.register({
      id: 'page',
      area: ROUTES_AREA,
      title: 'Token Stats Ledger',
      data: { path: '/token-stats' },
      render: () => jsx(TokenPane, { page: true })
    })
    ctx.register({
      id: 'nav',
      area: SIDEBAR_NAV_AREA,
      order: 90,
      data: { path: '/token-stats', label: 'Token Stats', codicon: NAV_CODICON }
    })
    ensureNavIconStyle()
    try {
      ctx.onDispose?.(() => {
        try { navIconStyleEl?.remove?.() } catch (e) { /* already gone */ }
        navIconStyleEl = null
      })
    } catch (e) { /* older host */ }
  }
}
