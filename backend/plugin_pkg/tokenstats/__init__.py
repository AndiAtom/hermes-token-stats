"""``/tokenstats`` — token totals and cost from the token-stats known ledger.

Head-up CLI view for users who never open the desktop pane. Reads the
ledger DB directly (``mode=ro``), so it needs no gateway route and no
``ctx.rest`` — the native plugin and the desktop chip therefore read the
same ledger, though the chip additionally applies the pane's UI-only
settings (user price overrides, the EU region factor and the EUR display
default); this command reports USD list price with the EUR list-price
mirror in parentheses — same ``EUR_RATE`` the clients use, so CLI and
pane cannot disagree.

Windows mirror the pane's calendar presets: ``1d`` (today, since local
midnight), ``5d`` (this workweek, Mon 00:00), ``30d`` (this calendar month,
since the 1st), plus ``all`` (whole ledger) and one intentionally rolling
preset, ``7d`` (the default). Because a slash command has no focused
session, the default is an aggregate over the window rather than the
chip's per-session reading.

Window attribution uses real session activity — ``last_activity_at`` from
state.db, falling back to the ledger's ``first_seen`` — exactly as the pane
does. It deliberately does NOT use the ledger's ``last_poll``: the engine
bumps that only when a counter moves, so for a quiet session it is neither
"last activity" nor "last poll" but "last poll that saw a delta", which
would keep weeks-old sessions inside a 7-day window.

Cost is computed from the same price tables the desktop chip and pane use
— parsed out of the shipped ``plugin.js`` rather than duplicated here, so
CLI and UI cannot disagree. Unpriced models stay ``—`` and are excluded
from the total (marked ``≈``) instead of contributing a fabricated number.
"""
from __future__ import annotations

import datetime
import glob
import logging
import os
import shlex
import sqlite3
import time
from typing import Optional

logger = logging.getLogger(__name__)

LEDGER_BASE = os.path.expanduser(os.environ.get("LEDGER_BASE", "~/token-stats-ledger"))

# Price source of truth: plugin.js. The desktop plugin owns the canonical
# PRICES / PRICES_PROVIDER tables, and the CLI must not fork them — a second
# hardcoded copy silently drifts and the CLI then reports different costs than
# the pane for the same ledger.
#
# Resolution order:
#   1. prices.json next to THIS file — generated from plugin.js by
#      scripts/gen_prices_usage.py and shipped with the plugin. This is the
#      only candidate that exists for a pure CLI install (no desktop plugin,
#      no repo checkout), which is the audience /tokenstats is FOR.
#   2. plugin.js parsed live — repo checkouts and machines with the desktop
#      plugin installed, so a developer editing prices sees the change
#      immediately without regenerating.
# Parsed once per process.
_HERE = os.path.dirname(os.path.abspath(__file__))

_PLUGIN_JS_CANDIDATES = (
    os.path.join(_HERE, "..", "..", "..", "plugin.js"),          # repo layout
    os.path.join(os.path.expanduser("~"), ".hermes", "desktop-plugins",
                 "token-stats", "plugin.js"),                    # desktop install
)

_PRICE_CACHE: Optional[dict] = None


def _js_prices(src: str, const: str) -> dict:
    """Parse ``const <const> = { ... }`` into {model: (in, cached, out)}.

    Fallback only — the shipped prices.json is preferred. Strict on purpose:
    anything that does not match is skipped rather than guessed, so a future
    JS syntax change degrades to "fewer priced models", never to wrong prices.
    """
    import re

    start = src.find("const " + const + " = {")
    if start < 0:
        return {}
    end = src.find("\n}", start)
    if end < 0:
        return {}
    block = src[start:end]
    row = re.compile(
        r"'([^']+)'\s*:\s*\{\s*input:\s*(-?[\d.]+)\s*,\s*"
        r"cached:\s*(-?[\d.]+)\s*,\s*output:\s*(-?[\d.]+)\s*\}"
    )
    out = {}
    for m in row.finditer(block):
        try:
            out[m.group(1)] = (float(m.group(2)), float(m.group(3)), float(m.group(4)))
        except ValueError:
            continue
    return out


def _normalize(raw: dict) -> dict:
    """JSON lists -> tuples, and validate the shape."""
    model = {k: tuple(float(x) for x in v) for k, v in (raw.get("model") or {}).items()}
    prov = {}
    for name, sub in (raw.get("provider") or {}).items():
        if isinstance(sub, dict) and sub:
            prov[name] = {k: tuple(float(x) for x in v) for k, v in sub.items()}
    out = {"model": model, "provider": prov}
    rate = raw.get("eur_rate")
    if isinstance(rate, (int, float)) and rate > 0:
        out["eur_rate"] = float(rate)
    return out


def _load_prices() -> dict:
    """{'model': {...}, 'provider': {provider: {model: {...}}}}.

    Cached only when non-empty: a long-lived process that starts before the
    desktop plugin exists must not pin an empty table forever.
    """
    global _PRICE_CACHE
    if _PRICE_CACHE:
        return _PRICE_CACHE

    # 1. Shipped JSON (always present in a deployed plugin).
    try:
        import json
        with open(os.path.join(_HERE, "prices.json"), encoding="utf-8") as fh:
            data = _normalize(json.load(fh))
        if data["model"]:
            _PRICE_CACHE = data
            return data
    except (OSError, ValueError):
        logger.debug("usage: prices.json unreadable, falling back to plugin.js",
                     exc_info=True)

    # 2. Parse plugin.js live.
    src = ""
    for cand in _PLUGIN_JS_CANDIDATES:
        try:
            with open(os.path.normpath(cand), encoding="utf-8") as fh:
                src = fh.read()
            break
        except OSError:
            continue

    model = _js_prices(src, "PRICES")
    providers = {}
    for name, const in (("openrouter", "PRICES_OPENROUTER"),
                        ("nous", "PRICES_NOUS"),
                        ("opencode-go", "PRICES_OPENCODE_GO")):
        sub = _js_prices(src, const)
        if sub:
            providers[name] = sub
    # The client aliases PRICES_PROVIDER.nous -> PRICES_OPENROUTER when there
    # is no dedicated Nous table; mirror that so Nous rows price like the UI.
    if "nous" not in providers and "openrouter" in providers:
        providers["nous"] = dict(providers["openrouter"])

    _PRICE_CACHE = {"model": model, "provider": providers}
    if not model:
        logger.debug("usage: no price table found (prices.json and plugin.js "
                     "both unavailable) — cost will render —")
    return _PRICE_CACHE


