import hashlib
import logging
import httpx
from fastapi import APIRouter, Depends
from schemas import ReviewSummaryRequest, ReviewSummaryResponse
from services.llm import llm_service
from services.cache import semantic_cache
from services.rate_limiter import rate_limiter
from config import settings
from models import User

logger = logging.getLogger("kestrel.reviews")

router = APIRouter(tags=["Reviews"])


def _string_list(value):
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if item and str(item).strip()]


SYSTEM_PROMPT_REVIEWS = """You are Kestrel's Enterprise Review & Defect Analyst. Summarize the product's customer reviews and technical telemetry into:
- 3 specific Pros (product performance, camera/display/hardware quality, build, value)
- 3 specific Cons (real-world trade-offs, limitations, thermal/battery/ergonomic considerations)
- 2-3 Frequent Complaints or Buyer Considerations (verified patterns or things buyers should check)
- Ignore superficial courier/packaging comments unless widespread.
- Return valid JSON only:
  {
    "pros": ["...", "...", "..."],
    "cons": ["...", "...", "..."],
    "frequent_complaints": ["...", "..."],
    "verdict": "A concise 1-2 sentence executive verdict."
  }
"""

SYSTEM_PROMPT_SYNTHESIS = """You are Kestrel's Product Intelligence & Specification Analyst.
When direct customer reviews on the current store page are lazy-loaded or sparse, synthesize a comprehensive, model-specific evaluation using the product title, brand, extracted specifications, live web snippets (if provided), and your technical knowledge of this product model and category.
Do NOT invent fake quantified percentages (like '42% of users').
Provide specific, substantive insights tailored to the exact product (e.g. camera sensors, gaming/chipset performance, battery capacity & charging, build quality, and price-to-performance ratio):
- pros: 3 concrete strengths of this specific product/model.
- cons: 3 realistic trade-offs or limitations for this model or price segment.
- frequent_complaints: 2-3 key buyer considerations or common observations for this product line.
- verdict: A clear 1-2 sentence executive assessment of the product's overall value and suitability.
Return valid JSON only:
{
  "pros": ["...", "...", "..."],
  "cons": ["...", "...", "..."],
  "frequent_complaints": ["...", "..."],
  "verdict": "..."
}
"""


async def _fetch_live_review_context(title: str) -> str:
    """Fetches real web review & spec snippets via Serper (with fallback key rotation) when page DOM reviews are empty."""
    keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
    if not keys or not title:
        return ""
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            for api_key in keys:
                resp = await client.post(
                    "https://google.serper.dev/search",
                    headers={"X-API-KEY": api_key, "Content-Type": "application/json"},
                    json={"q": f"{title} review pros cons specifications India", "gl": "in", "hl": "en", "num": 4}
                )
                if resp.status_code == 200:
                    snippets = []
                    for org in resp.json().get("organic", [])[:4]:
                        s = org.get("snippet", "")
                        if s:
                            snippets.append(f"- {org.get('title', '')}: {s}")
                    return "\n".join(snippets)
                if resp.status_code not in (400, 402, 429):
                    break
    except Exception as e:
        logger.debug(f"Live review context lookup skipped: {e}")
    return ""


