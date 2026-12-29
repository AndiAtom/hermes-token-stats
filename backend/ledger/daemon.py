"""Ledger-Daemon: pollt zyklisch jede Profil-state.db (read-only) und
führt die monotone Ledger-DB pro Profil.

Pro Hermes-Profil eine eigene Ledger-DB: <LEDGER_BASE>/<profile>/ledger.db
Discovery pro Zyklus: ~/.hermes/state.db (= Profil 'default') +
glob('~/.hermes/profiles/*/state.db'). Neue Profile werden automatisch
aufgenommen. ENV-Overrides: LEDGER_BASE, LEDGER_INTERVAL, STATE_DB_OVERRIDE
(JSON-Map Profilname→Pfad, Test-Hook für isolierte Läufe).
"""

import glob
import json
import os
import re
import sqlite3
import sys
import time

from .consumers import poll_consumers
from .engine import LedgerEngine
from .poller import poll_profile

HERMES_HOME = os.path.expanduser("~/.hermes")
DEFAULT_BASE = os.path.expanduser("~/token-stats-ledger")


def discover_state_dbs():
    """Profilname → state.db-Pfad.

    Override-Map (ENV STATE_DB_OVERRIDE, Test-Hook für isolierte Läufe)
    ersetzt die Discovery — aber nur, wenn sie valide ist: Keys aus
    [A-Za-z0-9._-] (kein Pfad-Traversal), Werte absolute Pfade ohne
    URI-Sonderzeichen ('?', '#'). Sonst stderr-WARNING + Fallback auf
    die Discovery. 'default' ist reserviert: eine planted
    profiles/default/state.db wird im Glob-Loop geskippt, das Default-
    Profil wird NACH dem Loop auf ~/.hermes/state.db geseedet (Security-
    Batch A7 — der Loop kann den reservierten Namen nicht kapern).
    """
    override = os.environ.get("STATE_DB_OVERRIDE")
    if override:
        try:
            m = json.loads(override)
        except ValueError:
            print("[ledger] WARNING STATE_DB_OVERRIDE: invalid JSON — "
                  "falling back to discovery", file=sys.stderr, flush=True)
            m = None
        if isinstance(m, dict) and all(
            isinstance(k, str) and re.fullmatch(r"[A-Za-z0-9._-]+", k)
            and isinstance(v, str) and os.path.isabs(v)
            and "?" not in v and "#" not in v
            for k, v in m.items()
        ):
            return m
        if m is not None:
            print("[ledger] WARNING STATE_DB_OVERRIDE: invalid profile "
                  "map — falling back to discovery",
                  file=sys.stderr, flush=True)
    profiles = {}
    for path in glob.glob(os.path.join(HERMES_HOME, "profiles", "*", "state.db")):
        profile = os.path.basename(os.path.dirname(path))
        if profile == "default":
            continue  # reserviert: ~/.hermes/state.db bleibt die Quelle
        profiles[profile] = path
    profiles["default"] = os.path.join(HERMES_HOME, "state.db")
    return profiles


def open_ledger(profile, base):
    """Ledger-DB pro Profil (WAL, Schema idempotent via IF NOT EXISTS)."""
    os.makedirs(os.path.join(base, profile), exist_ok=True)
    db = sqlite3.connect(os.path.join(base, profile, "ledger.db"))
    db.row_factory = sqlite3.Row
    schema_path = os.path.join(os.path.dirname(__file__), "schema.sql")
    with open(schema_path) as f:
        db.executescript(f.read())
    return db


# v1.2.0: user-controllable polling. Control channel is FILES in the
# ledger base (not ledger_meta) — the daemon stays the only DB writer.
# Written by the gateway's /poll and /poll-rate routes:
#   poll_now      presence = run the next cycle immediately
#   poll_interval content  = seconds; invalid/absent = ENV/Default
RATE_MIN, RATE_MAX = 5, 3600
TRIGGER_PATH = "poll_now"
INTERVAL_PATH = "poll_interval"
SLICE_SECONDS = 1.0


def interval_override(base):
    """poll_interval-Datei → Sekunden, oder None (ungültig/absent)."""
    try:
        with open(os.path.join(base, INTERVAL_PATH)) as f:
            v = int(f.read().strip())
        if RATE_MIN <= v <= RATE_MAX:
            return v
    except (OSError, ValueError):
        pass
    return None


def current_interval(base, env_interval):
    return interval_override(base) or env_interval


def parse_env_interval():
    """LEDGER_INTERVAL-ENV → Sekunden. Ungültiges → Default 15; Werte
    außerhalb von RATE_MIN..RATE_MAX werden geclampt — derselbe Guard wie
    beim poll_interval-File (plugin_api._effective_interval ist das
    Gateway-Zwilling und clamped/validiert identisch)."""
    try:
        v = int(os.environ.get("LEDGER_INTERVAL", "15"))
    except ValueError:
        v = 15
    return max(RATE_MIN, min(RATE_MAX, v))


