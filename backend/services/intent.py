import re
import uuid
from typing import Tuple
from schemas import GoalRecord, GoalRequirements
from services.llm import llm_service
from services.cache import semantic_cache
from services.validate import backend_validator

SYSTEM_PROMPT_INTENT = """You are a shopping-requirements extractor for Kestrel. Convert the user's text into one JSON object that matches the schema for the product category.
Rules:
- Output valid JSON only, no markdown wrapping, no extra commentary.
- Extract only requirements, budget, use cases and preferences.
- Ignore background stories, family mentions, and old products the user already has.
- If several budgets are mentioned (for example "35k but can stretch to 40k"), use the maximum as max_price.
- Normalize prices to plain numbers (35k = 35000).
- Keep context words that affect the product (occasion, style, climate, use case).
- If something is not stated, use null. Do not invent values.
- If the request is a relative one (maximum, cheapest, best) with no number, set sort_by and leave the number null.
- Schema keys to include:
  {
    "category": "smartphone" | "laptop" | "desktop_pc" | "tablet" | "smartwatch" | "audio" | "tv" | "camera" | "gaming" | "pc_components" | "storage" | "peripherals" | "robotics_components" | "networking" | "power_accessories" | "smart_home" | "appliance" | "home_kitchen" | "personal_care" | "fitness_sports" | "furniture" | "luggage_bags" | "automotive" | "fashion" | "books_stationery" | "general",
    "requirements": {
      "use_cases": ["..."],
      "min_cpu": string | null,
      "min_ram_gb": number | null,
      "gpu_required": boolean,
      "resolution": string | null
    },
    "max_price_inr": number | null,
    "sort_by": "value" | "spec_desc" | "price_asc",
    "preferences": {
      "brand_preference": string | null
    }
  }
"""

class IntentService:
    @staticmethod
    async def parse_intent(raw_text: str, current_category: str = "general") -> Tuple[GoalRecord, float, str]:
        # 1. Check Semantic Cache
        cache_key = semantic_cache.create_canonical_key(
            category=current_category,
            query=raw_text
        )
        cached = semantic_cache.get(cache_key)
        if cached:
            return GoalRecord(**cached), 1.0, "SEMANTIC_CACHE"

        # 2. Call LLM
        user_prompt = f"User Intent: \"{raw_text}\"\nCurrent Store Context: {current_category}"
        parsed_dict = await llm_service.generate_json(SYSTEM_PROMPT_INTENT, user_prompt)

        # 3. Construct and sanitize GoalRecord
        req_data = parsed_dict.get("requirements", {})
        requirements = GoalRequirements(
            use_cases=req_data.get("use_cases", []),
            min_cpu=req_data.get("min_cpu"),
            min_ram_gb=req_data.get("min_ram_gb"),
            gpu_required=bool(
                req_data.get("gpu_required", False) or
                re.search(r'\b(?:rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon\s*rx\s*\d{3,4}|dedicated\s*gpu|dedicated\s*graphics)\b', raw_text or "", re.IGNORECASE)
            ),
            resolution=req_data.get("resolution")
        )

        category = parsed_dict.get("category", current_category or "general")
        raw_lower = (raw_text or "").lower()
        has_phone_signal = bool(re.search(r'\b(?:iphone|smartphones?|mobile\s*phones?|5g\s*mobile|android\s*phones?|galaxy\s*s\d{2}|pixel\s*\d+)\b', raw_lower))
        has_laptop_signal = bool(re.search(r'\b(?:laptops?|notebooks?|macbooks?|chromebooks?)\b', raw_lower)) and not bool(
            re.search(r'\b(?:laptop\s+(?:ram|ssd|bag|sleeve|stand|cooler|charger|battery))\b', raw_lower)
        )
        has_robotics_signal = bool(re.search(r'\b(?:raspberry\s*pi|arduino|esp32|esp8266|compute\s*module|single\s*board\s*(?:computer|pc))\b', raw_lower))
        if has_robotics_signal:
            category = "robotics_components"
        elif has_phone_signal and not has_laptop_signal:
            category = "smartphone"
        elif has_laptop_signal and not has_phone_signal:
            category = "laptop"

        max_price = parsed_dict.get("max_price_inr")

        # Sanity validation
        confidence = 0.95
        if max_price and max_price <= 0:
            max_price = None
            confidence -= 0.1

        goal = GoalRecord(
            goal_id=f"g_{uuid.uuid4().hex[:8]}",
            category=category,
            raw_text_scrubbed=raw_text,
            requirements=requirements,
            max_price_inr=max_price,
            sort_by=parsed_dict.get("sort_by", "value"),
            preferences=parsed_dict.get("preferences", {}),
            status="ACTIVE",
            source="LLM"
        )

        _, val_conf, _ = backend_validator.validate_goal(goal, raw_text)
        confidence = min(confidence, max(0.5, val_conf))

        # Save to semantic cache
        semantic_cache.set(cache_key, goal.model_dump())

        return goal, confidence, "GROQ_LLM"

intent_service = IntentService()
