"""Tests for the ledger daemon control loop (v1.2.0).

Run: python3 -m pytest test_ledger_daemon.py -q
(stdlib only — no hermes deps)

Daemon under test: ledger/daemon.py — interval_override/current_interval
(poll_interval file wins over ENV fallback, out-of-range ignored) and
wait_sliced (1-s slice sleep that aborts as soon as poll_now exists).
Control channel is FILES in the ledger base, never ledger_meta rows:
the daemon stays the only DB writer (repo architecture rule).
"""

import contextlib
import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

REPO = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, REPO)

import ledger.daemon as daemon  # noqa: E402
from ledger.daemon import current_interval, interval_override, wait_sliced  # noqa: E402
from ledger.engine import LedgerEngine  # noqa: E402
from ledger.poller import poll_profile, read_rows  # noqa: E402


class IntervalOverrideTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp()

    def _write(self, content):
        with open(os.path.join(self.base, "poll_interval"), "w") as f:
            f.write(content)

    def test_valid(self):
        self._write("42")
        self.assertEqual(interval_override(self.base), 42)

    def test_absent_and_garbage(self):
        self.assertIsNone(interval_override(self.base))
        self._write("garbage")
        self.assertIsNone(interval_override(self.base))

    def test_out_of_range(self):
        for bad in ("2", "4000", "-1"):
            self._write(bad)
            self.assertIsNone(interval_override(self.base))

    def test_current_interval_precedence(self):
        self._write("60")
        self.assertEqual(current_interval(self.base, 15), 60)   # file wins
        os.remove(os.path.join(self.base, "poll_interval"))
        self.assertEqual(current_interval(self.base, 15), 15)  # env fallback


class WaitSlicedTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp()
        self.flag = os.path.join(self.base, "poll_now")

    def test_full_sleep_in_one_second_slices(self):
        # Pure-read fake clock: ONLY fake_sleep advances time, so the
        # assertion really checks "sleeps sum up to ~interval, in 1-s
        # slices". (The plan's draft fake also advanced the clock on
        # every monotonic READ → half the interval was spent "reading
        # the clock" and the sum assertion could never hold.)
        clock = {"t": 0.0}
        sleeps = []
        def fake_monotonic():
            return clock["t"]
        def fake_sleep(s):
            sleeps.append(s)
            clock["t"] += s
        triggered = wait_sliced(self.base, 15, sleep=fake_sleep,
                                exists=os.path.exists, monotonic=fake_monotonic)
        self.assertFalse(triggered)
        self.assertTrue(all(s <= 1.0 for s in sleeps), sleeps)
        self.assertGreaterEqual(sum(sleeps), 15 - 1.0)  # ~interval overall

    def test_abort_when_flag_appears(self):
        clock = {"t": 0.0, "n": 0}
        def fake_monotonic():
            return clock["t"]
        def fake_sleep(s):
            clock["t"] += s
            clock["n"] += 1
            if clock["n"] >= 2:
                open(self.flag, "w").close()
        triggered = wait_sliced(self.base, 60, sleep=fake_sleep,
                                exists=os.path.exists, monotonic=fake_monotonic)
        self.assertTrue(triggered)
        self.assertLess(clock["t"], 5)  # aborted early, not after 60 s

    def test_flag_present_at_start(self):
        open(self.flag, "w").close()
        triggered = wait_sliced(self.base, 30, sleep=lambda s: None,
                                exists=os.path.exists, monotonic=lambda: 0.0)
        self.assertTrue(triggered)