def wait_sliced(base, interval, sleep=time.sleep, exists=os.path.exists,
                monotonic=time.monotonic):
    """Sleep `interval` in 1 s slices, abort as soon as poll_now exists.

    Returns True when the trigger flag was seen. Slice sleep keeps the
    trigger latency ~1 s instead of up to a full interval.
    """
    deadline = monotonic() + max(0.05, interval)
    while True:
        if exists(os.path.join(base, TRIGGER_PATH)):
            return True
        remaining = deadline - monotonic()
        if remaining <= 0:
            return False
        sleep(min(SLICE_SECONDS, remaining))


def consume_trigger(base):
    """poll_now-Flag konsumieren (Datei löschen).

    FileNotFoundError ist der Normalfall (kein Trigger gesetzt) und bleibt
    still. Andere OSError — Directory statt Datei, Permissions, fremder
    Eigner — beenden den Daemon NICHT: nur eine stderr-WARNING, der Loop
    läuft weiter (sonst Crash-Loop via Restart=on-failure).
    """
    try:
        os.remove(os.path.join(base, TRIGGER_PATH))
    except FileNotFoundError:
        pass  # Normalfall: kein Trigger gesetzt
    except OSError as e:  # noqa: BLE001 — Channel bleibt funktionsfähig
        print(f"[ledger] WARNING poll_now entry not consumable: {e}",
              file=sys.stderr, flush=True)


def run_cycle(base, connections=None):
    """Ein Zyklus über alle Profile. Gibt (Profil, Row-Zahl)-Paare zurück.

    v0.5.0: connections ist ein dict {profil: (db, engine)} über Zyklen
    hinweg wiederverwendet — das ständige open/close pro Zyklus war der
    Hauptteil der verbleibenden Disk-Writes (~38 KiB/Poll: shm-Init +
    WAL-Anlegen + Close-Checkpoint je Zyklus). WAL erlaubt den parallelen
    Read-only-Zugriff des Plugin-Backends, ein Offenhalten ist sicher.
    Neue Profile (Discovery) werden beim ersten Sehen geöffnet.
    """
    if connections is None:
        connections = {}
    results = []
    for profile, state_path in sorted(discover_state_dbs().items()):
        if not os.path.exists(state_path):
            continue
        if profile not in connections:
            db = open_ledger(profile, base)
            connections[profile] = (db, LedgerEngine(db))
        db, engine = connections[profile]
        # Per-Profil-Isolation (Security-Batch A6): ein Fehler hier
        # (unlesbare state.db, vergiftete Row, …) skippt NUR dieses
        # Profil — die sortiert nachfolgenden laufen weiter.
        try:
            n = poll_profile(state_path, engine)
        except Exception as e:  # noqa: BLE001 — ein Profil friert die anderen nicht ein
            print(f"[ledger] ERROR profile={profile}: {e}", file=sys.stderr, flush=True)
            continue
        results.append((profile, n))
    return results


def parse_consumers_interval():
    """LEDGER_CONSUMERS_INTERVAL → Sekunden (default 60, min 15)."""
    try:
        v = int(os.environ.get("LEDGER_CONSUMERS_INTERVAL", "60"))
    except ValueError:
        v = 60
    return max(15, v)


def main():
    env_interval = parse_env_interval()
    consumers_interval = parse_consumers_interval()
    base = os.environ.get("LEDGER_BASE", DEFAULT_BASE)
    once = "--once" in sys.argv
    connections = {}  # {profil: (db, engine)} — über Zyklen gehalten (v0.5.0)
    last_consumers = 0.0

    while True:
        # v1.2.0: Rate je Cycle frisch lesen — /poll-rate greift ohne Restart
        interval = current_interval(base, env_interval)
        try:
            # Connections über Zyklen halten (v0.5.0 Write-Sparsamkeit)
            for profile, n in run_cycle(base, connections):
                ts = time.strftime("%Y-%m-%d %H:%M:%S")
                print(f"[ledger] {ts} profile={profile} rows={n}", flush=True)
        except Exception as e:  # noqa: BLE001 — Daemon stirbt nicht an einem Zyklus
            print(f"[ledger] ERROR cycle failed: {e}", file=sys.stderr, flush=True)
        # Optional consumer tracking: no-op without a consumers.json; runs
        # on its own (slower) cadence and isolates per-consumer failures.
        if once or (time.monotonic() - last_consumers >= consumers_interval):
            last_consumers = time.monotonic()
            try:
                n_c = poll_consumers(base)
                if n_c:
                    ts = time.strftime("%Y-%m-%d %H:%M:%S")
                    print(f"[ledger] {ts} consumers rows={n_c}", flush=True)
            except Exception as e:  # noqa: BLE001 — consumers never kill the loop
                print(f"[ledger] ERROR consumers poll failed: {e}",
                      file=sys.stderr, flush=True)
        if once:
            break
        # v1.2.0: slice-sleep — poll_now-Trigger feuert in ~1 s; Flag
        # danach konsumieren (auch nach Timeout: stale Flags sind noop)
        wait_sliced(base, interval)
        consume_trigger(base)


if __name__ == "__main__":
    main()
