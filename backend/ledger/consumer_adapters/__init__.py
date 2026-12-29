"""Consumer adapter registry.

An adapter is a module with:

    TYPE: str
        Matches the ``type`` field of a consumers.json entry.
    fetch(cfg, start_ts) -> iterable of normalized item dicts
        ``cfg``      the consumer's config dict as written in consumers.json
                     (unknown keys pass through — adapters read their own
                     settings from it), plus normalized id/name/type/
                     provider/base_url.
        ``start_ts`` epoch seconds, INCLUSIVE lower bound (already
                     watermark-overlap adjusted), or None for the full
                     source window.
        Each item is a dict; required: ``id`` (stable request id) and
        ``started_at`` (epoch seconds OR ISO datetime). Optional, missing
        keys default to '' / 0:
            provider, model, scope, operation, status, input_tokens,
            output_tokens, cached_tokens, thoughts_tokens, total_tokens,
            duration_ms

Adapters are loaded on EVERY poll cycle, so a new file needs no daemon
restart:

- built-ins live in this package (currently: hindsight);
- extra adapters are Python files in <LEDGER_BASE>/consumers.d/*.py
  (ENV TOKEN_STATS_CONSUMER_ADAPTERS overrides the directory).  Each
  file is imported as an isolated module; a broken file or a type
  collision is a stderr warning, never fatal.

SECURITY: adapter files are CODE that runs inside the ledger daemon
(root). Only install adapters you trust (directory is root-owned; the
same trust level as consumers.json itself).
"""

import glob
import importlib.util
import os
import sys

from . import hindsight

BUILTIN = {"hindsight": hindsight}


def extra_dir(base):
    return (os.environ.get("TOKEN_STATS_CONSUMER_ADAPTERS")
            or os.path.join(base, "consumers.d"))


def _warn(msg):
    print(f"[consumers] WARNING {msg}", file=sys.stderr, flush=True)


def load_extra(base):
    """Adapter modules from <base>/consumers.d/*.py (best effort)."""
    out = {}
    for path in sorted(glob.glob(os.path.join(extra_dir(base), "*.py"))):
        name = "token_stats_consumer_adapter_" + os.path.splitext(
            os.path.basename(path))[0]
        try:
            spec = importlib.util.spec_from_file_location(name, path)
            if spec is None or spec.loader is None:
                _warn(f"adapter {path}: not importable")
                continue
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        except Exception as e:  # noqa: BLE001 — a bad adapter is not fatal
            _warn(f"adapter {path} failed to load: {e}")
            continue
        t = str(getattr(mod, "TYPE", "") or "").strip().lower()
        if not t or not callable(getattr(mod, "fetch", None)):
            _warn(f"adapter {path}: needs TYPE and fetch(cfg, start_ts)")
            continue
        if t in BUILTIN:
            _warn(f"adapter {path}: type {t!r} collides with a built-in — skipped")
            continue
        if t in out:
            _warn(f"adapter {path}: type {t!r} already defined — skipped")
            continue
        out[t] = mod
    return out


def available(base):
    """type -> adapter module (built-ins + extras from consumers.d)."""
    out = dict(BUILTIN)
    out.update(load_extra(base))
    return out
