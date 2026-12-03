/**
 * Tests for the monthly-cycle window logic (v1.2.3).
 *
 * Run: node --test test_window.mjs
 * (stdlib node:test — same safe new Function() extraction pattern as
 * test_prices.mjs / test_i18n.mjs: slices of our own repo files only.)
 *
 * Covers:
 *  - windowFor('month') cycle anchoring: default (start=1) reproduces
 *    the pre-v1.2.3 calendar month EXACTLY (regression), custom start
 *    days before/after today's date, February-short months, year roll-over
 *  - DRIFT-GUARD: the desktop (plugin.js, MONTH_START atom) and web
 *    (web-entry.js, _monthStart holder) windowFor copies are behaviorally
 *    identical — every case runs against BOTH implementations
 *  - day/week presets unchanged (slice sanity + contract stability)
 *  - initLSNum validation (in-range pass-through, out-of-range/NaN/garbage
 *    → fallback, unavailable localStorage → fallback)
 *  - setMonthStart rejects out-of-range values and writes through in-range
 *  - i18n: settingsCycle/cycleStartTip exist in all 5 languages on BOTH
 *    surfaces
 *
 * Time is controlled by shadowing the `Date` binding (the eval'd slices
 * only ever call `new Date()` / `new Date(y, mo, d)`), so every case is
 * deterministic and timezone-safe (expected values are computed with the
 * REAL local-time Date, same as windowFor does).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pluginSrc = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8')
const webSrc = readFileSync(
  new URL('./backend/plugin_pkg/token-stats/dashboard/web-entry.js', import.meta.url), 'utf8')

const RealDate = Date

// ── Extraction ────────────────────────────────────────────────────────
// plugin.js is top-level (no extra indent): sections end with '\n}' /
// '\n]'. web-entry.js lives inside a 2-space closure: sections end with
// '\n  }' / '\n  ]'.
const sliceFrom = (src, marker, closeWith) => {
  const i = src.indexOf(marker)
  assert.ok(i > 0, `marker not found: ${marker}`)
  const end = src.indexOf(closeWith, i)
  assert.ok(end > i, `closing ${JSON.stringify(closeWith)} not found: ${marker}`)
  return src.slice(i, end + closeWith.length)
}

const rpSlice = sliceFrom(pluginSrc, 'const RANGE_PRESETS =', '\n]')
const wfSlice = sliceFrom(pluginSrc, 'function windowFor(', '\n}')
const ilnSlice = sliceFrom(pluginSrc, 'function initLSNum(', '\n}')
const smsSlice = sliceFrom(pluginSrc, 'function setMonthStart(', '\n}')

const wRpSlice = sliceFrom(webSrc, 'const RANGE_PRESETS =', '\n  ]')
const wWfSlice = sliceFrom(webSrc, 'function windowFor(', '\n  }')
const wIlnSlice = sliceFrom(webSrc, 'function initLSNum(', '\n  }')

// ── Implementations under test ────────────────────────────────────────
// FakeDate: no-arg construction → the fixed "now" (local time); with
// args → a real Date (windowFor does its own month arithmetic there).
const makeFakeDate = (y, mo, d) => {
  const fixed = new RealDate(y, mo, d, 12, 0, 0).getTime()
  return class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])) }
    static now() { return fixed }
  }
}

// Desktop windowFor: reads the MONTH_START atom.
const desktopWindowFor = (monthStart, y, mo, d) => new Function('MONTH_START', 'Date', `'use strict';
    ${rpSlice}
    ${wfSlice}
    return windowFor;
  `)({ get: () => monthStart }, makeFakeDate(y, mo, d))

// Web windowFor: reads the _monthStart module holder.
const webWindowFor = (monthStart, y, mo, d) => new Function('_monthStart', 'Date', `'use strict';
    ${wRpSlice}
    ${wWfSlice}
    return windowFor;
  `)(monthStart, makeFakeDate(y, mo, d))

// ── Cycle cases ───────────────────────────────────────────────────────
// [monthStart, now(y, mo, d)] → expected cycle since(y, mo, d), months
// 0-based like Date. Every case must hold on BOTH surfaces.
const CASES = [
  // start=1 → the pre-v1.2.3 calendar month, byte-for-byte (regression)
  [1, 2026, 11, 3, 2026, 11, 1],
  [1, 2026, 0, 31, 2026, 0, 1],
  // custom start, today BEFORE the start day → cycle began LAST month
  [15, 2026, 11, 3, 2026, 10, 15],
  // today ON the start day → this month (d < ms is false on the day itself)
  [15, 2026, 11, 15, 2026, 11, 15],
  // month END, still inside the cycle that began on the 15th
  [15, 2026, 11, 31, 2026, 11, 15],
  // start=28 + February 20th → the cycle began Jan 28 (Feb 28 not reached)
  [28, 2026, 1, 20, 2026, 0, 28],
  // start=28, ON Feb 28 (exists even in short months)
  [28, 2026, 1, 28, 2026, 1, 28],
  // year roll-over: Jan 5th, cycle began Dec 15th LAST YEAR
  [15, 2027, 0, 5, 2026, 11, 15],
]

test("windowFor('month'): cycle anchor matches on BOTH surfaces (drift-guard)", () => {
  for (const [ms, y, mo, d, ey, emo, ed] of CASES) {
    const expected = Math.floor(new RealDate(ey, emo, ed).getTime() / 1000)
    const desk = desktopWindowFor(ms, y, mo, d)('month')
    assert.equal(desk.since, expected,
      `desktop ms=${ms} now=${y}-${mo + 1}-${d}`)
    assert.equal(desk.until, 0, 'month stays open-ended')
    assert.equal(desk.rollingDays, 30, 'legacy-RPC rollingDays approximation unchanged')
    const web = webWindowFor(ms, y, mo, d)('month')
    assert.equal(web.since, expected,
      `web ms=${ms} now=${y}-${mo + 1}-${d}`)
    assert.equal(web.until, 0, 'web month stays open-ended')
  }
})

test("windowFor default (start=1) reproduces the v1.2.2 calendar month exactly", () => {
  // Same fixed date as the first regression case, spelled out: this is
  // the guarantee the release notes will lean on — nobody's window
  // moves unless they touch the new setting.
  const win = desktopWindowFor(1, 2026, 11, 3)('month')
  assert.equal(win.since, Math.floor(new RealDate(2026, 11, 1).getTime() / 1000))
  const web = webWindowFor(1, 2026, 11, 3)('month')
  assert.equal(web.since, win.since)
})

test("day/week presets unchanged by the v1.2.3 edit (slice sanity)", () => {
  const y = 2026, mo = 11, d = 3 // Thursday
  const desk = desktopWindowFor(1, y, mo, d)
  const web = webWindowFor(1, y, mo, d)
  const daySince = Math.floor(new RealDate(y, mo, d).getTime() / 1000)
  assert.equal(desk('day').since, daySince)
  assert.equal(web('day').since, daySince)
  const weekSince = Math.floor(new RealDate(y, mo, d - 3).getTime() / 1000) // Mon
  assert.equal(desk('week').since, weekSince)
  assert.equal(web('week').since, weekSince)
})

// ── initLSNum ─────────────────────────────────────────────────────────

const buildInitLSNum = (slice, localStorage) =>
  new Function('localStorage', `'use strict';
    ${slice}
    return initLSNum;
  `)(localStorage)

test('initLSNum: valid values pass through on BOTH surfaces', () => {
  for (const [name, slice] of [['desktop', ilnSlice], ['web', wIlnSlice]]) {
    const store = { 'token-stats:month_start': '15' }
    const ls = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }
    const f = buildInitLSNum(slice, ls)
    assert.equal(f('token-stats:month_start', 1, 28, 1), 15, name)
    assert.equal(f('token-stats:month_start', 1, 28, 1), 15, `${name} idempotent`)
  }
})

test('initLSNum: out-of-range / NaN / garbage / missing → fallback, both surfaces', () => {
  const bad = ['0', '29', '-3', 'abc', '', null, undefined, '999999999999999999999999']
  for (const [name, slice] of [['desktop', ilnSlice], ['web', wIlnSlice]]) {
    for (const v of bad) {
      const ls = { getItem: () => v, setItem: () => {} }
      assert.equal(buildInitLSNum(slice, ls)('k', 1, 28, 1), 1,
        `${name}: stored ${JSON.stringify(v)} must fall back`)
    }
    const ls = { getItem: () => { throw new Error('no localStorage') }, setItem: () => {} }
    assert.equal(buildInitLSNum(slice, ls)('k', 1, 28, 1), 1, `${name}: private mode`)
    // parseInt truncates fractionals — '15.7' (hand-edited store) reads
    // as day 15, which is in range, so no fallback fires. Documented
    // leniency, not an error: the UI only ever writes whole days.
    const frac = { getItem: () => '15.7', setItem: () => {} }
    assert.equal(buildInitLSNum(slice, frac)('k', 1, 28, 1), 15,
      `${name}: fractional hand-edit truncates to the valid day`)
  }
})

// ── setMonthStart (desktop; the web twin is the inline setter) ────────

test('setMonthStart: in-range writes through, out-of-range is a no-op', () => {
  const writes = []
  const MONTH_START = { get: () => 1, set: (v) => writes.push(['atom', v]) }
  const lsSet = (k, v) => writes.push(['ls', k, v])
  const fn = new Function('MONTH_START', 'lsSet', `'use strict';
    ${smsSlice}
    return setMonthStart;
  `)(MONTH_START, lsSet)
  fn(15)
  fn(1)
  fn(28)
  fn(0)      // below range
  fn(29)     // above range
  fn(1.5)    // fractional
  fn('15')   // string form of a valid day — still rejected (type-strict)
  assert.deepEqual(writes, [
    ['atom', 15], ['ls', 'token-stats:month_start', '15'],
    ['atom', 1], ['ls', 'token-stats:month_start', '1'],
    ['atom', 28], ['ls', 'token-stats:month_start', '28'],
  ])
})

// ── i18n surface parity for the new keys ──────────────────────────────

test('settingsCycle/cycleStartTip/cycleStartWhy exist in all 5 languages on BOTH surfaces', () => {
  for (const [name, src] of [['desktop', pluginSrc], ['web', webSrc]]) {
    assert.equal((src.match(/settingsCycle:/g) || []).length, 5,
      `${name}: settingsCycle × 5 languages`)
    assert.equal((src.match(/cycleStartTip:/g) || []).length, 5,
      `${name}: cycleStartTip × 5 languages`)
    assert.equal((src.match(/cycleStartWhy:/g) || []).length, 5,
      `${name}: cycleStartWhy × 5 languages`)
    // the stale "from the 1st" month tip must be gone everywhere
    assert.ok(!/range_tip_month: '(Current month|Laufender Monat|Mois en cours|Lopende maand|Mese corrente)/.test(src),
      `${name}: range_tip_month must describe the configurable cycle`)
  }
})
