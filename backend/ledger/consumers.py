"""Consumer tracking (optional): token usage of NON-Hermes services.

Hermes' own usage lives in state.db and is polled by poller.py. Services
that call models OUTSIDE Hermes (e.g. Hindsight) never touch state.db —
this module pulls their usage from their own APIs, incrementally, and
stores it in a small SQLite ledger next to the per-profile ledgers.

OPTIONAL by design: no config file -> poll_consumers() is a no-op and the
backend reports an empty consumer list. Nothing is installed/enabled
until a user drops a ``consumers.json`` next to the ledger databases.

Config (<LEDGER_BASE>/consumers.json, ENV TOKEN_STATS_CONSUMERS):

    {
      "consumers": [
        {
          "id": "hindsight",                  # [a-z0-9_-], unique key
          "name": "Hindsight",                # display name (optional)
          "type": "hindsight",                # adapter (see below)
          "enabled": true,                    # false = keep config, skip
          "base_url": "http://192.168.33.250:8888",
          "bank_id": "world-knowledge",       # Hindsight bank to read
          "api_key": "",                      # optional bearer token
          "provider": "opencode-go"           # billing-provider override
        },
        { "id": "hindsight-work", "type": "hindsight", ... },   # more instances
        { "id": "mytool", "type": "mytype", ... }               # custom adapter
      ]
    }

SEVERAL INSTANCES of the same type are just several list entries with
different ``id``s (own base_url/bank_id/provider each) — nothing else.

ADAPTERS ("types"): the fetcher is a pluggable module. Built-ins live in
ledger/consumer_adapters/ (currently: hindsight); users/agents can drop
extra adapters as Python files into <LEDGER_BASE>/consumers.d/*.py
(ENV TOKEN_STATS_CONSUMER_ADAPTERS overrides the dir). Files are loaded
on every poll cycle — no daemon restart for a new adapter. The contract
(TYPE + fetch(cfg, start_ts) -> normalized items) is documented in
ledger/consumer_adapters/__init__.py. Adapter files are code running in
the daemon (root) — only install trusted adapters.

Storage (ENV TOKEN_STATS_CONSUMERS_DB overrides the path):
    <LEDGER_BASE>/consumers.db   (schema in consumer_schema.sql)

The ledger daemon is the ONLY writer of that DB (same architecture rule
as the per-profile ledgers); the backend reads it via mode=ro.

Polling: per enabled consumer, every consumer poll cycle (daemon-main
drives it, LEDGER_CONSUMERS_INTERVAL default 60 s): watermark = newest
started_at in consumer_requests, fetch from watermark - OVERLAP_SECONDS
(600 s), UPSERT by request id — idempotent, and a request that settles
after its first sighting (status/tokens) gets corrected on the next pass.
"""

import json
import os
import re
import sqlite3
import sys
import time

from . import consumer_adapters
from .consumer_adapters.util import parse_time

OVERLAP_SECONDS = 600      # re-read window behind the watermark (late updates)

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

UPSERT_SQL = """
INSERT INTO consumer_requests (
    request_id, consumer_id, started_at, provider, model, scope, operation,
    status, input_tokens, output_tokens, cached_tokens, thoughts_tokens,
    total_tokens, duration_ms
) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(request_id) DO UPDATE SET
    started_at = excluded.started_at,
    provider = excluded.provider,
    model = excluded.model,
    scope = excluded.scope,
    operation = excluded.operation,
    status = excluded.status,
    input_tokens = excluded.input_tokens,
    output_tokens = excluded.output_tokens,
    cached_tokens = excluded.cached_tokens,
    thoughts_tokens = excluded.thoughts_tokens,
    total_tokens = excluded.total_tokens,
    duration_ms = excluded.duration_ms
"""


def config_path(base):
    return os.environ.get("TOKEN_STATS_CONSUMERS") or os.path.join(base, "consumers.json")


def db_path(base):
    return os.environ.get("TOKEN_STATS_CONSUMERS_DB") or os.path.join(base, "consumers.db")


def _warn(msg):
    print(f"[consumers] WARNING {msg}", file=sys.stderr, flush=True)


