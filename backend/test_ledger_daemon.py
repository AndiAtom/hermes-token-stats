"""Tests for the ledger daemon control loop (v1.2.0).

Run: python3 -m pytest test_ledger_daemon.py -q
(stdlib only — no hermes deps)

Daemon under test: ledger/daemon.py — interval_override/current_interval
(poll_interval file wins over ENV fallback, out-of-range ignored) and
wait_sliced (1-s slice sleep that aborts as soon as poll_now exists).
Control channel is FILES in the ledger base, never ledger_meta rows:
the daemon stays the only DB writer (repo architecture rule).
"""

import os
import sys
import tempfile
import unittest

REPO = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, REPO)

from ledger.daemon import current_interval, interval_override, wait_sliced  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
