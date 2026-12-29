# Roadmap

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
  as [`backend/`](../backend/) (ledger daemon, plugin backend routes, web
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
  See [*Custom prices*](pricing.md#custom-prices-v100).
- **Pane polish:** the TOTAL summary label baseline is fixed (region
  toggle buttons no longer shift it), pane retitled to
  **“Token Stats Ledger”**.
- **Two install modes:** `install.sh` default (full ledger stack) and
  `--client-only` (desktop plugin file only). See
  [*Install*](install.md).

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
[*CLI: the `/tokenstats` command*](usage.md#cli-the-tokenstats-command).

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
  ($0.01/M input). See [Consumer tracking](consumer-tracking.md).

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
