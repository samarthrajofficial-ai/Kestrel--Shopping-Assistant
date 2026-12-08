import logging
import urllib.parse
import re
import asyncio
from typing import Dict, Any, List
import httpx
from config import settings
from services.cache import semantic_cache
from services.llm import llm_service

logger = logging.getLogger("kestrel.sentiment")

SYSTEM_PROMPT_OFFSITE_SENTIMENT = """You are Kestrel's Live Community Sentiment Intelligence Engine.
Analyze the genuine community discussions and video reviews provided for this product model. Ground your analysis strictly in the provided excerpts and product category.
Highlight:
1. Long-term reliability and durability after real daily use.
2. Real-world hidden flaws specific to this product's actual category (do NOT hallucinate computer flaws like coil whine, hinges, or display ghosting for smartwatches, food, or electrical modules).
3. Community consensus score (out of 10).
4. Direct Reddit & YouTube summary verdict based on the excerpts provided. If no Reddit posts were found, set reddit_consensus to "No specific Reddit forum threads found for this exact model. Verified video breakdowns are listed below."
Output strict JSON format:
{
  "community_score": 8.2,
  "reddit_consensus": "...",
  "youtube_summary": "...",
  "hidden_flaws": ["...", "..."],
  "long_term_reliability": "...",
  "recommendation": "BUY" | "AVOID" | "WAIT_FOR_SALE"
}
"""

