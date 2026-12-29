"""Tests for optional consumer tracking (v1.5.0): config, adapters, poll, upsert.

Run: python3 -m pytest test_consumers_daemon.py -q
(stdlib only — no hermes deps)

Daemon under test: ledger/consumers.py — config validation, the adapter
registry (built-in hindsight + consumers.d extras), incremental poll
(fetch -> upsert, watermark overlap), per-consumer error isolation; plus
the daemon's interval parser in ledger/daemon.py.
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, REPO)

import ledger.consumers as consumers  # noqa: E402
import ledger.daemon as daemon  # noqa: E402
from ledger import consumer_adapters  # noqa: E402
from ledger.consumer_adapters import hindsight, util  # noqa: E402


def _cfg(cid="hindsight", **kw):
    c = {
        "id": cid, "name": "Hindsight", "type": "hindsight", "enabled": True,
        "base_url": "http://192.168.33.250:8888", "bank_id": "world-knowledge",
        "api_key": "",
    }
    c.update(kw)
    return c


def _item(rid, started="2026-12-29T10:00:00+00:00", **kw):
    it = {
        "id": rid, "started_at": started, "provider": "openai",
        "model": "glm-5.3-flash", "scope": "consolidation",
        "operation": "consolidation", "status": "success",
        "input_tokens": 1000, "output_tokens": 100, "cached_tokens": 400,
        "thoughts_tokens": 50, "total_tokens": 1100, "duration_ms": 1234,
    }
    it.update(kw)
    return it


class _TmpBase(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix="consumers-test-")
        self._env = mock.patch.dict(os.environ, {}, clear=False)
        self._env.start()
        os.environ.pop("TOKEN_STATS_CONSUMERS", None)
        os.environ.pop("TOKEN_STATS_CONSUMERS_DB", None)
        os.environ.pop("TOKEN_STATS_CONSUMER_ADAPTERS", None)

    def tearDown(self):
        self._env.stop()
        shutil.rmtree(self.base, ignore_errors=True)

    def _write_cfg(self, data):
        with open(os.path.join(self.base, "consumers.json"), "w") as f:
            json.dump(data, f)

    def _write_adapter(self, name, code):
        d = os.path.join(self.base, "consumers.d")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, name), "w") as f:
            f.write(code)


class ConfigTests(_TmpBase):
    def test_missing_config_is_empty_no_log(self):
        with mock.patch("sys.stderr") as err:
            self.assertEqual(consumers.load_config(self.base), [])
        err.write.assert_not_called()

    def test_valid_entry(self):
        self._write_cfg({"consumers": [_cfg()]})
        got = consumers.load_config(self.base)
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0]["id"], "hindsight")
        self.assertEqual(got[0]["bank_id"], "world-knowledge")
        self.assertEqual(got[0]["base_url"], "http://192.168.33.250:8888")

    def test_disabled_skipped(self):
        self._write_cfg({"consumers": [_cfg(enabled=False)]})
        self.assertEqual(consumers.load_config(self.base), [])

    def test_bad_entries_skipped_others_kept(self):
        self._write_cfg({"consumers": [
            _cfg(id="Bad ID"),
            _cfg(id="dupe"),
            _cfg(id="dupe"),
            _cfg(id="wrongtype", type="litellm"),
            _cfg(id="nourl", base_url="ftp://x"),
            _cfg(id="good"),
        ]})
        with mock.patch("sys.stderr"):
            got = consumers.load_config(self.base)
        self.assertEqual([c["id"] for c in got], ["dupe", "good"])

    def test_multiple_instances_of_same_type(self):
        # Several Hindsight instances = more list entries, distinct ids.
        self._write_cfg({"consumers": [
            _cfg(id="hindsight", base_url="http://a:8888"),
            _cfg(id="hindsight-work", base_url="http://b:8888",
                 bank_id="work"),
        ]})
        got = consumers.load_config(self.base)
        self.assertEqual([c["id"] for c in got], ["hindsight", "hindsight-work"])
        self.assertEqual(got[1]["bank_id"], "work")

    def test_extra_keys_pass_through_to_adapter(self):
        self._write_cfg({"consumers": [
            _cfg(id="hs", provider="opencode-go", custom_key="x")]})
        got = consumers.load_config(self.base)
        self.assertEqual(got[0]["provider"], "opencode-go")
        self.assertEqual(got[0]["custom_key"], "x")

    def test_corrupt_config_is_empty(self):
        with open(os.path.join(self.base, "consumers.json"), "w") as f:
            f.write("{not json")
        with mock.patch("sys.stderr"):
            self.assertEqual(consumers.load_config(self.base), [])

    def test_env_override_path(self):
        other = os.path.join(self.base, "elsewhere.json")
        with open(other, "w") as f:
            json.dump({"consumers": [_cfg()]}, f)
        os.environ["TOKEN_STATS_CONSUMERS"] = other
        self.assertEqual(len(consumers.load_config(self.base)), 1)


class FrameworkTests(_TmpBase):
    def test_custom_adapter_from_consumers_dir(self):
        self._write_adapter("mytest.py", """
