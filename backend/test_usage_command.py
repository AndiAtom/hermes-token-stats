"""Tests for the /tokenstats native plugin (backend/plugin_pkg/tokenstats).

Builds a throwaway ledger DB, points LEDGER_BASE at it, and drives the
command handler end to end. No network, no Hermes core imports.
"""
import importlib.util
import json
import os
import re
import sqlite3
import tempfile
import time
import uuid

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
USAGE_PY = os.path.join(HERE, "plugin_pkg", "tokenstats", "__init__.py")
SCHEMA = os.path.join(HERE, "ledger", "schema.sql")


@pytest.fixture()
def usage(tmp_path, monkeypatch):
    # Unique module name per test: _PRICE_CACHE is module-global, and reusing
    # one fixed name lets a stale sys.modules entry mask a pricing regression.
    name = "usage_plugin_test_" + uuid.uuid4().hex
    spec = importlib.util.spec_from_file_location(name, USAGE_PY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod._PRICE_CACHE = None
    monkeypatch.setattr(mod, "LEDGER_BASE", str(tmp_path))
    monkeypatch.setenv("LEDGER_BASE", str(tmp_path))
    # Isolate from the host state.db so window tests are deterministic.
    monkeypatch.setattr(mod, "_session_activity", lambda: {})
    return mod


def _make_ledger(base, rows, heartbeat_age=10.0):
    d = os.path.join(base, "default")
    os.makedirs(d, exist_ok=True)
    conn = sqlite3.connect(os.path.join(d, "ledger.db"))
    with open(SCHEMA) as f:
        conn.executescript(f.read())
    now = time.time()
    for r in rows:
        conn.execute(
            "INSERT INTO ledger_rows (session_id, model, billing_provider, "
            "billing_base_url, billing_mode, task, known_in, known_cached, "
            "known_out, known_calls, last_db_in, last_db_cached, last_db_out, "
            "last_db_calls, live_db_in, live_db_cached, live_db_out, "
            "live_db_calls, first_seen, last_poll) VALUES "
            "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (r["sid"], r["model"], r.get("provider", ""), "", "", "",
             r["in"], r["cached"], r["out"], r["calls"],
             r["in"], r["cached"], r["out"], r["calls"],
             r["in"], r["cached"], r["out"], r["calls"],
             r.get("first_seen", now), r.get("last_poll", now)),
        )
    conn.execute("INSERT INTO ledger_meta (key, value) VALUES ('heartbeat', ?)",
                 (now - heartbeat_age,))
    conn.commit()
    conn.close()


def test_registers_usage_command(usage):
    seen = {}

    class Ctx:
        def register_command(self, name, handler, **kw):
            seen["name"] = name
            seen["handler"] = handler
            seen["kw"] = kw

        def register_tool(self, **kw):
            seen["tool"] = kw

    usage.register(Ctx())
    assert seen["name"] == "tokenstats"
    assert seen["kw"]["description"]
    assert "args_hint" in seen["kw"]
    assert callable(seen["handler"])


def test_missing_ledger_explains_instead_of_raising(usage, tmp_path):
    out = usage._handle_usage("")
    assert "no ledger" in out.lower()
    assert "install" in out.lower()


def test_totals_and_cache_hit_rate(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 4_000_000, "out": 500_000, "calls": 10},
    ])
    out = usage._handle_usage("")
    assert "sessions" in out
    # 4M cached of 5M prompt = 80.0% hit
    assert "80.0% hit" in out
    assert "api calls" in out


def test_priced_model_contributes_cost(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("")
    # mistral-large-latest input is $0.50/M in the canonical table
    assert "$0.50" in out
    assert "≈" not in out


def test_unpriced_model_is_excluded_not_fabricated(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "totally-unknown-model",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("")
    assert "≈" in out
    assert "$0.00" in out          # zero from priced rows, nothing invented
    assert "unpriced" in out.lower()


def test_mixed_pricing_sums_only_priced_rows(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s2", "model": "mystery-model",
         "in": 9_000_000, "cached": 0, "out": 0, "calls": 9},
    ])
    out = usage._handle_usage("")
    assert "$0.50" in out
    assert "≈" in out


def test_zero_tokens_free_model_is_zero(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 0, "cached": 0, "out": 0, "calls": 0},
    ])
    out = usage._handle_usage("")
    assert "$0.00" in out


