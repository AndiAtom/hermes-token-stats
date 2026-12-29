![Token Stats — title banner](docs/banner.png)

# hermes-token-stats

Per-session token usage and cost statistics for Hermes — a statusbar chip, a
stats page (desktop app, WebApp and web dashboard), a `/tokenstats` CLI
command and an agent tool, backed by a local, monotonic **known ledger**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/token-stats-icon-halftone-dark.png" />
    <img src="docs/token-stats-icon-halftone-light.png" width="96" alt="Token Stats icon — open book with a rising trend line, rendered as halftone dots on cream paper" />
  </picture>
</p>

> **Repo map** (one repo since v1.0.0 — the former backend repo merged in and
> was archived; one version number covers everything): `plugin.js` = desktop
> plugin (chip + stats page, also loaded by the WebApp), `backend/` = known
> ledger daemon, plugin backend routes (`/api/plugins/token-stats/`), web
> dashboard entry and `install.sh`, `docs/` = documentation, pricing tables,
> mockups.

## Features

- **Statusbar chip** — live readout of the focused session: 🪙 tokens, ⚡ cache hit rate, 📊 context fill %, 💰 cost, 🔁 API calls; the click menu toggles each metric.
- **Stats page** (`/token-stats`) — left-rail nav in the desktop app and the WebApp, also a dashboard page: calendar ranges (`1d` / workweek / `7d` / `30d` with configurable cycle start / `∞`), grand totals + cache-hit bar, daily histogram, collapsible day groups, per-model / per-subagent / per-aux-task breakdowns, sortable and drag-resizable columns.
- **Known ledger** — a systemd daemon polls `state.db` read-only every 15 s into monotonic counters (survive compression/rewind). Records from first start, no backfill → [docs/install.md](docs/install.md#data-availability--mid-month-installs)
- **Pricing** — list-price tables for Mistral, OpenRouter, Nous and OpenCode Go/Console, editable user overrides, EU-endpoint factor; `—` = unknown, `$0.00` = known free → [docs/pricing.md](docs/pricing.md)
- **Languages & currency** — EN / DE / FR / NL / IT, EUR / USD, persisted per browser/machine.
- **Settings view** — language, currency, region, sort, 30d cycle start, backend control (poll now / rate) — ⚙ in the stats page.
- **CLI** — `/tokenstats` (windows, explicit dates, model breakdowns, session lookup) → [docs/usage.md](docs/usage.md)
- **Agent tool** — `token_stats` for agent loops (incl. the Hermes Mobile app chat) → [docs/usage.md](docs/usage.md)
- **Web** — web dashboard pane (`web-entry.js`) and the Hermes WebApp.
- **Consumer tracking (optional)** — services that run models outside Hermes (e.g. Hindsight) as their own footer list with click-to-expand per-model breakdown; pluggable adapters → [docs/consumer-tracking.md](docs/consumer-tracking.md)

## Installation

**Full stack (default)** — the known-ledger backend (plugin routes +
custom-prices store), the ledger daemon, the web dashboard pane and the
desktop plugin:

```bash
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --yes
```

**Client-only** (`--client-only`) — the desktop plugin file only (live-only
pane, no history):

```bash
curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --client-only --yes
```

Then in the desktop app: ⌘K → **Reload desktop plugins**. The installer is
idempotent; flags, environment knobs and preflight details:
[docs/install.md](docs/install.md).

## Installation — optional

- **Consumer tracking** — `install.sh --with-consumers` writes the config
  template `<LEDGER_BASE>/consumers.json` (config only, no code). Details,
  multiple instances and custom adapters:
  [docs/consumer-tracking.md](docs/consumer-tracking.md)
- **Custom prices** — override prices via `prices.json` next to the plugin or
  the `PUT /api/plugins/token-stats/prices` route:
  [docs/pricing.md](docs/pricing.md#custom-prices-v100)
- **More flags** — `--no-daemon`, `--no-restart`, `--hermes-home`, `--doctor`
  and env knobs (`REPO_REF`, `DASHBOARD_HOST`, `LEDGER_INTERVAL`, …):
  [docs/install.md](docs/install.md#useful-flags)

## Usage

- **Desktop app** — statusbar chip; sidebar → **Token Stats** for the stats page.
- **CLI** — `/tokenstats` (last 7 days) · `/tokenstats 30d` ·
  `/tokenstats date 2026-12-23` · `/tokenstats models` · `/tokenstats session`.
- **Agent tool** — `token_stats` (`window`, `date`, `since`, `until`,
  `models`, `session_id`, `session_name`, `profile`).
- **Web** — dashboard page `http://<host>:9119/token-stats`, or the **Token
  Stats** row in the Hermes WebApp.
- Details (pane, breakdowns, CLI reference, data flow):
  [docs/usage.md](docs/usage.md)

## Docs

| Document | Contents |
|---|---|
| [docs/usage.md](docs/usage.md) | feature details, pane, CLI, agent tool, WebApp, data flow |
| [docs/install.md](docs/install.md) | install details, flags, environment knobs, data availability |
| [docs/pricing.md](docs/pricing.md) | pricing tables, custom prices |
| [docs/consumer-tracking.md](docs/consumer-tracking.md) | optional consumer tracking + adapter framework |
| [docs/roadmap.md](docs/roadmap.md) | roadmap |

## License

MIT — see [LICENSE](LICENSE).
