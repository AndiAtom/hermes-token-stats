"""Built-in consumer adapter: Hindsight (vectorize-io/hindsight) LLM traces.

Source contract: GET <base_url>/v1/default/banks/<bank>/llm-requests
returns {"items": [...], "total": N, "limit": L, "offset": O}, newest
first, `limit` <= 500, `start_date` = ISO datetime (inclusive). Each item
carries id, started_at, provider, model, scope, operation, status and the
token counters (input_tokens INCLUDES cached_tokens — total_tokens is
input + output).
"""

import urllib.parse

from .util import get_json, iso_utc

TYPE = "hindsight"
PAGE_LIMIT = 500           # Hindsight caps `limit` at 500
MAX_PAGES = 20             # safety bound: at most 10k requests per poll


def fetch(cfg, start_ts=None):
    """All traced requests of the configured Hindsight bank since start_ts."""
    items, offset = [], 0
    base_url = str(cfg.get("base_url") or "").rstrip("/")
    bank = str(cfg.get("bank_id") or "world-knowledge")
    for _ in range(MAX_PAGES):
        q = {"limit": PAGE_LIMIT, "offset": offset}
        if start_ts is not None:
            q["start_date"] = iso_utc(start_ts)
        url = (f"{base_url}/v1/default/banks/{urllib.parse.quote(bank)}"
               f"/llm-requests?{urllib.parse.urlencode(q)}")
        data = get_json(url, cfg.get("api_key", ""))
        page = data.get("items") if isinstance(data, dict) else None
        if not isinstance(page, list) or not page:
            break
        items.extend(page)
        offset += len(page)
        total = data.get("total")
        if isinstance(total, int) and offset >= total:
            break
    return items
