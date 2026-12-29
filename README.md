![Token Stats — title banner](docs/banner.png)

# hermes-token-stats

> [!NOTE]
> **Merged monorepo (v1.0.0).** This repository is the single home of the
> token-stats project:
>
> | Path | What |
> |---|---|
> | `plugin.js` | **Desktop plugin** — statusbar chip + stats page (runs in the Hermes desktop app and the Hermes WebApp) |
> | `backend/` | **Backend stack** — known-ledger daemon (systemd), plugin backend routes (`/api/plugins/token-stats/`), web dashboard pane entry, installer |
> | `docs/`, `test_*.mjs`, `backend/test_*.py` | Mockup, pricing/i18n tests, backend test suites |
>
> The former backend repo `hermes-usage-history-rpc` was merged in via an
> unrelated-history merge (its full commit history is preserved) and is
> **archived**. Versions are unified since v1.0.0: one version number for
> repo, plugin, web entry and backend — the client `v5.x` line and the
> backend `v0.x` line both ended with the merge.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/token-stats-icon-halftone-dark.png" />
    <img src="docs/token-stats-icon-halftone-light.png" width="96" alt="Token Stats icon — open book with a rising trend line, rendered as halftone dots on cream paper" />
  </picture>
</p>

Hermes Desktop plugin: statusbar chip + stats page for per-session token usage.

The left-rail glyph (the plugin's nav row in the desktop app and the
WebApp) is a pixelarticons-style redraw of the README motif — open book
with a rising step line: `docs/token-stats-nav-icon.svg`.

## Features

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

<a href="docs/pane-example.png" target="_blank" rel="noopener">
  <img src="docs/pane-example.png" width="300" alt="Live screenshot of the pane (all-time window): aggregate summary with 🌐/EU region toggle, cache-hit bar, daily histogram, collapsible day groups, model/subagent/aux breakdowns — click to enlarge" />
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
[docs/pane-mockup-v1.0.0.png](docs/pane-mockup-v1.0.0.png) — generated from
`docs/pane-mockup.html`, a standalone 1:1 mockup of the pane's render logic
(sample data, Nord theme): language + currency toggles, region toggle in the
summary box, cache-hit bar, histogram, day groups, breakdown lists with
relative size bars. Regenerate after layout changes: render the HTML in a
browser at 380px width, device pixel ratio 2, capture the `#pane` element.

## Data availability — mid-month installs

> [!IMPORTANT]
> **The ledger records from its first start — it does not backfill.**
> The daemon polls live and accumulates; it never imports historical
> usage that predates its installation. Every view is affected — there
> is no view whose numbers are complete from day one:
>
> - **Calendar presets (1d / 5d / 7d / 30d / ∞)**: a window is only
>   complete where it lies entirely after the ledger's first start.
>   The `30d` running-month view becomes fully trustworthy only once
>   a **month boundary has passed since the ledger's first start**;
>   installed mid-month (e.g. Oct 15), the early days of the window
>   are absent or undercounted. The `∞` view shows the same leading
>   gap until the ledger has run long enough; `1d/5d/7d` recover
>   first — as soon as their window lies entirely after the install.
> - **Summary totals & costs**: exact for the ledger-covered portion
>   of a window, undercounted for the days before it.
> - **Per-session lifetime totals** in the sessions table: the first
>   poll baselines `known = live` (current `state.db` values), so
>   pre-ledger sessions start with their values as of the install —
>   usage from before the install that survived in `state.db` is
>   included, but usage that `state.db` already lost to
>   compression resets before the ledger existed is not.

## Install

Two ways — pick what you need. Both come from the same one-liner:

```bash
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- [MODE] [--yes]
```

### Full stack (default) — chip + pane WITH history

Installs the **known-ledger backend** (plugin backend routes under
`/api/plugins/token-stats/`, incl. the custom-prices store), the
**ledger daemon** (systemd unit, polls `state.db` read-only every 15 s,
monotonic counters that survive compression resets), the **web dashboard
pane**, and the **desktop plugin file**. This is what the feature set in
this README assumes — without the backend the pane degrades to live-only
sessions (marked `live only`, no history, no custom prices via the
backend route).

```bash
# on the machine running the dashboard (port 9119):
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --yes

# or from a checkout:
( cd backend && ./install.sh )
```

The installer is idempotent — re-run any time (e.g. after a `git pull`).
A preflight checks every path and prerequisite before touching anything;
`--doctor` runs the check alone. Non-root installs get a systemd **user
unit** automatically (no sudo needed).

Then in the desktop app: ⌘K → **Reload desktop plugins**.

### Client-only (`--client-only`) — chip + live pane, zero server-side setup