# USD → EUR list-price mirror factor, shared source with the clients
# (plugin.js EUR_RATE → generated prices.json → here). Same trade-off as the
# price tables: this is the LIST-price equivalent, not a bank rate — it exists
# so CLI and pane cannot disagree, not to track forex. Fallback 0.85 matches
# the plugin.js constant a stale prices.json predating eur_rate was built from.
FALLBACK_EUR_RATE = 0.85


def _eur_rate() -> float:
    rate = _load_prices().get("eur_rate")
    return rate if isinstance(rate, float) and rate > 0 else FALLBACK_EUR_RATE

WINDOWS = {
    "1d": ("today", "calendar"),
    "yesterday": ("yesterday", "day_prev"),
    "5d": ("this workweek", "workweek"),
    "7d": ("last 7 days", "rolling7"),
    "30d": ("this month", "month"),
    "all": ("all time", "all"),
}

# Tokens that remain options after `session` in the slash-command parser;
# anything else directly after `session` is treated as a session id/title query.
_SESSION_OPTION_WORDS = set(WINDOWS) | {
    "models", "all-models", "-m", "cost", "session", "profile",
    "date", "since", "until", "-h", "--help", "help",
}


def _fmt_cost(usd: Optional[float]) -> str:
    """`$X.XX (€Y.YY)` — EUR in parentheses behind USD.

    None (unpriced model) stays `—`; callers mark the block `≈`. EUR mirrors
    list price via the shared EUR_RATE, NOT an exchange rate — same semantics
    as the pane, so CLI and UI cannot disagree.
    """
    if usd is None:
        return "—"
    return f"${usd:.2f} (€{usd * _eur_rate():.2f})"


def _model_label(model: str, provider: str, width: int = 24) -> str:
    """`model@provider` when provider-scoped, else the model id.

    Truncates the MODEL part (never the provider — a truncated provider
    suffix would read as a different, wrong provider) to `width` chars.
    """
    if not provider:
        return model[:width]
    if len(model) + 1 + len(provider) <= width:
        return model + "@" + provider
    budget = width - len(provider) - 1  # -1 for the '@'
    if budget < 4:  # degenerate: provider alone fills the column
        return (model + "@" + provider)[:width]
    return model[:budget] + "@" + provider


def _label_width(groups: dict[tuple[str, str], list]) -> int:
    """Column width for the breakdown. Computed from the RAW (model,
    provider) keys — NOT from already-truncated labels, which would pin
    the width at its own fallback forever. Min 24 (the historical layout
    when no provider is scoped), capped at 36 so a long OpenRouter slug
    cannot push the cost column off the pane."""
    longest = max(
        (len(m) + len(p) + 1 for m, p in groups), default=24
    )
    return min(36, max(24, longest))


def _fmt_cost_or_none(i: int, ca: int, o: int,
                      model: str, provider: str) -> Optional[float]:
    """Group cost with the clients' zero-usage semantics.

    estimateCost() in plugin.js returns null when in=cached=out=0 — a
    zero-usage row is NOT a $0.00 claim, it is no claim at all (the pane
    renders it as `—`). Mirror that so CLI and pane agree row by row.
    """
    if not i and not ca and not o:
        return None
    return _cost(i, ca, o, model, provider)


def _model_sort_key(key: tuple[str, str], by_cost: bool,
                    groups: dict[tuple[str, str], list]):
    """Default: tokens desc (cheap-but-cached models still rank high, the
    pane's reasoning). `models cost`: cost desc, unpriced last, then tokens
    desc as the tiebreak."""
    i, ca, o, _calls = groups[key]
    tokens = -(i + ca + o)
    if not by_cost:
        return (tokens,)
    c = _cost(i, ca, o, key[0], key[1])
    return (c is None, -(c or 0.0), tokens)

HELP = """Usage: /tokenstats [1d|yesterday|5d|7d|30d|all] [models] [cost] [session] [profile NAME]
       /tokenstats date today|yesterday|YYYY-MM-DD [models] [profile NAME]
       /tokenstats since DATE [until DATE] [models] [profile NAME]

  /tokenstats            token totals for the last 7 days (default)
  /tokenstats 1d         today only (since local midnight)
  /tokenstats yesterday  yesterday only (local calendar day)
  /tokenstats 5d         this workweek (since Mon 00:00)
  /tokenstats 30d        this calendar month (since the 1st)
  /tokenstats date D     one local calendar day: today, yesterday or YYYY-MM-DD
  /tokenstats since D [until D]
                         inclusive local calendar days; open-ended when a
                         bound is omitted (until includes the whole end day)
  /tokenstats models     per-model breakdown for the window
  /tokenstats models cost  breakdown sorted by cost (unpriced last)
  /tokenstats session    THIS session only (the CLI session you are in)
  /tokenstats session ID|"TITLE"
                         one specific session by id/prefix or quoted title
  /tokenstats profile X  read ledger profile X instead of 'default'

Dates select sessions whose last activity falls in the range (local days);
a session spanning midnight is counted on its last-activity day.

Cost prints USD list price with the EUR list-price mirror in
parentheses — $1.00 (€0.85) — the same EUR_RATE the desktop pane uses,
not an exchange rate.
"""


