"""Read-only public coupon-page adapters.

These sources are discovery providers, not checkout verification services.
Every returned code is marked unverified until the user confirms it at checkout.
"""

import html
import logging
import re
import time
from typing import Any, Dict, List

import httpx

logger = logging.getLogger("kestrel.coupons")

SOURCE_PAGES = {
    "amazon": [
        ("GrabOn", "https://www.grabon.in/amazon-coupons/"),
        ("CouponDunia", "https://www.coupondunia.in/amazon"),
    ],
    "flipkart": [
        ("GrabOn", "https://www.grabon.in/flipkart-coupons/"),
        ("CouponDunia", "https://www.coupondunia.in/flipkart"),
    ],
    "myntra": [
        ("GrabOn", "https://www.grabon.in/myntra-coupons/"),
        ("CouponDunia", "https://www.coupondunia.in/myntra"),
    ],
    "croma": [
        ("GrabOn", "https://www.grabon.in/croma-coupons/"),
    ],
}

_cache: Dict[str, tuple[float, List[Dict[str, Any]]]] = {}
CACHE_TTL_SECONDS = 900
CODE_PATTERN = re.compile(r"\b[A-Z][A-Z0-9]{3,24}\b")
NOISE_CODES = {
    "HTML", "HTTPS", "HTTP", "COUPON", "COUPONS", "COPY", "CODE",
    "GRABON", "FLIPKART", "AMAZON", "MYNTRA", "CROMA", "INDIA",
}


def _strip_markup(value: str) -> str:
    value = re.sub(r"<script\b[^>]*>.*?</script>", " ", value, flags=re.I | re.S)
    value = re.sub(r"<style\b[^>]*>.*?</style>", " ", value, flags=re.I | re.S)
    return html.unescape(re.sub(r"<[^>]+>", " ", value))


def _extract_codes(page: str, source: str, source_url: str, store: str) -> List[Dict[str, Any]]:
    text = re.sub(r"\s+", " ", _strip_markup(page))
    results: List[Dict[str, Any]] = []
    seen = set()
    for match in CODE_PATTERN.finditer(text.upper()):
        code = match.group(0)
        if code in NOISE_CODES or code in seen or not re.search(r"\d", code):
            continue
        context = text[max(0, match.start() - 180):match.end() + 260]
        if not re.search(r"(?:coupon|promo)\s*(?:code)?\s*[:\-]?\s*"
                         r"[A-Z0-9]{4,24}|use\s+(?:code|coupon)\s+"
                         r"[A-Z0-9]{4,24}|[A-Z0-9]{4,24}\s+"
                         r"(?:coupon|promo)\s+code", context, re.I):
            continue
        seen.add(code)
        pct_m = re.search(r"(\d{1,2})\s*%\s*off", context, re.I)
        flat_m = re.search(r"(?:₹|rs\.?|inr)\s*([\d,]+)\s*off", context, re.I)
        entry: Dict[str, Any] = {
            "code": code,
            "description": "Unverified code discovered from a public coupon page.",
            "store": store,
            "source": source,
            "source_url": source_url,
            "verified": False,
            "requires_checkout_verification": True,
        }
        if pct_m:
            entry["discount_pct"] = int(pct_m.group(1))
            entry["discount_percentage"] = int(pct_m.group(1))
        elif flat_m:
            flat_val = int(flat_m.group(1).replace(",", ""))
            entry["discount_flat"] = flat_val
            entry["flatDiscount"] = flat_val
        results.append(entry)
        if len(results) >= 20:
            break
    return results


async def fetch_public_coupons(store: str) -> List[Dict[str, Any]]:
    store_key = re.sub(r"[^a-z0-9]", "", store.lower())
    now = time.monotonic()
    cached = _cache.get(store_key)
    if cached and now - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]

    sources = SOURCE_PAGES.get(store_key, [])
    found: List[Dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(
            timeout=8.0,
            follow_redirects=True,
            headers={"User-Agent": "KestrelLiveLab/1.0 (+public coupon discovery)"},
        ) as client:
            for source, url in sources:
                try:
                    response = await client.get(url)
                    if response.status_code != 200:
                        continue
                    found.extend(_extract_codes(response.text, source, str(response.url), store_key))
                except httpx.HTTPError as exc:
                    logger.info("Coupon source %s unavailable: %s", source, exc)
    except httpx.HTTPError as exc:
        logger.info("Coupon providers unavailable: %s", exc)

    deduped = list({item["code"]: item for item in found}.values())
    if len(_cache) >= 128:
        expired_keys = [k for k, (ts, _) in _cache.items() if now - ts >= CACHE_TTL_SECONDS]
        for k in expired_keys:
            _cache.pop(k, None)
    _cache[store_key] = (now, deduped)
    return deduped