class ConsumeTriggerTests(unittest.TestCase):
    """A4 (Scan #10): poll_now-Konsum darf den Daemon nie beenden.

    Ein Directory statt einer Datei (fremder Eigner, Race beim Anlegen)
    wird zu einer stderr-WARNING; FileNotFoundError (Normalfall: kein
    Trigger gesetzt) bleibt still.
    """

    def setUp(self):
        self.base = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.base, ignore_errors=True)

    def test_directory_instead_of_file_does_not_raise(self):
        # Vorher: ungefangenes IsADirectoryError beendete den Daemon
        # (Restart=on-failure → Crash-Loop).
        os.makedirs(os.path.join(self.base, "poll_now"))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            daemon.consume_trigger(self.base)  # darf NICHT werfen
        self.assertIn("poll_now entry not consumable", err.getvalue())
        self.assertTrue(os.path.isdir(os.path.join(self.base, "poll_now")))

    def test_absent_flag_is_silent(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            daemon.consume_trigger(self.base)
        self.assertEqual(err.getvalue(), "")

    def test_regular_file_is_consumed_silently(self):
        open(os.path.join(self.base, "poll_now"), "w").close()
        with contextlib.redirect_stderr(io.StringIO()) as err:
            daemon.consume_trigger(self.base)
        self.assertEqual(err.getvalue(), "")
        self.assertFalse(os.path.exists(os.path.join(self.base, "poll_now")))


class DaemonSurvivesBadTriggerTests(unittest.TestCase):
    """A4 End-to-End: der Daemon-PROZESS überlebt einen unkonsumierbaren
    poll_now-Entry. wait_sliced bricht sofort ab, weil ein Directory
    existiert — der Consumer feuert also in der ersten Runde."""

    def test_daemon_process_survives_directory_trigger(self):
        base = tempfile.mkdtemp(prefix="ledger-a4-e2e-")
        self.addCleanup(shutil.rmtree, base, ignore_errors=True)
        os.makedirs(os.path.join(base, "poll_now"))  # Directory als Trigger
        errfd, errpath = tempfile.mkstemp(prefix="ledger-a4-err-")
        os.close(errfd)
        self.addCleanup(os.unlink, errpath)
        env = dict(os.environ, LEDGER_BASE=base,
                   LEDGER_INTERVAL="5", STATE_DB_OVERRIDE="{}")
        with open(errpath, "w") as err:
            proc = subprocess.Popen(
                [sys.executable, "-m", "ledger.daemon"],
                cwd=REPO, env=env,
                stdout=subprocess.DEVNULL, stderr=err,
            )
        self.addCleanup(proc.terminate)
        warned = False
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            with open(errpath) as f:
                if "poll_now entry not consumable" in f.read():
                    warned = True
                    break
            if proc.poll() is not None:
                break  # Daemon gestorben — ohne Fix genau das Szenario
            time.sleep(0.1)
        self.assertIsNone(proc.poll(), "Daemon darf sich nicht beenden")
        self.assertTrue(warned, "stderr-WARNING fehlt")


class EnvIntervalTests(unittest.TestCase):
    """A5 (Scan #15): LEDGER_INTERVAL-ENV bekommt denselben 5..3600-Guard
    wie das poll_interval-File (RATE_MIN/RATE_MAX, identisch zu plugin_api)."""

    def _set(self, val):
        os.environ["LEDGER_INTERVAL"] = val
        self.addCleanup(os.environ.pop, "LEDGER_INTERVAL", None)

    def test_garbage_falls_back_to_15(self):
        self._set("abc")
        self.assertEqual(daemon.parse_env_interval(), 15)

    def test_zero_clamps_to_rate_min(self):
        self._set("0")
        self.assertEqual(daemon.parse_env_interval(), 5)

    def test_negative_clamps_to_rate_min(self):
        self._set("-7")
        self.assertEqual(daemon.parse_env_interval(), 5)

    def test_huge_clamps_to_rate_max(self):
        self._set("999999")
        self.assertEqual(daemon.parse_env_interval(), 3600)

    def test_unset_defaults_to_15(self):
        os.environ.pop("LEDGER_INTERVAL", None)
        self.assertEqual(daemon.parse_env_interval(), 15)

    def test_valid_value_passes_through(self):
        self._set("42")
        self.assertEqual(daemon.parse_env_interval(), 42)


NOW = 1_000_000.0  # last_seen-Basis; archived=0-Rows sind immer im Snapshot


def fake_state_db(path):
    """Fake-Hermes state.db (Stil: test_ledger_poller.fake_state_db),
    aber Key- UND Counter-Spalten NULL-fähig — Basis für die
    NULL-Ingestion-Tests (A6)."""
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            archived INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE session_model_usage (
            session_id TEXT NOT NULL,
            model TEXT,
            billing_provider TEXT,
            billing_base_url TEXT,
            billing_mode TEXT,
            task TEXT,
            input_tokens INTEGER,
            cache_read_tokens INTEGER,
            output_tokens INTEGER,
            api_call_count INTEGER,
            last_seen REAL
        );
    """)
    return db


class PollerNullSafetyTests(unittest.TestCase):
    """A6 (Scan #16): NULL-Werte an der Ingestions-Grenze — Key-Spalten
    werden zu '', Nicht-Zahlen-Counter zu 0. Eine vergiftete Row darf
    weder den Poll noch die Engine einfrieren."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ledger-a6-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.state = os.path.join(self.tmp, "state.db")
        db = fake_state_db(self.state)
        db.execute(
            "INSERT INTO session_model_usage "
            "(session_id, model, task, input_tokens, output_tokens) "
            "VALUES ('s-null', NULL, NULL, NULL, 5)")
        db.commit()
        db.close()
        self.ledger = sqlite3.connect(":memory:")
        self.ledger.row_factory = sqlite3.Row
        with open(os.path.join(REPO, "ledger", "schema.sql")) as f:
            self.ledger.executescript(f.read())
        self.addCleanup(self.ledger.close)
        self.eng = LedgerEngine(self.ledger)

    def test_read_rows_coerces_nulls_at_the_boundary(self):
        rows = read_rows(self.state)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["model"], "")   # NULL-Key → ''
        self.assertEqual(row["task"], "")
        self.assertEqual(row["in"], 0)      # NULL-Counter → 0
        self.assertEqual(row["out"], 5)     # echte Zahl bleibt Zahl

    def test_null_counter_row_ingests_as_zero_and_survives_repolls(self):
        # Vorher: INSERT mit NULL crashte am NOT NULL-Constraint; der
        # Daemon-Error-Handler fraß daraufhin den GANZEN Zyklus.
        poll_profile(self.state, self.eng)
        poll_profile(self.state, self.eng)  # zweiter Poll: diff=0-No-op
        r = self.eng.get("s-null", "", "")
        self.assertEqual(r["known_in"], 0)
        self.assertEqual(r["last_db_in"], 0)
        self.assertEqual(r["known_out"], 5)


class RunCycleIsolationTests(unittest.TestCase):
    """A6 (Scan #16): ein Profil-Fehler darf die sortiert NACHFOLGENDEN
    Profile nicht skippen — pro Profil eine stderr-Zeile, dann weiter."""

    def test_second_profile_polled_when_first_fails(self):
        tmp = tempfile.mkdtemp(prefix="ledger-a6-cycle-")
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        # a-bad: Pfad existiert (Directory), ist aber keine DB → poll crasht
        bad_dir = os.path.join(tmp, "a-bad")
        os.makedirs(bad_dir)
        # b-good: gültige state.db mit einer Row — kommt im Alphabet NACH a-bad
        good = os.path.join(tmp, "b-good.db")
        db = fake_state_db(good)
        db.execute(
            "INSERT INTO session_model_usage (session_id, input_tokens) "
            "VALUES ('s-good', 7)")
        db.commit()
        db.close()
        os.environ["STATE_DB_OVERRIDE"] = json.dumps(
            {"a-bad": bad_dir, "b-good": good})
        self.addCleanup(os.environ.pop, "STATE_DB_OVERRIDE", None)
        base = os.path.join(tmp, "ledger-base")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            results = daemon.run_cycle(base)
        self.assertEqual(results, [("b-good", 1)])
        self.assertIn("ERROR profile=a-bad", err.getvalue())


class ReadRowsUriSafetyTests(unittest.TestCase):
    """A7 (Scan #3): kein URI-f-string mehr — Pfade mit URI-Sonderzeichen
    ('?', '#') sind keine Query-Injection; die Quelle bleibt unberührt
    (query_only: keine stray SQLite-Dateien neben der state.db)."""

    def test_path_with_uri_specials_is_readable_and_source_untouched(self):
        tmp = tempfile.mkdtemp(prefix="ledger-a7-")
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        # Verzeichnisname mit '?' — im URI-Modus war das ein Parse-Fehler
        weird = os.path.join(tmp, "x?y")
        os.makedirs(weird)
        state = os.path.join(weird, "state.db")
        db = fake_state_db(state)
        db.execute(
            "INSERT INTO session_model_usage (session_id, input_tokens) "
            "VALUES ('s-weird', 3)")
        db.commit()
        db.close()
        rows = read_rows(state)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["session_id"], "s-weird")
        self.assertEqual(rows[0]["in"], 3)
        # strict read-only: neben der Quelle darf nichts entstehen
        self.assertEqual(sorted(os.listdir(weird)), ["state.db"])


