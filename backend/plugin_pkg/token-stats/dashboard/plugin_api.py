"""token-stats known-ledger backend: monotonic (known) token counters for the
token-stats desktop plugin. Official plugin backend — auto-mounts under
/api/plugins/token-stats/ (the DESKTOP plugin's own ID — ctx.rest is
namespace-locked, so the backend must mount under the client's ID) when the
plugin is in plugins.enabled.

Two data sources, clean split:
- Ledger DB (<LEDGER_BASE>/<profile>/ledger.db, WAL): the monotonic known
  counters per (session_id, model, provider, base_url, mode, task).
  Written ONLY by the token-stats-ledger daemon; this backend reads it
  via mode=ro (WAL allows parallel readers).
- Hermes state.db (~/.hermes/state.db): session METADATA (title, source,
  timestamps, cache_write/reasoning tokens, cost estimates) that the
  ledger deliberately does not track.

Answer shape is compatible with the legacy usage.history RPC (sessions[] +
model_usage[]) so the client can swap data sources almost 1:1. Sessions
that exist only in the ledger (deleted from state.db via ON DELETE
CASCADE) stay visible — money is spent.
"""

import datetime
import glob
import os
import sqlite3
import sys

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

LEDGER_BASE = os.environ.get("LEDGER_BASE", os.path.expanduser("~/token-stats-ledger"))
STATE_DB = os.environ.get(
    "LEDGER_STATE_DB", os.path.expanduser("~/.hermes/state.db")
)
# v1.0.0: user-maintained price overrides. Stored in the PLUGIN dir (not
# the repo, not the ledger base): survives daemon restarts AND plugin
# package re-deploys (cp -r only overwrites files the repo ships; this
# file is never in the repo). Pure config transport — the server stays
# price-free, all cost math is client-side.
USER_PRICES_PATH = os.environ.get(
    "TOKEN_STATS_USER_PRICES",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "user_prices.json"),
)

# v1.2.0: daemon control — poll trigger + user-settable polling rate.
# Deliberately FILES in LEDGER_BASE, not ledger_meta rows: the daemon
# stays the ONLY writer of the ledger DBs (repo architecture rule).
# LEDGER_BASE lives outside ~/.hermes → survives plugin re-deploys.
RATE_MIN, RATE_MAX = 5, 3600
POLL_NOW_PATH = os.path.join(LEDGER_BASE, "poll_now")
POLL_INTERVAL_PATH = os.path.join(LEDGER_BASE, "poll_interval")
ENV_INTERVAL = os.environ.get("LEDGER_INTERVAL", "15")


def _effective_interval():
    """Effective daemon interval: user file wins, ENV/default fallback.

    The daemon reads the same file each cycle (daemon.interval_override);
    out-of-range values are ignored in BOTH places.
    """
    try:
        with open(POLL_INTERVAL_PATH) as f:
            v = int(f.read().strip())
        if RATE_MIN <= v <= RATE_MAX:
            return v
    except (OSError, ValueError):
        pass
    try:
        v = int(ENV_INTERVAL)
        return v if RATE_MIN <= v <= RATE_MAX else 15
    except ValueError:
        return 15



def _day_key(ts):
    """Local-time 'YYYY-MM-DD' for a session-activity timestamp — the
    same day attribution the client's buildHistogram uses (tokens count
    on the activity day), so by_day and the histogram agree by design."""
    if not ts:
        ts = 0
    return datetime.datetime.fromtimestamp(
        ts, datetime.timezone.utc
    ).astimezone().strftime("%Y-%m-%d")


def _ro(path):
    """Read-only SQLite connection (WAL-safe for ledger reads)."""
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def available_profiles():
    """Profiles = directories under LEDGER_BASE containing a ledger.db."""
    out = []
    if os.path.isdir(LEDGER_BASE):
        for d in sorted(glob.glob(os.path.join(LEDGER_BASE, "*", "ledger.db"))):
            out.append(os.path.basename(os.path.dirname(d)))
    return out