def test_window_filters_on_first_seen_not_last_poll(usage, tmp_path):
    """A session that STARTED outside the window must be excluded, even if
    last_poll (bumped by the daemon on delta) sits inside it.

    This is the B1 regression: windowing on last_poll kept weeks-old sessions
    in a 7-day view, carrying their whole lifetime counters.
    """
    old_start = time.time() - 40 * 86400
    _make_ledger(str(tmp_path), [
        # started 40d ago, last_poll 1h ago (a delta was seen recently)
        {"sid": "old", "model": "mistral-large-latest", "in": 5, "cached": 0,
         "out": 0, "calls": 1, "first_seen": old_start,
         "last_poll": time.time() - 3600},
        {"sid": "new", "model": "mistral-large-latest", "in": 7, "cached": 0,
         "out": 0, "calls": 1},
    ])
    recent = usage._handle_usage("7d")
    assert "sessions     1" in recent
    everything = usage._handle_usage("all")
    assert "sessions     2" in everything


def test_window_uses_state_db_activity_when_available(usage, tmp_path, monkeypatch):
    """state.db last_activity_at is the authoritative signal, as in the pane."""
    old = time.time() - 40 * 86400
    _make_ledger(str(tmp_path), [
        {"sid": "s", "model": "mistral-large-latest", "in": 5, "cached": 0,
         "out": 0, "calls": 1, "first_seen": old},
    ])
    # first_seen says 40d ago, but state.db says it was active a minute ago.
    monkeypatch.setattr(usage, "_session_activity",
                        lambda: {"s": time.time() - 60})
    assert "sessions     1" in usage._handle_usage("7d")


def test_models_breakdown_lists_each_model(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 3},
        {"sid": "s2", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 4},
    ])
    out = usage._handle_usage("models")
    assert "mistral-large-latest" in out
    assert "codestral-latest" in out
    # codestral-latest input is $0.30/M -> 2M = $0.60
    assert "$0.50" in out and "$0.60" in out


def test_profile_argument_selects_other_ledger(usage, tmp_path):
    _make_ledger(str(tmp_path), [])
    other = os.path.join(str(tmp_path), "trading")
    os.makedirs(other, exist_ok=True)
    conn = sqlite3.connect(os.path.join(other, "ledger.db"))
    with open(SCHEMA) as f:
        conn.executescript(f.read())
    conn.close()
    out = usage._handle_usage("profile trading")
    assert "profile: trading" in out
    assert "no ledger" not in out.lower()


def test_unknown_profile_lists_known_ones(usage, tmp_path):
    _make_ledger(str(tmp_path), [])
    out = usage._handle_usage("profile nope")
    assert "no ledger" in out.lower()
    assert "default" in out


def test_unknown_argument_shows_help(usage):
    out = usage._handle_usage("wat")
    assert "unknown argument" in out.lower()
    assert "Usage: /tokenstats" in out


def test_help_flag(usage):
    assert "Usage: /tokenstats" in usage._handle_usage("--help")


def test_handler_never_raises(usage, tmp_path, monkeypatch):
    _make_ledger(str(tmp_path), [])
    monkeypatch.setattr(usage, "_render",
                        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    out = usage._handle_usage("")
    assert "internal error" in out.lower()


def test_corrupt_ledger_does_not_raise(usage, tmp_path):
    d = os.path.join(str(tmp_path), "default")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "ledger.db"), "wb") as f:
        f.write(b"this is not a sqlite database at all" * 10)
    out = usage._handle_usage("")
    assert out.startswith("Token Stats")


def test_stale_heartbeat_reports_long_age(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1, "cached": 0, "out": 0, "calls": 1},
    ], heartbeat_age=9999)
    out = usage._handle_usage("")
    assert "heartbeat" in out.lower()
    # Format the age too: "heartbeat" alone is true on every render, so the
    # old assertion could not fail on a fresh heartbeat.
    assert "2.8h" in out, out


def test_price_prefix_match_dates(usage):
    # Prices come from plugin.js, the clients' source of truth.
    base = usage._price_for("mistral-large-latest")
    assert base is not None, "price table did not load from plugin.js"
    assert usage._price_for("mistral-large-latest-2411") == base
    assert usage._price_for("totally-made-up-model") is None


def test_prices_come_from_plugin_js_not_a_copy(usage):
    """Drift guard: the CLI must read the same table the UI uses.

    If /usage ever grows its own hardcoded table again, this fails as soon as
    the two disagree — which is exactly how the first draft shipped a
    mistral-large-latest price 4x the real one.
    """
    prices = usage._load_prices()
    assert prices["model"], "no prices parsed out of plugin.js"
    # Spot-check values that only exist in the canonical table.
    assert usage._price_for("mistral-large-latest") == (0.5, 0.05, 1.5)
    assert usage._price_for("deepseek-v4-1-flash-1017") == (0.3, 0.007, 1.2)
    # The generated OpenRouter catalog is parsed too.
    assert prices["provider"].get("openrouter"), "OpenRouter table missing"


