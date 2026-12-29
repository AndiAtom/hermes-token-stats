# Usage

## Feature details

**Statusbar chip** (live readout of the focused session):
- 🪙 **Tokens** — session lifetime total (input/cached/output in tooltip)
- ⚡ **Cache** — prompt-cache hit rate (from `cache_read` / prompt tokens)
- 📊 **Context** — context window fill % (amber ≥75%, red ≥90%), merged from
  `session.context_breakdown` RPC so resumed sessions show a value too
- 💰 **Cost** — client-side EUR estimate (USD table × 0.85), 2 decimals;
  `null` (no display) for unpriced models — never a fabricated number
- 🔁 **API-Calls** — lifetime provider request count

**Language & Currency (v5.0.x)** — toggleable in TWO places: the chip menu
AND a row in the pane header (same controls, always in sync) — language
(DE / EN / FR / NL / IT) and currency (€ / $):

- **UI language**: EN is the default; all UI strings (empty states,
  tooltips, day labels, footer, breakdown lists) follow the selection.
  Technical terms (Tokens, Cache, Input, Output, Calls, Ledger,
  Known-Ledger, Subagent, Aux-Tasks) stay untranslated by convention.
  Number and date formatting follows the active language's locale
  (`Intl` — e.g. German `1,50 €` vs. English `$1.50`).
- **Currency**: EUR (default) or USD. Cost estimates are computed in USD
  (list prices) and converted for display — USD renders directly as
  `$X.XX`, EUR via the fixed EUR rate (USD × 0.85, Mistral's own GLM
  listing: $1.40 ↔ €1.19); tooltips show the USD parenthetical in EUR
  mode only.
- Both settings persist via `localStorage` (`token-stats:lang` /
  `token-stats:currency`) on the desktop pane and the web dashboard pane
  alike (same keys — one preference per browser/machine).
- **Further languages**: open an issue with the *Language request*
  template — a new language is a dictionary addition, no UI code.

**Region (EU endpoint) toggle (v5.1.x)** — 🌐/EU segmented buttons in the
aggregate summary box (directly before the TOTAL label) and in the chip
menu; same atom on both surfaces:

- **🌐 Global (default)**: PAYG-equivalent costs at Mistral's global list
  prices (api.mistral.ai).
- **EU**: the premium of Mistral's dedicated EU endpoint
  (api.eu.mistral.ai) — a flat **1.1×** on all token prices (input,
  cache-read, output), matching Mistral's EU data-residency pricing.
- The factor applies at the single pricing choke point, so chip, summary,
  histogram €-metric, day separators and all breakdown lists flip
  together. Unpriced rows stay `—`, free models stay `0,00 €` — the
  factor never fabricates a price.
- Persisted like language/currency (`token-stats:region`), same key on
  desktop and web.

Every metric is toggleable via a click menu on the chip (popover, ●/○ state);
the selection persists via `ctx.storage` (`hermes.plugin.token-stats.chipShow`)
across app restarts. At least one metric stays visible — hiding all is blocked.

**Stats page** (route `/token-stats`, **Token Stats** row in the leftmost
rail/sidebar since v1.3.0 — was a docked `panes` tile before): per-window
token history for all sessions —
known-ledger data via `ctx.rest` (very old Hermes installs without plugin
backend support fall back to live-only). Since v4.4:
- **Calendar range presets**: 1d (today), 5d (Mon–Fri workweek), 7d (calendar
  week), 30d (running month), ∞ — buttons in the pane header, with the
  language + currency toggle row underneath (v5.0.1+)
- **Grand-total summary** aligned to the table columns, with a ⚡ cache-hit
  bar (share of prompt tokens served from cache)
- **Mini histogram**: tokens per day over the window (skipped on 1d — a
  single bar carries no information), with a 🪙/€ toggle switching bar
  heights between daily tokens and daily estimated PAYG-equivalent cost
- **Collapsible day groups** with per-day totals; today expanded by default
- **Per-model, per-subagent and per-aux-task breakdown lists** (footer
  toggles, bottom-pinned, with relative size bars; aux tasks = auxiliary
  API calls like background review, compression, vision, title generation;
  expanded by default on wide screens, collapsed below 640px)
