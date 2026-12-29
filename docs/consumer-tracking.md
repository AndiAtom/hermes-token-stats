# Consumer tracking (optional)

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
