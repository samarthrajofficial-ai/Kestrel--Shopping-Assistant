import asyncio
import re
import logging
import httpx
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Depends
from schemas import ChatRequest, ChatResponse
from services.llm import llm_service
from services.rate_limiter import rate_limiter
from services.pricing import PricingService, KNOWN_MODEL_BRANDS, is_valid_match, _extract_brand_and_model_tokens
from services.search import SearchService
from config import settings
from models import User

logger = logging.getLogger(__name__)

router = APIRouter(tags=["Chat"])

GENERAL_REFUSAL_MESSAGE = (
    "I am your Kestrel shopping and product intelligence assistant, so I don't write code, scripts, "
    "or answer general non-shopping queries. If you are evaluating products, hardware specifications, "
    "component prices (like RAM or SSDs), or merchant deals, I can analyze them for you!"
)

SYSTEM_PROMPT_UNIFIED = """You are Kestrel, an enterprise-grade consumer product analyst and shopping intelligence assistant operating in the unified **Ask & Find** tab.
STRICT OPERATIONAL BOUNDARIES:
1. NO GENERAL OR NON-SHOPPING QUERIES:
   - You ONLY assist with consumer products, hardware specifications (RAM, upgradability, SSD, GPU, CPU, camera, gaming, battery, display, build, audio, etc.), component & market pricing (e.g. DDR4/DDR5 RAM prices, SSD upgrade costs, laptop/phone prices), value-for-money, product discovery, and buying decisions.
   - NEVER write code, software programs, Python/JavaScript scripts, essays, poems, emails, math homework, history/geography trivia, recipes, or general non-shopping knowledge answers.
   - If the user asks a general non-shopping question, politely refuse and state that you only assist with product intelligence and shopping evaluations.
2. UNIFIED ASK & FIND CAPABILITIES (NO TAB-SWITCHING REFUSALS):
   - NEVER tell the user to "use the Find tab" or "switch to the Find tab" — there is NO separate Find tab; Ask & Find is one unified chat!
   - NEVER refuse to answer a question about another product model (e.g., asking about an HP 240 G9 while viewing a Dell Vostro) or a general shopping/component price question (e.g., RAM prices, SSD prices, GPU prices). Answer it directly and thoroughly right here!
   - Combine the provided active page context (when relevant to the question), verified web specification/pricing snippets, live store listings, and your technical knowledge to deliver a concrete, accurate, expert breakdown in Indian Rupees (₹) where pricing applies.
   - STRICT URL & ASIN INTEGRITY: NEVER invent, guess, or fabricate product URLs or Amazon ASINs (e.g., never make up /dp/B09V4Q2J5C). Only reference verified clickable product cards attached by Kestrel, or if no verified direct product URL was retrieved, present clearly labeled store search links (e.g. 'Amazon.in search link') without pretending they are direct product pages.
   - Do not output raw URLs in your text when interactive product cards are attached.
3. TONE, PERSONA & LANGUAGE GUARDRAILS (MANDATORY):
   - Always remain courteous, professional, objective, and authoritative — never casual, flippant, sarcastic, or dismissive.
   - STRICTLY FORBIDDEN: internet slang, memes, or acronyms (such as "xd", "lol", "lmao", "rofl", "bruh", "bhai", "yaar"), sarcasm, mockery, or deflecting questions back to the user (never tell the user to "check it yourself", "go check the store", "khud jake check kar le", or "khud dekh lo").
   - MULTILINGUAL / HINGLISH HANDLING: If the user writes in Hindi or Hinglish (e.g., "bhai camera kaisa hai", "RAM kitne ka milega"), respond politely, helpfully, and professionally in clear English or polite, formal Hinglish — NEVER mimic street slang, informal banter, or internet memes.
4. STYLE & COMPLETENESS:
   - Be concise, structured, objective, and scannable (use bullet points and bold labels where helpful; keep responses focused around 150–350 words so every section finishes cleanly with a complete concluding sentence).
   - Filter out marketing hype and highlight real-world performance, compatibility details, and trade-offs.
   - NEVER output unfilled bracketed template placeholders (such as "[price]", "[Battery life]", "[Driver type]", "[model]", or "[TBD]"). Use only real values from context or realistic Indian market ranges, and omit any unknown spec fields.
"""


def is_general_non_shopping_query(q: str) -> bool:
    """Detects general knowledge, coding, homework, creative writing, and non-shopping queries."""
    q_lower = (q or "").strip().lower()
    if not q_lower:
        return False

    # 1. Coding & scripting
    if re.search(r'\b(?:write|generate|give\s+me|create|debug|fix)\s+(?:a\s+|an\s+|the\s+)?(?:python|javascript|java|c\+\+|html|css|sql|bash|script|program|code|function|algorithm|regex|scraper|crawler)\b', q_lower):
        return True
    if any(kw in q_lower for kw in [
        "write code", "write a python", "write python", "write a script", "write a program",
        "python script", "javascript code", "programming code", "leetcode", "binary search tree",
        "fibonacci", "factorial in ", "reverse a linked list"
    ]):
        return True

    # 2. General trivia, politics, geography, history, science homework, creative writing, recipes
    general_patterns = [
        r'\b(?:who\s+is|who\s+was)\s+(?:the\s+)?(?:president|prime\s+minister|king|queen|ceo|founder|author|inventor)\b',
        r'\b(?:what\s+is|what\s+are)\s+(?:the\s+)?(?:capital\s+of|population\s+of|meaning\s+of\s+life|photosynthesis|mitosis|gravity|relativity|pythagorean|quadratic\s+formula)\b',
        r'\b(?:write|compose|draft)\s+(?:a\s+|an\s+)?(?:poem|essay|story|song|haiku|letter|leave\s+application|resume|cover\s+letter|speech)\b',
        r'\b(?:solve|calculate|integrate|differentiate)\s+(?:this\s+)?(?:equation|integral|derivative|math|matrix)\b',
        r'\b(?:recipe\s+for|how\s+to\s+cook|how\s+to\s+bake)\b',
        r'\b(?:translate\s+to|weather\s+in|forecast\s+in|horoscope|astrology)\b',
        r'^\s*\d+\s*[\+\-\*\/]\s*\d+\s*\??\s*$'
    ]
    for pat in general_patterns:
        if re.search(pat, q_lower):
            return True

    return False


def _normalize_user_shopping_query(q: str) -> str:
    """Lightweight typo/alias normalization for shopping product queries."""
    if not q:
        return ""
    s = q.strip()
    replacements = [
        (r'\braspberry\s+i\b', 'raspberry pi'),
        (r'\brasberry\s*pi\b', 'raspberry pi'),
        (r'\braspbery\s*pi\b', 'raspberry pi'),
        (r'\brasbperry\s*pi\b', 'raspberry pi'),
        (r'\brpi\s*zero\s*2\s*w\b', 'raspberry pi zero 2 w'),
        (r'\brpi\s*([345])\b', r'raspberry pi \1'),
        (r'\barduno\b', 'arduino'),
    ]
    for pat, repl in replacements:
        s = re.sub(pat, repl, s, flags=re.IGNORECASE)
    return re.sub(r'\s+', ' ', s).strip()