- **Drag-resizable columns**: grab the right edge of any header cell
  (except the last) — widths persist across app restarts via
  `ctx.storage` (`hermes.plugin.token-stats.colWidths`)
- Sortable columns (activity/input/⚡/out/cost), focused session
  highlighted with the accent left border, `⚠` marks ledger-recorded
  DB resets (anomaly events), `●` live-only sessions, `≈` on totals =
  unpriced rows excluded, `—` = missing values

**Settings view (v1.2.0)** — ⚙ in the pane header swaps the body for a
settings page; ← returns to the stats. Desktop pane and web dashboard
alike:

- **Language / currency / region / sort** — the full controls driving
  the SAME atoms/holders the chip menu and the pane header rows use:
  one change, every surface follows (the chip menu stays as the
  compact mirror, unchanged). The sort setting mirrors the column
  headers — clicking a table column still flips the same state.
- **30d cycle start** (v1.2.3) — the 30d window anchors to a
  configurable day of month (1–28, default 1st = calendar month), so it
  can mirror your provider's billing cycle instead of the calendar:
  pick your billing day and the 30d preset, summary, histogram and
  footer follow it — before the start day, the cycle spans back to
  that day last month. Days 29–31 are rejected on purpose (February
  never has them — the settings page says so right below the
  selector). Persists per surface via localStorage, like
  language/currency/region.
- **Backend control** — last poll time, a live 1 s countdown to the
  next poll, a *Poll now* trigger (takes effect within ~1 s) and
  polling-rate presets (15 s … 5 min). Daemon unreachable → the
  section says so instead of silently freezing; the gateway↔daemon
  control channel is two files in the ledger base (`poll_now`,
  `poll_interval`) — no daemon restart needed to trigger or re-rate.

<a href="pane-example.png" target="_blank" rel="noopener">
  <img src="pane-example.png" width="300" alt="Live screenshot of the pane (all-time window): aggregate summary with 🌐/EU region toggle, cache-hit bar, daily histogram, collapsible day groups, model/subagent/aux breakdowns — click to enlarge" />
</a>

*Live installation, all-time window (session titles redacted) — click the
thumbnail to view it full-size. The footer counts aggregate over the active
window: 717 sessions, 18 models, 18 subagents, 5 aux tasks.*

*Example rendering with sample data (Nord theme): language + currency
toggles (EN / € active), calendar range presets*
(1d/5d/7d/30d/∞, 30d active), region toggle (🌐/EU) in the grand-total
summary box, grand-total summary aligned to the table
columns, ⚡ cache-hit bar, mini histogram (tokens per day over the window),
collapsible day-group separator rows with per-day totals, focused session
highlighted with the accent left border. `●` marks a live-only session, `⚠`
a ledger-recorded DB reset, `≈` on totals indicates unpriced rows excluded,
`—` marks missing values (unpriced model / no cache). The footer toggles
open the per-model, per-subagent and per-aux-task breakdown lists
(bottom-pinned, relative size bars, per-row estimated cost — `—` when a
model has no price, `≈` when unpriced rows were excluded from the row's
estimate).*

A pixel-perfect reference render with sample data lives at
[pane-mockup-v1.0.0.png](pane-mockup-v1.0.0.png) — generated from
`pane-mockup.html`, a standalone 1:1 mockup of the pane's render logic
(sample data, Nord theme): language + currency toggles, region toggle in the
summary box, cache-hit bar, histogram, day groups, breakdown lists with
relative size bars. Regenerate after layout changes: render the HTML in a
browser at 380px width, device pixel ratio 2, capture the `#pane` element.

## Web dashboard pane

The repo also ships a **web port of the pane** (`web-entry.js`,
served by the Hermes web dashboard — the same gateway process that runs the
known-ledger backend). It renders as a dashboard page at `/token-stats`:

- Same data source (ledger backend over HTTP, 30 s polling — the web UI has
  no `session.usage` event stream, so there is no live overlay; the daemon
  poll interval is the floor)
