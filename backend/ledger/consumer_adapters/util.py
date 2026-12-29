"""Shared helpers for consumer adapters (pure stdlib)."""

import datetime
import json
import urllib.request

HTTP_TIMEOUT = 15
USER_AGENT = "token-stats-ledger (consumer poll)"


def get_json(url, api_key="", headers=None):
    """GET a JSON document (bearer auth optional). Raises on HTTP errors."""
    req = urllib.request.Request(url, headers={
        "Accept": "application/json", "User-Agent": USER_AGENT})
    if api_key:
        req.add_header("Authorization", f"Bearer {api_key}")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        return json.loads(resp.read().decode("utf-8"))


def iso_utc(ts):
    """Epoch seconds -> ISO datetime (UTC, with offset)."""
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).isoformat()


def parse_time(v):
    """Timestamp -> epoch seconds; accepts epoch numbers and ISO strings."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str) and v:
        try:
            dt = datetime.datetime.fromisoformat(v.replace("Z", "+00:00"))
        except ValueError:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.timestamp()
    return None