Installs just the desktop plugin file
(`plugin.js → ~/.hermes/desktop-plugins/token-stats/`). No backend, no
daemon, no config edit, no dashboard restart. The pane then shows
live-only data (no session history). Manual custom prices still work —
drop a `prices.json` next to the plugin file.

```bash
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --client-only --yes
```

Want history later? Re-run without `--client-only` on the machine
running the dashboard.

### Useful flags

| Flag | Effect |
|---|---|
| `--client-only` | desktop plugin file only (see above) |
| `--with-consumers` | writes the optional consumer-tracking template to `<LEDGER_BASE>/consumers.json` (only if absent) — see [Consumer tracking](#consumer-tracking-optional-v150) |
| `--hermes-home <dir>` | Hermes home directory (default `~/.hermes`; wins over the `HERMES_HOME` env) |
| `--yes` / `ASSUME_YES=1` | non-interactive |
| `--doctor` | environment check only, installs nothing |
| `--no-daemon` | backend routes + web entry, but no systemd daemon |

### Environment knobs (security-relevant, v1.2.2)

| Env | Default | Effect |
|---|---|---|
| `REPO_REF` | `main` | piped-install clone ref. **Pin a release tag** (e.g. `REPO_REF=v1.2.2.<date>`) so the curl one-liner clones a reviewed revision instead of a moving `main` |
| `DASHBOARD_HOST` | previous bind, else `127.0.0.1` | bind address for the installer's dashboard relaunch. The relaunch inherits the previously listening process's bind (an existing `0.0.0.0` dashboard stays public — no silent exposure change); only a FRESH start defaults to loopback. Set `0.0.0.0` to expose explicitly |
| `DASHBOARD_PORT` | `9119` | digits-only (validated); drives the restart port probe and smoke check |
| `LEDGER_INTERVAL` | `15` | daemon poll seconds, clamped to 5–3600 |

> **Security note (v1.2.2):** the state-changing control routes
> (`/poll`, `/poll-rate`) accept GET deliberately — the desktop host's
> `ctx.rest` verb support is unverified (the web entry itself uses proper
> POST/PUT). On a standard Hermes deployment the gateway answers
> **401 without a session** for `/api/plugins/token-stats/*`, so these
> mutations are session-gated in practice; the installer's dashboard
> relaunch keeps the inherited or loopback bind (see `DASHBOARD_HOST`
> above). The profile parameter of the ledger read routes is validated
> against the profiles under the ledger base — traversal (`../..`) and
> absolute paths are rejected with 404.

> The desktop app loads plugins from ITS OWN disk — installing on a remote
> gateway host does nothing for a desktop running on another machine;
> install the client part on the desktop's machine, the backend on the
> dashboard's machine. (For the Hermes **WebApp** the desktop plugin runs
> on the gateway host, so there `--client-only` on the host is enough —
> see *Hermes WebApp pane* below.)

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
[docs/pricing-opencode-go.md](docs/pricing-opencode-go.md).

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

## Pricing table

### Custom prices (v1.0.0)

Models missing from the built-in tables (own gateway, unlisted model)
don't have to stay `—`. Two ways to maintain your own prices — both
merge OVER the built-ins (your keys win, unknown keys add; the built-in
tables stay as fallback and stay curated here):

**1. `prices.json` next to the plugin** (desktop):

```json
{
  "prices": {
    "my-gateway/model-x": { "input": 0.5, "cached": 0.05, "output": 1.5 }
  },
  "providerPrices": {
    "mistral": {
      "my-internal-alias": { "input": 0.3, "cached": 0.03, "output": 0.9 }
    }
  }
}
```

Place it at `~/.hermes/desktop-plugins/token-stats/prices.json`. Rates
are USD per 1M tokens; missing rates default to 0.

**2. Backend route** (works for both surfaces):

```bash
curl -X PUT http://<dashboard-host>:9119/api/plugins/token-stats/prices \
  -H 'Content-Type: application/json' \
  -d '{"prices": {"my-gateway/model-x": {"input": 0.5, "cached": 0.05, "output": 1.5}}}'
```

Stored next to the deployed backend; `GET` on the same route reads it
back. The web pane picks it up on reload, the desktop plugin on plugin
reload.

Lookup precedence, most specific first: provider-scoped user →
provider-scoped built-in → model-only user → model-only built-in. The EU
region factor applies to your overrides like to built-ins. Invalid
entries (negative, non-numeric) are dropped silently — check the
browser/devtools console for the `[token-stats]` warning listing them.

> Recommendation: store the **regular list price**, not a temporary sale
> price — the purpose is a pay-as-you-go equivalent over time. Missing a
> built-in price that SHOULD be in the curated tables? Open an issue with
> the *Provider pricing request* template — user overrides are yours,
> the built-ins are everyone's.