- Same pricing table, cost estimation, calendar windows and aggregation
  logic as the desktop pane — both are kept in lockstep, the desktop plugin
  is the reference implementation
- Same breakdown lists (models, subagents, aux tasks), histogram and
  drag-resizable columns; the statusbar chip and the focused-session
  breakdown overlay are desktop-only
- Language and currency toggles in the pane header (since web.1; the
  histogram's cost-metric icon follows the currency since web.2),
  persisted with the same `localStorage` keys as the desktop
- Region (EU endpoint) toggle in the summary box before the Total label
  (since web.3 / v5.1.1-web.1), same pricing factor and `localStorage`
  key as the desktop
- Settings + backend control section (v1.2.0) — the same settings page
  as the desktop pane (language / currency / region / sort on the same
  `localStorage` keys); the browser talks to the control routes with
  proper POST/PUT — no compat verbs needed here

No separate install: it deploys with the backend (`backend/install.sh`),
then the dashboard serves it automatically.

## CLI: the `/tokenstats` command

For pure CLI users — no desktop app, no dashboard — `/tokenstats` reports the
same numbers from the prompt:

```
/tokenstats                 last 7 days (default)
/tokenstats 1d              today          (also 5d, 7d, 30d, all)
/tokenstats yesterday       yesterday only (local calendar day)
/tokenstats date 2026-12-23 one local calendar day (today|yesterday|YYYY-MM-DD)
/tokenstats since 2026-12-20 [until 2026-12-23]
                            inclusive local dates (omit until for an open end)
/tokenstats models          per-model breakdown for the window
/tokenstats session         the session you are in — the CLI twin of the chip
/tokenstats session ID|"TITLE"
                            one specific session by id/prefix or quoted title
/tokenstats profile trading read another ledger profile
/tokenstats --help          usage text
```

Sample:

```
Token Stats — all time (profile: default)
──────────────────────────────────────────────
  sessions     32
  input        26.11M
  cached       209.94M  (88.9% hit)
  output       741.4k
  tokens       236.79M
  api calls    2411
  cost         ≈$4.09
──────────────────────────────────────────────
  model                      tokens calls     cost
  deepseek-v4-1-flash-1017  163.93M  1892    $4.09
  gpt-6.1-sol                31.17M   191        —
  ≈ unpriced models excluded from the cost total
  ledger heartbeat: 3m ago
```

`/tokenstats` is a **native Hermes plugin** (`backend/plugin_pkg/tokenstats/`
— plugin id `tokenstats`, named `usage` until v1.1.6), not a
desktop plugin: it opens `ledger.db` read-only and formats text, so it
works in the CLI where there is no React host. It needs the ledger daemon
running (installed by `install.sh`) — without it the command says so and
points at `install.sh`.

Windows are calendar-based like the pane's presets — `1d` since local
midnight, `yesterday` that local calendar day, `5d` this workweek
(Mon 00:00), `30d` this calendar month, plus `all`; `7d` (the default) is
the one rolling preset. Explicit dates go through `date today|yesterday|YYYY-MM-DD`
or `since DATE [until DATE]` (inclusive local days; an omitted bound stays
open). Attribution uses real session activity (`last_activity_at` from
`state.db`, falling back to the ledger's `first_seen`) — **not** the ledger's
`last_poll`, which the daemon only advances when a counter moves, so for a
quiet session it is neither last activity nor last poll. Because the ledger
stores cumulative counters per session row, attribution is per session: a
session counts on the local day of its last activity, not per message — a
session spanning midnight lands on its last-activity day.

**Prices** ship as `prices.json` next to the plugin, **generated from
`plugin.js`** by `scripts/gen_prices_usage.py` — the same `PRICES` /
`PRICES_OPENROUTER` / `PRICES_OPENCODE_GO` tables the chip and pane use, so
there is no second copy to drift. Regenerate after changing a price
(`python3 scripts/gen_prices_usage.py`); a test fails if the two disagree.
Resolution order matches the clients (`PRICES_PROVIDER[provider][model]` →
`PRICES[model]` → `—`), and Nous is aliased to the OpenRouter catalog the
way `plugin.js` does. Unpriced models print `—` and are excluded from the
total (`≈` prefix) rather than contributing a fabricated number.
Since `v1.1.4` the OpenCode Console / Go catalog prices through
`PRICES_PROVIDER['opencode-go']` — catalog details, sale notes and the
change history live in
[docs/pricing-opencode-go.md ](pricing-opencode-go.md).

Costs are **USD list price with the EUR mirror in parentheses** —
`$0.50 (€0.43)` — using the same `EUR_RATE` list-price constant the desktop
plugin uses, read from the generated `prices.json`, so CLI and pane are
consistent. The pane's user overrides (`prices.json`
overrides / the backend `/prices` route), the EU ×1.1 region factor and the
currency *display toggle* are UI-only and are *not* applied here, so a user
on default EUR display will see a number that differs by the region factor.
If the price table cannot be found at all, cost shows `—` instead of a
guess.

### Agent tool: `token_stats`

The same native plugin also registers an agent-callable tool, `token_stats`
(toolset `token_stats`), so the agent can answer usage and cost questions in
natural language — *"how many tokens did I use today?"*, *"what did this week
cost?"*, *"how many tokens did session local-4182ef use?"* — on every surface
that has an agent loop: Hermes Desktop, the WebApp, CLI/TUI, messaging
gateways, and the official Hermes Mobile app's chat (a native client that does
not render desktop plugin panes, so the tool is the way to get token stats in
mobile chats). No desktop app or dashboard required.

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `window` | string | `7d` | named presets: `1d` (today since local midnight), `yesterday`, `5d` (this workweek, Mon 00:00), `7d` (rolling last 7 days), `30d` (this calendar month), `all` (whole ledger). Ignored when `session` is `true` or a `date`/`since`/`until` range is given |
| `date` | string | — | single local calendar day: `today`, `yesterday`, or `YYYY-MM-DD`; overrides `window` and `since`/`until` |
| `since` | string | — | first local calendar day included (`today`/`yesterday`/`YYYY-MM-DD`); alone runs open-ended through now, with `until` closes the range |
| `until` | string | — | last local calendar day included (`today`/`yesterday`/`YYYY-MM-DD`, whole day counts); alone runs from the ledger start through that day |
| `models` | boolean | `false` | include the per-model breakdown for the window |
| `sort_by_cost` | boolean | `false` | sort the model breakdown by cost descending; implies `models` |
| `session` | boolean | `false` | current session only — Hermes injects the `session_id`; the agent cannot pass an arbitrary session id; ignored when `session_id`/`session_name` is given |
| `session_id` | string | — | look up one specific session by full id or unique id prefix (e.g. `local-4182ef`); overrides `window`/`date`/`since`/`until` and `session`; ambiguous prefixes return candidate ids |
| `session_name` | string | — | look up one specific session by title/name (case-insensitive: exact match first, else substring); ambiguous matches return candidate ids/titles — retry with `session_id` |
| `profile` | string | `default` | ledger profile directory name |