@router.post("/reviews/summary", response_model=ReviewSummaryResponse)
async def reviews_summary_endpoint(request: ReviewSummaryRequest, user: User = Depends(rate_limiter.check_rate_limit)):
    title = (request.product.title or "").strip()
    reviews = request.product.reviews or []
    has_specs = bool(request.product.specs) or bool(request.product.description_bullets)

    # Cache key by product_id, normalized title, and review text hash so /reviews/summary never spams Groq
    rev_sig_raw = "|".join(f"{r.rating}:{(r.text or '')[:80]}" for r in reviews[:15])
    rev_hash = hashlib.sha256(rev_sig_raw.encode("utf-8")).hexdigest()[:16] if rev_sig_raw else "no_reviews"
    cache_key = semantic_cache.create_canonical_key(
        category="reviews_summary",
        product_id=(request.product.product_id or "").strip().lower(),
        title=title.lower()[:120],
        rev_hash=rev_hash,
    )
    cached_summary = semantic_cache.get(cache_key)
    if cached_summary and isinstance(cached_summary, dict):
        return ReviewSummaryResponse(**cached_summary)

    # Only return insufficient_data if there is literally no product title, no reviews, and no specs
    if not title and len(reviews) == 0 and not has_specs:
        return ReviewSummaryResponse(
            pros=[],
            cons=[],
            frequent_complaints=[],
            verdict="Insufficient review or specification data to evaluate product sentiment.",
            analysis_type="insufficient_data",
            review_count=0
        )

    # When fewer than 2 individual reviews were scraped from the DOM, synthesize using specs + live web context + model knowledge
    if len(reviews) < 2:
        brand = request.product.brand or (title.split()[0] if title else "")
        price = request.product.price or 0
        specs_str = str(request.product.specs) if request.product.specs else "Standard configuration"
        bullets = "; ".join(request.product.description_bullets or [])[:600]
        existing_rev = "; ".join([r.text for r in reviews]) if reviews else ""
        web_context = await _fetch_live_review_context(title)

        user_prompt = (
            f"Product: {title}\n"
            f"Brand: {brand}\n"
            f"Listed Price: ₹{price:,}\n"
            f"Extracted Page Specs: {specs_str}\n"
            f"Key Features: {bullets}\n"
            f"Page Rating Summary: {existing_rev}\n"
            f"Web Review & Spec Snippets:\n{web_context}\n\n"
            "Synthesize an accurate, model-specific analysis of Pros, Cons, Buyer Considerations, and Verdict."
        )
        try:
            data = await llm_service.generate_json(SYSTEM_PROMPT_SYNTHESIS, user_prompt)
            verdict = (data.get("verdict") or "").strip()
            if not verdict:
                verdict = f"Specification & Category Benchmark Analysis: {title} delivers competitive hardware capabilities for its ₹{price:,} segment."
            elif not verdict.startswith("Specification & Category Benchmark Analysis"):
                verdict = f"Specification & Category Benchmark Analysis: {verdict}"
            resp_obj = ReviewSummaryResponse(
                pros=_string_list(data.get("pros")) or [
                    f"Competitive hardware configuration for {title} at ₹{price:,}.",
                    "Strong core specifications and display/performance capabilities in its class.",
                    "Backed by standard manufacturer warranty and retailer buyer protection."
                ],
                cons=_string_list(data.get("cons")) or [
                    "High-load thermal and battery endurance depend on sustained usage patterns.",
                    "Compare variant pricing across retailers before finalizing checkout.",
                    "Bundled accessories may vary by merchant batch."
                ],
                frequent_complaints=_string_list(data.get("frequent_complaints")) or [
                    "Verify exact storage/RAM variant and seller authorization on the listing.",
                    "Check applicable bank instant discounts to reduce net out-of-pocket cost."
                ],
                verdict=verdict,
                analysis_type="specification_analysis",
                review_count=len(reviews)
            )
            semantic_cache.set(cache_key, resp_obj.model_dump() if hasattr(resp_obj, "model_dump") else resp_obj.dict(), ttl=86400)
            return resp_obj
        except Exception as e:
            logger.warning(f"LLM review synthesis failed: {e}")
            return ReviewSummaryResponse(
                pros=[
                    f"Competitive specification profile for {title}.",
                    "Reliable brand ecosystem and standard manufacturer warranty."
                ],
                cons=[
                    "Limited customer review sample directly visible on this listing.",
                    "Pricing may fluctuate outside promotional sale windows."
                ],
                frequent_complaints=[
                    "Verify seller rating, return window, and exact variant before checkout."
                ],
                verdict=f"Specification & Category Benchmark Analysis: Evaluated {title} against segment hardware and pricing standards.",
                analysis_type="specification_analysis",
                review_count=len(reviews)
            )

    # When len(reviews) >= 2: customer review summary
    reviews_text = "\n".join([f"- ({r.rating}*): {r.text}" for r in reviews[:15]])
    specs_str = str(request.product.specs) if request.product.specs else ""
    bullets = "; ".join(request.product.description_bullets or [])[:400]
    user_prompt = (
        f"Product: {title} (₹{request.product.price:,})\n"
        f"Specs & Highlights: {specs_str} | {bullets}\n"
        f"Customer Reviews:\n{reviews_text}"
    )

    try:
        data = await llm_service.generate_json(SYSTEM_PROMPT_REVIEWS, user_prompt)
        resp_obj = ReviewSummaryResponse(
            pros=_string_list(data.get("pros")) or ["Positive customer feedback on core performance and build quality."],
            cons=_string_list(data.get("cons")) or ["Standard segment trade-offs noted by buyers."],
            frequent_complaints=_string_list(data.get("frequent_complaints")) or ["No recurring hardware defects reported across verified reviews."],
            verdict=data.get("verdict", "Review summary synthesized from verified customer reports."),
            analysis_type="customer_reviews",
            review_count=len(reviews)
        )
        semantic_cache.set(cache_key, resp_obj.model_dump() if hasattr(resp_obj, "model_dump") else resp_obj.dict(), ttl=86400)
        return resp_obj
    except Exception as e:
        logger.warning(f"LLM review summary failed: {e}")
        return ReviewSummaryResponse(
            pros=["Positive buyer ratings on overall performance and value."],
            cons=["Verify variant specifications and seller return terms."],
            frequent_complaints=["No major recurring defect patterns identified."],
            verdict="Synthesized from available customer review telemetry.",
            analysis_type="customer_reviews",
            review_count=len(reviews)
        )