`cost_usd` never arrives from the gateway for `custom:` providers
(`billing_mode=unknown`, `estimated_cost_usd` stays 0.0), so the plugin prices
locally. **v4.5.0: provider-aware three-level lookup** — the estimate depends
on WHERE a model ran, not only on its name:

1. `PRICES_PROVIDER[billing_provider][model]` — exact provider match
2. `PRICES[model]` — model-only fallback (provider unknown/other)
3. `null` → pane shows `—` — never a fabricated number

The `billing_provider` comes from the ledger backend (`model_usage` rows carry
their grain's provider; session rows carry state.db's). Provider keys match
**exactly** (`openrouter`, `nous`, `opencode-go`) — `custom:mistral` deliberately
falls through to the model-only path, because a custom provider relay can bill
differently.

Covered providers — the full lists live in their own docs, the README only
tracks the catalog:

| Provider | Table | Full list | Source (verified) |
|---|---|---|---|
| Mistral (La Plateforme) | `PRICES` (51 entries) | [docs/pricing-mistral.md](docs/pricing-mistral.md) | <https://docs.mistral.ai/inference/pricing> (2026-10-28; +deepseek-v4-1-flash-1214 alias 2026-12-14; +deepseek-v4.1-flash Go-ID alias 2026-12-22) |
| OpenRouter | `PRICES_OPENROUTER` (459 curated) | [docs/pricing-openrouter.md](docs/pricing-openrouter.md) | `openrouter.ai/api/v1/models` (generated 2026-10-04) |
| OpenCode Console / Go | `PRICES_OPENCODE_GO` (49 models + 7 helper entries) | [docs/pricing-opencode-go.md](docs/pricing-opencode-go.md) | <https://opencode.ai/console/models> + live API (2026-11-28; re-priced 2026-11-29; +step-5/+hy4-flash 2026-11-30; beam→contributor swap + muse-spark tiers + 'hy4' alias 2026-12-01/02; +glm-5.4 +minimax-m4 2026-12-03; +subq-savant-1.4-free 2026-12-06; +muse-ember-1.1-free 2026-12-09; +deepseek-v4.1-flash-fast 2026-12-16; muse-ember-1.1-free→paid muse-ember-1.1 2026-12-16; +glm-5.3-fast +kimi-k3.1-pro(+fast) 2026-12-20; +9 Go-catalog backfill entries: gpt-5.6-luna, mimo-v2.6-flash/-pro, minimax-m3.1-flash, qwen3.7-plus, qwen3.8-max, qwen4-max, longcat-2.5, iceman-contributor-free 2026-12-20; +kimi-k3.2-flash 2026-12-22; +subq-savant-1.4 +subq-savant-1.5 2026-12-24; +qwen3-embedding-8b embedding helper 2026-12-29) |
| Nous | `PRICES_PROVIDER.nous` | [docs/pricing-openrouter.md](docs/pricing-openrouter.md) | OpenRouter catalog — Nous publishes no machine-readable list |