Example:

```
> how many tokens did I use yesterday?

token_stats {"date": "yesterday"}
```

Session lookup takes an id or unique prefix via `session_id`, or a title via
`session_name` (exact case-insensitive title/display name first, then
substring). Ambiguous matches list candidates instead of guessing; sessions
that exist only in the ledger (state.db row gone) resolve by id as well.

The returned text is the same `/tokenstats` block shown above — USD list price
with the EUR mirror in parentheses, unpriced rows `—`, total `≈`. Same
read-only `ledger.db` (`mode=ro`) path, same semantics as the command (no user
price overrides, region factor or currency toggle); both share one parser, so
tool and command cannot disagree. Attribution is per session: a session counts
on the local calendar day of its last activity (state.db `last_activity_at`,
fallback ledger `first_seen`), not per message — a session spanning midnight
counts on its last-activity day.

It needs the same ledger daemon and the same `tokenstats` plugin enablement as
the command. If the plugin files were updated while the plugin was enabled,
restart or reload the gateway so the new tool registers. The `/tokenstats`
slash command accepts the same `yesterday`/`date`/`since`/`until` arguments.

Installed and enabled automatically by the full-stack installer
(*Install* → Full stack): it deploys `~/.hermes/plugins/tokenstats/` and
adds the `tokenstats` entry to `plugins.enabled` — existing installs from
v1.1.5 and earlier are migrated in place (config entry swapped, legacy
`usage/` dir removed). The plugin id is `tokenstats`; only if you disabled
it manually:

```bash
hermes plugins enable tokenstats
```

## Hermes WebApp (first-class since v1.3.0)

Since Hermes v0.22.6 the gateway can also serve the **WebApp** — the full
desktop bundle in the browser (gateway port 9120), a third surface next to
the packaged desktop app and the web dashboard. Since v1.3.0 the WebApp is
a first-class surface built against the Hermes v1.0.0 redesign:

- **Full page, not a docked pane:** the table mounts at `/token-stats`
  with a **Token Stats** row in the leftmost rail/sidebar (and its own
  rail glyph — open book + rising step line, drawn on the redesign's
  pixelarticons grid). The same page answers in the desktop app; the old
  fixed-380px right pane is gone.
- **Statusbar chip:** renders where the shell shows statusbar items (in
  the redesign: the rail's System popover, Advanced mode).
- **Mobile-aware defaults:** below 640 px (phone / narrow browser) the
  Models / Sub-Agents / Aux-Tasks breakdowns start collapsed so the
  session table stays on screen; wide screens start expanded. The footer
  links toggle either way (state stays session-local).

Install via the installer's client-only mode (on the Hermes host):

```bash
# on the machine running the gateway (the Hermes host):
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --client-only --yes
# or from a checkout: plugin.js → ~/.hermes/desktop-plugins/token-stats/
# then reload the WebApp in the browser
```

Unlike the packaged desktop app — which loads plugins from **its own**
disk, so a remote copy does nothing — the WebApp loads desktop plugins
from the **gateway host's** `~/.hermes/desktop-plugins/`. Installing on
the Hermes host is all it takes; the ledger backend answers on the same
host, so `ctx.rest` works unchanged.

## Data flow (known / live / max)

```
token-stats-ledger daemon ──15s read-only poll──▶ ~/.hermes/state.db
        │  delta engine: known = monotonic, never drops
        ▼
~/.token-stats-ledger/<profile>/ledger.db
(the daemon's `LEDGER_BASE` default; the path in the data-flow diagram is
that daemon's own default, override via `LEDGER_BASE` env).
        │  plugin backend (ctx.rest namespace /api/plugins/token-stats/)
        ▼
plugin.js  ├─ Chip:  known (usePersistedUsage) ──┐
           │                                       ├─ max(live, known) per field
           ├─ Pane:  known (HistoryQuery)          │
           └─ Live overlay: session.usage events ──┘
Fallback chain per query: ctx.rest ledger → live only
(v1.0.0: the usage.history RPC hop was removed with the retired gateway
hooks; plugin.js retains a silent legacy attempt for old Hermes installs)
```

`known` counters survive compression resets and rewinds (the ledger
re-baselines instead of dropping); the ⚠ marker in the pane flags sessions
with a recorded DB-reset anomaly.

## Known pitfalls (encoded in blood)

- The plugin loader scans for imports with a **regex over raw source** — a
  `from "word"` pattern inside a COMMENT or string literal fails the load with
  `unsupported import: <word>`. Never write import-looking prose in comments.
- **Never short-circuit hooks**: `useValue(a) || useValue(b)` changes the hook
  count between renders → React throws "Rendered more hooks than during the
  previous render" → the chip degrades to the ⚠ `token-stats:chip` fallback
  until clicked. Call both hooks, combine the values.
- Resumed sessions report no `context_*` fields in the streamed usage; merge the
  `session.context_breakdown` RPC over it (what core's statusbar gauge does).