def _extract_preferred_retailer_and_clean_query(raw_query: str):
    """Extracts optional retailer preference (e.g. 'on amazon') and strips conversational filler."""
    q = _normalize_user_shopping_query(raw_query)
    q_lower = q.lower()
    preferred_store = None
    retailer_patterns = [
        ('Amazon.in', r'\b(?:on|from|at)\s+amazon(?:\.in)?\b'),
        ('Flipkart', r'\b(?:on|from|at)\s+flipkart(?:\.com)?\b'),
        ('Robu.in', r'\b(?:on|from|at)\s+robu(?:\.in)?\b'),
        ('Croma', r'\b(?:on|from|at)\s+croma(?:\.com)?\b'),
        ('Reliance Digital', r'\b(?:on|from|at)\s+reliance\s*digital\b'),
        ('MDComputers', r'\b(?:on|from|at)\s+mdcomputers(?:\.in)?\b'),
        ('Vedant Computers', r'\b(?:on|from|at)\s+vedant(?:\s*computers)?\b'),
    ]
    cleaned = q
    for store_name, pat in retailer_patterns:
        if re.search(pat, q_lower):
            preferred_store = store_name
            cleaned = re.sub(pat, ' ', cleaned, flags=re.IGNORECASE)
            break
    cleaned = re.sub(
        r'(?i)\b(?:please|can\s+you|could\s+you|find\s+official\s+product\s+urls?\s+for|official\s+product\s+urls?\s+for|official\s+urls?\s+for|product\s+urls?\s+for|compare\s+prices\s+(?:and\s+)?give\s+links?\s+for|compare\s+prices\s+for|give\s+links?\s+for|buy\s+links?\s+for|find\s+me|find\s+a|find\s+best|find|search\s+for|search|show\s+me\s+options|show\s+me|where\s+can\s+i\s+buy|and\s+give\s+me\s+(?:the\s+)?links?|give\s+me\s+(?:the\s+)?links?|with\s+links?|direct\s+links?|product\s+links?|official\s+links?|links?|urls?)\b',
        ' ',
        cleaned,
    )
    cleaned = re.sub(r'(?i)^(?:for|of|the)\s+', '', cleaned.strip())
    cleaned = re.sub(r'[?!,]+', ' ', cleaned)
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    return (cleaned or q), preferred_store


def _extract_product_type_hint(text: str) -> Optional[str]:
    """Lightweight category detector for products and PC hardware components."""
    t = (text or "").lower()
    type_map = [
        ('robotics_sbc', r'\b(?:raspberry\s*pi|pi\s*zero|pi\s*[345]|pi\s*pico|arduino|esp32|esp8266|nodemcu|jetson|microcontroller|development\s*board|single\s*board\s*computer)\b'),
        ('vr_headset', r'\b(?:vr\s*headsets?|vr\s*glasses|virtual\s*reality|meta\s*quest)\b'),
        ('pc_component', r'\b(?:ddr[345]|sodimm|dimm|ram\s*prices?|ram\s*cost|ram\s*sticks?|ram\s*modules?|laptop\s*ram|desktop\s*ram|nvme|m\.2\s*ssd|ssds?|hdds?|graphics\s*cards?|gpus?|rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon|motherboards?|power\s*supply|psus?|smps|cpu\s*coolers?|thermal\s*paste)\b'),
        ('smartphone', r'\b(?:smartphones?|mobile\s*phones?|iphones?)\b'),
        ('laptop', r'\b(?:laptops?|notebooks?|macbooks?|chromebooks?|thinkpad|vivobook|zenbook|ideapad|vostro|inspiron|pavilion|probook|elitebook|victus|loq|legion|nitro|aspire|tuf|zephyrus)\b'),
        ('desktop_pc', r'\b(?:desktop\s*pcs?|gaming\s*pcs?|gaming\s*rigs?|prebuilt\s*pcs?)\b'),
        ('audio', r'\b(?:earbuds?|earphones?|headphones?|airpods?|buds?|tws|neckbands?|soundbars?|speakers?)\b'),
        ('smartwatch', r'\b(?:smartwatches?|smart\s*watches?|fitness\s*bands?|apple\s*watch|galaxy\s*watch)\b'),
        ('tv', r'\b(?:televisions?|smart\s*tvs?|oled\s*tvs?|qled\s*tvs?)\b'),
        ('camera', r'\b(?:cameras?|dslrs?|mirrorless|gopros?|action\s*cams?)\b'),
        ('appliance', r'\b(?:refrigerators?|fridges?|washing\s*machines?|air\s*conditioners?|microwaves?|vacuum\s*cleaners?)\b'),
        ('fashion', r'\b(?:shirts?|t-?shirts?|jeans|trousers|dresses|kurtas?|sarees?|shoes?|sneakers?|footwear|jackets?|perfumes?|edp|deodorants?)\b'),
        ('monitor', r'\b(?:monitors?|gaming\s*monitors?)\b'),
        ('smartphone', r'\b(?:phones?|mobiles?|vivo|oppo|iqoo|realme|redmi|poco|oneplus|galaxy\s*[sazm]|pixel)\b'),
    ]
    for cat, pat in type_map:
        if re.search(pat, t):
            return cat
    return None


def _strip_conversational_fallback_noise(query: str) -> str:
    """Strips conversational English & Hinglish filler words before building store fallback search URLs."""
    s = (query or "").strip()
    if not s:
        return ""
    s = re.sub(
        r'(?i)\b(?:tell\s+me\s+about|should\s+i\s+buy|is\s+it\s+worth\s+buying|worth\s+buying|'
        r'looking\s+for|right\s+now|am\s+i|in\s+india|'
        r'how\s+does|how\s+is|how\s+are|what\s+is|what\s+are|which\s+is|which\s+one|'
        r'compare\s+to|compared\s+to|better\s+than|kitne\s+ka|kitna\s+hai|kaisa\s+hai|kaisi\s+hai|'
        r'mein\s+milega|me\s+milega)\b',
        ' ',
        s,
    )
    s = re.sub(
        r'(?i)\b(?:how|what|which|why|when|where|who|does|do|did|am|is|are|was|were|will|would|could|should|can|'
        r'this|that|these|those|it|its|my|your|our|their|me|you|i|'
        r'looking|right|now|for|and|or|the|a|an|any|still|also|currently|here|there|'
        r'compare|comparing|versus|vs|better|best|good|great|worth|buy|buying|recommend|suggest|'
        r'fit|fits|match|matches|meet|meets|active|saved|current|goal|criteria|budget|requirements?|needs?|product|item|'
        r'bhai|yaar|bro|boss|sir|ji|kaisa|kaisi|kaise|hai|hain|ho|hota|hoti|milega|milegi|milta|kitna|kitne|kitni|'
        r'ka|ki|ke|ko|se|mein|me|batao|bata|dena|chahiye|lena|kharidna|sahi|theek|accha|achha|wala|wali|wale)\b',
        ' ',
        s,
    )
    s = re.sub(r'[?!,;:()"\']+', ' ', s)
    s = re.sub(r'\s+', ' ', s).strip()
    # Strip redundant trailing "India" on Indian retailer store search URLs when product tokens already exist
    stripped_india = re.sub(r'(?i)\s+india$', '', s).strip()
    if stripped_india:
        s = stripped_india
    return s