def load_config(base, adapters=None):
    """Validated ENABLED consumer specs from <base>/consumers.json.

    ``adapters`` maps type -> adapter module; defaults to the registry
    (built-ins + <base>/consumers.d). Unknown types are skipped with a
    warning — one bad entry must not disable the others.

    Missing file -> [] (the normal "not using consumers" state, no log).
    Extra keys in an entry pass straight through to the adapter.
    """
    path = config_path(base)
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:
        _warn(f"config {path} unreadable: {e}")
        return []
    if adapters is None:
        adapters = consumer_adapters.available(base)
    items = data.get("consumers") if isinstance(data, dict) else None
    if not isinstance(items, list):
        _warn(f"config {path}: 'consumers' must be a list")
        return []
    out, seen = [], set()
    for it in items:
        if not isinstance(it, dict):
            _warn(f"config {path}: skipping non-object consumer entry")
            continue
        cid = str(it.get("id") or "").strip().lower()
        if not _ID_RE.fullmatch(cid):
            _warn(f"config {path}: skipping entry with invalid id {cid!r}")
            continue
        if cid in seen:
            _warn(f"config {path}: skipping duplicate consumer id {cid!r}")
            continue
        seen.add(cid)
        if it.get("enabled") is False:
            continue
        ctype = str(it.get("type") or "").strip().lower()
        if ctype not in adapters:
            _warn(f"config {path}: consumer {cid!r} has unknown type {ctype!r} "
                  f"(known: {', '.join(sorted(adapters))})")
            continue
        cfg = dict(it)  # pass-through: adapter-specific settings
        cfg["id"] = cid
        cfg["name"] = str(it.get("name") or cid)
        cfg["type"] = ctype
        cfg["provider"] = str(it.get("provider") or "").strip().lower()
        cfg["api_key"] = str(it.get("api_key") or "")
        cfg["base_url"] = str(it.get("base_url") or "").strip().rstrip("/")
        if ctype == "hindsight" and not cfg["base_url"].startswith(("http://", "https://")):
            _warn(f"config {path}: consumer {cid!r} needs an http(s) base_url")
            continue
        cfg["bank_id"] = str(it.get("bank_id") or "world-knowledge").strip()
        out.append(cfg)
    return out


def open_db(base):
    """Open/create the consumers ledger (WAL, schema idempotent)."""
    os.makedirs(base, exist_ok=True)
    db = sqlite3.connect(db_path(base))
    db.row_factory = sqlite3.Row
    schema = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          "consumer_schema.sql")
    with open(schema) as fh:
        db.executescript(fh.read())
    return db


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def _meta_set(db, consumer_id, key, value):
    db.execute(
        "INSERT INTO consumers_meta (consumer_id, key, value) VALUES (?,?,?) "
        "ON CONFLICT(consumer_id, key) DO UPDATE SET value = excluded.value",
        (consumer_id, key, str(value)),
    )


def poll_consumer(db, cfg, adapter, now=None):
    """One incremental poll of a single consumer. Returns rows upserted."""
    cid = cfg["id"]
    row = db.execute(
        "SELECT MAX(started_at) AS m FROM consumer_requests WHERE consumer_id = ?",
        (cid,),
    ).fetchone()
    watermark = row["m"] if row else None
    start_ts = watermark - OVERLAP_SECONDS if watermark is not None else None

    items = adapter.fetch(cfg, start_ts)
    n = 0
    for it in (items or ()):
        if not isinstance(it, dict):
            continue
        rid = str(it.get("id") or "")
        started = parse_time(it.get("started_at"))
        if not rid or started is None:
            continue
        db.execute(UPSERT_SQL, (
            rid, cid, started,
            str(it.get("provider") or ""), str(it.get("model") or ""),
            str(it.get("scope") or ""), str(it.get("operation") or ""),
            str(it.get("status") or ""),
            _int(it.get("input_tokens")), _int(it.get("output_tokens")),
            _int(it.get("cached_tokens")), _int(it.get("thoughts_tokens")),
            _int(it.get("total_tokens")), _int(it.get("duration_ms")),
        ))
        n += 1
    db.commit()
    _meta_set(db, cid, "last_poll", time.time() if now is None else now)
    db.execute(
        "DELETE FROM consumers_meta WHERE consumer_id = ? AND key = 'last_error'",
        (cid,),
    )
    db.commit()
    return n


def poll_consumers(base, now=None):
    """Poll every enabled consumer once. Returns total rows upserted.

    No config (or no enabled entries) -> 0, no DB is created.
    Errors are isolated per consumer (stderr warning + last_error meta);
    one broken source never blocks the others or the Hermes ledger loop.
    """
    adapters = consumer_adapters.available(base)
    configs = load_config(base, adapters=adapters)
    if not configs:
        return 0
    db = open_db(base)
    total = 0
    try:
        for cfg in configs:
            try:
                total += poll_consumer(db, cfg, adapters[cfg["type"]], now=now)
            except Exception as e:  # noqa: BLE001 — isolate per consumer
                _warn(f"poll failed for consumer {cfg['id']!r}: {e}")
                try:
                    _meta_set(db, cfg["id"], "last_error", str(e))
                    db.commit()
                except sqlite3.Error:
                    pass
    finally:
        db.close()
    return total