TYPE = "mytest"
def fetch(cfg, start_ts):
    return [{"id": "x-" + str(cfg.get("custom_key")),
             "started_at": 1767024000, "model": "m",
             "input_tokens": 5, "output_tokens": 1}]
""")
        self._write_cfg({"consumers": [
            {"id": "my", "type": "mytest", "custom_key": "abc"}]})
        n = consumers.poll_consumers(self.base)
        self.assertEqual(n, 1)
        db = sqlite3.connect(os.path.join(self.base, "consumers.db"))
        row = db.execute(
            "SELECT request_id, consumer_id, model, input_tokens "
            "FROM consumer_requests").fetchone()
        db.close()
        self.assertEqual(row, ("x-abc", "my", "m", 5))

    def test_broken_adapter_warns_others_work(self):
        self._write_adapter("broken.py", "def oops(:\n")
        self._write_adapter("oktype.py", """
TYPE = "oktype"
def fetch(cfg, start_ts):
    return []
""")
        with mock.patch("sys.stderr") as err:
            adapters = consumer_adapters.available(self.base)
        self.assertIn("oktype", adapters)
        self.assertIn("hindsight", adapters)
        self.assertNotIn("broken", adapters)
        self.assertTrue(err.write.called)

    def test_adapter_type_collision_skipped(self):
        self._write_adapter("fakehs.py", """
TYPE = "hindsight"
def fetch(cfg, start_ts):
    return []