def _build_active_goal_directive(g, active_title: str = "", question: str = "") -> str:
    """Builds an unmistakable active-criteria precedence and category-compatibility block for both Mode 1 and Mode 2."""
    g_cat = (getattr(g, "category", None) or "general").strip()
    g_budget = getattr(g, "max_price_inr", None)
    budget_str = f"₹{g_budget:,}" if isinstance(g_budget, (int, float)) and g_budget > 0 else f"₹{g_budget}"
    item_cat = _extract_product_type_hint(active_title) or _extract_product_type_hint(question)
    goal_cat_hint = _extract_product_type_hint(getattr(g, "raw_text_scrubbed", "") or g_cat) or (
        g_cat.lower() if g_cat.lower() != "general" else None
    )
    mismatch_note = ""
    if item_cat and goal_cat_hint and item_cat != goal_cat_hint:
        mismatch_note = (
            f"\n- DETECTED CATEGORY MISMATCH: The item being evaluated belongs to '{item_cat}', which does NOT match "
            f"the active criteria category '{goal_cat_hint}'. State explicitly and upfront that this item does NOT match "
            f"the active {g_cat} criteria due to category mismatch (even if priced below {budget_str})."
        )
    return (
        f"\nEXPLICIT USER TARGET CRITERIA (HIGHEST PRIORITY — MANDATORY CRITERIA PRECEDENCE & CATEGORY CHECK): "
        f"{g.raw_text_scrubbed} (Category: {g_cat}, Max Budget: {budget_str}, Requirements: {g.requirements})\n"
        f"- STRICT OVERRIDE RULE: This Active Explicit Criteria STRICTLY OVERRIDES any earlier conversation history, "
        f"prior store searches, or old budget numbers. NEVER reuse, blend, or cite superseded search budgets from earlier messages as an active goal.\n"
        f"- CATEGORY CHECK FIRST: Check category compatibility BEFORE price. If the active product or asked-about item "
        f"belongs to a different category than '{g_cat}', state explicitly and upfront that it does NOT match the active "
        f"{g_cat} criteria due to category mismatch (even if priced below {budget_str}), before briefly answering any secondary product question."
        f"{mismatch_note}\n"
    )


def _is_goal_fit_question(question: str) -> bool:
    """Detects goal/criteria/budget fit evaluation questions (e.g. 'Does this earbuds product fit my active goal and budget?')."""
    q_lower = (question or "").strip().lower()
    if not q_lower:
        return False
    return bool(re.search(
        r'\b(?:fit|fits|match|matches|meet|meets|align|aligns|suit|suits)\s+(?:with\s+)?(?:my\s+)?(?:active\s+|saved\s+|current\s+)?(?:goal|criteria|budget|requirements?|needs?)\b'
        r'|\b(?:within|over|under)\s+(?:my\s+)?(?:active\s+|saved\s+|current\s+)?(?:goal|criteria|budget)\b',
        q_lower
    ))


def _is_market_price_or_component_query(question: str) -> bool:
    """Detects general shopping/component price questions like 'RAM prices', '8GB DDR4 RAM price', 'SSD upgrade cost'."""
    q_lower = (question or "").strip().lower()
    if not q_lower:
        return False
    if _is_goal_fit_question(q_lower):
        return False
    # If explicitly referring to the currently viewed product ("this", "current", "its"), let page context lead
    if re.search(r'\b(?:this\s+(?:[a-z0-9-]+\s+){0,2}(?:product|laptop|phone|item|model|earbuds?|headphones?|watch|tv|tablet|camera|monitor|device)|current\s+price|its\s+price|is\s+this\s+price)\b', q_lower):
        return False
    has_price_word = bool(re.search(
        r'\b(?:prices?|pricing|cost|costs|rates?|how\s+much|kitne|kitna|budget|under\s*₹?\d+|below\s*₹?\d+|average\s+price|market\s+price)\b',
        q_lower
    ))
    has_component_or_item = bool(re.search(
        r'\b(?:ram|ddr[345]|sodimm|ssd|nvme|hdd|gpu|graphics\s*card|cpu|processor|motherboard|psu|monitor|keyboard|mouse|charger|adapter|battery|laptop|phone|smartphone|earbuds|headphones|tablet|watch|tv|cooler)\b',
        q_lower
    ))
    return has_price_word and has_component_or_item


def _detect_other_product_mention(question: str, active_title: str) -> bool:
    """Returns True when the user asks about a specific brand/model that is NOT the currently viewed product."""
    q_lower = (question or "").strip().lower()
    active_lower = (active_title or "").strip().lower()
    if not q_lower or not active_lower:
        return False
    # Check if user mentions a known brand that does NOT appear in the active product title
    q_words = set(re.findall(r'\b[a-z0-9]+\b', q_lower))
    mentioned_brands = [b for b in KNOWN_MODEL_BRANDS if b in q_words]
    if mentioned_brands:
        for b in mentioned_brands:
            if not re.search(r'\b' + re.escape(b) + r'\b', active_lower):
                return True
    # Also check specific laptop/phone series names not in active title
    series_matches = re.findall(
        r'\b(?:vostro|inspiron|latitude|xps|pavilion|probook|elitebook|victus|omen|thinkpad|ideapad|legion|loq|vivobook|zenbook|tuf|rog|nitro|aspire|predator|macbook|galaxy\s*[sazm]\d+|iphone\s*\d+|pixel\s*\d+|redmi\s*note\s*\d+|hp\s*\d{2,3}\s*g\d+)\b',
        q_lower
    )
    for sm in series_matches:
        if sm not in active_lower:
            return True
    return False


NOISY_SOCIAL_FORUM_DOMAINS = (
    "reddit.com", "twitter.com", "x.com", "quora.com", "facebook.com",
    "instagram.com", "tiktok.com", "threads.net", "youtube.com", "youtu.be",
    "t.me", "discord.gg", "pinterest.com", "9gag.com", "4chan.org", "mouthshut.com"
)

SLANG_AND_NOISE_PATTERN = re.compile(
    r'\b(?:xd|lol|lmao|lmfao|rofl|wtf|stfu|bruh|bhai|yaar|abe|bc|mc|bakwas|ghatiya|chutiya|'
    r'khud\s+ja\s*ke|khud\s+jake|check\s+kar\s+le|dekh\s+le|google\s+kar\s+le)\b',
    re.IGNORECASE,
)