def _ledger_rows(profile, session_id=""):
    """All ledger rows for a profile, grouped by session_id."""
    path = os.path.join(LEDGER_BASE, profile, "ledger.db")
    if not os.path.exists(path):
        return None
    conn = _ro(path)
    try:
        sql = (
            "SELECT session_id, model, billing_provider, billing_base_url, "
            "billing_mode, task, known_in, known_cached, known_out, "
            "known_calls, last_db_in, last_db_cached, last_db_out, "
            "last_db_calls, live_db_in, live_db_cached, live_db_out, "
            "live_db_calls, first_seen, last_poll FROM ledger_rows"
        )
        params = ()
        if session_id:
            sql += " WHERE session_id = ?"
            params = (session_id,)
        return [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def _session_meta():
    """Metadata for ALL sessions from state.db (read-only, single query).

    Returns {session_id: {title, source, started_at, ended_at, last_active,
    message_count, model, billing_provider, billing_mode,
    cache_write_tokens, reasoning_tokens, estimated_cost_usd}}.

    NOTE: fetched for ALL sessions up front — the ledger route needs
    last_active BEFORE window-filtering and sorting (the ledger's own
    last_poll is bumped every daemon cycle for every row, so it is
    useless as an activity signal; state.db last_active is the real one).
    """
    out = {}
    if not os.path.exists(STATE_DB):
        return out
    conn = _ro(STATE_DB)
    try:
        for r in conn.execute(
            """
            SELECT id, COALESCE(title, '') AS title, source,
                   started_at, ended_at,
                   COALESCE(last_activity_at, ended_at, started_at) AS last_active,
                   message_count, model, billing_provider, billing_mode,
                   cache_write_tokens, reasoning_tokens, estimated_cost_usd,
                   parent_session_id,
                   COALESCE(json_extract(model_config, '$._delegate_from'), '')
                     AS delegate_from
              FROM sessions
            """
        ):
            d = dict(r)
            # Subagent detection (Hermes migrations v16/v30): source tag or
            # the $._delegate_from marker in model_config. parent_session_id
            # ALONE is NOT sufficient — compression lineage splits use it too.
            d["is_subagent"] = bool(
                d.get("source") == "subagent" or d.get("delegate_from"))
            out[r["id"]] = d
        return out
    finally:
        conn.close()


@router.get("/profiles")
async def profiles():
    """Available ledger profiles."""
    return {"profiles": available_profiles()}


@router.get("/ledger")
async def ledger(days: int = 30, since: float = 0, until: float = 0,
                limit: int = 200, session_id: str = "", models: bool = True,
                totals: int = 0, profile: str = "default"):
    """Monotonic known counters, shape-compatible with usage.history.

    Returns sessions[] (one entry per session_id, sums of known counters,
    plus state.db metadata where available) and model_usage[] (per-grain
    ledger rows with known + live values).

    Window: sessions with activity in [since, until). `since`/`until` are
    epoch seconds; `since` is INCLUSIVE, `until` EXCLUSIVE (0 = open).
    Explicit since/until (calendar windows, e.g. month start or Friday
    23:59:59) take precedence; otherwise `days` rolls back from now.
    """
    import time as _time
    from fastapi import HTTPException
    if profile not in available_profiles():
        raise HTTPException(
            status_code=404,
            detail={
                "error": f"profile '{profile}' not found",
                "available": available_profiles(),
                "ts": _time.time(),
            },
        )
    now = _time.time()
    if since:
        cutoff = since
    else:
        cutoff = now - days * 86400 if days and days > 0 else 0
    # Optional EXCLUSIVE upper bound (calendar windows, e.g. workweek
    # Mon 0:00 → Sat 0:00). 0 = open. Also applies to the days-window
    # path, so the shape of the filter stays uniform.
    upper = until if until else 0

    rows = _ledger_rows(profile, session_id=session_id)
    if rows is None:
        return {"sessions": [], "model_usage": []}

    # Group grain rows by session, then resolve per-session ACTIVITY:
    # state.db last_activity_at when the session still exists there,
    # else the ledger's first_seen (ledger-only session, e.g. after a
    # CASCADE delete — last_poll is useless: the daemon bumps it for
    # EVERY row EVERY cycle, so it would put dead sessions on top).
    by_sid = {}
    for r in rows:
        by_sid.setdefault(r["session_id"], []).append(r)

    meta = _session_meta()

    def activity(sid):
        m = meta.get(sid)
        if m and m.get("last_active"):
            return m["last_active"]
        return min(r["first_seen"] for r in by_sid[sid])

    # Window filtering (since/days/until) on REAL activity — same
    # semantics as usage.history's window. `until` is exclusive.
    sids = [s for s in by_sid
            if activity(s) >= cutoff and (not upper or activity(s) < upper)]
    if session_id:
        # Focus-session queries (chip): totals, if requested, scope to
        # that session too — not the whole window.
        sids = [s for s in sids if s == session_id]
    sids = sorted(sids, key=activity, reverse=True)

    # v0.7.0 — window totals: aggregate over ALL sessions in the window
    # BEFORE the limit cut. `sessions[]` stays limited (display list);
    # `totals` is the authoritative full-window sum, so client totals no
    # longer shrink when new sessions push old ones past `limit`.
    # Uses the SAME known_* counters that fill sessions[] — no second
    # bookkeeping. Server stays price-free (cost is client-side via PRICES).
    resp = {}
    if totals and sids:
        t_in = t_cached = t_out = t_calls = 0
        per_model = {}  # (model, billing_provider) -> sums
        per_task = {}   # task (!= '') -> sums  (aux breakdown only)
        per_day = {}    # 'YYYY-MM-DD' from activity -> sums
        for s in sids:
            rs = by_sid[s]
            s_in = sum(r["known_in"] for r in rs)
            s_cached = sum(r["known_cached"] for r in rs)
            s_out = sum(r["known_out"] for r in rs)
            s_calls = sum(r["known_calls"] for r in rs)
            t_in += s_in
            t_cached += s_cached
            t_out += s_out
            t_calls += s_calls
            m = meta.get(s, {})
            for r in rs:
                # billing_provider from the LEDGER grain row — grain-exact
                # and correct even for ledger-only sessions (state.db meta
                # would be None there). Matches the client's per-row pricing
                # path over model_usage[].
                bp = r["billing_provider"] or None
                mk = (r["model"], bp)
                e = per_model.setdefault(
                    mk, {"model": r["model"],
                         "billing_provider": bp,
                         "input_tokens": 0, "cache_read_tokens": 0,
                         "output_tokens": 0, "api_calls": 0, "sessions": set()})
                e["input_tokens"] += r["known_in"]
                e["cache_read_tokens"] += r["known_cached"]
                e["output_tokens"] += r["known_out"]
                e["api_calls"] += r["known_calls"]
                e["sessions"].add(s)
                if r["task"]:
                    tk = r["task"]
                    te = per_task.setdefault(
                        tk, {"task": tk, "input_tokens": 0,
                              "cache_read_tokens": 0, "output_tokens": 0,
                              "api_calls": 0, "sessions": set()})
                    te["input_tokens"] += r["known_in"]
                    te["cache_read_tokens"] += r["known_cached"]
                    te["output_tokens"] += r["known_out"]
                    te["api_calls"] += r["known_calls"]
                    te["sessions"].add(s)
            day = _day_key(activity(s))
            de = per_day.setdefault(
                day, {"day": day, "input_tokens": 0,
                      "cache_read_tokens": 0, "output_tokens": 0,
                      "api_calls": 0, "sessions": set()})
            de["input_tokens"] += s_in
            de["cache_read_tokens"] += s_cached
            de["output_tokens"] += s_out
            de["api_calls"] += s_calls
            de["sessions"].add(s)

        def _ready(d):
            out = dict(d)
            out["sessions"] = len(out["sessions"])
            return out

        resp["totals"] = {
            "sessions": len(sids),
            "input_tokens": t_in,
            "cache_read_tokens": t_cached,
            "output_tokens": t_out,
            "api_call_count": t_calls,
            "by_model": [_ready(e) for e in per_model.values()],
            "by_task": [_ready(e) for e in per_task.values()],
            "by_day": [_ready(e) for e in per_day.values()],
        }
    if not session_id:
        sids = sids[:limit]

    sessions = []
    for sid in sids:
        rs = by_sid[sid]
        m = meta.get(sid, {})
        last_active = max(r["last_poll"] for r in rs)
        sessions.append({
            "id": sid,
            "title": m.get("title", ""),
            "source": m.get("source", "ledger"),
            "started_at": m.get("started_at", min(r["first_seen"] for r in rs)),
            "ended_at": m.get("ended_at"),
            "last_active": m.get("last_active", last_active),
            "message_count": m.get("message_count"),
            "api_call_count": sum(r["known_calls"] for r in rs),
            "input_tokens": sum(r["known_in"] for r in rs),
            "output_tokens": sum(r["known_out"] for r in rs),
            "cache_read_tokens": sum(r["known_cached"] for r in rs),
            "cache_write_tokens": m.get("cache_write_tokens"),
            "reasoning_tokens": m.get("reasoning_tokens"),
            "estimated_cost_usd": m.get("estimated_cost_usd"),
            "model": m.get("model", rs[0]["model"] if rs else ""),
            "billing_provider": m.get("billing_provider"),
            "billing_mode": m.get("billing_mode"),
            # subagent extras (None for ledger-only sessions)
            "is_subagent": m.get("is_subagent", False),
            "parent_session_id": m.get("parent_session_id"),
            # ledger extras
            "ledger_only": sid not in meta,
            "last_poll": last_active,
        })

    model_usage = []
    if models:
        sid_set = set(sids)
        for r in rows:
            if r["session_id"] not in sid_set:
                continue
            model_usage.append({
                "session_id": r["session_id"],
                "model": r["model"],
                "task": r["task"],
                "billing_provider": r["billing_provider"],
                "billing_base_url": r["billing_base_url"],
                "billing_mode": r["billing_mode"],
                "api_calls": r["known_calls"],
                "input_tokens": r["known_in"],
                "output_tokens": r["known_out"],
                "cache_read_tokens": r["known_cached"],
                "first_seen": r["first_seen"],
                "last_seen": r["last_poll"],
                # ledger extras
                "live_in": r["live_db_in"],
                "live_cached": r["live_db_cached"],
                "live_out": r["live_db_out"],
                "live_calls": r["live_db_calls"],
                "last_db_in": r["last_db_in"],
            })

    out: dict = {"sessions": sessions, "model_usage": model_usage}
    # v0.7.0: totals ride along only when requested (totals=1) — old
    # clients and focus-session queries keep the lean response shape.
    if "totals" in resp:
        out["totals"] = resp["totals"]
    return out


@router.get("/events")
async def events(session_id: str, limit: int = 50, profile: str = "default"):
    """Anomaly history (decrease/removed/reappeared) per session."""
    # Profil-Allowlist VOR dem Pfadbau (Security-Batch C1): Muster von
    # /ledger — Traversal- oder absolute Profile bauen nie einen DB-Pfad
    # (der alte exist-Check öffnete fremde ledger.db außerhalb LEDGER_BASE).
    if profile not in available_profiles():
        from fastapi import HTTPException
        raise HTTPException(
            status_code=404,
            detail={"error": f"profile '{profile}' not found",
                    "available": available_profiles()},
        )
    path = os.path.join(LEDGER_BASE, profile, "ledger.db")
    conn = _ro(path)
    try:
        return {"events": [dict(r) for r in conn.execute(
            "SELECT * FROM ledger_events WHERE session_id = ? "
            "ORDER BY id DESC LIMIT ?", (session_id, limit)).fetchall()]}
    finally:
        conn.close()


# v1.5.0 (optional): consumer tracking — usage of services that run
# models OUTSIDE Hermes (Hindsight, …). Config file <LEDGER_BASE>/
# consumers.json (ENV TOKEN_STATS_CONSUMERS); data in <LEDGER_BASE>/
# consumers.db — written by the ledger daemon only, read here mode=ro.
# No config → empty consumer list (the feature is opt-in, never an error).
def _consumers_cfg_path():
    return (os.environ.get("TOKEN_STATS_CONSUMERS")
            or os.path.join(LEDGER_BASE, "consumers.json"))


def _consumers_db_path():
    return (os.environ.get("TOKEN_STATS_CONSUMERS_DB")
            or os.path.join(LEDGER_BASE, "consumers.db"))


def _load_consumers_cfg():
    """Configured consumers, SANITISED (id/name/type/enabled only —
    never base_url or api_key: config transport, no secret exposure)."""
    import json
    try:
        with open(_consumers_cfg_path(), encoding="utf-8") as fh:
            data = json.load(fh)
    except (FileNotFoundError, OSError, ValueError):
        return []
    items = data.get("consumers") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out = []
    for it in items:
        if not isinstance(it, dict):
            continue
        cid = str(it.get("id") or "").strip().lower()
        if not cid:
            continue
        out.append({
            "id": cid,
            "name": str(it.get("name") or cid),
            "type": str(it.get("type") or "").strip().lower(),
            "enabled": it.get("enabled") is not False,
            # optional billing-provider override: the source's own provider
            # field is often just the wire adapter ("openai" for a
            # OpenAI-compatible endpoint) — set the real upstream here (e.g.
            # "opencode-go") so the client's price lookup hits the right
            # table. Not a secret.
            "provider": str(it.get("provider") or "").strip().lower(),
        })
    return out


@router.get("/consumers")
async def consumers(days: int = 30, since: float = 0, until: float = 0):
    """Consumer usage of non-Hermes services (tokens only, pricing is
    client-side — same price-free-server rule as /ledger).

    Window: started_at in [since, until) (epoch seconds; 0 = open);
    otherwise `days` rolls back from now. Aggregated per
    (consumer, local day, model, provider). Token semantics follow the
    pane convention: input_tokens is FRESH input (source prompt tokens
    minus cached), cache_read_tokens the cached read, output_tokens the
    output — in + cached + out is the total.
    """
    import time as _time
    cfg = _load_consumers_cfg()
    out = {"configured": bool(cfg), "consumers": cfg,
           "usage": [], "totals": []}
    if not cfg:
        return out
    path = _consumers_db_path()
    if not os.path.exists(path):
        return out
    now = _time.time()
    cutoff = since if since else (now - days * 86400 if days and days > 0 else 0)
    upper = until if until else 0
    conn = _ro(path)
    try:
        sql = (
            "SELECT consumer_id, "
            "  strftime('%Y-%m-%d', started_at, 'unixepoch', 'localtime') AS day, "
            "  model, provider, "
            "  COUNT(*) AS api_calls, "
            "  SUM(CASE WHEN status = 'success' THEN 0 ELSE 1 END) AS error_calls, "
            "  COALESCE(SUM(input_tokens), 0) AS raw_input, "
            "  COALESCE(SUM(cached_tokens), 0) AS cache_read_tokens, "
            "  COALESCE(SUM(output_tokens), 0) AS output_tokens, "
            "  COALESCE(SUM(thoughts_tokens), 0) AS reasoning_tokens "
            "FROM consumer_requests WHERE started_at >= ? "
        )
        params = [cutoff]
        if upper:
            sql += "AND started_at < ? "
            params.append(upper)
        sql += "GROUP BY consumer_id, day, model, provider "
        sql += "ORDER BY day DESC, api_calls DESC"
        rows = conn.execute(sql, tuple(params)).fetchall()
        meta = {}
        try:
            for m in conn.execute(
                    "SELECT consumer_id, key, value FROM consumers_meta"):
                meta.setdefault(m["consumer_id"], {})[m["key"]] = m["value"]
        except sqlite3.Error:
            pass  # pre-1.5 DB without the meta table — not fatal
    finally:
        conn.close()
    # per-consumer last poll / error (status line for the pane)
    for c in out["consumers"]:
        m = meta.get(c["id"], {})
        try:
            c["last_poll"] = float(m["last_poll"]) if m.get("last_poll") else None
        except (TypeError, ValueError):
            c["last_poll"] = None
        c["last_error"] = m.get("last_error") or None

    cons_provider = {c["id"]: (c.get("provider") or "") for c in out["consumers"]}
    usage = {}   # (consumer, day, model, provider) -> summed row
    totals = {}
    for r in rows:
        cached = int(r["cache_read_tokens"] or 0)
        # source prompt tokens INCLUDE cached — the pane convention is
        # fresh input + cache_read + output (no double counting)
        inp = max(0, int(r["raw_input"] or 0) - cached)
        out_tok = int(r["output_tokens"] or 0)
        reas = int(r["reasoning_tokens"] or 0)
        calls = int(r["api_calls"] or 0)
        errs = int(r["error_calls"] or 0)
        raw_prov = r["provider"] or ""
        # optional billing-provider override from the config; never applied
        # to "local" rows (locally-run models have no billing provider)
        cprov = cons_provider.get(r["consumer_id"], "")
        prov = cprov if (cprov and raw_prov != "local") else raw_prov
        key = (r["consumer_id"], r["day"], r["model"], prov)
        e = usage.get(key)
        if e is None:
            e = usage[key] = {
                "consumer_id": r["consumer_id"], "day": r["day"],
                "model": r["model"], "provider": prov,
                "api_calls": 0, "error_calls": 0, "input_tokens": 0,
                "cache_read_tokens": 0, "output_tokens": 0,
                "reasoning_tokens": 0,
            }
        e["api_calls"] += calls
        e["error_calls"] += errs
        e["input_tokens"] += inp
        e["cache_read_tokens"] += cached
        e["output_tokens"] += out_tok
        e["reasoning_tokens"] += reas
        t = totals.setdefault(r["consumer_id"], {
            "consumer_id": r["consumer_id"], "api_calls": 0,
            "error_calls": 0, "input_tokens": 0, "cache_read_tokens": 0,
            "output_tokens": 0, "reasoning_tokens": 0})
        t["api_calls"] += calls
        t["error_calls"] += errs
        t["input_tokens"] += inp
        t["cache_read_tokens"] += cached
        t["output_tokens"] += out_tok
        t["reasoning_tokens"] += reas
    out["usage"] = sorted(usage.values(),
                          key=lambda e: (e["day"], e["api_calls"]),
                          reverse=True)
    out["totals"] = list(totals.values())
    return out


@router.get("/prices")
async def get_prices():
    """User-maintained price overrides (see the README "Custom prices").

    Returns {} when no overrides have been stored — the client then runs
    purely on its built-in tables. The file is read per request so edits
    (scp, editor) are picked up without a dashboard restart.
    """
    import json
    if not os.path.exists(USER_PRICES_PATH):
        return {"prices": {}, "providerPrices": {}}
    try:
        with open(USER_PRICES_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return {"prices": {}, "providerPrices": {}}
        return {
            "prices": data.get("prices") if isinstance(data.get("prices"), dict) else {},
            "providerPrices": (data.get("providerPrices")
                               if isinstance(data.get("providerPrices"), dict) else {}),
        }
    except (json.JSONDecodeError, OSError):
        return {"prices": {}, "providerPrices": {}}


def _validate_rates(entry):
    """Mirror of the client's _validateUserEntry: dict with finite,
    non-negative numbers; missing rates default to 0; an entry without
    any rate is invalid (not a free model — explicit 0s for that)."""
    if not isinstance(entry, dict):
        return None
    out = {}
    for key in ("input", "cached", "output"):
        if key in entry and entry[key] is not None:
            try:
                val = float(entry[key])
            except (TypeError, ValueError):
                return None
            if val != val or val in (float("inf"), float("-inf")) or val < 0:
                return None
            out[key] = val
        else:
            out[key] = 0.0
    if not any(key in entry and entry[key] is not None for key in ("input", "cached", "output")):
        return None
    return out


@router.put("/prices")
async def put_prices(request: dict):
    """Store user price overrides. Body schema (all optional):

        {"prices": {"model-id": {"input": x, "cached": y, "output": z}},
         "providerPrices": {"provider": {"model-id": {...}}}}

    Rates are USD per 1M tokens, >= 0, missing rates default to 0.
    Invalid entries are DROPPED (collected in `rejected`), the valid ones
    are stored — a partially bad file must not block the good entries.
    Semantics identical to the desktop plugin's file-based loader.
    """
    import json
    prices = request.get("prices") if isinstance(request, dict) else None
    provider_prices = request.get("providerPrices") if isinstance(request, dict) else None
    # Entry-Cap am Handler-Anfang (Security-Batch C3): der Store bleibt
    # bounded — 500 Einträge über beide Tabellen, darüber 413 ohne dass
    # der Store je berührt wird. Nicht-dict-Provider-Tabellen zählen als
    # 0 (der Handler-Loop verwirft sie ohnehin, sie erreichen nie den
    # Store).
    total = len(prices or {}) + sum(
        len(t) for t in (provider_prices or {}).values() if isinstance(t, dict))
    if total > 500:
        return JSONResponse(status_code=413, content={
            "ok": False, "error": "price override store limit is 500 entries"})
    clean = {}
    clean_provider = {}
    rejected = []
    if isinstance(prices, dict):
        for model, entry in prices.items():
            key = str(model or "").strip()
            rates = _validate_rates(entry)
            if not key or rates is None:
                if key:
                    rejected.append(key)
                continue
            clean[key] = rates
    if isinstance(provider_prices, dict):
        for provider, models in provider_prices.items():
            pkey = str(provider or "").strip().lower()
            if not pkey or not isinstance(models, dict):
                continue
            table = {}
            for model, entry in models.items():
                key = str(model or "").strip()
                rates = _validate_rates(entry)
                if not key or rates is None:
                    if key:
                        rejected.append(f"{pkey}/{key}")
                    continue
                table[key] = rates
            if table:
                clean_provider[pkey] = table
    payload = {"prices": clean, "providerPrices": clean_provider}
    tmp = USER_PRICES_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, USER_PRICES_PATH)
    return JSONResponse({
        "ok": True,
        "applied": len(clean),
        "appliedProvider": sum(len(t) for t in clean_provider.values()),
        "rejected": rejected,
        # Kein Full-Payload-Echo mehr (Security-Batch C3): 'stored' trägt
        # Counts statt Inhalt — kein Client konsumiert das Feld (grep über
        # plugin.js/web-entry.js), und der Echo vergrößerte unbegrenzt
        # Antworten proportional zum Cap.
        "stored": {"prices": len(clean),
                   "providerPrices": sum(len(t) for t in clean_provider.values())},
    })


@router.get("/health")
async def health(profile: str = "default"):
    """Daemon liveness: row count + freshness of the last poll.

    v0.5.0: freshness comes from ledger_meta.heartbeat (written every
    cycle, ~16 bytes). MAX(last_poll) freezes once ALL sessions are
    archived (archive cut-off) — it is kept only as a fallback for
    ledger DBs created before the heartbeat existed.
    v1.2.0: also exposes the effective poll interval and the next
    poll time; the ok window is interval-relative (2 × interval)
    instead of a hard 120 s — at rate 300 a hard 120 s would be a
    permanent false alarm.
    """
    # Profil-Allowlist VOR dem Pfadbau (Security-Batch C1): unbekannte
    # Profile antworten den /ledger-404 statt 200/ok=False — der ok=False-
    # Zweig war ein Pfad-Orakel und öffnete fremde DBs (rows-Disclosure).
    if profile not in available_profiles():
        from fastapi import HTTPException
        raise HTTPException(
            status_code=404,
            detail={"error": f"profile '{profile}' not found",
                    "available": available_profiles()},
        )
    path = os.path.join(LEDGER_BASE, profile, "ledger.db")
    import time as _time
    conn = _ro(path)
    try:
        rows = conn.execute("SELECT COUNT(*) FROM ledger_rows").fetchone()[0]
        hb = conn.execute(
            "SELECT value FROM ledger_meta WHERE key = 'heartbeat'"
        ).fetchone()
        last_poll = hb[0] if hb else conn.execute(
            "SELECT COALESCE(MAX(last_poll), 0) FROM ledger_rows"
        ).fetchone()[0]
        age = _time.time() - last_poll if last_poll else None
        interval = _effective_interval()
        return {
            "ok": bool(last_poll) and age is not None and age < 2 * interval,
            "profile": profile,
            "rows": rows,
            "last_poll": last_poll,
            "age_seconds": round(age, 1) if age is not None else None,
            "source": "heartbeat" if hb else "last_poll_fallback",
            "interval": interval,
            "next_poll": (last_poll + interval) if last_poll else None,
        }
    finally:
        conn.close()


@router.api_route("/poll", methods=["GET", "POST"])
async def trigger_poll():
    """Request an immediate daemon poll cycle.

    Creates <LEDGER_BASE>/poll_now — the daemon's slice-sleep wakes every
    1 s, sees the flag, runs the next cycle immediately and removes it.
    Dual verbs are a documented concession: the desktop plugin host's
    ctx.rest verb support is unverified — GET keeps the trigger reachable
    from every client (the web entry uses POST).
    """
    try:
        os.makedirs(LEDGER_BASE, exist_ok=True)
        open(POLL_NOW_PATH, "a").close()  # create-or-noop: presence IS the signal
        return {"ok": True, "triggered": True, "interval": _effective_interval()}
    except OSError as e:
        # Details nur serverseitig (Security-Batch C2): str(e) trägt Pfad
        # und errno — das Log bekommt den Fehler, der Body nur das Faktum.
        print(f"[token-stats] /poll trigger write failed: {e}",
              file=sys.stderr, flush=True)
        return JSONResponse(status_code=500, content={
            "ok": False, "error": "daemon control write failed"})


@router.api_route("/poll-rate", methods=["GET", "PUT", "POST"])
async def poll_rate(seconds: int = None, request: Request = None):
    """Read (no args) or set (seconds via query OR JSON body) the daemon
    polling rate, RATE_MIN..RATE_MAX seconds. The daemon picks the new
    rate up at its next cycle — no restart. GET-with-seconds = desktop
    compat (same concession as /poll).
    """
    if seconds is None and request is not None:
        try:
            seconds = int((await request.json()).get("seconds"))
        except Exception:  # noqa: BLE001 — body optional (GET/compat)
            seconds = None
    if seconds is None:
        return {"ok": True, "interval": _effective_interval(),
                "range": [RATE_MIN, RATE_MAX]}
    if not (RATE_MIN <= seconds <= RATE_MAX):
        return JSONResponse(status_code=422, content={
            "ok": False, "error": f"seconds must be {RATE_MIN}..{RATE_MAX}"})
    try:
        os.makedirs(LEDGER_BASE, exist_ok=True)
        tmp = POLL_INTERVAL_PATH + ".tmp"
        with open(tmp, "w") as f:
            f.write(str(seconds))
        os.replace(tmp, POLL_INTERVAL_PATH)  # atomic swap
    except OSError as e:
        # Details nur serverseitig (Security-Batch C2): str(e) trägt Pfad
        # und errno — das Log bekommt den Fehler, der Body nur das Faktum.
        print(f"[token-stats] /poll-rate write failed: {e}",
              file=sys.stderr, flush=True)
        return JSONResponse(status_code=500, content={
            "ok": False, "error": "daemon control write failed"})
    return {"ok": True, "interval": seconds, "range": [RATE_MIN, RATE_MAX]}
