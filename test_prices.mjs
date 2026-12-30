/**
 * Tests for the provider-aware pricing lookup (v4.5.0).
 *
 * Run: node --test test_prices.mjs
 * (stdlib node:test — no deps; imports the pricing constants + estimateCost
 * from plugin.js via a tiny ESM shim)
 *
 * Covers:
 *  - provider override beats model-only fallback
 *  - model-only fallback still works (provider unknown / custom / empty)
 *  - custom:mistral does NOT match provider 'mistral' (exact match only)
 *  - :free models price at 0.00 (not '—')
 *  - OpenRouter normalization: per-token → per-1M (spot checks)
 *  - regression: the standard setups (custom + mistral) identical results to v4.4
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// plugin.js is a desktop plugin (imports @hermes/plugin-sdk + react) — we can't
// import it wholesale. Extract the pricing section (everything up to the first
// non-pricing import-dependent code) and eval it in this module's scope.
const src = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8')

// Extract from PRICES definition to the end of estimateCost()
const start = src.indexOf('const PRICES = {')
const endMarker = '// ── Helpers ──'
const end = src.indexOf(endMarker)
assert.ok(start > 0 && end > start, 'pricing section found in plugin.js')
let section = src.slice(start, end)

// The section references PRICES_PROVIDER which is defined inside — all
// self-contained. estimateCost is a function declaration → export via appendix.
const exportsShim = section + '\nreturn { estimateCost, PRICES, PRICES_PROVIDER, PRICES_OPENROUTER, PRICES_OPENCODE_GO, EU_FACTOR, regionFactor, setTestRegion: (r) => { _region = r }, applyUserOverrides, setTestUserOverrides: (m, p) => { _userPrices = m || {}; _userProviderPrices = p || {} } }\n'
const factory = new Function(exportsShim)
const { estimateCost, PRICES, PRICES_OPENROUTER, PRICES_OPENCODE_GO, EU_FACTOR, regionFactor, setTestRegion, applyUserOverrides, setTestUserOverrides } = factory()

// ── provider override beats model-only ─────────────────────────────

test('provider override beats model-only fallback', () => {
  // z-ai/glm-5.3 exists in BOTH tables. Via provider 'nous'/'openrouter'
  // the OR price must win; without provider the Mistral price applies.
  const viaNous = estimateCost({
    model: 'z-ai/glm-5.3', billing_provider: 'nous',
    input: 1_000_000, cache_read: 0, output: 0,
  })
  const modelOnly = estimateCost({
    model: 'z-ai/glm-5.3',
    input: 1_000_000, cache_read: 0, output: 0,
  })
  // OR lists GLM 5.3 identically to Mistral ($1.40 in) — both paths priced,
  // assert they RESOLVE (not null) and produce the documented values.
  assert.ok(viaNous != null, 'nous-priced')
  assert.ok(modelOnly != null, 'model-only priced')
  assert.equal(viaNous, 1.4)   // $/1M × 1M tokens = $1.40
  assert.equal(modelOnly, 1.4)
})

test('openrouter-only model prices via provider, stays null without', () => {
  // openai/gpt-6-astra-pro: NOT in PRICES (Mistral doesn't host it) —
  // historically the '—' row. Via openrouter/nous it must price at OR rates.
  const viaOR = estimateCost({
    model: 'openai/gpt-6-astra-pro', billing_provider: 'openrouter',
    input: 1_000_000, cache_read: 0, output: 0,
  })
  const unpriced = estimateCost({
    model: 'openai/gpt-6-astra-pro',
    input: 1_000_000, cache_read: 0, output: 0,
  })
  assert.equal(viaOR, 10)     // OR: $10/M input (verified 2026-10-04)
  assert.equal(unpriced, null) // no fabricated price without provider
})

test('cache-read priced at provider cache rate', () => {
  const c = estimateCost({
    model: 'openai/gpt-6-astra-pro', billing_provider: 'nous',
    input: 0, cache_read: 2_000_000, output: 0,
  })
  assert.equal(c, 2)          // $1/M cache-read × 2M
})

// ── exact provider match only ──────────────────────────────────────

test('custom:mistral does not match a mistral provider table', () => {
  // PRICES_PROVIDER has no 'mistral' key at all — 'custom:mistral' and
  // 'custom' must fall through to model-only. the standard setups unchanged.
  const a = estimateCost({ model: 'zai-glm-latest', billing_provider: 'custom:mistral', input: 1_000_000, cache_read: 0, output: 0 })
  const b = estimateCost({ model: 'zai-glm-latest', billing_provider: 'custom', input: 1_000_000, cache_read: 0, output: 0 })
  const c = estimateCost({ model: 'zai-glm-latest', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(a, 1.4)
  assert.equal(b, 1.4)
  assert.equal(c, 1.4)
})

test('unknown provider falls back to model-only', () => {
  const c = estimateCost({ model: 'mistral-small-latest', billing_provider: 'some-unknown-relay', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c, 0.15)
})

test('Mistral 5 Nano and Flash API IDs use the official 2026-12-17 list prices', () => {
  const nano = { input: 0.105, cached: 0.0125, output: 0.30 }
  const flash = { input: 0.21, cached: 0.025, output: 0.60 }
  for (const id of ['mistral-5-nano', 'mistral-5-0-nano']) {
    assert.deepEqual(PRICES[id], nano, id)
  }
  for (const id of ['mistral-5-flash', 'mistral-5-0-flash']) {
    assert.deepEqual(PRICES[id], flash, id)
  }
  // Live Vibe-proxy row observed 30.12.2026: custom provider falls through
  // to the model-only table and must no longer render as unpriced ('—').
  const c = estimateCost({ model: 'mistral-5-0-flash', billing_provider: 'custom', input: 1_000_000, cache_read: 1_000_000, output: 500_000 })
  assert.ok(Math.abs(c - 0.535) < 1e-9, `got ${c}, expected 0.535`)
})

test('GLM 5.4 and GLM 5.3 latest aliases use Mistral list prices', () => {
  assert.deepEqual(PRICES['zai-glm-5-4'], { input: 1.40, cached: 0.18, output: 4.40 })
  for (const id of ['glm-5-latest', 'glm-5-latest-short']) {
    assert.deepEqual(PRICES[id], { input: 1.40, cached: 0.14, output: 4.40 }, id)
  }
  assert.equal(Object.keys(PRICES).length, 58)
})

test('mistral-large-latest follows Large 4 while 2512 keeps the Large 3 legacy price', () => {
  assert.deepEqual(PRICES['mistral-large-latest'], { input: 0.70, cached: 0.07, output: 2.10 })
  assert.deepEqual(PRICES['mistral-large-2512'], { input: 0.50, cached: 0.05, output: 1.50 })
  const c = estimateCost({ model: 'mistral-large-latest', billing_provider: 'custom', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c, 0.70)
})

// ── OpenCode Console / Go catalog (v1.1.4) ──────────────────────────

test('opencode-go provider prices GLM 5.3 at the Console listing', () => {
  // billing_provider 'opencode-go' (exact state.db match) → Console LIST
  // price 28.11.2026: $1.40/M input (active 60% launch sale: $0.56 —
  // entered at list per the conservative call, sale documented).
  const c = estimateCost({
    model: 'glm-5.3', billing_provider: 'opencode-go',
    input: 1_000_000, cache_read: 0, output: 0,
  })
  assert.equal(c, 1.4)
})

test('glm-5.3 provider-less rows price via the model-only OpenCode alias', () => {
  // Legacy rows carry billing_provider 'custom' (older provider entry,
  // base_url opencode.ai/inference/go) — no prefix matching, so they fall
  // through to PRICES['glm-5.3'], which holds the same OpenCode LIST price
  // because the dotted ID is only served by OpenCode (Z.ai/Mistral serve
  // hyphenated IDs).
  const a = estimateCost({ model: 'glm-5.3', billing_provider: 'custom', input: 1_000_000, cache_read: 0, output: 0 })
  const b = estimateCost({ model: 'glm-5.3', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(a, 1.4)
  assert.equal(b, 1.4)
})

test('deepseek-v4.1-flash provider-less aux rows price via the model-only OpenCode alias', () => {
  // Vision-aux rows can arrive with an empty billing_provider (observed
  // 22.12.2026 in the ledger) — the dotted OpenCode ID falls through to
  // PRICES, which now holds the same LIST price as PRICES_OPENCODE_GO.
  const a = estimateCost({ model: 'deepseek-v4.1-flash', billing_provider: '', input: 1_000_000, cache_read: 0, output: 0 })
  const b = estimateCost({ model: 'deepseek-v4.1-flash', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(a, 0.3)
  assert.equal(b, 0.3)
})

test('opencode-go cache-read priced at the Console cache rate', () => {
  const c = estimateCost({ model: 'glm-5.3', billing_provider: 'opencode-go', input: 0, cache_read: 1_000_000, output: 0 })
  assert.equal(c, 0.26)
})

test('opencode-go unknown model stays null (never fabricate)', () => {
  // Free-tier models are not on the paid models page → no price → '—'.
  const c = estimateCost({ model: 'deepseek-v4.1-flash-free', billing_provider: 'opencode-go', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c, null)
})

test('PRICES_OPENCODE_GO carries the full 56-entry catalog', () => {
  // 49 paid models (incl. glm-5.4 + minimax-m4, 03.12.2026;
  // + deepseek-v4.1-flash-fast, 16.12.2026; + muse-ember-1.1, 16.12.2026;
  // + glm-5.3-fast + kimi-k3.1-pro + kimi-k3.1-pro-fast, 20.12.2026;
  // + 8 backfilled Go-catalog chat models, 20.12.2026;
  // + kimi-k3.2-flash, 22.12.2026;
  // + subq-savant-1.4 + subq-savant-1.5, 24.12.2026;
  // + qwen3-embedding-8b embedding helper $0.01/M input, 29.12.2026) +
  // beam-contributor ($0) + subq-savant-1.4-free ($0, 06.12.2026) +
  // iceman-contributor-free ($0, 20.12.2026) +
  // muse-spark-1.2/1.3-contributor +
  // 'hy4' ledger-ID alias (02.12.2026)
  assert.equal(Object.keys(PRICES_OPENCODE_GO).length, 56)
  // 29.12.2026: Go API cost node — embedding model, bills input only.
  assert.deepEqual(PRICES_OPENCODE_GO['qwen3-embedding-8b'], { input: 0.01, cached: 0, output: 0 })
  // 24.12.2026 subq batch: paid Savant tiers replacing the free entry.
  assert.deepEqual(PRICES_OPENCODE_GO['subq-savant-1.4'], { input: 0.1, cached: 0.01, output: 0.5 })
  assert.deepEqual(PRICES_OPENCODE_GO['subq-savant-1.5'], { input: 0.1, cached: 0.01, output: 0.5 })
  // 20.12.2026 backfill batch: 9 Go-catalog chat models that predate the
  // watch baseline (2026-11-28) and therefore never produced a NEU alert.
  assert.deepEqual(PRICES_OPENCODE_GO['gpt-5.6-luna'], { input: 0.20, cached: 0.02, output: 1.20 })
  assert.deepEqual(PRICES_OPENCODE_GO['mimo-v2.6-flash'], { input: 0.14, cached: 0.0028, output: 0.28 })
  assert.deepEqual(PRICES_OPENCODE_GO['mimo-v2.6-pro'], { input: 0.435, cached: 0.003625, output: 0.87 })
  assert.deepEqual(PRICES_OPENCODE_GO['minimax-m3.1-flash'], { input: 0.15, cached: 0.015, output: 0.60 })
  assert.deepEqual(PRICES_OPENCODE_GO['qwen3.7-plus'], { input: 0.40, cached: 0.04, output: 1.60 })
  assert.deepEqual(PRICES_OPENCODE_GO['qwen3.8-max'], { input: 2, cached: 0.25, output: 6 })
  assert.deepEqual(PRICES_OPENCODE_GO['qwen4-max'], { input: 1.5, cached: 0.075, output: 4.5 })
  assert.deepEqual(PRICES_OPENCODE_GO['longcat-2.5'], { input: 0.30, cached: 0.006, output: 1.20 })
  assert.deepEqual(PRICES_OPENCODE_GO['iceman-contributor-free'], { input: 0, cached: 0, output: 0 })
  // 20.12.2026 watch diff: fast serving tiers (temporary, limited time per
  // docs) at 2x their base list price; console + docs confirm both rows.
  assert.deepEqual(PRICES_OPENCODE_GO['glm-5.3-fast'], { input: 2.80, cached: 0.52, output: 8.80 })
  assert.deepEqual(PRICES_OPENCODE_GO['kimi-k3.1-pro'], { input: 2, cached: 0.20, output: 10 })
  assert.deepEqual(PRICES_OPENCODE_GO['kimi-k3.1-pro-fast'], { input: 4, cached: 0.40, output: 20 })
  // 22.12.2026 watch diff: Kimi K3.2 Flash (GA day, release 2026-12-22) —
  // API list $0.30/$1.20/$0.006 (cache write $0.30 not modelled); the
  // models.dev catalog confirms, the Console build lags (static page).
  assert.deepEqual(PRICES_OPENCODE_GO['kimi-k3.2-flash'], { input: 0.30, cached: 0.006, output: 1.20 })
  assert.deepEqual(PRICES_OPENCODE_GO['deepseek-v4.1-flash-fast'], { input: 0.60, cached: 0.012, output: 2.40 })
  // subq-savant-1.4-free: GA-day $0 beta listing (06.12.2026 watch diff) —
  // API cost node is the source, the Console build does not list it yet.
  assert.deepEqual(PRICES_OPENCODE_GO['subq-savant-1.4-free'], { input: 0, cached: 0, output: 0 })
  // muse-ember-1.1: paid entry since 16.12.2026 (API list $0.07/$0.002/$0.35) —
  // replaces the free tier muse-ember-1.1-free (09.12.2026), which left the
  // catalog; no legacy ledger rows ever billed under it. Console build lags.
  assert.deepEqual(PRICES_OPENCODE_GO['muse-ember-1.1'], { input: 0.07, cached: 0.002, output: 0.35 })
  assert.equal(PRICES_OPENCODE_GO['muse-ember-1.1-free'], undefined)
  assert.deepEqual(PRICES_OPENCODE_GO['glm-5.4'], { input: 1.40, cached: 0.26, output: 4.40 })
  // minimax-m4: GA-day listing (03.12.2026 evening watch diff) — API
  // list, the Console build still shows M3; table follows the API.
  assert.deepEqual(PRICES_OPENCODE_GO['minimax-m4'], { input: 0.8, cached: 0.05, output: 3.1 })
  // spot checks against the Console listing (28.11.2026)
  assert.deepEqual(PRICES_OPENCODE_GO['claude-opus-5-5'], { input: 4, cached: 0.20, output: 20 })
  assert.deepEqual(PRICES_OPENCODE_GO['gpt-5.5-pro'], { input: 30, cached: 30, output: 180 })
  assert.deepEqual(PRICES_OPENCODE_GO['hy4-flash'], { input: 0.07, cached: 0.003, output: 0.281 })
  assert.deepEqual(PRICES_OPENCODE_GO['step-5'], { input: 1, cached: 0.10, output: 2.70 })
  assert.equal(PRICES_OPENCODE_GO['hy4-flash-free'], undefined)
  assert.equal(PRICES_OPENCODE_GO['step-5-preview'], undefined)
  assert.deepEqual(PRICES_OPENCODE_GO['kimi-k3'], { input: 3, cached: 0.30, output: 15 })
  assert.deepEqual(PRICES_OPENCODE_GO['mistral-large-4'], { input: 0.68, cached: 0.07, output: 2.09 })
})

test('known-$0 contributor model prices at 0.00, not null (02.12.2026)', () => {
  // beam-contributor (replaces beam-free, API $0/$0, training:true) —
  // priced $0 so the UI shows $0.00 instead of the ambiguous '—'.
  assert.deepEqual(PRICES_OPENCODE_GO['beam-contributor'], { input: 0, cached: 0, output: 0 })
  assert.equal(PRICES_OPENCODE_GO['beam-free'], undefined)
  const c = estimateCost({ model: 'beam-contributor', billing_provider: 'opencode-go', input: 500_000, cache_read: 100_000, output: 50_000 })
  assert.equal(c, 0)
})

test('muse-spark contributor tiers price at their API rates (02.12.2026)', () => {
  // NOT free despite the -contributor suffix: 0.1/0.002/0.2 (training:true).
  assert.deepEqual(PRICES_OPENCODE_GO['muse-spark-1.2-contributor'], { input: 0.1, cached: 0.002, output: 0.2 })
  assert.deepEqual(PRICES_OPENCODE_GO['muse-spark-1.3-contributor'], { input: 0.1, cached: 0.002, output: 0.2 })
})

test("'hy4' ledger-ID alias prices like hy4-flash", () => {
  // OpenCode billing rows report bare 'hy4' (ledger row observed
  // 02.12.2026) — the alias keeps that row out of the '—' bucket.
  assert.deepEqual(PRICES_OPENCODE_GO['hy4'], PRICES_OPENCODE_GO['hy4-flash'])
  const c = estimateCost({ model: 'hy4', billing_provider: 'opencode-go', input: 21_650, cache_read: 256, output: 600 })
  const expected = (21_650 * 0.07 + 256 * 0.003 + 600 * 0.281) / 1_000_000
  assert.ok(Math.abs(c - expected) < 1e-12, `got ${c}, expected ${expected}`)
})

test('glm-5.3-flash model-only alias matches the provider table', () => {
  const viaProvider = estimateCost({ model: 'glm-5.3-flash', billing_provider: 'opencode-go', input: 1_000_000, cache_read: 0, output: 0 })
  const modelOnly = estimateCost({ model: 'glm-5.3-flash', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(viaProvider, 0.15)
  assert.equal(modelOnly, 0.15)
})

// ── EU region factor (v5.1.0) ──────────────────────────────────────
// The factory exports EU_FACTOR, _region and regionFactor so the toggle
// can be simulated here: global default, eu = 1.1× on all three rates,
// unpriced rows stay null under BOTH modes (the factor never fabricates
// a price), 0.00 stays exactly 0 in eu mode (0 × 1.1 = 0).

test('region factor defaults to global (1×)', () => {
  assert.equal(regionFactor(), 1)
  const c = estimateCost({ model: 'zai-glm-latest', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c, 1.4)
})

test('eu region multiplies all three rates by EU_FACTOR (1.1×)', () => {
  setTestRegion('eu')
  try {
    // mistral-small-latest: $0.15 in / $0.015 cached / $0.60 out per 1M
    const c = estimateCost({ model: 'mistral-small-latest', input: 1_000_000, cache_read: 2_000_000, output: 500_000 })
    const expected = (1 * 0.15 + 2 * 0.015 + 0.5 * 0.60) * EU_FACTOR
    assert.ok(Math.abs(c - expected) < 1e-9, `got ${c}, expected ${expected}`)
    // provider-aware path gets the same factor
    const viaOR = estimateCost({ model: 'z-ai/glm-5.3', billing_provider: 'nous', input: 1_000_000, cache_read: 0, output: 0 })
    assert.ok(Math.abs(viaOR - 1.4 * EU_FACTOR) < 1e-9, `got ${viaOR}`)
  } finally {
    setTestRegion('global')
  }
})

test('unpriced rows stay null and free rows stay 0 in eu mode', () => {
  setTestRegion('eu')
  try {
    assert.equal(estimateCost({ model: 'no-such-model-anywhere', input: 1_000_000, cache_read: 0, output: 0 }), null)
    assert.equal(estimateCost({ model: 'stepfun/step-3.7-flash:free', input: 500_000, cache_read: 100_000, output: 50_000 }), 0)
    assert.equal(EU_FACTOR, 1.1)
  } finally {
    setTestRegion('global')
  }
})

// ── free tier ──────────────────────────────────────────────────────

test(':free models price at 0.00, not null', () => {
  assert.ok('stepfun/step-3.7-flash:free' in PRICES, 'free model in PRICES')
  const c = estimateCost({ model: 'stepfun/step-3.7-flash:free', input: 500_000, cache_read: 100_000, output: 50_000 })
  assert.equal(c, 0)
})

test('OR :free catalog entries exist and price at 0', () => {
  const freeEntries = Object.entries(PRICES_OPENROUTER).filter(([id]) => id.endsWith(':free'))
  assert.ok(freeEntries.length >= 10, `OR free entries: ${freeEntries.length}`)
  const c = estimateCost({ model: freeEntries[0][0], billing_provider: 'openrouter', input: 1_000_000, output: 1_000 })
  assert.equal(c, 0)
})

// ── normalization spot checks ─────────────────────────────────────

test('OR prices normalized to per-1M (spot checks)', () => {
  // gpt-6-astra-pro: OR API prompt=0.00001/token → 10 per 1M
  assert.equal(PRICES_OPENROUTER['openai/gpt-6-astra-pro'].input, 10)
  assert.equal(PRICES_OPENROUTER['openai/gpt-6-astra-pro'].output, 50)
  assert.equal(PRICES_OPENROUTER['openai/gpt-6-astra-pro'].cached, 1)
  // z-ai/glm-5.3: 0.0000014 → 1.4
  assert.equal(PRICES_OPENROUTER['z-ai/glm-5.3'].input, 1.4)
})

test('OR table has no negative or NaN prices', () => {
  for (const [id, p] of Object.entries(PRICES_OPENROUTER)) {
    assert.ok(Number.isFinite(p.input) && p.input >= 0, `${id} input`)
    assert.ok(Number.isFinite(p.cached) && p.cached >= 0, `${id} cached`)
    assert.ok(Number.isFinite(p.output) && p.output >= 0, `${id} output`)
  }
})

test('routing models excluded from OR table', () => {
  assert.ok(!('openrouter/auto' in PRICES_OPENROUTER))
  assert.ok(!('openrouter/auto-beta' in PRICES_OPENROUTER))
  assert.ok(!('openrouter/fusion' in PRICES_OPENROUTER))
})

// ── regression: v4.4 behavior for live data ─────────────────────

test('regression: all live models price identically without provider', () => {
  // The model-only path must return exactly the v4.4 results for every
  // model with usage in the live state.db (values from the PRICES table).
  const cases = [
    ['zai-glm-latest', 1.4, 0.14, 4.4],
    ['glm-5-2', 1.4, 0.14, 4.4],
    ['zai-glm-5-2', 1.4, 0.14, 4.4],
    ['mistral-small-latest', 0.15, 0.015, 0.6],
    ['ministral-8b-latest', 0.15, 0.015, 0.15],
    ['mistral-medium-latest', 1.5, 0.15, 7.5],
    ['mistral-medium-3-5', 1.5, 0.15, 7.5],
  ]
  for (const [model, inP, cachP, outP] of cases) {
    const c = estimateCost({ model, input: 1_000_000, cache_read: 1_000_000, output: 1_000_000 })
    assert.ok(Math.abs(c - (inP + cachP + outP)) < 1e-9, `${model} model-only: ${c}`)
  }
})

test('nous provider prices the historical z-ai/glm-5.3 rows', () => {
  // The historical Nous rows in the live state.db (90.3 M tokens) now price
  // instead of showing '—' when the ledger meta carries billing_provider.
  const c = estimateCost({ model: 'z-ai/glm-5.3', billing_provider: 'nous', input: 849_238, cache_read: 89_271_872, output: 227_936 })
  const expected = (849_238 * 1.4 + 89_271_872 * 0.14 + 227_936 * 4.4) / 1_000_000
  assert.ok(Math.abs(c - expected) < 0.001)
})

// ── user price overrides (v1.0.0) ──────────────────────────────────
// applyUserOverrides validates + normalizes a user-maintained price file
// into the _userPrices/_userProviderPrices holders; estimateCost consults
// them BEFORE the built-in tables (provider-scoped before model-only,
// user before built-in at every level). Empty overrides = built-in
// behavior, byte-identical.

test('empty overrides = built-in behavior (regression)', () => {
  setTestUserOverrides()
  const c = estimateCost({ model: 'zai-glm-latest', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c, 1.4)
  setTestUserOverrides({}, {})
  const c2 = estimateCost({ model: 'zai-glm-latest', input: 1_000_000, cache_read: 0, output: 0 })
  assert.equal(c2, 1.4)
})

test('applyUserOverrides validates entries and returns counts', () => {
  const res = applyUserOverrides(
    {
      'my-custom-model': { input: 0.5, cached: 0.05, output: 1.5 },
      'bad-negative': { input: -1, cached: 0, output: 2 },
      'bad-nan': { input: 'oops', cached: 0, output: 2 },
      'bad-missing-rates': {},
    },
    {
      mistral: {
        'my-internal-alias': { input: 0.3, cached: 0.03, output: 0.9 },
      },
    },
  )
  assert.equal(res.applied, 1, 'model-only: one valid entry applied')
  assert.equal(res.appliedProvider, 1, 'provider-scoped: one valid entry applied')
  assert.equal(res.rejected.length, 3, `rejected: ${res.rejected.join(',')}`)
})

test('missing rates default to 0, not rejected', () => {
  const res = applyUserOverrides({ 'partial-model': { input: 0.25 } }, {})
  assert.equal(res.applied, 1)
  assert.equal(res.rejected.length, 0)
  const c = estimateCost({ model: 'partial-model', input: 1_000_000, cache_read: 1_000_000, output: 1_000_000 })
  assert.ok(Math.abs(c - (0.25 + 0 + 0)) < 1e-9, `got ${c}`) // cached/out = 0 rates
})

test('model-only override beats model-only built-in', () => {
  setTestUserOverrides({ 'zai-glm-latest': { input: 9.9, cached: 0.99, output: 9.9 } }, {})
  try {
    const c = estimateCost({ model: 'zai-glm-latest', input: 1_000_000, cache_read: 0, output: 0 })
    assert.equal(c, 9.9)
  } finally {
    setTestUserOverrides()
  }
})

test('model-only override prices a previously unpriced model', () => {
  setTestUserOverrides({ 'my-gateway/model-x': { input: 0.5, cached: 0.05, output: 1.5 } }, {})
  try {
    const c = estimateCost({ model: 'my-gateway/model-x', input: 2_000_000, cache_read: 0, output: 0 })
    assert.equal(c, 1)
  } finally {
    setTestUserOverrides()
  }
})

test('provider-scoped override beats provider built-in AND model-only built-in', () => {
  setTestUserOverrides(
    { 'z-ai/glm-5.3': { input: 8.8, cached: 0.88, output: 8.8 } },
    { nous: { 'z-ai/glm-5.3': { input: 7.7, cached: 0.77, output: 7.7 } } },
  )
  try {
    const viaNous = estimateCost({ model: 'z-ai/glm-5.3', billing_provider: 'nous', input: 1_000_000, cache_read: 0, output: 0 })
    assert.equal(viaNous, 7.7, 'provider user override wins')
    const modelOnly = estimateCost({ model: 'z-ai/glm-5.3', input: 1_000_000, cache_read: 0, output: 0 })
    assert.equal(modelOnly, 8.8, 'model-only user override beats built-in')
  } finally {
    setTestUserOverrides()
  }
})

test('model-only user override does NOT beat provider built-in', () => {
  setTestUserOverrides({ 'z-ai/glm-5.3': { input: 8.8, cached: 0.88, output: 8.8 } }, {})
  try {
    const viaNous = estimateCost({ model: 'z-ai/glm-5.3', billing_provider: 'nous', input: 1_000_000, cache_read: 0, output: 0 })
    assert.equal(viaNous, 1.4, 'provider built-in (OR table) beats model-only user override — specific beats general')
  } finally {
    setTestUserOverrides()
  }
})

test('EU region factor applies to user override prices', () => {
  setTestUserOverrides({ 'my-gateway/model-x': { input: 1, cached: 0.1, output: 4 } }, {})
  setTestRegion('eu')
  try {
    const c = estimateCost({ model: 'my-gateway/model-x', input: 1_000_000, cache_read: 0, output: 0 })
    assert.ok(Math.abs(c - (1 * EU_FACTOR)) < 1e-9, `got ${c}`)
  } finally {
    setTestRegion('global')
    setTestUserOverrides()
  }
})

test('unpriced stays null and free stays 0 when no override exists', () => {
  setTestUserOverrides()
  assert.equal(estimateCost({ model: 'no-such-model-anywhere', input: 1_000_000, cache_read: 0, output: 0 }), null)
  assert.equal(estimateCost({ model: 'stepfun/step-3.7-flash:free', input: 500_000, cache_read: 100_000, output: 50_000 }), 0)
})