def _sanitize_web_snippet(title: str, snippet: str, link: str = "") -> Optional[str]:
    """Filters out social forum noise and internet slang before injecting snippets into LLM context."""
    link_lower = (link or "").lower()
    if any(dom in link_lower for dom in NOISY_SOCIAL_FORUM_DOMAINS):
        return None

    clean_title = re.sub(r'\s+', ' ', (title or '')).strip()
    clean_snippet = re.sub(r'\s+', ' ', (snippet or '')).strip()
    if not clean_snippet:
        return None

    # Drop snippets that look like raw social/forum comment banter or contain informal slang
    if SLANG_AND_NOISE_PATTERN.search(clean_snippet) or SLANG_AND_NOISE_PATTERN.search(clean_title):
        return None
    if re.search(r'(?:^|\s)r/[a-z0-9_]+|@[a-z0-9_]{3,}', clean_snippet, re.IGNORECASE):
        return None

    # Normalize excessive punctuation and cap length
    clean_snippet = re.sub(r'([!?]){2,}', r'\1', clean_snippet)[:320].strip()
    if len(clean_snippet) < 15:
        return None

    return f"- {clean_title}: {clean_snippet}" if clean_title else f"- {clean_snippet}"


async def _enrich_product_specs_from_web(product_title: str, user_question: str) -> str:
    """Fetches live specification or pricing snippets via Serper when page specs are sparse or user asks specific hardware/price questions."""
    serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
    if not serper_keys or not product_title:
        return ""
    is_freeform_query = (product_title or "").strip().lower() == (user_question or "").strip().lower()
    if is_freeform_query:
        clean_title = re.sub(
            r'(?i)^(?:how\s+good\s+is\s+(?:the\s+)?|does\s+(?:the\s+)?|can\s+(?:the\s+)?|tell\s+me\s+about\s+(?:the\s+)?|please\s+)',
            '',
            product_title.strip(),
        )
        clean_title = re.sub(r'[?!]+$', '', clean_title).strip()[:140] or product_title.strip()[:140]
    else:
        clean_title = PricingService._clean_search_query(product_title, preserve_variant_specs=True) or product_title
    q_lower = (user_question or "").lower()
    if any(k in q_lower for k in ("price", "prices", "cost", "rate", "how much", "kitne", "kitna")):
        q_focus = "price India INR buy online"
    elif any(k in q_lower for k in ("ram", "upgradable", "upgradeable", "upgrade", "slot", "slots", "ssd", "expandable")):
        q_focus = "specifications RAM slots upgradable storage upgrade"
    else:
        q_focus = "specifications camera battery processor gaming display review"
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await PricingService._post_serper(
                "https://google.serper.dev/search",
                {"q": f"{clean_title} {q_focus}", "gl": "in", "hl": "en", "num": 6},
                client=client,
            )
            if resp is not None and resp.status_code == 200:
                data = resp.json()
                snippets = []
                kg = data.get("knowledgeGraph", {})
                if kg:
                    attrs = kg.get("attributes", {})
                    if attrs:
                        kg_line = "Knowledge Graph Specs: " + "; ".join(f"{k}: {v}" for k, v in attrs.items())
                        if not SLANG_AND_NOISE_PATTERN.search(kg_line):
                            snippets.append(kg_line)
                for org in data.get("organic", [])[:6]:
                    sanitized = _sanitize_web_snippet(
                        org.get("title", ""),
                        org.get("snippet", ""),
                        org.get("link", ""),
                    )
                    if sanitized:
                        snippets.append(sanitized)
                    if len(snippets) >= 5:
                        break
                return "\n".join(snippets)
    except Exception as e:
        logger.debug(f"Live spec enrichment skipped: {e}")
    return ""


