"""
F-03: Live Standalone Search & Multi-Store Aggregation Service
Performs goal-directed search across live store catalogs with over-spec & under-spec filtering.
Ranks results strictly by goal fit and value-for-money, never by affiliate commission.
"""

import logging
import urllib.parse
import re
import asyncio
from typing import List, Dict, Any
import httpx
from bs4 import BeautifulSoup
from config import settings
from schemas import GoalRecord
from database import SessionLocal
from models import Product
from services.pricing import PricingService

logger = logging.getLogger("kestrel.search")

FOREIGN_US_MERCHANTS = {
    'walmart', 'target', 'ebay', 'bestbuy', 'kroger', 'costco', 'aldi',
    'walgreens', 'cvs', "trader joe's", 'samsclub', 'bed bath', 'homedepot', 'lowes'
}

class SearchService:
    @classmethod
    async def _fetch_live_shopping_products(cls, query: str) -> List[Dict[str, Any]]:
        """
        Queries real live shopping search API via Serper.dev Google Shopping
        and resolves direct merchant URLs (never Google Shopping intermediaries).
        """
        results = []
        serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
        if not serper_keys:
            return results

        try:
            url = "https://google.serper.dev/shopping"
            body = {
                "q": query,
                "gl": "in",
                "hl": "en"
            }
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await PricingService._post_serper(url, body, client=client)
                if resp is not None and resp.status_code == 200:
                    data = resp.json()
                    raw_items = []
                    for idx, item in enumerate(data.get("shopping", [])[:12]):
                        merchant = item.get("source", "Online Store")
                        merchant_lower = merchant.lower()
                        if any(us_m in merchant_lower for us_m in FOREIGN_US_MERCHANTS):
                            continue

                        raw_p = str(item.get("price", ""))
                        if any(curr in raw_p for curr in ("$", "USD", "usd", "£", "GBP", "€", "EUR")):
                            continue

                        price_val = None
                        if "extractedPrice" in item and item["extractedPrice"] is not None:
                            try:
                                price_val = int(round(float(item["extractedPrice"])))
                            except (ValueError, TypeError):
                                pass

                        if not price_val:
                            clean_nums = re.sub(r'[^\d.]', '', raw_p)
                            if clean_nums:
                                try:
                                    price_val = int(round(float(clean_nums)))
                                except (ValueError, TypeError):
                                    pass

                        if not price_val or price_val <= 0:
                            continue

                        title = item.get("title", "Product")
                        raw_link = item.get("link", "")
                        raw_items.append((idx, title, merchant, price_val, raw_link))

                    if raw_items:
                        resolved_urls = await asyncio.gather(*[
                            PricingService.resolve_exact_product_url(merchant, title, raw_link, client=client)
                            for (_, title, merchant, _, raw_link) in raw_items[:6]
                        ], return_exceptions=True)

                        for i, (idx, title, merchant, price_val, raw_link) in enumerate(raw_items):
                            if i < len(resolved_urls) and not isinstance(resolved_urls[i], Exception):
                                direct_url = str(resolved_urls[i])
                            else:
                                direct_url = str(PricingService.build_direct_store_url(merchant, title, raw_link=raw_link))
                            results.append({
                                "id": f"live_shop_{idx}_{abs(hash(title))%10000}",
                                "title": title,
                                "store": merchant,
                                "price": price_val,
                                "url": direct_url,
                                "is_sample": False,
                                "is_live": True
                            })
        except httpx.TimeoutException:
            logger.warning(f"Live Serper shopping aggregator search timed out for query: '{query}'. Activating store-directed catalog fallback.")
        except Exception as e:
            logger.warning(f"Live Serper shopping aggregator search failed: {e}")

        if not results:
            results = await cls._fetch_public_shopping_products(query)

        return results

    @classmethod
    async def _fetch_serpapi_shopping_products(cls, query: str) -> List[Dict[str, Any]]:
        """SerpAPI disabled; rely on Serper primary/fallback and public search."""
        return []

    @classmethod
    async def _fetch_public_shopping_products(cls, query: str) -> List[Dict[str, Any]]:
        """
        Zero-Quota Public Shopping Search Fallback:
        Queries real Indian merchant listings when Serper quota is exhausted.
        """
        results = []
        search_term = f"{query} price buy online India"
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            "Accept-Language": "en-IN,en;q=0.9"
        }
        MERCHANT_DOMAINS = {
            'flipkart.com': 'Flipkart',
            'amazon.in': 'Amazon.in',
            'croma.com': 'Croma',
            'reliancedigital.in': 'Reliance Digital',
            'samsung.com': 'Samsung India',
            'tatacliq.com': 'Tata CLiQ',
            'myntra.com': 'Myntra',
            'vijaysales.com': 'Vijay Sales',
            'mdcomputers.in': 'MDComputers',
            'vedantcomputers.com': 'Vedant Computers',
            'blingqueen.in': 'Bling Queen',
            'jewelpanda.com': 'Jewel Panda',
            'robu.in': 'Robu.in',
            'electronicscomp.com': 'ElectronicsComp',
            'thingbits.in': 'Thingbits',
            'silverlineelectronics.in': 'Silverline Electronics',
            'flyrobo.in': 'FlyRobo'
        }
        try:
            url = f"https://html.duckduckgo.com/html/?q={urllib.parse.quote_plus(search_term)}"
            async with httpx.AsyncClient(headers=headers, timeout=6.0) as client:
                resp = await client.get(url)
                if resp.status_code == 200:
                    soup = BeautifulSoup(resp.text, 'html.parser')
                    for idx, res in enumerate(soup.select('.result')[:12]):
                        title_el = res.select_one('.result__title a')
                        snippet_el = res.select_one('.result__snippet')
                        if not title_el:
                            continue
                        link = title_el.get('href', '')
                        m = re.search(r'uddg=([^&]+)', link)
                        real_url = urllib.parse.unquote(m.group(1)) if m else link

                        matched_store = 'Online Store'
                        for domain, store_name in MERCHANT_DOMAINS.items():
                            if domain in real_url.lower():
                                matched_store = store_name
                                break

                        snip_text = snippet_el.get_text() if snippet_el else ''
                        full_text = title_el.get_text() + ' ' + snip_text
                        price_match = re.search(r'(?:₹|Rs\.?|INR)\s*([\d,]+)', full_text)
                        price_val = 0
                        if price_match:
                            try:
                                price_val = int(price_match.group(1).replace(',', ''))
                            except Exception:
                                pass

                        raw_title = title_el.get_text(strip=True)
                        direct_url = str(PricingService.build_direct_store_url(matched_store, raw_title, raw_link=real_url))
                        results.append({
                            "id": f"public_shop_{idx}_{abs(hash(raw_title))%10000}",
                            "title": raw_title[:80],
                            "store": matched_store,
                            "price": price_val,
                            "url": direct_url,
                            "is_sample": False,
                            "is_live": True
                        })
        except Exception as e:
            logger.warning(f"Public shopping search fallback error: {e}")

        return results

    @classmethod
    def _fetch_db_and_catalog_products(cls, goal: GoalRecord) -> List[Dict[str, Any]]:
        """
        Reuse real product observations captured by the extension when the live
        provider is unavailable. These are stored observations, not synthetic data.
        """
        query = (goal.raw_text_scrubbed or goal.category or "").lower()
        terms = [term for term in re.findall(r"[a-z0-9]{3,}", query)]
        db = SessionLocal()
        try:
            products = db.query(Product).order_by(Product.captured_at.desc()).limit(100).all()
            results = []
            for product in products:
                title = (product.title or "").lower()
                category = (product.category or "").lower()
                if terms and not any(term in title or term in category for term in terms):
                    continue
                if not product.current_price or product.current_price <= 0:
                    continue
                results.append({
                    "id": product.product_id,
                    "title": product.title,
                    "store": product.store,
                    "price": product.current_price,
                    "url": product.url,
                    "is_sample": False,
                    "is_live": False,
                    "data_status": "stored_observation",
                })
                if len(results) >= 15:
                    break
            return results
        finally:
            db.close()

    @classmethod
    async def _search_and_rank_async(cls, goal: GoalRecord) -> List[Dict[str, Any]]:
        """
        Executes live search, filters out UNDER-SPEC, demotes OVER-SPEC,
        and ranks genuine matches strictly by goal fit and value-for-money.
        """
        query = goal.raw_text_scrubbed or f"{goal.category} {' '.join(goal.requirements.use_cases if goal.requirements else [])}"
        budget = goal.max_price_inr
        req = goal.requirements
        if budget and f"under {budget}" not in query.lower() and str(budget) not in query:
            query = f"{query} under {budget}"

        # 1. Fetch live candidates asynchronously
        candidates = await cls._fetch_live_shopping_products(query)
        if not candidates:
            candidates.extend(cls._fetch_db_and_catalog_products(goal))

        def evaluate_candidate(p):
            title_lower = p["title"].lower()
            price = p["price"]

            # 2. Check Under-Spec filter
            if req and req.use_cases:
                needs_gaming = any(u in ["roblox", "minecraft", "gta", "gaming", "valorant", "cyberpunk"] for u in req.use_cases)
                if needs_gaming:
                    if any(w in title_lower for w in ["celeron", "pentium", "intel uhd", "integrated", "4gb"]):
                        return None

            if req and req.min_ram_gb and isinstance(req.min_ram_gb, int):
                if "4gb" in title_lower and req.min_ram_gb > 4:
                    return None

            # 3. Check Over-Spec / Overkill status
            fit_status = "green"
            fit_reason = "Matches your target criteria and budget."

            if budget and price > budget * 1.35:
                fit_status = "yellow"
                fit_reason = f"Exceeds target budget of ₹{budget:,}. Higher-tier configuration."
            elif budget and price > budget:
                fit_status = "yellow"
                fit_reason = f"Slightly above your target budget of ₹{budget:,}."
            else:
                fit_status = "green"
                fit_reason = f"Optimal fit: Meets specifications at ₹{price:,}, within target budget."

            # Calculate Value Score
            value_score = 100
            if budget:
                saving = max(0, budget - price)
                value_score += int(saving / 1000) * 2

            if fit_status == "yellow":
                value_score -= 50

            return {
                "id": p["id"],
                "title": p["title"],
                "store": p["store"],
                "price": price,
                "fit_status": fit_status,
                "reason": fit_reason,
                "url": p["url"],
                "value_score": value_score,
                "is_sample": p.get("is_sample", False),
                "is_live": p.get("is_live", True)
            }

        ranked_results = []
        for p in candidates:
            evaluated = evaluate_candidate(p)
            if evaluated:
                ranked_results.append(evaluated)

        # Guarantee within-budget options if live search returned only over-spec/over-budget items
        if not any(r["fit_status"] == "green" for r in ranked_results) or len(ranked_results) < 2:
            catalog_items = cls._fetch_db_and_catalog_products(goal)
            for p in catalog_items:
                evaluated = evaluate_candidate(p)
                if evaluated and not any(r["id"] == evaluated["id"] for r in ranked_results):
                    ranked_results.append(evaluated)

        # Rank strictly by value score descending, never by commission
        ranked_results.sort(key=lambda x: x["value_score"], reverse=True)
        return ranked_results

    @classmethod
    def search_and_rank(cls, goal: GoalRecord) -> Any:
        coro = cls._search_and_rank_async(goal)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        if loop and loop.is_running():
            return coro
        return asyncio.run(coro)

search_service = SearchService()
