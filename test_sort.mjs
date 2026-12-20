/**
 * Sort-order tests for the session table (v1.2.4, 20.12.2026).
 *
 * Run: node --test test_sort.mjs
 *
 * Bug fixed: the `SESSION` header toggled the arrow but the table never
 * reordered — the activity branch returned the server-ordered `rows`
 * unconditionally (both surfaces, desktop plugin.js + web-entry.js).
 *
 * Extracts the `sortedRows` IIFE verbatim out of BOTH surfaces and evaluates
 * it with stubbed inputs, so the two copies can never drift apart.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const files = {
  desktop: readFileSync(new URL('./plugin.js', import.meta.url), 'utf8'),
  web: readFileSync(
    new URL('./backend/plugin_pkg/token-stats/dashboard/web-entry.js', import.meta.url),
    'utf8',
  ),
}

function extractSortedRows(src) {
  const start = src.indexOf('const sortedRows = ')
  assert.ok(start > 0, 'sortedRows assignment not found')
  const exprStart = start + 'const sortedRows = '.length
  let depth = 0
  let i = exprStart
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) { i++; break }
    }
  }
  let expr = src.slice(exprStart, i)
  if (src.slice(i, i + 2) === '()') expr += '()'
  return expr
}

const SORTS = {
  activity: { dir: 'desc', val: r => (r.lastActive == null ? -Infinity : r.lastActive) },
  in: { dir: 'desc', val: r => r.u.input || 0 },
  cached: { dir: 'desc', val: r => r.u.cache_read || 0 },
  out: { dir: 'desc', val: r => r.u.output || 0 },
  cost: { dir: 'desc', val: r => (r.cost != null ? r.cost : -Infinity) },
}

const mk = (id, lastActive, input = 0, cost = 0) => ({
  id,
  lastActive,
  cost,
  u: { input, cache_read: 0, output: 0 },
})

// Server order = activity desc, live-only (lastActive null) appended last.
const rows = [
  mk('d', 3000, 10, 4),
  mk('b', 2000, 30, 1),
  mk('a', 1000, 20, 2),
  mk('live', null, 50, 3),
]

function run(srcKind) {
  const expr = extractSortedRows(files[srcKind])
  const keyArg = srcKind === 'desktop' ? 'curSort' : 'sortBy'
  const dirArg = srcKind === 'desktop' ? 'curDir' : 'sortDir'
  // The IIFE closes over `rows`, the sort key + direction and SORTS. The two
  // surfaces name those locals differently (curSort/curDir vs sortBy/sortDir).
  const body = `return (${expr})`
  const fn = new Function('rows', 'SORTS', keyArg, dirArg, body)
  return (key, dir) => fn(rows, SORTS, key, dir).map(r => r.id)
}

for (const kind of ['desktop', 'web']) {
  test(`${kind}: activity desc keeps server order (default)`, () => {
    assert.deepEqual(run(kind)('activity', 'desc'), ['d', 'b', 'a', 'live'])
  })

  test(`${kind}: activity asc reorders (SESSION header click) — untimed stays last`, () => {
    assert.deepEqual(run(kind)('activity', 'asc'), ['a', 'b', 'd', 'live'])
  })

  test(`${kind}: numeric sorts flip with the direction`, () => {
    assert.deepEqual(run(kind)('in', 'desc'), ['live', 'b', 'a', 'd'])
    assert.deepEqual(run(kind)('in', 'asc'), ['d', 'a', 'b', 'live'])
    assert.deepEqual(run(kind)('cost', 'desc'), ['d', 'live', 'a', 'b'])
  })
}

test('drift-guard: both surfaces produce identical order for every sort key', () => {
  const d = run('desktop')
  const w = run('web')
  for (const key of Object.keys(SORTS)) {
    for (const dir of ['asc', 'desc']) {
      assert.deepEqual(d(key, dir), w(key, dir), `drift on ${key} ${dir}`)
    }
  }
})