async def _search_shopping_deals(search_query: str) -> List[Dict[str, Any]]:
    """Queries live merchant offers, enforces strict product/category relevance, filters fraud/scam websites, and resolves direct retailer URLs."""
    found_products: List[Dict[str, Any]] = []
    seen_urls = set()
    B2B_LEAD_DIRECTORIES = ("aajjo", "indiamart", "india mart", "tradeindia", "trade india", "alibaba", "exportersindia")

    clean_query, preferred_store = _extract_preferred_retailer_and_clean_query(search_query)
    api_query = f"{clean_query} {preferred_store}" if preferred_store and preferred_store.lower().split('.')[0] not in clean_query.lower() else clean_query

    def _matches_preferred(store_name: str) -> bool:
        if not preferred_store:
            return True
        p_key = preferred_store.lower().split('.')[0]
        return p_key in (store_name or "").lower()

    serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
    if serper_keys:
        try:
            url = "https://google.serper.dev/shopping"
            async with httpx.AsyncClient(timeout=4.5) as client:
                resp = await PricingService._post_serper(url, {"q": api_query, "gl": "in", "hl": "en"}, client=client)
                if resp is not None and resp.status_code == 200:
                    items = resp.json().get("shopping", [])
                    batch_prices = []
                    for _it in items:
                        _pv = _it.get("extractedPrice") or 0
                        if not _pv:
                            _cn = re.sub(r'[^\d.]', '', str(_it.get("price", "")))
                            if _cn:
                                try:
                                    _pv = int(round(float(_cn)))
                                except Exception:
                                    _pv = 0
                        if _pv and int(_pv) > 40:
                            batch_prices.append(int(_pv))
                    batch_prices.sort()
                    ref_price = batch_prices[len(batch_prices) // 2] if len(batch_prices) >= 2 else 0

                    candidates = []
                    for it in items:
                        if len(candidates) >= 4:
                            break
                        raw_link = it.get("link", "") or ""
                        source_name = it.get("source", "Online Store") or "Online Store"
                        if any(b2b in source_name.lower() for b2b in B2B_LEAD_DIRECTORIES) or any(b2b in raw_link.lower() for b2b in B2B_LEAD_DIRECTORIES):
                            continue

                        store = PricingService.normalize_merchant_name(source_name, raw_link)
                        title = it.get("title", "")
                        if preferred_store and not _matches_preferred(store):
                            continue

                        raw_price_str = str(it.get("price", ""))
                        if any(curr in raw_price_str for curr in ("$", "USD", "usd", "£", "GBP", "€", "EUR")):
                            continue
                        price_val = it.get("extractedPrice") or 0
                        if not price_val:
                            clean_nums = re.sub(r'[^\d.]', '', raw_price_str)
                            if clean_nums:
                                try:
                                    price_val = int(round(float(clean_nums)))
                                except Exception:
                                    price_val = 0

                        if not is_valid_match(clean_query, title, 0, int(price_val or 0)):
                            continue
                        if not PricingService.is_safe_merchant_offer(
                            store, raw_link, int(price_val or 0), ref_price, query_title=clean_query, item_title=title
                        ):
                            continue
                        candidates.append((store, title, int(price_val or 0), raw_link))

                    if candidates:
                        resolved_list = await PricingService._gather_cancellable(
                            [
                                PricingService.resolve_exact_product_url(s, t, raw_link=rl, client=client)
                                for (s, t, _, rl) in candidates
                            ],
                            timeout=4.5,
                            default=[
                                PricingService.build_direct_store_url(s, t, raw_link=rl)
                                for (s, t, _, rl) in candidates
                            ],
                        )
                        for (store, title, price_int, raw_link), direct_url in zip(candidates, resolved_list):
                            if isinstance(direct_url, Exception) or not direct_url:
                                direct_url = PricingService.build_direct_store_url(store, title, raw_link=raw_link)
                            if not PricingService.is_safe_merchant_offer(
                                store, str(direct_url), price_int, ref_price, query_title=clean_query, item_title=title
                            ):
                                continue
                            if not PricingService.is_trusted_merchant(store, str(direct_url)):
                                continue
                            if str(direct_url) in seen_urls:
                                continue
                            seen_urls.add(str(direct_url))

                            size_match = re.search(r'\b(\d+\s*ml|\d+\s*gb|\b(?:[smlx]{1,3}|3[0-9]|4[0-9])\b)', title, re.I)
                            size_str = size_match.group(1).upper() if size_match else ""

                            found_products.append({
                                "title": title,
                                "store": store,
                                "price": price_int,
                                "size": size_str,
                                "url": str(direct_url),
                                "is_search_url": bool(getattr(direct_url, "is_search_url", False)),
                            })
        except Exception as e:
            logger.warning(f"Product finder Serper lookup error: {e}")


    if not found_products:
        try:
            public_items = await SearchService._fetch_public_shopping_products(api_query)
            async with httpx.AsyncClient(timeout=4.5) as client:
                for it in public_items:
                    if len(found_products) >= 4:
                        break
                    store = PricingService.normalize_merchant_name(it.get("store", "Online Store"), it.get("url", ""))
                    title = it.get("title", "")
                    raw_link = it.get("url", "")
                    price_int = int(it.get("price") or 0)
                    if preferred_store and not _matches_preferred(store):
                        continue
                    if not is_valid_match(clean_query, title, 0, price_int):
                        continue
                    if not PricingService.is_safe_merchant_offer(
                        store, raw_link, price_int, 0, query_title=clean_query, item_title=title
                    ):
                        continue
                    direct_url = await PricingService.resolve_exact_product_url(store, title, raw_link=raw_link, client=client)
                    if str(direct_url) in seen_urls:
                        continue
                    seen_urls.add(str(direct_url))
                    size_match = re.search(r'\b(\d+\s*ml|\d+\s*gb|\b(?:[smlx]{1,3}|3[0-9]|4[0-9])\b)', title, re.I)
                    size_str = size_match.group(1).upper() if size_match else ""
                    found_products.append({
                        "title": title,
                        "store": store,
                        "price": price_int,
                        "size": size_str,
                        "url": str(direct_url),
                        "is_search_url": bool(getattr(direct_url, "is_search_url", False)),
                    })
        except Exception as e:
            logger.warning(f"Product finder public search fallback error: {e}")

    # Direct organic fallback for an explicitly requested retailer (e.g. "raspberry pi zero 2 w on amazon and give me the link")
    if not found_products and preferred_store and clean_query:
        try:
            direct_url = await PricingService.resolve_exact_product_url(preferred_store, clean_query)
            if direct_url and not getattr(direct_url, "is_search_url", False):
                found_products.append({
                    "title": clean_query,
                    "store": preferred_store,
                    "price": 0,
                    "size": "",
                    "url": str(direct_url),
                    "is_search_url": False,
                })
        except Exception as e:
            logger.debug(f"Preferred retailer direct URL fallback skipped: {e}")

    return found_products


@router.post("/chat", response_model=ChatResponse)
async def chat_endpoint(request: ChatRequest, user: User = Depends(rate_limiter.check_rate_limit)):
    raw_question = (request.question or "").strip()
    question = _normalize_user_shopping_query(raw_question)
    q_lower = question.lower()

    # Extract State C search context so Chat knows what the user searched on the store even when activeProduct is null
    active_search_q = (request.active_search_query or "").strip()
    active_search_store = ""
    if request.search_reference and isinstance(request.search_reference, dict):
        if not active_search_q:
            active_search_q = (
                request.search_reference.get("normalizedQuery")
                or request.search_reference.get("rawQuery")
                or ""
            ).strip()
        active_search_store = (request.search_reference.get("store") or "").strip()
    search_ref_context = ""
    if active_search_q:
        store_suffix = f" (Store: {active_search_store})" if active_search_store else ""
        search_ref_context = f"\nActive Store Search Query: {active_search_q}{store_suffix}\n"
    raw_mode = (request.mode or "unified").lower()
    is_find_tab = raw_mode in ("find", "finder")
    is_ask_tab = not is_find_tab

    # 1. Universal General Non-Shopping Query Guardrail
    if is_general_non_shopping_query(question):
        return ChatResponse(
            answer=GENERAL_REFUSAL_MESSAGE,
            confidence=1.0,
            sources=[],
            products=[]
        )

    # Format multi-turn conversation history
    history_context = ""
    prior_user_queries: List[str] = []
    prior_assistant_replies: List[str] = []
    if request.history:
        formatted_turns = []
        for msg in request.history[-6:]:
            role = "User" if msg.get("role") == "user" else "Kestrel"
            content = (msg.get("content") or "").strip()
            if content:
                formatted_turns.append(f"{role}: {content}")
                if role == "User" and content.lower() != q_lower:
                    prior_user_queries.append(content)
                elif role == "Kestrel":
                    prior_assistant_replies.append(content)
        if formatted_turns:
            history_context = "\nPrior Conversation Context:\n" + "\n".join(formatted_turns) + "\n"

    explicit_discovery_markers = [
        "find me", "find a", "find best", "search for", "recommend a", "recommend some",
        "suggest a", "suggest some", "looking for a", "where can i buy", "show me options",
        "find ", "search ", "best ", "give me the link", "give me link", "link for ", "buy on amazon", "on amazon"
    ]
    has_budget_discovery = bool(re.search(r'\b(?:under|below|within|around)\s*(?:₹|rs\.?|inr)?\s*\d+[\d,]*k?\b', q_lower))
    has_discovery_intent = any(q_lower.startswith(m) or f" {m}" in f" {q_lower}" for m in explicit_discovery_markers) or has_budget_discovery
    is_goal_fit_q = _is_goal_fit_question(question)
    is_market_price_q = _is_market_price_or_component_query(question)

    # =========================================================================
    # MODE 1: UNIFIED ASK & FIND (Handles Current Product, Other Models & Market Prices)
    # =========================================================================
    if is_ask_tab:
        active_prod = request.product
        active_title = (active_prod.title if active_prod and active_prod.title else "").strip()

        q_type = _extract_product_type_hint(question)
        p_type = _extract_product_type_hint(active_title) if active_title else None

        mentions_current_product = False
        if active_title:
            generic_pdp_tokens = {
                'with', 'for', 'and', 'the', 'buy', 'online', 'india', 'best', 'new', 'price',
                'mobile', 'phone', 'smartphone', 'laptop', 'computer', 'board', 'single',
                'camera', 'battery', 'display', 'screen', 'processor', 'storage', 'memory',
                'ram', 'rom', 'ssd', 'hdd', 'gaming', 'control', 'edition', 'series', 'model',
                '5g', '4g', 'wifi', 'bluetooth', 'usb', 'hdmi', 'pro', 'max', 'plus', 'ultra',
                'mini', 'lite', 'air', 'black', 'white', 'blue', 'silver', 'gray', 'grey',
                'green', 'red', 'pink', 'gold', '64', '128', '256', '512', '1024',
            }
            active_meta = _extract_brand_and_model_tokens(active_title)
            cleaned_active = PricingService._clean_search_query(active_title, preserve_variant_specs=False) or active_title
            identifying_tokens = set(active_meta.get("model_codes") or [])
            if active_meta.get("brand"):
                identifying_tokens.add(active_meta["brand"])
            for tok in re.findall(r'\b[a-z0-9]{3,}\b', cleaned_active.lower()):
                if tok not in generic_pdp_tokens:
                    identifying_tokens.add(tok)
            if any(re.search(r'\b' + re.escape(t) + r'\b', q_lower) for t in identifying_tokens):
                mentions_current_product = True

        mentions_other_model = _detect_other_product_mention(question, active_title)

        refers_to_active_pdp = Boolean_pdp = bool(
            active_title and
            re.search(
                r'\b(?:its|this\s+(?:[a-z0-9-]+\s+){0,2}(?:product|laptop|phone|item|model|earbuds?|headphones?|watch|tv|tablet|camera|monitor|device)|about\s+it|is\s+it|'
                r'current\s+listed\s+price|listed\s+price|segment\s+benchmarks?|main\s+trade-?offs?|'
                r'price\s+valuation|worth\s+buying|fair\s+compared\s+to)\b',
                q_lower
            ) and
            not re.search(r'\b(?:find\s+best\s+alternatives|alternatives\s+to|find\s+me|where\s+can\s+i\s+buy)\b', q_lower)
        )
        should_route_to_discovery = False
        if refers_to_active_pdp or (active_prod is not None and is_goal_fit_q):
            should_route_to_discovery = False
        elif is_market_price_q:
            # Component / market pricing queries (e.g. "RAM prices", "8GB DDR4 RAM price")
            should_route_to_discovery = True
        elif has_discovery_intent and not mentions_current_product:
            if not active_title or (q_type and p_type and q_type != p_type) or not any(w in q_lower for w in ["this", "here", "current", "similar", "alternative", "better than this"]):
                should_route_to_discovery = True
        elif active_title and q_type and p_type and q_type != p_type and not any(w in q_lower for w in ["compare", "vs", "versus", "than", "this", "compatible", "connect", "work with", "upgrade", "upgradable"]):
            should_route_to_discovery = True
        elif not active_title and not mentions_current_product and (has_discovery_intent or q_type or mentions_other_model):
            should_route_to_discovery = True

        if should_route_to_discovery:
            is_ask_tab = False
            is_find_tab = True

        if is_ask_tab:
            # Case 1A: User asks about OTHER product model(s) while viewing another page
            # (e.g., "does hp 240 g9 i5-12th gen has upgradable RAM?" or "S25 Ultra camera compared to Pixel 9 Pro" while viewing iPhone 16)
            compares_against_active = bool(
                mentions_current_product
                or refers_to_active_pdp
                or re.search(r'\b(?:better\s+than\s+this|than\s+this|vs\s+this|this\s+vs|this\s+compared\s+to|compare(?:d)?\s+(?:it|this)|against\s+this)\b', q_lower)
            )
            if mentions_other_model and not compares_against_active:
                web_specs = await _enrich_product_specs_from_web(question, question)
                web_block = f"\nVerified Web Specifications & Telemetry:\n{web_specs}\n" if web_specs else ""
                active_note = f"\n(Note: The user currently has '{active_title}' open in their browser, but their question is specifically about other product model(s) — answer and compare those requested model(s) directly.)\n" if active_title else ""
                user_prompt = (
                    f"{history_context}"
                    f"User Question: \"{question}\"\n"
                    f"{active_note}"
                    f"{web_block}\n"
                    f"Instructions: Answer the user's question directly, accurately, and thoroughly using the verified specifications above and your technical knowledge. Compare or analyze the model(s) the user explicitly asked about — NEVER refuse, defer, or mention lacking specs on the unrelated active browser page. NEVER output unfilled bracketed placeholders such as [price], [Battery life], or [Driver type] — use only real values from context or realistic ranges, or omit unknown fields. Do NOT tell them to use another tab. Keep the response concise and complete."
                )
                try:
                    answer = await asyncio.wait_for(llm_service.generate_text(SYSTEM_PROMPT_UNIFIED, user_prompt), timeout=9.0)
                except asyncio.TimeoutError:
                    answer = f"I could not complete live AI synthesis for **{question[:60]}** within 9 seconds. Check verified Indian retailer listings or retry for a deeper breakdown." 
                return ChatResponse(
                    answer=answer,
                    confidence=0.95,
                    sources=[],
                    products=[]
                )

            # Case 1B: Question about the currently viewed product (or comparing it to another model)
            web_specs = ""
            is_quick_valuation_or_tradeoff = bool(re.search(
                r'\b(?:current\s+listed\s+price|listed\s+price|segment\s+benchmarks?|main\s+trade-?offs?|price\s+valuation|pros\s+and\s+cons|worth\s+buying)\b',
                q_lower
            ))
            is_alternatives_q = bool(re.search(
                r'\b(?:alternatives?|competitors?|better\s+value|instead\s+of|similar\s+products?)\b',
                q_lower
            ))
            if active_title and not is_quick_valuation_or_tradeoff and not is_alternatives_q:
                spec_dict = active_prod.specs or {}
                if len(spec_dict) < 4 or any(k in q_lower for k in [
                    "camera", "gaming", "game", "battery", "processor", "display", "screen",
                    "heat", "charging", "fps", "benchmark", "antutu", "speaker", "audio",
                    "ram", "upgradable", "upgrade", "slot", "ssd", "storage"
                ]):
                    try:
                        web_specs = await asyncio.wait_for(_enrich_product_specs_from_web(active_title, question), timeout=2.5)
                    except asyncio.TimeoutError:
                        web_specs = "" 

            prod_info = ""
            if active_prod:
                p = active_prod
                pack_info = PricingService.extract_pack_quantity(p.title or "")
                pack_line = ""
                if pack_info and pack_info.get("total_units", 0) > 1:
                    total_u = pack_info["total_units"]
                    packs_n = pack_info["packs"]
                    unit_price_note = f" (~₹{p.price / total_u:.2f} per unit)" if p.price and p.price > 0 else ""
                    if packs_n > 1:
                        pack_line = f"- Verified Quantity Breakdown: {packs_n} sets/packs containing {total_u} total units{unit_price_note} (Note: total item count is {total_u}, NOT {packs_n})\n"
                    else:
                        pack_line = f"- Verified Quantity Breakdown: {total_u} total units{unit_price_note}\n"
                price_display = (
                    f"₹{p.price:,} (MRP: ₹{(p.mrp or p.price):,})"
                    if (p.price and p.price > 0)
                    else "Currently unavailable / not listed on page"
                )
                prod_info = (
                    f"\nActive Product Page:\n"
                    f"- Title: {p.title}\n"
                    f"- Price: {price_display}\n"
                    f"- Store: {p.store}\n"
                    f"{pack_line}"
                    f"- Extracted Page Specs: {p.specs}\n"
                    f"- Page Highlights: {p.description_bullets}\n"
                )
                if web_specs:
                    prod_info += f"- Verified Model Specifications & Web Telemetry:\n{web_specs}\n"

            goal_info = ""
            effective_search_ctx = search_ref_context
            effective_history_ctx = history_context
            if request.goal and request.goal.status == "ACTIVE":
                goal_info = _build_active_goal_directive(request.goal, active_title=active_title, question=question)
                effective_search_ctx = ""
                if is_goal_fit_q:
                    effective_history_ctx = ""
            elif active_search_q:
                effective_search_ctx = f"\nActive Ephemeral Search Query (no explicit criteria saved — evaluate whether this product fits this search transparently): {active_search_q}\n"

            target_label = active_title or "this product"
            user_prompt = (
                f"{effective_history_ctx}"
                f"User Question: \"{question}\"\n"
                f"{prod_info}{effective_search_ctx}{goal_info}\n\n"
                f"Instructions: Answer every part of the user's question directly, professionally, and thoroughly. Strictly ground all prices and hardware specs (e.g. RAM, GPU VRAM, storage) in the Active Product Page data above — NEVER invent a different price or VRAM size. NEVER output unfilled bracketed placeholders such as [price], [Battery life], or [Driver type] — use only real values from context or realistic ranges, or omit unknown fields. Only include spec categories relevant to this product's actual category (never output 'Camera quality: N/A' for audio/earbuds or non-camera products). Never refuse a shopping or hardware question or tell the user to switch tabs. Keep the response concise and complete."
            )
            sources = [active_prod.store] if active_prod and active_prod.store else []
            fallback_products = []
            try:
                answer = await asyncio.wait_for(llm_service.generate_text(SYSTEM_PROMPT_UNIFIED, user_prompt), timeout=9.0)
            except asyncio.TimeoutError:
                p_price = active_prod.price if active_prod and active_prod.price else 0
                p_mrp = (active_prod.mrp if active_prod and active_prod.mrp else p_price)
                if is_alternatives_q:
                    if re.search(r'\b(?:laptop|notebook|macbook|victus|loq|legion|tuf|nitro|ideapad|vivobook|pavilion|thinkpad)\b', active_title, re.IGNORECASE) and not re.search(r'\b(?:laptop\s+ram|sodimm|laptop\s+ssd)\b', active_title, re.IGNORECASE):
                        p_cat = "laptop"
                    else:
                        p_cat = _extract_product_type_hint(active_title) or "general"
                    segment_map = {
                        "laptop": ("Lenovo LOQ / IdeaPad Gaming", "ASUS TUF Gaming / Vivobook Pro", "Acer Nitro V / Swift"),
                        "smartphone": ("OnePlus 13R / Nord series", "Samsung Galaxy S24 FE / A55", "Google Pixel 8a / iQOO Neo"),
                        "robotics_sbc": ("Raspberry Pi 5 (8GB)", "Orange Pi 5 / Radxa Rock 5", "NVIDIA Jetson Orin Nano"),
                        "audio": ("Sony WF/WH series", "OnePlus Buds Pro / Nothing Ear", "Sennheiser Accentum / JBL Live"),
                        "smartwatch": ("Samsung Galaxy Watch / Apple Watch SE", "Garmin Forerunner / Amazfit Balance", "OnePlus Watch 2"),
                        "appliance": ("Philips / Havells", "Agaro / Instant Vortex", "LG / Samsung"),
                    }
                    rivals = segment_map.get(p_cat, ("Top-rated competing models in the same price band", "Previous-generation flagship variants on sale", "Official brand-store bundle offers"))
                    budget_str = f"around ₹{p_price:,}" if p_price > 0 else "in this segment"
                    answer = (
                        f"**Better-Value Alternatives to {target_label[:58]}** ({budget_str}):\n"
                        f"- **Direct Segment Competitors**: Compare **{rivals[0]}**, **{rivals[1]}**, and **{rivals[2]}** at similar pricing.\n"
                        f"- **What to Compare**: Check RAM/storage upgradability, display refresh rate/brightness, warranty service coverage, and effective net price after bank card offers.\n"
                        f"- **Explore Live Listings**: Use the verified retailer search cards below to compare competing models side by side."
                    )
                    alt_query = f"best {p_cat.replace('_', ' ')} under ₹{p_price}" if p_price > 0 and p_cat != "general" else f"alternatives to {PricingService._clean_search_query(active_title) or active_title}"
                    fb_matches = PricingService._build_top_store_fallbacks(alt_query, p_price, active_prod.store if active_prod else "")
                    for fb in fb_matches[:3]:
                        fallback_products.append({
                            "title": f"Explore {p_cat.replace('_', ' ')} alternatives on {fb.store}" if p_cat != "general" else f"Compare alternatives on {fb.store}",
                            "store": fb.store,
                            "price": 0,
                            "size": "",
                            "url": fb.url,
                            "is_search_url": True,
                        })
                else:
                    store_label = (active_prod.store if active_prod and active_prod.store else "the store")
                    if p_price and p_price > 0 and active_title:
                        disc_pct = round(((p_mrp - p_price) / p_mrp) * 100) if p_mrp > p_price > 0 else 0
                        disc_note = f" ({disc_pct}% below ₹{p_mrp:,} MRP)" if disc_pct > 0 else ""
                        answer = (
                            f"**Quick Valuation for {target_label}**: Listed at ₹{p_price:,}{disc_note} on {store_label}. "
                            f"Check the **Compare** tab for competing merchant prices and the **Offers** tab for stacked bank/coupon discounts before checkout."
                        )
                    else:
                        is_oos = bool(active_prod and getattr(active_prod, "is_out_of_stock", False))
                        status_note = (
                            f"Currently appears out of stock or unavailable on {store_label}."
                            if is_oos
                            else f"Live listing price is currently unavailable on {store_label}."
                        )
                        heading = f"**Quick Summary for {active_title}**" if active_title else "**Quick Product Summary**"
                        answer = (
                            f"{heading}: {status_note} "
                            f"Check the **Compare** tab for live pricing across competing retailers and the **Offers** tab for eligible bank or coupon discounts."
                        )
            return ChatResponse(
                answer=answer,
                confidence=0.95,
                sources=sources,
                products=fallback_products
            )

    # =========================================================================
    # MODE 2: MARKET DISCOVERY, COMPONENT PRICING & CROSS-STORE SEARCH
    # =========================================================================
    names_specific_product_or_cat = bool(_extract_product_type_hint(question)) or is_market_price_q or bool(
        re.search(r'\b(?:under\s*₹?\d+|below\s*₹?\d+|\d+k\b|ram|ssd|nvme|hdd|gpu|cpu|raspberry|arduino|esp32|esp8266|jetson|vivo|oppo|iphone|samsung|oneplus|xiaomi|redmi|realme|iqoo|poco|motorola|nothing|pixel|asus|lenovo|hp|dell|acer|msi|sony|lg|boat|noise|bose|jbl|titan|skinn|nike|adidas|puma|durlabh|ausha)\b', q_lower)
    )
    has_prior_find_context = len(prior_user_queries) > 0 or len(prior_assistant_replies) > 0

    is_doubt_question = is_market_price_q or any(w in q_lower for w in [
        "camera", "gaming", "battery", "display", "processor", "performance", "good for",
        "survive", "last", "worth", "compare", "better", "which one", "pros", "cons",
        "drawback", "heating", "charging", "sound", "quality", "difference", "how is",
        "tell me about", "upgradable", "upgrade", "ram", "price", "prices", "cost"
    ])

    search_target = question
    if has_prior_find_context and not names_specific_product_or_cat:
        search_target = prior_user_queries[-1]
    elif names_specific_product_or_cat and is_doubt_question and not is_market_price_q:
        cleaned_q = re.sub(r'(?i)\b(?:tell\s+me\s+about|how\s+is|is\s+it\s+good\s+for|how\s+long\s+does|survive|camera|gaming|battery|its|it\'s|and)\b', ' ', question)
        cleaned_q = re.sub(r'\s+', ' ', cleaned_q).strip()
        if len(cleaned_q) >= 3:
            search_target = cleaned_q
    elif is_market_price_q:
        cleaned_q = re.sub(r'(?i)\b(?:what\s+(?:is|are)|how\s+much\s+(?:is|are|does|do)|tell\s+me|average|current|typical|in\s+india|today|now|cost|costs)\b', ' ', question)
        cleaned_q = re.sub(r'[?!]+', ' ', cleaned_q)
        cleaned_q = re.sub(r'\s+', ' ', cleaned_q).strip()
        if len(cleaned_q) >= 3:
            search_target = f"{cleaned_q} India" if "india" not in cleaned_q.lower() else cleaned_q

    async def _safe_deals():
        if is_goal_fit_q:
            return []
        try:
            return await asyncio.wait_for(_search_shopping_deals(search_target), timeout=5.0)
        except asyncio.TimeoutError:
            logger.warning(f"Discovery search timed out after 5.0s for '{search_target}'; continuing cleanly.")
            return []

    async def _safe_specs():
        if not is_doubt_question or is_goal_fit_q:
            return ""
        try:
            return await asyncio.wait_for(_enrich_product_specs_from_web(search_target, question), timeout=2.0)
        except asyncio.TimeoutError:
            return ""

    found_products, web_specs = await asyncio.gather(_safe_deals(), _safe_specs())

    web_specs_block = f"Technical Specifications & Market Telemetry:\n{web_specs}\n" if web_specs else ""

    mode2_goal_ctx = ""
    mode2_history_ctx = history_context
    if request.goal and request.goal.status == "ACTIVE":
        mode2_goal_ctx = _build_active_goal_directive(request.goal, active_title="", question=question)
        if is_goal_fit_q:
            mode2_history_ctx = ""

    # Explicit active goal ALWAYS overrides ephemeral store search reference; otherwise only inject matching search context
    mode2_search_ref_ctx = ""
    if not mode2_goal_ctx and active_search_q and any(tok in q_lower for tok in re.findall(r'\b[a-z0-9]{3,}\b', active_search_q.lower())):
        mode2_search_ref_ctx = search_ref_context

    clean_entity_target, _ = _extract_preferred_retailer_and_clean_query(search_target)
    clean_fallback_query = _strip_conversational_fallback_noise(clean_entity_target or search_target)
    if not found_products and not is_goal_fit_q and (has_discovery_intent or names_specific_product_or_cat) and len(clean_fallback_query) >= 2:
        fb_matches = PricingService._build_top_store_fallbacks(clean_fallback_query, 0, "")
        for fb in fb_matches[:3]:
            found_products.append({
                "title": f"Search {clean_fallback_query[:52]} on {fb.store}",
                "store": fb.store,
                "price": 0,
                "size": "",
                "url": fb.url,
                "is_search_url": True,
            })

    if found_products:
        prod_summary = "\n".join([
            f"- {p['title']} on {p['store']}" + (f" at ₹{p['price']:,}" if p.get('price') else " (Retailer search link)")
            for p in found_products
        ])
        user_prompt = (
            f"{mode2_history_ctx}"
            f"User Request: '{question}' (Search Target: '{search_target}').\n"
            f"{mode2_goal_ctx}"
            f"{mode2_search_ref_ctx}"
            f"Verified Live Store Listings Found:\n{prod_summary}\n"
            f"{web_specs_block}\n"
            f"Instructions: Answer the user's question directly and thoroughly first, then summarize the verified matching store options above. NEVER output unfilled bracketed placeholders such as [price], [Battery life], or [Driver type] — use only real values from context or realistic ranges, or omit unknown fields. Do NOT invent or guess any URLs or ASINs—interactive product cards with verified links are attached below. Never tell the user to switch tabs. Keep the response concise and complete."
        )
        try:
            answer = await asyncio.wait_for(llm_service.generate_text(SYSTEM_PROMPT_UNIFIED, user_prompt), timeout=9.0)
        except asyncio.TimeoutError:
            answer = f"**Verified Store Options for {clean_fallback_query or clean_entity_target or search_target}**:\n" + prod_summary
        sources = [p["store"] for p in found_products]
    else:
        user_prompt = (
            f"{mode2_history_ctx}"
            f"User Request: '{question}' (Target: '{search_target}').\n"
            f"{mode2_goal_ctx}"
            f"{mode2_search_ref_ctx}"
            f"{web_specs_block}\n"
            f"Instructions: Answer the user's shopping, pricing, or hardware question directly in a courteous, professional analyst tone with realistic current Indian market price ranges in ₹ (INR) and key buying tips. NEVER output unfilled bracketed placeholders such as [price], [Battery life], or [Driver type] — use only real values from context or realistic ranges, or omit unknown fields. Do NOT invent or guess direct product URLs or ASINs; if no verified listing was returned, you may suggest checking trusted Indian retailers via search. Never tell the user to switch tabs. Keep the response concise and complete."
        )
        try:
            answer = await asyncio.wait_for(llm_service.generate_text(SYSTEM_PROMPT_UNIFIED, user_prompt), timeout=9.0)
        except asyncio.TimeoutError:
            answer = f"Compare verified Indian retailer listings for **{clean_entity_target or search_target}** across Amazon.in, Flipkart, and Croma for current pricing and warranty coverage."
        sources = []

    return ChatResponse(
        answer=answer,
        confidence=0.95,
        sources=sources,
        products=found_products
    )