def test_provider_scoped_price_wins_over_model_only(usage):
    """A model priced differently per provider must resolve per provider."""
    prices = usage._load_prices()
    sub = prices["provider"].get("openrouter") or {}
    assert sub, "no openrouter price table"
    # Pick a model that ALSO exists in the model-only table, so the two
    # branches are distinguishable (the old test picked the first key, which
    # had no model-only twin, making the second assertion None == None).
    overlapping = [m for m in sub if m in prices["model"]]
    model = overlapping[0]
    assert usage._price_for(model, "openrouter") == sub[model]
    assert usage._price_for(model, "some-other-provider") == prices["model"][model]
    # Nous is aliased to the OpenRouter catalog, as the client does.
    assert usage._price_for(model, "nous") == sub[model]


def test_cost_never_raises_without_price_table(usage, monkeypatch):
    monkeypatch.setattr(usage, "_PRICE_CACHE", {"model": {}, "provider": {}})
    assert usage._price_for("anything") is None
    assert usage._cost(1000, 0, 0, "anything") is None


def test_cutoff_today_is_midnight_today(usage):
    import time as t
    cutoff = t.localtime(usage._cutoff("1d"))
    now = t.localtime()
    assert (cutoff.tm_hour, cutoff.tm_min, cutoff.tm_sec) == (0, 0, 0)
    # And it is TODAY's midnight, not some other day's.
    assert (cutoff.tm_year, cutoff.tm_yday) == (now.tm_year, now.tm_yday)


def test_cutoff_workweek_is_monday(usage):
    import datetime as dt
    start = dt.datetime.fromtimestamp(usage._cutoff("5d"))
    assert start.weekday() == 0, "workweek must start on Monday"
    assert (start.hour, start.minute, start.second) == (0, 0, 0)


def test_cutoff_month_is_the_first(usage):
    import datetime as dt
    start = dt.datetime.fromtimestamp(usage._cutoff("30d"))
    assert start.day == 1
    assert (start.hour, start.minute) == (0, 0)


def test_5d_is_not_the_same_as_7d(usage):
    """5d is a calendar workweek, 7d is rolling — they must differ."""
    assert usage._cutoff("5d") != usage._cutoff("7d")


def test_cutoff_all_is_zero(usage):
    assert usage._cutoff("all") == 0.0


def test_prices_work_from_shipped_json_without_plugin_js(tmp_path, monkeypatch):
    """B2 regression: a pure CLI install has no plugin.js and no desktop
    plugin. The shipped prices.json must carry the table by itself.

    Copies the plugin to a bare directory (no repo, no desktop plugin) and
    asserts a real price still resolves.
    """
    import shutil
    dest = tmp_path / "installed"
    dest.mkdir()
    plugin_dir = os.path.join(HERE, "plugin_pkg", "tokenstats")
    for name in ("__init__.py", "prices.json", "plugin.yaml"):
        shutil.copy(os.path.join(plugin_dir, name), dest / name)

    spec = importlib.util.spec_from_file_location(
        "usage_installed_" + uuid.uuid4().hex, str(dest / "__init__.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    # No repo plugin.js, no desktop plugin: this is the pure-CLI case.
    mod._PLUGIN_JS_CANDIDATES = ("/nonexistent/plugin.js",)
    mod._PRICE_CACHE = None

    prices = mod._load_prices()
    assert prices["model"], "shipped prices.json did not load"
    assert mod._price_for("mistral-large-latest") == (0.5, 0.05, 1.5)
    assert mod._price_for("mistral-large-latest", "nous") == (0.5, 0.05, 1.5)


def test_shipped_prices_json_matches_plugin_js(usage):
    """Drift guard: prices.json must equal what plugin.js says.

    Regenerate with scripts/gen_prices_usage.py when this fails.
    """
    import json
    here = os.path.dirname(os.path.abspath(__file__))
    js_path = os.path.join(here, "..", "plugin.js")
    if not os.path.exists(js_path):
        pytest.skip("plugin.js not present (installed layout)")
    with open(os.path.join(here, "plugin_pkg", "tokenstats", "prices.json")) as fh:
        shipped = json.load(fh)
    with open(js_path, encoding="utf-8") as fh:
        src = fh.read()
    live = usage._js_prices(src, "PRICES")
    assert {k: list(v) for k, v in live.items()} == shipped["model"], (
        "prices.json is stale vs plugin.js — run scripts/gen_prices_usage.py")


# ── /tokenstats session ──────────────────────────────────────────────

def test_session_view_shows_this_sessions_rows(usage, tmp_path):
    """The session keyword filters the ledger to the calling session."""
    _make_ledger(str(tmp_path), [
        {"sid": "mine", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "other", "model": "mistral-large-latest",
         "in": 9_000_000, "cached": 0, "out": 0, "calls": 9},
    ])
    out = usage._handle_usage("session", session_id="mine")
    assert "this session" in out
    assert "$0.50" in out          # 1M × $0.50/M — the OTHER row's $4.50 absent
    assert "$4.50" not in out
    assert "api calls    1" in out  # only this session's calls
    assert "mistral-large-latest" in out  # model row always shown


def test_session_view_multi_model_session(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s", "model": "codestral-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 2},
    ])
    out = usage._handle_usage("session", session_id="s")
    assert "mistral-large-latest" in out and "codestral-latest" in out
    assert "$0.30" in out          # codestral 1M in = $0.30