def _ledger_path(profile: str) -> str:
    return os.path.join(LEDGER_BASE, profile, "ledger.db")


def _known_profile(profile: str) -> bool:
    """Allowlist (Security-Batch C1): ein Profil ist nur der Basename
    eines Verzeichnisses DIREKT unter LEDGER_BASE mit ledger.db. Alles
    andere — ``../..``, absolute Pfade — ist kein Profil und baut nie
    einen Pfad außerhalb LEDGER_BASE."""
    return profile in {
        os.path.basename(os.path.dirname(d))
        for d in glob.glob(os.path.join(LEDGER_BASE, "*", "ledger.db"))
    }


def _no_ledger_reply(profile: str) -> str:
    """Antwort für Profile außerhalb der Allowlist (Security-Batch C1):
    bekannte Profile auflisten statt einen konstruierten Pfad zu echoen —
    die frühere ``expected: {path}``-Zeile war ein Pfad-Orakel."""
    others = _profiles()
    hint = f"\n  known profiles: {', '.join(others)}" if others else ""
    return (
        f"Token Stats: no ledger for profile '{profile}'.{hint}\n"
        "  install the ledger daemon first (backend/install.sh), or set LEDGER_BASE."
    )


def _profiles() -> list[str]:
    if not os.path.isdir(LEDGER_BASE):
        return []
    return sorted(
        d for d in os.listdir(LEDGER_BASE)
        if os.path.exists(os.path.join(LEDGER_BASE, d, "ledger.db"))
    )


def _connect(path: str) -> Optional[sqlite3.Connection]:
    """Read-only handle. Never creates the DB, never blocks the daemon."""
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        return conn
    except sqlite3.Error:
        logger.debug("usage: cannot open %s", path, exc_info=True)
        return None


def _heartbeat_age(conn: sqlite3.Connection) -> Optional[float]:
    """Seconds since the daemon last polled; None when never seen."""
    try:
        row = conn.execute(
            "SELECT value FROM ledger_meta WHERE key = 'heartbeat'"
        ).fetchone()
    except sqlite3.Error:
        return None
    return (time.time() - row["value"]) if row else None


def _parse_local_date(value: str) -> Optional[datetime.date]:
    """Parse ``today`` / ``yesterday`` / strict ``YYYY-MM-DD`` to a local date.

    Returns None on anything else — callers turn that into a readable error
    line (never a traceback, never a guess).
    """
    v = str(value or "").strip().lower()
    today = datetime.date.today()
    if v == "today":
        return today
    if v == "yesterday":
        return today - datetime.timedelta(days=1)
    if (len(v) == 10 and v[4] == "-" and v[7] == "-"
            and v[:4].isdigit() and v[5:7].isdigit() and v[8:].isdigit()):
        try:
            return datetime.date.fromisoformat(v)
        except ValueError:
            return None
    return None


def _local_midnight(day: datetime.date) -> float:
    """Local 00:00 of *day* as epoch seconds (datetime-based, DST-safe)."""
    return datetime.datetime(day.year, day.month, day.day).timestamp()


def _day_label(day: datetime.date) -> str:
    """Readable header label for one local calendar day."""
    today = datetime.date.today()
    if day == today:
        return f"today ({day.isoformat()})"
    if day == today - datetime.timedelta(days=1):
        return f"yesterday ({day.isoformat()})"
    return day.isoformat()


def _window_bounds(window: str) -> tuple[float, float]:
    """``(since_inclusive, until_exclusive)`` for a named window; 0 = open.

    Calendar semantics, matching the pane's presets:
      1d        -> local midnight today
      yesterday -> local midnight yesterday to local midnight today
      5d        -> Monday 00:00 of the current week
      7d        -> rolling 7 days (the one intentionally rolling preset)
      30d       -> the 1st of the current month, local midnight
      all       -> no bounds

    Built with datetime rather than time.mktime: mktime on a 9-tuple is
    DST-fragile and can land an hour off on transition days.
    """
    kind = WINDOWS[window][1]
    now = datetime.datetime.now()
    if kind == "all":
        return 0.0, 0.0
    if kind == "day_prev":
        today = now.date()
        return (_local_midnight(today - datetime.timedelta(days=1)),
                _local_midnight(today))
    if kind == "calendar":
        start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    elif kind == "workweek":
        start = (now - datetime.timedelta(days=now.weekday())).replace(
            hour=0, minute=0, second=0, microsecond=0)
    elif kind == "month":
        start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    else:  # rolling7
        return time.time() - 7 * 86400, 0.0
    return start.timestamp(), 0.0


def _cutoff(window: str) -> float:
    """Lower bound of a named window (kept for callers/tests; 0 = open)."""
    return _window_bounds(window)[0]


def _fmt_int(n: int) -> str:
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(n)


def _price_for(model: str, provider: str = "") -> Optional[tuple[float, float, float]]:
    """Resolve a price the same way the clients' estimateCost() does.

    Order: PRICES_PROVIDER[provider][model] → PRICES[model] → None.
    Provider keys match billing_provider EXACTLY (no prefix match), matching
    the documented client behavior; model ids fall back to longest-prefix so
    dated variants (…-2411) price like their base id.
    """
    prices = _load_prices()
    if provider:
        sub = prices["provider"].get(provider)
        if sub and model in sub:
            return sub[model]
    table = prices["model"]
    if model in table:
        return table[model]
    for key in sorted(table, key=len, reverse=True):
        if model.startswith(key):
            return table[key]
    return None


