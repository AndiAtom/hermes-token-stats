# Installation — details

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
| `--with-consumers` | writes the optional consumer-tracking template to `<LEDGER_BASE>/consumers.json` (only if absent) — see [Consumer tracking](consumer-tracking.md) |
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