""")
        with mock.patch("sys.stderr"):
            adapters = consumer_adapters.available(self.base)
        # built-in stays in charge for hindsight
        self.assertIs(adapters["hindsight"], hindsight)

    def test_adapter_without_contract_rejected(self):
        self._write_adapter("nofetch.py", "TYPE = 'nofetch'\n")
        with mock.patch("sys.stderr") as err:
            adapters = consumer_adapters.available(self.base)
        self.assertNotIn("nofetch", adapters)
        self.assertTrue(err.write.called)

    def test_parse_time_accepts_epoch_and_iso(self):
        self.assertEqual(util.parse_time(1767024000), 1767024000.0)
        self.assertIsNotNone(util.parse_time("2026-12-29T10:00:00+00:00"))
        self.assertIsNotNone(util.parse_time("2026-12-29T10:00:00Z"))
        self.assertIsNone(util.parse_time("nope"))
        self.assertIsNone(util.parse_time(True))


class PollTests(_TmpBase):
    def test_no_config_creates_no_db(self):
        self.assertEqual(consumers.poll_consumers(self.base), 0)
        self.assertFalse(os.path.exists(os.path.join(self.base, "consumers.db")))

    def test_poll_upserts_and_watermark_overlaps(self):
        self._write_cfg({"consumers": [_cfg()]})
        items = [
            _item("r1", started="2026-12-29T10:00:00+00:00"),
            _item("r2", started="2026-12-29T10:05:00+00:00", input_tokens=2000),
        ]
        calls = []

        def fake_fetch(cfg, start_ts=None):
            calls.append(start_ts)
            return items

        with mock.patch.object(hindsight, "fetch", fake_fetch):
            n = consumers.poll_consumers(self.base)
            self.assertEqual(n, 2)
            # second poll: watermark = max(started_at) - OVERLAP
            consumers.poll_consumers(self.base)

        wm = util.parse_time("2026-12-29T10:05:00+00:00")
        self.assertTrue(calls[1] is not None)
        self.assertAlmostEqual(calls[1], wm - consumers.OVERLAP_SECONDS, places=3)

        db = sqlite3.connect(os.path.join(self.base, "consumers.db"))
        rows = db.execute(
            "SELECT request_id, consumer_id, input_tokens, cached_tokens "
            "FROM consumer_requests ORDER BY request_id").fetchall()
        self.assertEqual(len(rows), 2)  # idempotent: still 2 after re-poll
        self.assertEqual(rows[1][2], 2000)  # upsert updated the changed row
        meta = dict(db.execute(
            "SELECT key, value FROM consumers_meta WHERE consumer_id='hindsight'"
        ).fetchall())
        self.assertIn("last_poll", meta)
        db.close()

    def test_error_isolated_per_consumer(self):
        self._write_cfg({"consumers": [
            _cfg(id="broken", base_url="http://127.0.0.1:1"),
            _cfg(id="hindsight"),
        ]})

        def fake_fetch(cfg, start_ts=None):
            if cfg["id"] == "broken":
                raise OSError("connection refused")
            return [_item("r1")]

        with mock.patch.object(hindsight, "fetch", fake_fetch), \
             mock.patch("sys.stderr"):
            n = consumers.poll_consumers(self.base)
        self.assertEqual(n, 1)
        db = sqlite3.connect(os.path.join(self.base, "consumers.db"))
        by_id = dict(db.execute(
            "SELECT consumer_id, key FROM consumers_meta").fetchall())
        self.assertEqual(by_id.get("broken"), "last_error")
        row = db.execute(
            "SELECT value FROM consumers_meta WHERE consumer_id='broken' "
            "AND key='last_error'").fetchone()
        self.assertIn("connection refused", row[0])
        got = db.execute("SELECT COUNT(*) FROM consumer_requests").fetchone()[0]
        self.assertEqual(got, 1)
        db.close()


class FetchTests(unittest.TestCase):
    def test_paginates_until_total(self):
        pages = {
            0: {"items": [_item("a"), _item("b")], "total": 3},
            2: {"items": [_item("c")], "total": 3},
        }
        seen = []

        def fake_get(url, api_key=""):
            seen.append(url)
            off = int(url.split("offset=")[1].split("&")[0])
            return pages[off]

        with mock.patch.object(hindsight, "get_json", fake_get):
            items = hindsight.fetch(_cfg())
        self.assertEqual([i["id"] for i in items], ["a", "b", "c"])
        self.assertIn("limit=500", seen[0])
        self.assertIn("banks/world-knowledge/llm-requests", seen[0])

    def test_start_date_only_when_given(self):
        urls = []

        def fake_get(url, api_key=""):
            urls.append(url)
            return {"items": [], "total": 0}

        with mock.patch.object(hindsight, "get_json", fake_get):
            hindsight.fetch(_cfg())
            hindsight.fetch(_cfg(), start_ts=1000.0)
        self.assertNotIn("start_date", urls[0])
        self.assertIn("start_date=1970-01-01T00", urls[1])

    def test_api_key_header_only_when_set(self):
        captured = {}

        class Resp:
            def __init__(self, body):
                self.body = body
            def read(self):
                return self.body
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False

        def fake_urlopen(req, timeout=None):
            captured["auth"] = req.get_header("Authorization")
            return Resp(b'{"items":[],"total":0}')

        with mock.patch.object(util.urllib.request, "urlopen", fake_urlopen):
            util.get_json("http://x/y", "")
            self.assertIsNone(captured["auth"])
            util.get_json("http://x/y", "sekrit")
            self.assertEqual(captured["auth"], "Bearer sekrit")


class DaemonIntervalTests(unittest.TestCase):
    def test_default_and_clamp(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("LEDGER_CONSUMERS_INTERVAL", None)
            self.assertEqual(daemon.parse_consumers_interval(), 60)
        with mock.patch.dict(os.environ, {"LEDGER_CONSUMERS_INTERVAL": "garbage"}):
            self.assertEqual(daemon.parse_consumers_interval(), 60)
        with mock.patch.dict(os.environ, {"LEDGER_CONSUMERS_INTERVAL": "1"}):
            self.assertEqual(daemon.parse_consumers_interval(), 15)
        with mock.patch.dict(os.environ, {"LEDGER_CONSUMERS_INTERVAL": "300"}):
            self.assertEqual(daemon.parse_consumers_interval(), 300)


if __name__ == "__main__":
    unittest.main()