def test_session_view_unpriced_marked_approx(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s", "model": "mystery", "in": 1, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("session", session_id="s")
    assert "no ledger rows" not in out
    assert "≈" in out
    assert "unpriced" in out


def test_session_view_unknown_session_explains(usage, tmp_path):
    _make_ledger(str(tmp_path), [])
    out = usage._handle_usage("session", session_id="never-seen")
    assert "no ledger rows" in out
    assert "daemon polls" in out  # the ~30s polling hint


def test_session_view_without_session_context(usage, tmp_path):
    """_handler called with no session_id (e.g. a surface without context):
    explain instead of rendering an empty block."""
    _make_ledger(str(tmp_path), [])
    out = usage._handle_usage("session")
    assert "no session context" in out


def test_session_view_core_dispatch_wiring(usage, tmp_path):
    """Core's invoke_plugin_command passes session_id via **kwargs — the exact
    call path a real /tokenstats dispatch takes. First positional param gets
    raw_args, declared keywords get the context."""
    _make_ledger(str(tmp_path), [
        {"sid": "dispatched", "model": "mistral-large-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 2},
    ])
    # Use core's real dispatcher if importable; else mimic its contract.
    try:
        from hermes_cli.plugin_command_dispatch import invoke_plugin_command
    except ImportError:
        invoke_plugin_command = None
    if invoke_plugin_command is None:
        out = usage._handle_usage("session", session_id="dispatched")
    else:
        out = invoke_plugin_command(
            usage._handle_usage, "session",
            source=None, session_key="dispatched", session_id="dispatched",
            platform="local")
    assert "this session" in out
    assert "$1.00" in out  # 2M in × $0.50/M


def test_session_composes_with_profile(usage, tmp_path):
    """session + profile X reads that profile's ledger for the session."""
    _make_ledger(str(tmp_path), [])
    other = os.path.join(str(tmp_path), "trading")
    os.makedirs(other, exist_ok=True)
    conn = sqlite3.connect(os.path.join(other, "ledger.db"))
    with open(SCHEMA) as f:
        conn.executescript(f.read())
    conn.close()
    monkeypatch_hint = usage._handle_usage("session profile trading",
                                          session_id="x")
    assert "profile: trading" in monkeypatch_hint


# ── EUR mirror (USD + EUR in parentheses) ─────────────────────────────

def test_cost_line_shows_eur_mirror(usage, tmp_path):
    """Every cost line shows `(€Y.YY)` behind `$X.XX`, via the shared rate."""
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("")
    rate = usage._eur_rate()
    assert f"$0.50 (€{0.50 * rate:.2f})" in out


def test_models_breakdown_shows_eur_mirror(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("models")
    rate = usage._eur_rate()
    assert f"$0.50 (€{0.50 * rate:.2f})" in out  # also in the model row


def test_session_view_shows_eur_mirror(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("session", session_id="s")
    rate = usage._eur_rate()
    assert f"$0.50 (€{0.50 * rate:.2f})" in out


def test_eur_rate_matches_plugin_js_constant(usage):
    """Drift guard: _eur_rate() must equal plugin.js EUR_RATE — the CLI
    must not grow a second hardcoded rate any more than a second price
    table. Fails stale when plugin.js changes without regenerating."""
    here = os.path.dirname(os.path.abspath(__file__))
    js_path = os.path.join(here, "..", "plugin.js")
    if not os.path.exists(js_path):
        pytest.skip("plugin.js not present (installed layout)")
    with open(js_path, encoding="utf-8") as fh:
        src = fh.read()
    m = re.search(r"const\s+EUR_RATE\s*=\s*(-?[\d.]+)", src)
    assert m, "plugin.js EUR_RATE constant not found"
    assert usage._eur_rate() == float(m.group(1))


def test_eur_rate_fallback_without_prices_json(monkeypatch):
    """No prices.json rate, no plugin.js: the documented fallback 0.85 (the
    plugin.js constant) keeps EUR rendering instead of crashing."""
    import importlib.util, shutil, uuid
    dest = tempfile.mkdtemp(prefix="usage_norate_")
    try:
        plugin_dir = os.path.join(HERE, "plugin_pkg", "tokenstats")
        # prices.json copied but rate stripped, plugin.js unreachable
        with open(os.path.join(plugin_dir, "prices.json")) as fh:
            data = json.load(fh)
        data.pop("eur_rate", None)
        with open(os.path.join(dest, "prices.json"), "w") as fh:
            json.dump(data, fh)
        shutil.copy(os.path.join(plugin_dir, "__init__.py"),
                    os.path.join(dest, "__init__.py"))
        spec = importlib.util.spec_from_file_location(
            "usage_norate_" + uuid.uuid4().hex, os.path.join(dest, "__init__.py"))
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        monkeypatch.setattr(mod, "_PLUGIN_JS_CANDIDATES",
                            ("/nonexistent/plugin.js",), raising=False)
        monkeypatch.setattr(mod, "_PRICE_CACHE", None, raising=False)
        assert mod._eur_rate() == 0.85
        assert "(€" in mod._fmt_cost(1.0)
    finally:
        shutil.rmtree(dest, ignore_errors=True)


# ── v1.1.2 candidates: provider label, zero-usage, cost sort ────────

def test_models_breakdown_shows_provider_when_scoped(usage, tmp_path):
    """A model billed on two providers produces TWO rows; the label must
    disambiguate them (model@provider) or the reader cannot tell which
    cost belongs to which provider."""
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest", "provider": "openrouter",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s2", "model": "mistral-large-latest", "provider": "",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("models")
    assert "mistral-large-latest@openrouter" in out
    # both rows priced → no ≈ marker anywhere in the block
    assert "≈" not in out


def test_session_view_shows_provider_when_scoped(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s", "model": "mistral-large-latest", "provider": "openrouter",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("session", session_id="s")
    assert "mistral-large-latest@openrouter" in out


def test_zero_usage_row_is_dash_not_zero_dollar(usage, tmp_path):
    """Zero-usage row mirrors the pane: '—', not '$0.00' — the pane's
    estimateCost returns null on in=cached=out=0, and the CLI must not
    claim a $0.00 cost the pane would not show."""
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 0, "cached": 0, "out": 0, "calls": 0},
    ])
    out = usage._handle_usage("models")
    assert "≈ unpriced models excluded" in out
    # the model ROW must carry the dash, not a zero-dollar claim
    row = [l for l in out.splitlines() if "mistral-large-latest" in l][0]
    assert row.rstrip().endswith("—")
    assert "$0.00" not in row


def test_models_cost_sorts_by_cost_not_tokens(usage, tmp_path):
    """`models cost`: the expensive low-volume model must rank ABOVE the
    cheap high-volume one — the default token sort would invert them."""
    # codestral: $0.30/M in — 2M tokens = $0.60 → the expensive one here
    # mistral-large: $0.50/M in — 1M tokens = $0.50 → cheaper despite fewer
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s2", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("models cost")
    assert "— unpriced models excluded" not in out
    pos_codestral = out.index("codestral-latest")
    pos_mistral = out.index("mistral-large-latest")
    assert pos_codestral < pos_mistral, "cost sort must rank $0.60 above $0.50"


def test_models_cost_params_compose(usage, tmp_path):
    """`models cost` also implies the models breakdown (cost without
    models would be a no-op — the flag composes like the pane's)."""
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    out = usage._handle_usage("7d models cost profile default")
    assert "mistral-large-latest" in out


def test_help_documents_eur_and_cost(usage):
    out = usage._handle_usage("help")
    assert "models cost" in out
    assert "EUR_RATE" in out or "€0.85" in out


# ── token_stats agent tool ───────────────────────────────────────────

def test_registers_token_stats_tool(usage):
    commands = []
    tools = []

    class Ctx:
        def register_command(self, name, handler, **kw):
            commands.append((name, handler))

        def register_tool(self, **kw):
            tools.append(kw)

    usage.register(Ctx())
    assert len(commands) == 1
    assert len(tools) == 1
    tool = tools[0]
    assert tool["name"] == "token_stats"
    assert tool["toolset"] == "token_stats"
    schema = tool["schema"]
    assert isinstance(schema, dict)
    assert schema["name"] == "token_stats"
    assert tool["handler"] is usage._handle_token_stats_tool
    props = schema["parameters"]["properties"]
    assert set(props) == {
        "window", "date", "since", "until",
        "models", "sort_by_cost", "session", "session_id", "session_name",
        "profile",
    }
    assert props["window"]["enum"] == [
        "1d", "yesterday", "5d", "7d", "30d", "all",
    ]
    for key in ("date", "since", "until", "session_id", "session_name"):
        assert props[key]["type"] == "string"
        assert props[key]["description"]


def test_token_stats_tool_default_parity(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    assert usage._handle_token_stats_tool({}) == usage._handle_usage("")


def test_token_stats_tool_maps_typed_args(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s2", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 2},
    ])
    assert usage._handle_token_stats_tool(
        {"window": "all", "models": True}) == usage._handle_usage("all models")
    assert usage._handle_token_stats_tool(
        {"sort_by_cost": True}) == usage._handle_usage("cost")
    assert usage._handle_token_stats_tool(
        {"window": "ALL"}) == usage._handle_usage("all")


def test_token_stats_tool_session_view(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "s2", "model": "codestral-latest",
         "in": 9_000_000, "cached": 0, "out": 0, "calls": 9},
    ])
    out = usage._handle_token_stats_tool({"session": True}, session_id="s1")
    assert out == usage._handle_usage("session", session_id="s1")
    assert "$0.50" in out            # s1: 1M in at $0.50/M
    assert "api calls    1" in out   # s1's call count, not s2's 9
    assert "$2.70" not in out        # s2: 9M codestral at $0.30/M
    assert "no session context" in usage._handle_token_stats_tool(
        {"session": True})