class DiscoverStateDbsTests(unittest.TestCase):
    """A7 (Scan #12, #8): STATE_DB_OVERRIDE validieren (Keys aus
    [A-Za-z0-9._-], absolute Werte ohne '?', '#'); 'default' NACH dem
    Glob-Loop seeden und planted profiles/default/state.db skippen."""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="ledger-a7-home-")
        self.addCleanup(shutil.rmtree, self.home, ignore_errors=True)
        self._orig_home = daemon.HERMES_HOME
        self.addCleanup(setattr, daemon, "HERMES_HOME", self._orig_home)
        daemon.HERMES_HOME = self.home
        self.addCleanup(os.environ.pop, "STATE_DB_OVERRIDE", None)

    def _set_override(self, val):
        if val is None:
            os.environ.pop("STATE_DB_OVERRIDE", None)
        else:
            os.environ["STATE_DB_OVERRIDE"] = val

    def test_planted_default_profile_dir_is_ignored(self):
        # Gekaperte/gapplante profiles/default/state.db darf die echte
        # Default-Quelle (~/.hermes/state.db) nicht verdrängen.
        planted = os.path.join(self.home, "profiles", "default", "state.db")
        os.makedirs(os.path.dirname(planted))
        open(planted, "w").close()
        real = os.path.join(self.home, "state.db")
        open(real, "w").close()
        result = daemon.discover_state_dbs()
        self.assertEqual(result, {"default": real})

    def test_glob_profiles_discovered_and_default_seeded(self):
        for prof in ("alpha", "beta"):
            os.makedirs(os.path.join(self.home, "profiles", prof))
            open(os.path.join(self.home, "profiles", prof, "state.db"),
                 "w").close()
        real = os.path.join(self.home, "state.db")
        open(real, "w").close()
        result = daemon.discover_state_dbs()
        self.assertEqual(result, {
            "alpha": os.path.join(self.home, "profiles", "alpha", "state.db"),
            "beta": os.path.join(self.home, "profiles", "beta", "state.db"),
            "default": real,
        })

    def test_override_with_dotdot_key_falls_back_to_discovery(self):
        self._set_override(json.dumps({"../evil": "/tmp/evil.db"}))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            result = daemon.discover_state_dbs()
        self.assertEqual(result, {"default": os.path.join(self.home, "state.db")})
        self.assertIn("STATE_DB_OVERRIDE", err.getvalue())

    def test_override_with_relative_value_falls_back_to_discovery(self):
        self._set_override(json.dumps({"p": "relative/state.db"}))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            result = daemon.discover_state_dbs()
        self.assertEqual(result, {"default": os.path.join(self.home, "state.db")})
        self.assertIn("STATE_DB_OVERRIDE", err.getvalue())

    def test_override_with_uri_special_value_falls_back_to_discovery(self):
        self._set_override(json.dumps({"p": "/tmp/evil?mode=rw#frag"}))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            result = daemon.discover_state_dbs()
        self.assertEqual(result, {"default": os.path.join(self.home, "state.db")})
        self.assertIn("STATE_DB_OVERRIDE", err.getvalue())

    def test_override_invalid_json_falls_back_to_discovery(self):
        self._set_override("not json")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            result = daemon.discover_state_dbs()
        self.assertEqual(result, {"default": os.path.join(self.home, "state.db")})
        self.assertIn("invalid JSON", err.getvalue())

    def test_valid_override_passthrough(self):
        good = os.path.join(self.home, "iso-run.db")
        self._set_override(json.dumps({"iso-run": good}))
        self.assertEqual(daemon.discover_state_dbs(), {"iso-run": good})


if __name__ == "__main__":
    unittest.main()