> **Your provider is missing?** The catalog tables currently cover Mistral,
> OpenRouter, Nous (via the OpenRouter catalog) and OpenCode Console / Go. If
> you run models through another provider and want correct cost estimates,
> **open an issue** — use the *Provider pricing request* template. Provider
> tables are small, exact-match additions are welcome (source must be the
> provider's own price list).

## Consumer tracking (optional, v1.5.0)

Services that run models **outside Hermes** (e.g. a self-hosted
[Hindsight](https://github.com/vectorize-io/hindsight) memory stack) never
touch `state.db` — their usage shows up in no Hermes ledger. Consumer
tracking closes that gap: the ledger daemon optionally pulls the source's
own usage API into a small SQLite ledger next to the per-profile ledgers,
and the pane shows each consumer as its own footer list (**N Consumers**),
built like the aux-task list — relative bars, tokens, estimated cost, and
a per-model tooltip. Click a consumer row to expand its per-model
breakdown (model@provider, tokens, cost). Consumer rows are a **separate
bucket**: they never enter the session list, day groups or `/tokenstats`
— but they **do** count into the pane's summary grand totals (tokens +
cost), because the summary is the window's real spend.

**It is opt-in.** Without a config file the daemon polls nothing and the
backend answers with an empty consumer list — nothing is installed or
configured behind your back (no config → no `consumers.json`, no
`consumers.db`, no list in the pane).

### Setup

1. Write a config next to the ledger databases
   (`<LEDGER_BASE>/consumers.json`, default `~/token-stats-ledger/consumers.json`;
   ENV `TOKEN_STATS_CONSUMERS` overrides the path). `install.sh
   --with-consumers` writes the template for you:

   ```json
   {
     "consumers": [
       {
         "id": "hindsight",
         "name": "Hindsight",
         "type": "hindsight",
         "enabled": true,
         "base_url": "http://192.168.33.250:8888",
         "bank_id": "world-knowledge",
         "api_key": "",
         "provider": "opencode-go"
       }
     ]
   }
   ```

   - `id` — stable key (`[a-z0-9_-]`), `name` — display label, `enabled`
     — `false` keeps the entry but skips it.
   - `type` — source adapter; currently `hindsight`.
   - `base_url` / `bank_id` — the Hindsight API base and bank to read.
   - `api_key` — optional bearer token. Config transport only: the
     backend never returns `base_url` or `api_key` over the API.
   - `provider` — optional billing-provider override for the price lookup.
     A source's own `provider` field is often just the wire adapter
     (`openai` for an OpenAI-compatible endpoint) — set the real upstream
     here (e.g. `opencode-go`) so the client's `PRICES_PROVIDER` lookup
     hits the right table. Rows the source marks `local` (e.g. a local
     reranker) keep their provider. Empty = use the source's value.
2. Restart the ledger daemon (`systemctl [--user] restart
   token-stats-ledger`) — the daemon re-reads the config every poll and
   picks new consumers up without another restart.
3. That's it: usage appears in the pane after the first poll (≤60 s) and
   in `GET /api/plugins/token-stats/consumers` (window params `since` /
   `until` / `days`, same semantics as `/ledger`).

### How the data gets in

The daemon polls each enabled consumer on its own cadence
(`LEDGER_CONSUMERS_INTERVAL`, default 60 s, min 15 s) via the source's
usage API — for `hindsight`: `GET <base_url>/v1/default/banks/<bank>/llm-requests`
(traced LLM/embedding/rerank requests with model, provider, scope, status
and token counters). Polls are **incremental**: a per-consumer watermark
(10-minute overlap) fetches only what is new, rows are upserted by request
id (`<LEDGER_BASE>/consumers.db`), and a request that settles after its
first sighting (status/tokens) gets corrected on the next pass. A failing
source is isolated — the other consumers and the Hermes ledger keep
running; the error surfaces on the consumer's tooltip.

Token semantics follow the pane convention: `input_tokens` is **fresh**
input (the source's prompt tokens minus cached), `cache_read_tokens` the
cached read, `output_tokens` the output; `in + cached + out` is the total.

### More than one instance

The list takes any number of entries — **another Hindsight instance is
just another entry with a distinct `id`** (own `base_url` / `bank_id` /
`provider`):

```json
{
  "consumers": [
    { "id": "hindsight", "name": "Hindsight (privat)", "type": "hindsight",
      "base_url": "http://192.168.33.250:8888", "bank_id": "world-knowledge",
      "provider": "opencode-go" },
    { "id": "hindsight-work", "name": "Hindsight (work)", "type": "hindsight",
      "base_url": "http://192.168.33.251:8888", "bank_id": "work-knowledge",
      "provider": "opencode-go" }
  ]
}
```

Each entry gets its own watermark, its own rows (`consumer_id` in
`consumers.db`) and its own line in the pane (label = `name`).

### Other sources: custom adapters (`consumers.d`)

A *type* is a pluggable adapter module. Built-ins live in
`backend/ledger/consumer_adapters/` (currently `hindsight`); extra
adapters are Python files in `<LEDGER_BASE>/consumers.d/*.py` (ENV
`TOKEN_STATS_CONSUMER_ADAPTERS` overrides the directory). The daemon
loads that directory on every poll — **no restart needed** for a new
adapter. A broken file, a missing `TYPE`/`fetch`, or a type colliding
with a built-in is a stderr warning and gets skipped; the rest keeps
running.

Adapter contract — a module with `TYPE` and `fetch(cfg, start_ts)`:

```python
# <LEDGER_BASE>/consumers.d/acme.py
from ledger.consumer_adapters.util import get_json

TYPE = "acme"

def fetch(cfg, start_ts):
    """Yield normalized usage items since start_ts (epoch, inclusive)."""
    q = "" if start_ts is None else f"?since={int(start_ts)}"
    data = get_json(cfg["base_url"] + "/usage" + q, cfg.get("api_key", ""))
    for r in data["requests"]:
        yield {
            "id": r["id"],              # required, stable id
            "started_at": r["ts"],      # required, epoch or ISO datetime
            "model": r["model"], "provider": "acme",
            "status": "success",        # anything != "success" counts as error
            "input_tokens": r["prompt_tokens"],
            "output_tokens": r["completion_tokens"],
            "cached_tokens": r.get("cached_tokens", 0),
        }
```

The matching config entry is `{"id": "acme", "type": "acme", "base_url":
"http://…", "api_key": "…"}`: every extra key in the entry passes through
to `cfg` inside `fetch`, so the adapter reads its own settings. Missing
item keys default to `''`/`0`. Shared helpers:
`ledger.consumer_adapters.util` (`get_json`, `parse_time`, `iso_utc`).
The daemon does the rest — watermark/overlap, upsert by `id`,
per-consumer error isolation — and the pane gets the rows through
`/consumers` like any other consumer.

> **Security:** an adapter file is code that runs inside the ledger
> daemon (root). Only install adapters you trust — the `consumers.d`
> directory is root-owned, same trust level as `consumers.json`.

> **Note on source retention:** Hindsight drops its request traces after
> `HINDSIGHT_API_LLM_TRACE_RETENTION_DAYS` (1 day by default). That only
> limits **backfill**: the consumer ledger keeps every ingested row for
> good, and a running daemon (60 s polls, 10-minute overlap) ingests each
> request while it is still inside the window. The one gap case is the
> daemon being down longer than the retention window — raise the retention
> if you want outage headroom.

## Roadmap

> **Versioning since v1.0.0:** ONE unified version number for everything —
> repo, desktop plugin, web entry, backend, releases. The client lines
> (v4/v5.x) and the former backend repo's line (v0.x) both ended with the
> v1.0.0 monorepo merge; the old `-web.N` suffix is retired.
>
> **Release numbering (decided 2026-11-30, effective with the first release
> after v1.2.1):** every release carries a date suffix —
> `MAJOR.MINOR.PATCH.YYMMDD` (release date, CET, e.g. `v1.3.0.261201`).
> Positions: **MINOR** = larger feature releases; **PATCH** = smaller
> functional updates (a small feature gets its own patch number instead of
> blocking the next minor). **Price updates and bugfixes consume NO version
> number** — they re-release the current core with a fresh date
> (`v1.2.1.261130` → `v1.2.1.261205`); the date disambiguates the build.
> All version markers carry the full four-component number; planned roadmap
> slots stay dateless until their release sets the date.

**v1.0.0 (shipped — the monorepo release)**

- **Monorepo merge:** the former backend repo
  [`hermes-usage-history-rpc`](https://github.com/AndiAtom/hermes-usage-history-rpc)
  was merged into this repository (unrelated-history merge — its full
  commit history is preserved here) and **archived**. The backend lives on
  as [`backend/`](backend/) (ledger daemon, plugin backend routes, web
  dashboard entry, installer). All development, releases and install
  paths happen in THIS repo from now on.
- **Legacy gateway RPCs retired:** the `usage.history` / `usage.totals`
  JSON-RPC methods (patched into the gateway's `server.py`) are gone.
  The plugin backend (`/api/plugins/token-stats/*`) is the only data
  path; the installer no longer touches `$HERMES_LIB` — **Hermes updates
  no longer wipe anything this installer deploys**. Old Hermes installs
  (< 0.21.4, no plugin backend support) degrade gracefully to live-only.
- **Custom prices (user price overrides):** maintain your own prices for
  models the built-in tables don't cover — `prices.json` next to the
  plugin (desktop) or `PUT /api/plugins/token-stats/prices` (backend).
  See [*Custom prices*](#custom-prices-v100).
- **Pane polish:** the TOTAL summary label baseline is fixed (region
  toggle buttons no longer shift it), pane retitled to
  **“Token Stats Ledger”**.
- **Two install modes:** `install.sh` default (full ledger stack) and
  `--client-only` (desktop plugin file only). See
  [*Install*](#install).

**v1.1.0 (shipped)** — first-class **Hermes CLI** support. The ledger daemon
already records everything, but a pure CLI user (no desktop app, no headless
pane) had no way to *see* their numbers without opening a dashboard. This
adds a `/tokenstats` slash command to the Hermes CLI so token stats are queryable
directly from the prompt:

```
/tokenstats                 token totals for the last 7 days (default)
/tokenstats 1d              today only (also: 5d, 7d, 30d, all)
/tokenstats models          per-model breakdown for the window
/tokenstats session         the current session only (the CLI twin of the chip)
/tokenstats profile trading read another ledger profile
```

It ships as a **native Hermes plugin** (`backend/plugin_pkg/tokenstats/`) that
reads `ledger.db` directly in `mode=ro` — no gateway route, no desktop
app, and the same source the chip and pane read, so the numbers agree.
Unpriced models render `—` and are excluded from the total (marked `≈`)
rather than contributing a fabricated cost. The session view (`v1.1.1`)
composes with all of the above — `/tokenstats session profile trading`
reads the current session from the trading profile's ledger. Costs print
as USD list price with the EUR mirror in parentheses (`v1.1.2`), and
provider-scoped rows label as `model@provider` (`v1.1.2`); `models cost`
sorts the breakdown by cost. Since `v1.1.3` the desktop session row and
chip price each ledger model row at its own model's price — grain-exact
like the CLI, instead of pricing the whole session at the primary
model's rate (aux rows on cheaper models no longer inflate the number);
the pane's model list and tooltips carry the same `model@provider`
labels. See
[*CLI: the `/tokenstats` command*](#cli-the-tokenstats-command).

Shipped as [PR #1](https://github.com/AndiAtom/hermes-token-stats/pull/1)
by **[@Thorballer](https://github.com/Thorballer)** — the command plugin,
the no-fork price architecture and the macOS support below are his
contribution, the first external one to this repo.

**v1.2.0 (shipped)** — scope: settings view + backend control

- **Settings view in the pane:** a ⚙ toggle in the pane header (desktop
  AND web dashboard) swaps the body for a settings page — language,
  currency, region (the "inference API location": 🌐 global list prices
  vs. Mistral's EU endpoint) and the session sort mode, all driving
  the SAME atoms/holders the chip menu and the pane header rows use
  (three surfaces, always in sync, zero new persistence). The chip
  menu stays untouched as the compact mirror.
- **Backend control section:** last poll time, a live countdown to the
  next poll, a *Poll now* trigger and a user-settable polling rate —
  via `GET /health` (new fields `interval` + `next_poll`, interval-
  relative freshness window), `GET|POST /poll` and
  `GET|PUT|POST /poll-rate` (5–3600 s, validated). The control channel
  between gateway and daemon is two FILES in the ledger base
  (`poll_now`, `poll_interval`) — deliberately not `ledger_meta` rows,
  so the daemon stays the only writer of the ledger DBs and the rate
  survives re-deploys. The daemon's block sleep becomes a 1 s slice
  sleep: trigger latency ~1 s, a new rate takes effect at the next
  cycle — no daemon restart for either. Dual verbs on the control
  routes are a documented concession: the desktop plugin host's
  `ctx.rest` verb support is unverified, the web entry uses proper
  POST/PUT.

**v1.2.2 (shipped)** — security hardening batch (external security scan of
commit `326a488`, 23 findings triaged: fixed / accepted)

- **Ledger daemon sandboxed:** the systemd unit now runs with
  `NoNewPrivileges`, `ProtectSystem=strict` + `ReadWritePaths` (the only
  writable path is the ledger base), `ProtectHome=read-only`,
  `PrivateTmp` and `AF_UNIX`-only address families. The installer
  templates `ReadWritePaths` from the effective `LEDGER_BASE`.
- **Robust ingestion & discovery:** malformed `LEDGER_INTERVAL` clamps
  to 5–3600 s like the file channel; NULL/non-numeric state.db values
  are coerced at the ingestion boundary; one failing profile no longer
  freezes the profiles polled after it; a planted
  `profiles/default/state.db` can no longer capture the reserved
  `default` profile; the read-only state.db open uses a plain connect +
  `PRAGMA query_only` instead of an interpolated `file:` URI (no
  `?`/`#` URI-parsing defeat); `STATE_DB_OVERRIDE` is validated
  (charset/absolute/no URI specials) with a discovery fallback; a
  hostile `poll_now` entry type logs instead of crash-looping the daemon.
- **Installer hardening:** the config validation passes paths as argv
  instead of interpolating them into `python -c` literals; unit
  templating escapes sed metacharacters and gates path charsets; the
  dashboard relaunch **inherits the previously listening process's bind**
  (fresh starts default to loopback — see `DASHBOARD_HOST` env knob
  below); `DASHBOARD_PORT` is digits-only and the restart kill is scoped
  to `hermes`-named listeners; the piped bootstrap clones `REPO_REF`
  (pin a release tag); the macOS LaunchAgent label is charset-gated and
  XML-escaped.
- **Ledger routes contained:** `/events`, `/health` and `/tokenstats`
  validate the profile against the LEDGER_BASE allowlist before building
  any path (traversal and absolute profiles 404 instead of opening
  arbitrary `ledger.db` files); `/poll` and `/poll-rate` no longer echo
  raw OSError strings; `PUT /prices` caps the store at 500 entries
  (413) and echoes counts instead of the full payload.
- **Price generator hardened:** OpenRouter catalog ids are validated
  against a slug charset (quotes/backslashes would break out of the
  generated JS string literal) and malformed catalog entries skip
  instead of aborting the regeneration.
- **Accepted (documented):** the dual-verb GET mutations on `/poll` and
  `/poll-rate` (session-gated by the gateway's 401 on the token-stats
  namespace) and the host-path tooltips in the archived plugin versions
  (a history rewrite would trade a cosmetic finding for destructive
  history surgery).

**v1.3.0 (shipped)** — first-class **Hermes WebApp** support (the
browser-hosted desktop served by the gateway, Hermes ≥ v0.22.6; built
against the Hermes v1.0.0 redesign baseline):

> **Un-frozen (2026-12-09):** the announced Hermes Desktop redesign
> shipped as Hermes v1.0.0 (stable, 2026-12-08) — chip + pane verified
> live on the new interface (2026-12-08, re-verified with
> v1.2.3.261209 on 2026-12-09). v1.3.0 builds against the NEW UI, which
> is the baseline now, not a moving target.

- **Full-page destination instead of a docked pane:** the table mounts at
  `/token-stats` with a **Token Stats** row in the leftmost rail/sidebar
  (`ROUTES_AREA` + `SIDEBAR_NAV_AREA`, same pattern as the quota plugin).
  The old fixed-380px right pane is gone — which is also the mobile fix:
  the page fills the viewport with a centered max-width column instead of
  assuming a pane tile's geometry.
- **Own rail glyph:** the README motif (open book + rising step line),
  redrawn on the redesign's pixelarticons grid (24×24, 2-unit blocks,
  `currentColor`) and painted via CSS mask on a plugin-unique codicon
  name — the plain `graph` codicon collided with the quota plugin
  (`pulse`) in the portal rail: both map to `chart-line`.
- **Mobile-aware default views:** below the 640px narrow breakpoint
  (`host.state.viewport.narrow`) the Models / Sub-Agents / Aux-Tasks
  breakdowns start collapsed, wide screens start expanded; the footer
  links toggle either way (state stays session-local).
- **SESSION header actually sorts:** activity sort now honors asc/desc
  (asc = oldest activity first, live-only rows without a timestamp stay
  last). Desktop plugin + web dashboard kept in lockstep by
  `test_sort.mjs` (drift-guard over both copies).
- **Documented install path:** the *Hermes WebApp* section documents the
  one-command client-only install on the Hermes host plus the WebApp
  reload (a full-stack install covers it as well).

> Renumbering: the WebApp slot shipped first, so it takes the next free
> minor (`v1.3.0`); consumer tracking + hermes-proxy moves to `v1.5.0`.

**v1.4.0 (shipped)** — agent tool `token_stats` + explicit time and session queries

- **Agent-callable tool:** the native `tokenstats` plugin exposes
  `token_stats` (toolset `token_stats`) on every surface with an agent loop
  — Desktop, WebApp, CLI/TUI, messaging gateways and the official Hermes
  Mobile app chat (which is native and cannot load desktop plugin panes).
  It shares one parser and renderer with `/tokenstats` and reads the known
  ledger `mode=ro`: same USD list price with EUR mirror, unpriced rows `—`,
  total `≈`.
- **Explicit time queries:** `yesterday` preset plus `date today|yesterday|YYYY-MM-DD`
  and inclusive `since DATE [until DATE]` ranges in both the tool and
  `/tokenstats` (e.g. "how many tokens did I use yesterday?"). Attribution
  is per session's last-activity local day (state.db `last_activity_at`,
  fallback ledger `first_seen`), same as the pane/window presets — a session
  spanning midnight counts on its last-activity day.
- **Session lookup by id/prefix or title:** tool parameters `session_id` /
  `session_name` (and `/tokenstats session <ID|"TITLE">`) resolve one
  session via state.db titles/display names plus ledger-only ids; ambiguous
  matches list candidates instead of guessing.
- **Tool parameters:** `window`, `date`, `since`, `until`, `models`,
  `sort_by_cost`, `session`, `session_id`, `session_name`, `profile`;
  explicit dates and session lookups override named windows/`session`.

**v1.5.0 (shipped)** — optional consumer tracking (Hindsight + pluggable adapters)

- **Consumer tracking (opt-in):** services that run models OUTSIDE Hermes
  (e.g. Hindsight) appear as their own footer list (**N Consumers**) built
  like the aux-task list — relative bars, tokens, estimated cost — with a
  click-to-expand **per-model breakdown** (`model@provider`, tokens, cost).
  Configured in `<LEDGER_BASE>/consumers.json` (template via
  `install.sh --with-consumers`); the ledger daemon polls each enabled
  consumer's own usage API every 60 s (watermark + 10-minute overlap,
  upsert per request id into `<LEDGER_BASE>/consumers.db`), the backend
  serves `GET /api/plugins/token-stats/consumers`. Consumer rows are a
  separate bucket (session list, day groups, chip and `/tokenstats` stay
  Hermes-only) but count into the pane's summary grand totals. Several
  instances of a type are several config entries (distinct `id`s); types
  are pluggable adapters — built-in `hindsight`, custom ones as
  `<LEDGER_BASE>/consumers.d/*.py` (reloaded every poll, no restart);
  optional per-consumer `provider` override for the price lookup (e.g.
  `opencode-go`). Also adds `qwen3-embedding-8b` to the OpenCode Go table
  ($0.01/M input). See [Consumer tracking](#consumer-tracking-optional-v150).

**v1.6.0 (planned)** — the native "hermes proxy" + LiteLLM consumer tracking

- **hermes-proxy integration:** `hermes proxy` (local OpenAI-compatible
  forwarder to OAuth providers — external apps point at it with any bearer
  token) needs proper coverage in the stats. Open questions to resolve at
  build time: how do proxied requests land in state.db (source?
  billing_provider? separate profile?) — verify what the proxy actually
  writes before designing anything. Goal: usage that runs through the
  proxy must be visible in the pane (and priced correctly via the
  custom-prices layer, incl. provider-scoped overrides if the proxy
  reports its own provider string).
- **LiteLLM consumer tracking** (earlier plan for this slot, scope
  flexible): optional integration with a self-hosted
  [LiteLLM](https://github.com/BerriAI/litellm) proxy — the backend reads
  its Postgres spend logs and the pane shows **consumers** (services that
  run models OUTSIDE Hermes — e.g. Honcho, Hindsight) as a fourth
  breakdown section with tokens + cost per service.
  **Fully optional:** Hermes' own usage keeps flowing through the
  existing state.db ledger, unchanged. If the native hermes-proxy route
  covers the real-world use cases, LiteLLM can stay parked — decide at
  build time which (or both) paths ship.

**v2.0.0 (planned, far future)** — cross-platform support:

- **Windows.** The ledger core (engine, poller, daemon) is pure Python
  stdlib and should run as-is; the work is all around it: the
  installer is GNU-flavored shell (grep -P, stat -c, ss, sed idioms),
  systemd has no equivalent on Windows (a Windows service or scheduled
  task would host the daemon), and the Hermes install layout on
  Windows needs live verification against real hardware before any of
  it is promised. **macOS is covered since v1.1.0** (LaunchAgent,
  portable installer paths — verified on macOS 15), so this slot is
  Windows-only now.
- No timeline yet. This lands when there is hardware to test on and
  demand from users on that platform; until then Linux and macOS are
  the supported platforms. `--doctor` output attached to an issue tells
  us most of what we would need to know without the hardware.

<details>
<summary><strong>Release history before v1.0.0 (unified era only — back then split across two repos)</strong></summary>

**Shipped in v5.2.x** — server-side window aggregation + full-window
display list (fixes silently shrinking window totals AND vanishing days):

- **Why:** the pane queried `/ledger` with `limit=200` and summed the
  returned `sessions[]` — but the backend sorts by activity and cuts at
  `limit`, so every new session pushed old (expensive) ones out of the
  window sum (observed: top-200 sum 111.61 € vs 120.03 € full window)
- **v5.2.0 Fix:** the backend (≥ v0.7.0, `totals=1` param) aggregates the
  FULL window server-side before the limit cut; summary totals, cost and
  the footer session count come from `totals` and are limit-independent
- **v5.2.1 Fix:** the display list itself still cut at the top-200 — in
  a busy window the cut falls inside the window and entire oldest days
  vanished from the session list and histogram (all 18 sessions of
  Oct 1 invisible). Display limit raised to 2000
- The session display list is display-only; costs are still priced
  client-side from `totals.by_model` (the server stays price-free)
- New i18n key `windowSessions` (footer session-count tooltip)

**Shipped in v5.1.x** — region (EU endpoint) pricing toggle for both the
desktop pane and the web dashboard pane:

- **Region toggle** — 🌐/EU segmented buttons in the summary box (before
  the TOTAL label) and in the chip menu; EU mode multiplies all token
  prices by 1.1 (Mistral's api.eu.mistral.ai premium)
- Same `localStorage` key on both surfaces (`token-stats:region`);
  unpriced rows stay `—`, free models stay `0,00 €` in EU mode

**Shipped in v5.0.x** — language & currency support for both surfaces:

- **Language toggle** — UI languages DE, EN (default), FR, NL, IT;
  further languages via GitHub issue (*Language request* template)
- **Currency toggle** — € / $ display for all cost estimates; the
  histogram's cost-metric icon follows the selection
- Both settings persist via `localStorage` and apply to the desktop pane
  and the web dashboard pane alike

</details>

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

## License

[MIT](LICENSE) — © 2026 AndiAtom