def _cost(inp: int, cached: int, out: int, model: str,
          provider: str = "") -> Optional[float]:
    p = _price_for(model, provider)
    if p is None:
        return None
    pin, pcached, pout = p
    return (inp / 1e6) * pin + (cached / 1e6) * pcached + (out / 1e6) * pout


def _rows(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    """Every ledger row. Window filtering happens on REAL activity, below."""
    return conn.execute(
        "SELECT session_id, model, billing_provider, task, known_in, "
        "known_cached, known_out, known_calls, first_seen, last_poll "
        "FROM ledger_rows"
    ).fetchall()


def _session_activity() -> dict:
    """session_id -> last_activity_at from state.db, read-only.

    This is what the pane uses (plugin_api._session_meta) and what the clients
    treat as the real activity signal. The ledger's own last_poll is NOT
    usable for windowing: engine.py bumps it only on a dirty counter and
    freezes it otherwise, so it is neither "last activity" nor "last poll" —
    it is "last poll that observed a delta". Using it made the 7d window keep
    sessions that started weeks earlier, with their whole lifetime counters.
    Missing state.db (a pure-ledger profile) -> empty map, caller falls back
    to first_seen.
    """
    out: dict = {}
    state_db = os.path.expanduser(
        os.environ.get("LEDGER_STATE_DB", "~/.hermes/state.db"))
    if not os.path.exists(state_db):
        return out
    try:
        conn = sqlite3.connect(f"file:{state_db}?mode=ro", uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
    except sqlite3.Error:
        return out
    try:
        for r in conn.execute(
            "SELECT id, COALESCE(last_activity_at, ended_at, started_at, 0) "
            "AS last_active FROM sessions"
        ):
            val = r["last_active"]
            if val:
                out[r["id"]] = float(val)
    except sqlite3.Error:
        logger.debug("usage: state.db session activity query failed", exc_info=True)
    finally:
        conn.close()
    return out


def _render(window: str, want_models: bool, profile: str,
            want_cost_sort: bool = False) -> str:
    since, until = _window_bounds(window)
    return _render_bounds(since, until, WINDOWS[window][0],
                          want_models, profile, want_cost_sort)


def _render_bounds(since: float, until: float, label: str,
                   want_models: bool, profile: str,
                   want_cost_sort: bool = False) -> str:
    """Render one aggregate block for the half-open activity window
    ``[since, until)`` (0 = open bound). Shared by named presets and
    explicit date/range queries so every view uses the same attribution
    and formatting."""
    # Profil-Allowlist vor dem Pfadbau (Security-Batch C1): unbekannte
    # Profile erreichen _ledger_path nie — die Reply nennt nur bekannte
    # Profile statt den früheren 'expected: {path}'-Pfad zu echoen.
    if not _known_profile(profile):
        return _no_ledger_reply(profile)
    path = _ledger_path(profile)

    conn = _connect(path)
    if conn is None:
        return f"Token Stats: ledger at {path} is unreadable (permissions?)."

    try:
        all_rows = _rows(conn)
        age = _heartbeat_age(conn)
    except sqlite3.Error as exc:
        return f"Token Stats: ledger query failed ({exc})."
    finally:
        conn.close()

    # Window on REAL session activity (state.db last_activity_at), falling
    # back to the ledger's first_seen for sessions state.db no longer knows.
    # Never on last_poll — see _session_activity(). `until` is exclusive.
    activity = _session_activity()
    rows = []
    for r in all_rows:
        when = activity.get(r["session_id"]) or r["first_seen"] or 0
        if (not since or when >= since) and (not until or when < until):
            rows.append(r)

    lines = [f"Token Stats — {label} (profile: {profile})", "─" * 46]

    if not rows:
        lines.append("  no usage recorded in this window")
        if age is not None and age > 300:
            lines.append(f"  (daemon last polled {_fmt_age(age)} ago — is it running?)")
        return "\n".join(lines)

    total_in = sum(r["known_in"] or 0 for r in rows)
    total_cached = sum(r["known_cached"] or 0 for r in rows)
    total_out = sum(r["known_out"] or 0 for r in rows)
    total_calls = sum(r["known_calls"] or 0 for r in rows)
    sessions = len({r["session_id"] for r in rows})

    # Aggregated cost per (model, provider) group — a model is either priced
    # or not; provider-scoped prices win over model-only, as in the clients.
    cost_total = 0.0
    unpriced = False
    groups: dict[tuple[str, str], list] = {}
    for r in rows:
        key = (r["model"], r["billing_provider"] or "")
        acc = groups.setdefault(key, [0, 0, 0, 0])
        acc[0] += r["known_in"] or 0
        acc[1] += r["known_cached"] or 0
        acc[2] += r["known_out"] or 0
        acc[3] += r["known_calls"] or 0
    for (model, provider), (i, ca, o, _calls) in groups.items():
        c = _fmt_cost_or_none(i, ca, o, model, provider)
        if c is None:
            unpriced = True
        else:
            cost_total += c

    prompt = total_in + total_cached
    hit = (total_cached / prompt * 100) if prompt else 0.0

    lines.append(f"  {'sessions':<12} {sessions}")
    lines.append(f"  {'input':<12} {_fmt_int(total_in)}")
    lines.append(f"  {'cached':<12} {_fmt_int(total_cached)}  ({hit:.1f}% hit)")
    lines.append(f"  {'output':<12} {_fmt_int(total_out)}")
    lines.append(f"  {'tokens':<12} {_fmt_int(prompt + total_out)}")
    lines.append(f"  {'api calls':<12} {total_calls}")
    approx = "≈" if unpriced else ""
    lines.append(f"  {'cost':<12} {approx}{_fmt_cost(cost_total)}")

    if want_models:
        lines.append("─" * 46)
        # Group by (model, provider) so a provider-scoped price is used —
        # the same model can cost differently on different providers.
        # The token column is in+cached+out, which is why a cheap-per-token
        # but heavily-cached model can dominate a row with a small cost.
        per: dict[tuple[str, str], list] = {}
        for r in rows:
            key = (r["model"], r["billing_provider"] or "")
            acc = per.setdefault(key, [0, 0, 0, 0])
            acc[0] += r["known_in"] or 0
            acc[1] += r["known_cached"] or 0
            acc[2] += r["known_out"] or 0
            acc[3] += r["known_calls"] or 0
        width = _label_width(per)
        labels = {k: _model_label(k[0], k[1], width) for k in per}
        lines.append(f"  {'model':<{width}} {'tokens':>8} {'calls':>5} {'cost':>16}")
        for (model, provider) in sorted(
            per, key=lambda k: _model_sort_key(k, want_cost_sort, per)
        ):
            i, ca, o, calls = per[(model, provider)]
            cost = _fmt_cost(_fmt_cost_or_none(i, ca, o, model, provider))
            lines.append(
                f"  {labels[(model, provider)]:<{width}} "
                f"{_fmt_int(i + ca + o):>8} {calls:>5} {cost:>16}"
            )

    if unpriced:
        lines.append("  ≈ unpriced models excluded from the cost total")
    if age is not None:
        lines.append(f"  ledger heartbeat: {_fmt_age(age)} ago")
    return "\n".join(lines)


def _fmt_age(seconds: float) -> str:
    if seconds < 90:
        return f"{int(seconds)}s"
    if seconds < 5400:
        return f"{int(seconds / 60)}m"
    return f"{seconds / 3600:.1f}h"


def _render_session(session_id: str, want_models: bool, profile: str,
                    *, label: Optional[str] = None) -> str:
    """Per-session view for ``/tokenstats session`` — the CLI twin of the chip.

    Same ledger, same price resolution as the aggregate view, restricted to
    the rows of ONE session. Defaults to the calling session (injected by
    core's plugin_command_dispatch as the ``session_id`` context keyword);
    an explicit lookup passes ``label`` (session title) for the header.
    """
    if not session_id:
        return (
            "Token Stats: no session context on this surface —\n"
            "  /tokenstats session needs the session it is typed in.\n"
            "  Aggregate windows work everywhere: try /tokenstats 7d"
        )
    # Profil-Allowlist vor dem Pfadbau (Security-Batch C1): gleiche Form
    # wie _render — unbekannte Profile bauen nie einen Pfad.
    if not _known_profile(profile):
        return _no_ledger_reply(profile)
    path = _ledger_path(profile)
    conn = _connect(path)
    if conn is None:
        return f"Token Stats: ledger at {path} is unreadable (permissions?)."
    try:
        all_rows = _rows(conn)
        age = _heartbeat_age(conn)
    except sqlite3.Error as exc:
        return f"Token Stats: ledger query failed ({exc})."
    finally:
        conn.close()

    rows = [r for r in all_rows if r["session_id"] == session_id]
    short = session_id[:12] + "…" if len(session_id) > 12 else session_id
    header = label or "this session"
    lines = [f"Token Stats — {header} ({short}, profile: {profile})",
             "─" * 46]

    if not rows:
        lines.append("  no ledger rows for this session yet")
        lines.append("  (the daemon polls every ~30s — first tokens can take a minute)")
        if age is not None:
            lines.append(f"  ledger heartbeat: {_fmt_age(age)} ago")
        return "\n".join(lines)

    total_in = sum(r["known_in"] or 0 for r in rows)
    total_cached = sum(r["known_cached"] or 0 for r in rows)
    total_out = sum(r["known_out"] or 0 for r in rows)
    total_calls = sum(r["known_calls"] or 0 for r in rows)

    # Same (model, provider) grouping and price resolution as the aggregate.
    cost_total = 0.0
    unpriced = False
    groups: dict[tuple[str, str], list] = {}
    for r in rows:
        key = (r["model"], r["billing_provider"] or "")
        acc = groups.setdefault(key, [0, 0, 0, 0])
        acc[0] += r["known_in"] or 0
        acc[1] += r["known_cached"] or 0
        acc[2] += r["known_out"] or 0
        acc[3] += r["known_calls"] or 0
    for (model, provider), (i, ca, o, _calls) in groups.items():
        c = _fmt_cost_or_none(i, ca, o, model, provider)
        if c is None:
            unpriced = True
        else:
            cost_total += c

    prompt = total_in + total_cached
    hit = (total_cached / prompt * 100) if prompt else 0.0

    lines.append(f"  {'input':<12} {_fmt_int(total_in)}")
    lines.append(f"  {'cached':<12} {_fmt_int(total_cached)}  ({hit:.1f}% hit)")
    lines.append(f"  {'output':<12} {_fmt_int(total_out)}")
    lines.append(f"  {'tokens':<12} {_fmt_int(prompt + total_out)}")
    lines.append(f"  {'api calls':<12} {total_calls}")
    approx = "≈" if unpriced else ""
    lines.append(f"  {'cost':<12} {approx}{_fmt_cost(cost_total)}")

    # Always show the model breakdown for a session — a session is usually
    # single-model, and the cost claim is only checkable with the row visible.
    lines.append("─" * 46)
    width = _label_width(groups)
    labels = {k: _model_label(k[0], k[1], width) for k in groups}
    lines.append(f"  {'model':<{width}} {'tokens':>8} {'calls':>5} {'cost':>16}")
    for (model, provider) in sorted(
        groups, key=lambda k: _model_sort_key(k, False, groups)
    ):
        i, ca, o, calls = groups[(model, provider)]
        cost = _fmt_cost(_fmt_cost_or_none(i, ca, o, model, provider))
        lines.append(
            f"  {labels[(model, provider)]:<{width}} "
            f"{_fmt_int(i + ca + o):>8} {calls:>5} {cost:>16}"
        )
    if unpriced:
        lines.append("  ≈ unpriced models excluded from the cost total")
    if age is not None:
        lines.append(f"  ledger heartbeat: {_fmt_age(age)} ago")
    return "\n".join(lines)


def _session_title(meta: dict) -> str:
    """Display title for a session row (title -> display_name -> '')."""
    raw = meta.get("title") or meta.get("display_name") or ""
    text = " ".join(str(raw).split())
    return text[:80] + "…" if len(text) > 80 else text


def _session_index(profile: str) -> dict[str, dict]:
    """Session id -> metadata from state.db, plus ledger-only session ids.

    Read-only: state.db (``LEDGER_STATE_DB`` or ~/.hermes/state.db) supplies
    titles/display names; the profile's ledger supplies ids whose state.db
    row is gone (ledger rows outlive deleted sessions). Never raises.
    """
    index: dict[str, dict] = {}
    state_db = os.path.expanduser(
        os.environ.get("LEDGER_STATE_DB", "~/.hermes/state.db"))
    if os.path.exists(state_db):
        try:
            conn = sqlite3.connect(f"file:{state_db}?mode=ro", uri=True, timeout=5.0)
            conn.row_factory = sqlite3.Row
            try:
                for r in conn.execute(
                    "SELECT id, title, display_name FROM sessions"
                ):
                    sid = str(r["id"])
                    index[sid] = {
                        "id": sid,
                        "title": r["title"],
                        "display_name": r["display_name"],
                    }
            finally:
                conn.close()
        except sqlite3.Error:
            logger.debug("usage: state.db session index query failed", exc_info=True)

    if _known_profile(profile):
        conn = _connect(_ledger_path(profile))
        if conn is not None:
            try:
                for r in conn.execute(
                    "SELECT DISTINCT session_id FROM ledger_rows"
                ):
                    sid = str(r["session_id"])
                    index.setdefault(sid, {
                        "id": sid, "title": None, "display_name": None,
                    })
            except sqlite3.Error:
                logger.debug("usage: ledger session id query failed", exc_info=True)
            finally:
                conn.close()
    return index


def _match_sessions(query: str, index: dict[str, dict],
                    by_id: bool) -> list[dict]:
    """Match a session query against ids (exact or prefix) or names."""
    q = (query or "").strip()
    if not q:
        return []
    ql = q.lower()
    entries = list(index.values())
    if by_id:
        exact = [s for s in entries if s["id"].lower() == ql]
        if exact:
            return exact
        return [s for s in entries if s["id"].lower().startswith(ql)]

    def names(s: dict) -> list[str]:
        out = []
        for key in ("title", "display_name"):
            val = s.get(key)
            if val:
                out.append(str(val))
        return out

    folded = q.casefold()
    exact = [s for s in entries
             if any(n.casefold() == folded for n in names(s))]
    if exact:
        return exact
    return [s for s in entries
            if any(folded in n.casefold() for n in names(s))]


def _render_session_lookup(query: str, want_models: bool, profile: str,
                           by_id: Optional[bool] = None) -> str:
    """Resolve an explicit session id/prefix/name and render its view.

    ``by_id=True`` matches ids only (exact or unique prefix); False matches
    title/display_name only; None (CLI ``/tokenstats session <query>``) tries
    id first, then title. Ambiguous queries list candidates instead of
    guessing.
    """
    if not _known_profile(profile):
        return _no_ledger_reply(profile)
    index = _session_index(profile)
    if by_id is None:
        matches = _match_sessions(query, index, by_id=True)
        if not matches:
            matches = _match_sessions(query, index, by_id=False)
        hint = "use the full session id or a more specific title"
    elif by_id:
        matches = _match_sessions(query, index, by_id=True)
        hint = "use a longer id prefix or the full session id"
    else:
        matches = _match_sessions(query, index, by_id=False)
        hint = "use a more specific title"

    if len(matches) == 1:
        meta = matches[0]
        title = _session_title(meta)
        label = f"session '{title}'" if title else "session"
        return _render_session(meta["id"], want_models, profile, label=label)

    if not matches:
        if by_id is None:
            what = "session id or title"
        elif by_id:
            what = "session id"
        else:
            what = "session name"
        return f"Token Stats: no {what} matches '{query}'."

    lines = [f"Token Stats: '{query}' matches {len(matches)} sessions — {hint}:"]
    for meta in matches[:8]:
        short = meta["id"][:16] + "…" if len(meta["id"]) > 16 else meta["id"]
        title = _session_title(meta)
        lines.append(f"  {short}" + (f"  {title}" if title else ""))
    if len(matches) > 8:
        lines.append(f"  … and {len(matches) - 8} more")
    return "\n".join(lines)


def _handle_usage(raw_args: str = "", **kwargs) -> str:
    """Render the ``/tokenstats`` block. Never raises: every failure becomes a line.

    Core's plugin_command_dispatch passes ``session_id`` (plus ``source``,
    ``session_key``, ``platform``) as context keywords when the handler declares
    them — either explicitly or via ``**kwargs`` — so the session view works on
    every surface (TUI, gateway, CLI) without any plugin-side plumbing.
    """
    try:
        try:
            tokens = shlex.split(raw_args or "")
        except ValueError:
            return "Token Stats: unbalanced quote in arguments.\n\n" + HELP
        window = "7d"
        want_models = False
        want_session = False
        want_cost_sort = False
        profile = "default"
        date_arg = None
        since_arg = None
        until_arg = None
        lookup_query = None

        i = 0
        while i < len(tokens):
            tok = tokens[i].lower()
            if tok in {"-h", "--help", "help"}:
                return HELP
            if tok in WINDOWS:
                window = tok
            elif tok in {"models", "all-models", "-m"}:
                want_models = True
            elif tok == "cost":
                want_models = True
                want_cost_sort = True
            elif tok == "session":
                want_session = True
                if i + 1 < len(tokens):
                    nxt = tokens[i + 1]
                    if nxt.lower() not in _SESSION_OPTION_WORDS:
                        lookup_query = nxt
                        i += 1
            elif tok in {"date", "since", "until"}:
                if i + 1 >= len(tokens):
                    return (f"Token Stats: '{tok}' needs a date "
                            "(today, yesterday or YYYY-MM-DD).\n\n" + HELP)
                value = tokens[i + 1]
                if tok == "date":
                    date_arg = value
                elif tok == "since":
                    since_arg = value
                else:
                    until_arg = value
                i += 1
            elif tok == "profile":
                if i + 1 >= len(tokens):
                    return "Token Stats: 'profile' needs a name.\n\n" + HELP
                profile = tokens[i + 1]
                i += 1
            else:
                return f"Token Stats: unknown argument '{tokens[i]}'.\n\n" + HELP
            i += 1

        if want_session:
            if lookup_query is not None:
                return _render_session_lookup(lookup_query, want_models,
                                              profile)
            sid = str(kwargs.get("session_id") or "")
            return _render_session(sid, want_models, profile)

        # Explicit dates win over a named preset (the tool's date/since/until
        # args and `window` may arrive together); `date` wins over since/until.
        if date_arg is not None:
            day = _parse_local_date(date_arg)
            if day is None:
                return (f"Token Stats: invalid date '{date_arg}'. "
                        "Use today, yesterday or YYYY-MM-DD.")
            return _render_bounds(
                _local_midnight(day),
                _local_midnight(day + datetime.timedelta(days=1)),
                _day_label(day), want_models, profile, want_cost_sort,
            )

        if since_arg is not None or until_arg is not None:
            since_day = (_parse_local_date(since_arg)
                         if since_arg is not None else None)
            until_day = (_parse_local_date(until_arg)
                         if until_arg is not None else None)
            if since_arg is not None and since_day is None:
                return (f"Token Stats: invalid date '{since_arg}'. "
                        "Use today, yesterday or YYYY-MM-DD.")
            if until_arg is not None and until_day is None:
                return (f"Token Stats: invalid date '{until_arg}'. "
                        "Use today, yesterday or YYYY-MM-DD.")
            if since_day and until_day and since_day > until_day:
                return "Token Stats: 'since' must not be after 'until'."
            since = _local_midnight(since_day) if since_day else 0.0
            until = (_local_midnight(until_day + datetime.timedelta(days=1))
                     if until_day else 0.0)
            if since_day and until_day:
                label = (_day_label(since_day) if since_day == until_day
                         else f"{since_day.isoformat()} … {until_day.isoformat()}")
            elif since_day:
                label = f"since {since_day.isoformat()}"
            else:
                label = f"through {until_day.isoformat()}"
            return _render_bounds(since, until, label, want_models,
                                  profile, want_cost_sort)

        return _render(window, want_models, profile, want_cost_sort)
    except Exception as exc:  # noqa: BLE001 — a slash command must never raise
        logger.debug("usage: handler failed", exc_info=True)
        return f"Token Stats: internal error ({exc})."


# Agent tool: the slash command only reaches surfaces that render slash
# commands; ctx.register_tool exposes the SAME read-only ledger view to the
# model on every surface (desktop, WebApp, CLI/TUI, messaging gateways,
# mobile chat). The handler maps structured args onto the token string the
# command parser accepts and delegates to _handle_usage — one parser, one
# formatter, so command and tool cannot drift apart.

TOOL_NAME = "token_stats"
TOOLSET_NAME = "token_stats"

TOOL_SCHEMA = {
    "name": TOOL_NAME,
    "description": (
        "Read the local token-stats known ledger READ-ONLY and report "
        "token totals and API list-price cost estimates. Use it when the "
        "user asks how many tokens they used or how much they spent on "
        "LLM usage: today (1d), yesterday, a specific date, a date range, "
        "this workweek (5d), the rolling last 7 days (7d, the default), "
        "this calendar month (30d), all time (all), per model, the "
        "current session, or one specific session by id/prefix "
        "(session_id) or title (session_name). Output is identical to "
        "the /tokenstats slash command: USD list price with an EUR "
        "mirror in parentheses; unpriced models show '—' and are "
        "excluded from the total, which is then marked '≈'. Attribution "
        "is per session: a session counts on the local calendar day of "
        "its last activity (state.db last_activity_at, fallback ledger "
        "first_seen), not per message — a session spanning midnight "
        "counts on its last-activity day."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "window": {
                "type": "string",
                "enum": ["1d", "yesterday", "5d", "7d", "30d", "all"],
                "description": (
                    "Named time window: 1d = today, yesterday = yesterday "
                    "only, 5d = this workweek, 7d = rolling last 7 days "
                    "(the default), 30d = this calendar month, all = whole "
                    "ledger. Ignored when session is true, when session_id/"
                    "session_name is given, or when date/since/until is "
                    "given."
                ),
            },
            "date": {
                "type": "string",
                "description": (
                    "Single local calendar day: 'today', 'yesterday', or "
                    "YYYY-MM-DD (e.g. '2026-12-23'). Use this for questions "
                    "about a specific day such as 'yesterday'. Overrides "
                    "window and since/until."
                ),
            },
            "since": {
                "type": "string",
                "description": (
                    "First local calendar day included: 'today', "
                    "'yesterday', or YYYY-MM-DD. Use alone for an "
                    "open-ended range through now, or with until for a "
                    "closed range. Overrides window."
                ),
            },
            "until": {
                "type": "string",
                "description": (
                    "Last local calendar day included: 'today', "
                    "'yesterday', or YYYY-MM-DD (the whole day counts). Use "
                    "with since for a closed range, or alone from the "
                    "ledger start through that day. Overrides window."
                ),
            },
            "models": {
                "type": "boolean",
                "description": (
                    "Include a per-model breakdown (tokens, calls, cost) "
                    "for the window."
                ),
            },
            "sort_by_cost": {
                "type": "boolean",
                "description": (
                    "Sort the per-model breakdown by cost, highest "
                    "first (implies models=true)."
                ),
            },
            "session": {
                "type": "boolean",
                "description": (
                    "Report the current session only. Uses the session "
                    "id Hermes injects into the tool call, never a "
                    "model-supplied id; ignores window/date/since/until. "
                    "Ignored when session_id or session_name is given."
                ),
            },
            "session_id": {
                "type": "string",
                "description": (
                    "Look up one specific session by full id or unique id "
                    "prefix (e.g. 'local-4182ef42…'). Returns that "
                    "session's token/cost view; overrides window/date/"
                    "since/until and session. Ambiguous prefixes return "
                    "the matching candidates."
                ),
            },
            "session_name": {
                "type": "string",
                "description": (
                    "Look up one specific session by title/name "
                    "(case-insensitive: exact match first, else substring). "
                    "Ambiguous matches return candidate ids/titles — retry "
                    "with session_id. Overrides window/date/since/until "
                    "and session."
                ),
            },
            "profile": {
                "type": "string",
                "description": (
                    "Ledger profile directory name to read instead of "
                    "'default'."
                ),
            },
        },
    },
}


def _bool_param(value) -> bool:
    """Tolerant boolean for model-supplied tool args.

    Gateways and models may send flags as strings; only "1", "true",
    "yes" and "on" (case-insensitive, stripped) count as true.
    """
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


def _handle_token_stats_tool(args: dict | None = None, **kwargs) -> str:
    """Agent-tool entry point: map structured args onto the parser, delegate.

    Never raises. Structured time args map onto the token string
    `_handle_usage` parses and return its output unchanged, so the tool
    output equals the /tokenstats command. Explicit session lookup
    (session_id/session_name) resolves through the read-only session index
    first. The current-session view is driven by the session_id Hermes
    injects via **kwargs; the model cannot choose a different id there.
    """
    try:
        if not isinstance(args, dict):
            args = {}
        profile = str(args.get("profile") or "").strip()
        if profile and any(ch.isspace() for ch in profile):
            return f"Token Stats: invalid profile name '{profile}'."

        sid_query = str(args.get("session_id") or "").strip()
        name_query = str(args.get("session_name") or "").strip()
        if sid_query and name_query:
            return "Token Stats: use either session_id or session_name, not both."
        if sid_query or name_query:
            want_models_lookup = (
                _bool_param(args.get("models"))
                or _bool_param(args.get("sort_by_cost"))
            )
            if sid_query:
                return _render_session_lookup(
                    sid_query, want_models_lookup, profile or "default",
                    by_id=True)
            return _render_session_lookup(
                name_query, want_models_lookup, profile or "default",
                by_id=False)

        tokens: list[str] = []

        window = str(args.get("window") or "").strip().lower()
        if window:
            if window not in WINDOWS:
                return (f"Token Stats: unknown window '{window}'. "
                        "Valid windows: 1d, yesterday, 5d, 7d, 30d, all.")
            tokens.append(window)

        for key in ("date", "since", "until"):
            raw = args.get(key)
            if raw is None:
                continue
            value = str(raw).strip()
            if not value:
                continue
            if any(ch.isspace() for ch in value):
                return (f"Token Stats: invalid {key} '{value}'. "
                        "Use today, yesterday or YYYY-MM-DD.")
            tokens.append(key)
            tokens.append(value)

        if _bool_param(args.get("sort_by_cost")):
            tokens.append("cost")  # parser sets models + cost sort
        elif _bool_param(args.get("models")):
            tokens.append("models")

        if _bool_param(args.get("session")):
            tokens.append("session")

        if profile:
            tokens.append("profile")
            tokens.append(profile)

        return _handle_usage(" ".join(tokens), **kwargs)
    except Exception as exc:  # noqa: BLE001 — a tool must never raise
        logger.debug("token_stats tool: handler failed", exc_info=True)
        return f"Token Stats: internal error ({exc})."


def register(ctx) -> None:
    ctx.register_command(
        "tokenstats",
        _handle_usage,
        description="Token totals and cost from the token-stats ledger",
        args_hint="[1d|yesterday|5d|7d|30d|all|session [ID|TITLE]|date D|since D [until D]] [models] [profile NAME]",
    )
    ctx.register_tool(
        name=TOOL_NAME,
        toolset=TOOLSET_NAME,
        schema=TOOL_SCHEMA,
        handler=_handle_token_stats_tool,
        emoji="🪙",
    )