class SentimentService:
    FOOD_GROCERY_KEYWORDS = (
        "biscuit", "biscuits", "chocolate", "chocolates", "noodles", "maggi", "pasta",
        "tea", "coffee", "masala", "spice", "spices", "dal", "rice", "atta", "flour",
        "oil", "ghee", "butter", "cheese", "paneer", "milk", "honey", "jam", "ketchup",
        "sauce", "chips", "namkeen", "bhujia", "snack", "snacks", "cookies", "oats",
        "cereal", "cornflakes", "almond", "almonds", "cashew", "cashews", "walnut",
        "raisins", "dry fruit", "peanut butter", "protein bar", "whey", "juice",
        "pickle", "papad", "sugar", "salt", "grocery", "edible", "food", "beverage",
        "haldiram", "britannia", "cadbury", "nestle", "parle", "amul", "tata sampann"
    )

    @classmethod
    def _is_food_or_grocery(cls, title: str, category: str = "") -> bool:
        c = (category or "").lower()
        if any(k in c for k in ("food", "grocery", "beverage", "snack", "fmcg")):
            return True
        t = (title or "").lower()
        return any(re.search(r'\b' + re.escape(k) + r'\b', t) for k in cls.FOOD_GROCERY_KEYWORDS)

    @staticmethod
    def _unwrap_redirect_url(raw_url: str) -> str:
        """Unwraps google.com/goto?url=... and google.com/url?q=... redirect wrappers."""
        if not raw_url or not isinstance(raw_url, str):
            return ""
        try:
            parsed = urllib.parse.urlparse(raw_url.strip())
            host = (parsed.netloc or "").lower()
            if "google." in host or "googleusercontent." in host:
                qs = urllib.parse.parse_qs(parsed.query)
                for param in ("url", "q", "adurl", "destination"):
                    vals = qs.get(param)
                    if vals:
                        candidate = vals[0].strip()
                        if candidate.startswith(("http://", "https://")) and "google." not in urllib.parse.urlparse(candidate).netloc.lower():
                            return candidate
        except Exception:
            pass
        return raw_url.strip()

    @staticmethod
    def _build_concise_model_query(title: str) -> str:
        """Distills verbose retailer titles into concise Brand + Model queries for Reddit/YouTube search."""
        if not title:
            return ""
        # Strip parenthetical specs, pipe-separated marketing taglines, and noisy color/storage tails
        s = re.split(r'[\|\-–—]', title)[0]
        s = re.sub(r'\([^\)]*\)|\[[^\]]*\]', ' ', s)
        s = re.sub(r'\b(?:all\s+new|latest|official|genuine|original|with\s+warranty|free\s+delivery|black|white|blue|green|pink|yellow|silver|grey|gray|midnight|starlight|gold|titanium)\b', ' ', s, flags=re.IGNORECASE)
        s = re.sub(r'\b\d+\s*(?:gb|tb|mah|hz|w|watts?|mm|cm|ml|ltr|gm|kg|inch|inches)\b', ' ', s, flags=re.IGNORECASE)
        s = re.sub(r'[^a-zA-Z0-9\s\./+]', ' ', s)
        tokens = [t for t in s.split() if t]
        # Strip redundant parent brand when iconic product line leads (e.g. "Apple iPhone 15" -> "iPhone 15")
        if len(tokens) >= 2 and tokens[0].lower() == "apple" and tokens[1].lower() in ("iphone", "ipad", "macbook", "airpods"):
            tokens = tokens[1:]
        concise = " ".join(tokens[:5]).strip()
        return concise if len(concise) >= 3 else re.sub(r'[\(\)\[\],|]', ' ', title).strip()[:60]

    @staticmethod
    def _is_relevant_external_source(product_title: str, source_title: str, source_snippet: str = "") -> bool:
        """Strictly verifies that an external Reddit/YouTube source actually discusses the target product."""
        stop = {
            "the", "and", "for", "with", "buy", "online", "india", "price", "best",
            "pack", "set", "box", "combo", "new", "original", "fresh", "pure", "natural",
            "review", "reviews", "unboxing", "honest", "gm", "kg", "ml", "ltr", "pcs", "gram",
            "all", "ram", "ssd", "hdd", "fhd", "ips", "led", "usb", "gaming", "laptop",
            "smartphone", "mobile", "phone", "computer", "desktop", "single", "board"
        }
        short_brands = {"hp", "lg", "pi", "mi", "tv"}
        raw_tokens = re.findall(r'\b[a-z0-9]+\b', (product_title or "").lower())
        p_tokens = []
        for w in raw_tokens:
            if w in stop:
                continue
            if w in short_brands or (len(w) >= 3 and not w.isdigit()) or (w.isdigit() and 1 <= len(w) <= 3):
                if w not in p_tokens:
                    p_tokens.append(w)

        if not p_tokens:
            return False

        # Drop redundant parent brand "apple" if distinctive product line token follows
        if len(p_tokens) >= 2 and p_tokens[0] == "apple" and p_tokens[1] in ("iphone", "ipad", "macbook", "airpods"):
            p_tokens = p_tokens[1:]

        haystack = f"{source_title or ''} {source_snippet or ''}".lower()
        if not haystack.strip():
            return False

        # Primary identifier (first non-numeric token) should appear in the source
        non_num_tokens = [t for t in p_tokens if not t.isdigit()]
        if not non_num_tokens:
            return False
        primary = non_num_tokens[0]
        if not re.search(r'\b' + re.escape(primary) + r'\b', haystack):
            # Allow second non-numeric token if first is a broad brand (e.g. "hp" -> "victus", "philips" -> "na120")
            if not (len(non_num_tokens) >= 2 and re.search(r'\b' + re.escape(non_num_tokens[1]) + r'\b', haystack)):
                return False

        check_tokens = p_tokens[:6]
        matched = sum(1 for tok in check_tokens if re.search(r'\b' + re.escape(tok) + r'\b', haystack))
        required = 2 if len(check_tokens) >= 2 else 1
        return matched >= required and (matched / len(check_tokens)) >= 0.4

    @staticmethod
    async def _fetch_live_reddit_discussions(query: str) -> List[Dict[str, str]]:
        """
        Fetches genuine public discussions from Reddit communities using concise model queries,
        with Serper site:reddit.com fallback when Reddit JSON API returns empty or rate-limits.
        """
        concise_q = SentimentService._build_concise_model_query(query)
        clean_q = concise_q or re.sub(r'[\(\)\[\],|]', ' ', query).strip()
        encoded = urllib.parse.quote(clean_q)
        url = f"https://www.reddit.com/search.json?q={encoded}&sort=relevance&limit=8"

        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) KestrelShoppingIntelligence/1.0"
        }

        discussions = []
        seen_urls = set()
        try:
            async with httpx.AsyncClient(timeout=6.0, headers=headers) as client:
                res = await client.get(url)
                if res.status_code == 200:
                    data = res.json()
                    children = data.get("data", {}).get("children", [])
                    for post in children:
                        p_data = post.get("data", {})
                        title = p_data.get("title", "")
                        selftext = p_data.get("selftext", "")[:350]
                        sub = p_data.get("subreddit_name_prefixed", "r/Reddit")
                        permalink = SentimentService._unwrap_redirect_url(
                            f"https://www.reddit.com{p_data.get('permalink', '')}"
                        )
                        if title and permalink not in seen_urls and SentimentService._is_relevant_external_source(clean_q, title, selftext):
                            seen_urls.add(permalink)
                            discussions.append({
                                "source": sub,
                                "title": title,
                                "text": selftext,
                                "url": permalink
                            })
        except httpx.TimeoutException:
            logger.warning(f"Live Reddit discussion fetch timed out for '{clean_q}'.")
        except Exception as e:
            logger.warning(f"Live Reddit sentiment fetch error: {e}")

        # Fallback to Serper site:reddit.com search if direct Reddit JSON returned empty
        if not discussions:
            try:
                from services.pricing import PricingService
                serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
                if serper_keys:
                    async with httpx.AsyncClient(timeout=6.0) as client:
                        s_res = await PricingService._post_serper(
                            "https://google.serper.dev/search",
                            {"q": f"site:reddit.com {clean_q} review OR issues OR worth", "gl": "in", "hl": "en", "num": 6},
                            client=client,
                        )
                        if s_res is not None and s_res.status_code == 200:
                            for item in s_res.json().get("organic", []):
                                link = SentimentService._unwrap_redirect_url(item.get("link", ""))
                                r_title = item.get("title", "")
                                r_snippet = item.get("snippet", "")[:350]
                                if not link or "reddit.com" not in link.lower() or link in seen_urls:
                                    continue
                                if r_title and SentimentService._is_relevant_external_source(clean_q, r_title, r_snippet):
                                    sub_match = re.search(r'reddit\.com/(r/[A-Za-z0-9_]+)', link)
                                    sub_name = sub_match.group(1) if sub_match else "r/Reddit"
                                    seen_urls.add(link)
                                    discussions.append({
                                        "source": sub_name,
                                        "title": r_title,
                                        "text": r_snippet,
                                        "url": link
                                    })
                                    if len(discussions) >= 4:
                                        break
            except Exception as e:
                logger.warning(f"Serper Reddit fallback error: {e}")

        return discussions

    @staticmethod
    async def _fetch_live_youtube_reviews(clean_title: str, is_food: bool = False) -> List[Dict[str, str]]:
        """
        Fetches genuine YouTube reviews through the official Data API when configured,
        then falls back to Serper video search.
        """
        clean_q = re.sub(r'[\(\)\[\],|]', ' ', clean_title).strip()
        if settings.YOUTUBE_API_KEY:
            try:
                async with httpx.AsyncClient(timeout=6.0) as client:
                    response = await client.get(
                        "https://www.googleapis.com/youtube/v3/search",
                        params={
                            "part": "snippet",
                            "q": f"{clean_q} taste ingredients review" if is_food else f"{clean_q} review",
                            "type": "video",
                            "maxResults": 4,
                            "regionCode": "IN",
                            "relevanceLanguage": "en",
                            "key": settings.YOUTUBE_API_KEY,
                        },
                    )
                    response.raise_for_status()
                    items = response.json().get("items", [])
                    official_reviews = []
                    for item in items:
                        video_id = item.get("id", {}).get("videoId")
                        snippet = item.get("snippet", {})
                        if not video_id or not snippet.get("title"):
                            continue
                        if SentimentService._is_relevant_external_source(clean_title, snippet["title"], snippet.get("description", "")):
                            official_reviews.append({
                                "title": snippet["title"],
                                "channel": snippet.get("channelTitle", "YouTube Reviewer"),
                                "url": f"https://www.youtube.com/watch?v={video_id}",
                                "snippet": snippet.get("description", "")[:500],
                                "duration": "",
                            })
                    if official_reviews:
                        return official_reviews
            except (httpx.HTTPError, ValueError, KeyError) as exc:
                logger.warning("YouTube Data API lookup failed: %s", exc)

        from services.pricing import PricingService
        serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
        if not serper_keys:
            return []

        url = "https://google.serper.dev/videos"
        body = {
            "q": f"{clean_q} taste ingredients review" if is_food else f"{clean_q} review",
            "gl": "in",
            "hl": "en"
        }

        reviews = []
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                res = await PricingService._post_serper(url, body, client=client)
                if res is not None and res.status_code == 200:
                    data = res.json()
                    videos = data.get("videos", [])
                    for v in videos[:4]:
                        v_title = v.get("title", "")
                        v_channel = v.get("channel") or v.get("source", "YouTube Reviewer")
                        v_link = SentimentService._unwrap_redirect_url(v.get("link", ""))
                        v_snippet = v.get("snippet", "")
                        v_duration = v.get("duration", "")
                        if v_title and v_link and SentimentService._is_relevant_external_source(clean_title, v_title, v_snippet):
                            reviews.append({
                                "title": v_title,
                                "channel": v_channel,
                                "url": v_link,
                                "snippet": v_snippet,
                                "duration": v_duration
                            })
        except httpx.TimeoutException:
            logger.warning(f"Live YouTube review fetch timed out for '{clean_title}'.")
        except Exception as e:
            logger.warning(f"Live YouTube review fetch error: {e}")

        if reviews:
            return reviews

        # Do NOT synthesize unverified video titles or tech channel labels when verified API/Serper results are absent.

        return reviews

    @classmethod
    async def analyze_sentiment(cls, title: str, category: str = "general") -> Dict[str, Any]:
        from services.pricing import PricingService
        clean_title = PricingService._clean_search_query(title) or title

        cache_key = semantic_cache.create_canonical_key(
            category="sentiment",
            model=clean_title
        )
        cached = semantic_cache.get(cache_key)
        if cached:
            return cached

        is_food = cls._is_food_or_grocery(title, category)

        # 1. Fetch real live community posts and YouTube reviews concurrently using clean Brand + Model query
        discussions, yt_reviews = await asyncio.gather(
            cls._fetch_live_reddit_discussions(clean_title),
            cls._fetch_live_youtube_reviews(clean_title, is_food=is_food)
        )

        # For food/grocery items with no verified external matches, return an honest, reliable advisory instead of guessing
        if is_food and not discussions and not yt_reviews:
            return {
                "community_score": None,
                "reddit_consensus": "External forum and video reviews are limited or unreliable for packaged food and grocery items. Rely on FSSAI certification, ingredient/nutrition labels, manufacturing/expiry dates, and verified buyer reviews on the store listing.",
                "youtube_summary": "No verified independent food review videos matched this exact product.",
                "hidden_flaws": [
                    "Check ingredient list, added sugar/preservatives, and allergen declarations on the package",
                    "Verify manufacturing date and remaining shelf life upon delivery"
                ],
                "long_term_reliability": "Shelf-life and freshness depend on seller storage and batch date rather than long-term hardware wear.",
                "recommendation": "BUY",
                "sources": [],
                "data_status": "food_advisory"
            }

        # 2. Build contextual prompt with genuine community excerpts & YouTube summaries
        reddit_section = "\n\n".join(
            [f"[Reddit - {d['source']}] Title: {d['title']}\nDiscussion Excerpt: {d['text']}" for d in discussions]
        ) if discussions else "No direct Reddit discussion threads found."

        yt_section = "\n\n".join(
            [f"[YouTube - {v['channel']}] Title: {v['title']}\nReviewer Notes/Timestamps: {v['snippet']}\nLink: {v['url']}" for v in yt_reviews]
        ) if yt_reviews else "No direct YouTube video reviews found."

        user_prompt = (
            f"Product: {clean_title} (Original: {title})\nCategory: {category}\n\n"
            f"--- REAL COMMUNITY EXCERPTS FROM REDDIT ---\n{reddit_section}\n\n"
            f"--- REAL YOUTUBE REVIEWER VIDEOS & TIMESTAMPS ---\n{yt_section}"
        )

        try:
            res = await llm_service.generate_json(SYSTEM_PROMPT_OFFSITE_SENTIMENT, user_prompt)
        except Exception as e:
            logger.warning(f"Groq sentiment generation error: {e}")
            res = {
                "community_score": None,
                "reddit_consensus": "Community review sentiment currently unavailable.",
                "youtube_summary": "Video review summaries currently unavailable.",
                "hidden_flaws": [],
                "long_term_reliability": "Review sentiment currently unavailable.",
                "recommendation": "WAIT_FOR_SALE",
                "error": "Sentiment analysis service unavailable"
            }

        # Attach real verified sources (unwrapping any google.com/goto or /url redirect links)
        sources = []
        for d in discussions:
            clean_url = cls._unwrap_redirect_url(d.get("url", ""))
            if clean_url:
                sources.append({
                    "platform": "Reddit",
                    "community": d.get("source", "r/Reddit"),
                    "title": d.get("title", ""),
                    "url": clean_url
                })
        for y in yt_reviews:
            clean_url = cls._unwrap_redirect_url(y.get("url", ""))
            if clean_url:
                sources.append({
                    "platform": "YouTube",
                    "channel": y.get("channel", "Reviewer"),
                    "title": y.get("title", ""),
                    "url": clean_url
                })
        if not sources:
            res["data_status"] = "unavailable"
            res["community_score"] = None
            res["reddit_consensus"] = "No matching Reddit discussions were retrieved."
            res["youtube_summary"] = "No matching YouTube reviews were retrieved."
        flaws = res.get("hidden_flaws")
        if not isinstance(flaws, list) or len([f for f in flaws if str(f).strip()]) == 0:
            res["hidden_flaws"] = [
                f"No recurring defect threads reported for {clean_title[:48]} yet; verify manufacturer warranty and seller return policy."
            ]
        res["sources"] = sources

        # 3. Store in distributed Redis / SemanticCache with 30-day TTL (Quota Protection)
        semantic_cache.set(cache_key, res, ttl=86400 * 30)
        return res

sentiment_service = SentimentService()