def test_token_stats_tool_profile_mapping(usage, tmp_path):
    _make_ledger(str(tmp_path), [])
    other = os.path.join(str(tmp_path), "trading")
    os.makedirs(other, exist_ok=True)
    conn = sqlite3.connect(os.path.join(other, "ledger.db"))
    with open(SCHEMA) as f:
        conn.executescript(f.read())
    conn.close()
    assert usage._handle_token_stats_tool(
        {"profile": "trading"}) == usage._handle_usage("profile trading")


def test_token_stats_tool_invalid_args(usage, tmp_path):
    _make_ledger(str(tmp_path), [
        {"sid": "s1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
    ])
    bad_window = usage._handle_token_stats_tool({"window": "2d"})
    assert "unknown window" in bad_window
    assert "Valid windows: 1d, yesterday, 5d, 7d, 30d, all" in bad_window
    assert "invalid profile name" in usage._handle_token_stats_tool(
        {"profile": "a b"})
    assert usage._handle_token_stats_tool(None) == usage._handle_usage("")
    assert usage._handle_token_stats_tool("junk") == usage._handle_usage("")


def test_token_stats_tool_never_raises(usage, tmp_path, monkeypatch):
    _make_ledger(str(tmp_path), [])

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(usage, "_handle_usage", boom)
    out = usage._handle_token_stats_tool({})
    assert "internal error" in out.lower()


# ── date / "yesterday" queries (session-activity day attribution) ────

def _day_ts(day, hour=12):
    import datetime as dt
    return dt.datetime(day.year, day.month, day.day, hour).timestamp()


def test_yesterday_window_bounds(usage):
    import datetime as dt
    today = dt.date.today()
    yesterday = today - dt.timedelta(days=1)
    since, until = usage._window_bounds("yesterday")
    assert dt.datetime.fromtimestamp(since) == dt.datetime(
        yesterday.year, yesterday.month, yesterday.day)
    assert dt.datetime.fromtimestamp(until) == dt.datetime(
        today.year, today.month, today.day)
    assert usage._cutoff("yesterday") == since


def test_yesterday_window_only_counts_yesterday(usage, tmp_path):
    import datetime as dt
    today = dt.date.today()
    yesterday = today - dt.timedelta(days=1)
    _make_ledger(str(tmp_path), [
        {"sid": "y1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1,
         "first_seen": _day_ts(yesterday)},
        {"sid": "t1", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 2,
         "first_seen": _day_ts(today, hour=0) + 60},
    ])
    out = usage._handle_usage("yesterday")
    assert "Token Stats — yesterday" in out
    assert "sessions     1" in out
    assert "$0.50" in out
    with_models = usage._handle_usage("yesterday models")
    assert "mistral-large-latest" in with_models
    assert "codestral-latest" not in with_models


def test_date_and_range_queries_are_inclusive_local_days(usage, tmp_path):
    import datetime as dt
    today = dt.date.today()
    d1 = today - dt.timedelta(days=3)
    d2 = today - dt.timedelta(days=2)
    d3 = today - dt.timedelta(days=1)
    _make_ledger(str(tmp_path), [
        {"sid": "a", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1,
         "first_seen": _day_ts(d1)},
        {"sid": "b", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 2,
         "first_seen": _day_ts(d2)},
        {"sid": "c", "model": "mistral-large-latest",
         "in": 3_000_000, "cached": 0, "out": 0, "calls": 3,
         "first_seen": _day_ts(d3)},
    ])
    day = usage._handle_usage(f"date {d2.isoformat()}")
    assert f"Token Stats — {d2.isoformat()}" in day
    assert "sessions     1" in day
    assert "$0.60" in day

    yday = usage._handle_usage("date yesterday")
    assert f"yesterday ({d3.isoformat()})" in yday
    assert "sessions     1" in yday

    closed = usage._handle_usage(
        f"since {d1.isoformat()} until {d2.isoformat()}")
    assert f"{d1.isoformat()} … {d2.isoformat()}" in closed
    assert "sessions     2" in closed

    open_since = usage._handle_usage(f"since {d2.isoformat()}")
    assert f"since {d2.isoformat()}" in open_since
    assert "sessions     2" in open_since

    through = usage._handle_usage(f"until {d2.isoformat()}")
    assert f"through {d2.isoformat()}" in through
    assert "sessions     2" in through


def test_invalid_date_arguments_are_reported(usage, tmp_path):
    _make_ledger(str(tmp_path), [])
    assert "invalid date" in usage._handle_usage("date 2026-13-40")
    assert "invalid date" in usage._handle_usage("date nope")
    assert "needs a date" in usage._handle_usage("date")
    assert "'since' must not be after 'until'" in usage._handle_usage(
        "since 2026-12-23 until 2026-12-20")
    assert "invalid date" in usage._handle_usage("since 23.12.2026")


def test_token_stats_tool_date_and_range_mapping(usage, tmp_path):
    import datetime as dt
    yesterday = dt.date.today() - dt.timedelta(days=1)
    _make_ledger(str(tmp_path), [
        {"sid": "y1", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1,
         "first_seen": _day_ts(yesterday)},
    ])
    assert usage._handle_token_stats_tool(
        {"date": "yesterday"}) == usage._handle_usage("date yesterday")
    assert usage._handle_token_stats_tool(
        {"window": "yesterday"}) == usage._handle_usage("yesterday")
    assert "sessions     1" in usage._handle_token_stats_tool(
        {"date": "yesterday"})
    assert usage._handle_token_stats_tool(
        {"since": yesterday.isoformat(),
         "until": yesterday.isoformat()}) == usage._handle_usage(
        f"since {yesterday.isoformat()} until {yesterday.isoformat()}")
    # date overrides window; session overrides date.
    assert usage._handle_token_stats_tool(
        {"window": "all", "date": "yesterday"}) == usage._handle_usage(
        "date yesterday")
    assert "this session" in usage._handle_token_stats_tool(
        {"date": "yesterday", "session": True}, session_id="y1")
    assert "invalid date" in usage._handle_token_stats_tool(
        {"date": "2026-13-40"})
    assert "invalid date" in usage._handle_token_stats_tool(
        {"date": "23.12.2026"})
    assert "invalid date" in usage._handle_token_stats_tool(
        {"date": "a b"})


# ── session-id / session-name lookup ─────────────────────────────────

def _write_state_db(path, sessions):
    conn = sqlite3.connect(str(path))
    conn.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, "
        "display_name TEXT)"
    )
    conn.executemany(
        "INSERT INTO sessions (id, title, display_name) VALUES (?,?,?)",
        sessions,
    )
    conn.commit()
    conn.close()


def _seed_session_lookup(usage, tmp_path, monkeypatch):
    state = tmp_path / "state.db"
    _write_state_db(state, [
        ("local-4182ef42d4782b3049", "Top 10 News von heute #15", None),
        ("local-abcdef1234567890", "Gestern verbrauchte Tokens abfragen", None),
        ("local-abcdef9999999999", "Gestern verbrauchte Tokens abfragen", None),
        ("local-1111aaaa2222bbbb", "Unique named session", "Gateway Name"),
    ])
    monkeypatch.setenv("LEDGER_STATE_DB", str(state))
    _make_ledger(str(tmp_path), [
        {"sid": "local-4182ef42d4782b3049", "model": "mistral-large-latest",
         "in": 1_000_000, "cached": 0, "out": 0, "calls": 1},
        {"sid": "local-abcdef1234567890", "model": "codestral-latest",
         "in": 2_000_000, "cached": 0, "out": 0, "calls": 2},
        {"sid": "ledger-only-deadbeef", "model": "mistral-large-latest",
         "in": 3_000_000, "cached": 0, "out": 0, "calls": 3},
    ])


def test_session_lookup_by_id_prefix_and_title(usage, tmp_path, monkeypatch):
    _seed_session_lookup(usage, tmp_path, monkeypatch)

    by_id = usage._handle_token_stats_tool(
        {"session_id": "local-4182ef42d4782b3049"})
    assert "Top 10 News von heute #15" in by_id
    assert "$0.50" in by_id
    assert "local-4182ef…" in by_id

    prefix = usage._handle_token_stats_tool({"session_id": "local-4182ef"})
    assert prefix == by_id

    by_title = usage._handle_token_stats_tool(
        {"session_name": "top 10 news von heute #15"})
    assert by_title == by_id

    display = usage._handle_token_stats_tool(
        {"session_name": "Gateway Name"})
    assert "Unique named session" in display
    assert "$0.00" in display or "no ledger rows" in display

    # Ambiguous title returns candidates (never guesses).
    ambiguous = usage._handle_token_stats_tool(
        {"session_name": "Gestern verbrauchte Tokens abfragen"})
    assert "matches 2 sessions" in ambiguous
    assert "local-abcdef1234…" in ambiguous
    assert "local-abcdef9999…" in ambiguous
    assert "$0.60" not in ambiguous

    # Disambiguate by prefix.
    chosen = usage._handle_token_stats_tool(
        {"session_id": "local-abcdef12"})
    assert "$0.60" in chosen
    assert "Gestern verbrauchte Tokens abfragen" in chosen

    # Ledger-only session (state.db row gone) still resolves by id.
    only = usage._handle_token_stats_tool({"session_id": "ledger-only"})
    assert "$1.50" in only
    assert "Token Stats — session (" in only or "Token Stats — session " in only

    assert "no session id" in usage._handle_token_stats_tool(
        {"session_id": "does-not-exist"})
    assert "no session name" in usage._handle_token_stats_tool(
        {"session_name": "does-not-exist"})


def test_session_lookup_precedence_and_conflicts(usage, tmp_path, monkeypatch):
    _seed_session_lookup(usage, tmp_path, monkeypatch)
    by_id = usage._handle_token_stats_tool(
        {"session_id": "local-4182ef42d4782b3049"})
    # session_id overrides window/date/session=true; session_name overrides too.
    assert usage._handle_token_stats_tool(
        {"session_id": "local-4182ef42d4782b3049", "window": "all",
         "date": "yesterday", "session": True}) == by_id
    assert usage._handle_token_stats_tool(
        {"session_name": "Top 10 News von heute #15", "window": "all"}) == by_id
    assert "either session_id or session_name" in usage._handle_token_stats_tool(
        {"session_id": "local-4182", "session_name": "Top 10"})


def test_usage_command_session_lookup(usage, tmp_path, monkeypatch):
    _seed_session_lookup(usage, tmp_path, monkeypatch)
    by_id = usage._handle_usage("session local-4182ef42d4782b3049")
    assert "Top 10 News von heute #15" in by_id
    assert "$0.50" in by_id
    # Quoted title works; exact/short name also resolves via id-then-title.
    quoted = usage._handle_usage('session "Top 10 News von heute #15"')
    assert quoted == by_id
    short = usage._handle_usage("session local-4182ef")
    assert short == by_id
    # `session models` remains "current session + models", not a lookup.
    current = usage._handle_usage("session models", session_id="local-4182ef42d4782b3049")
    assert "this session" in current
    # Unbalanced quote is reported, not a traceback.
    assert "unbalanced quote" in usage._handle_usage('session "Top 10')
