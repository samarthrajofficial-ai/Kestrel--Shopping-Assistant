"""
F-08: Backend Validation Engine
Performs schema, range, confidence scoring, logical guardrails,
and round-trip reconstruction check against raw user intent.
"""

from typing import Tuple, List
from schemas import GoalRecord

VALID_RAM_VALUES = {4, 6, 8, 12, 16, 24, 32, 48, 64, 128, 256}
CANONICAL_CATEGORIES = {
    "smartphone", "laptop", "desktop_pc", "tablet", "smartwatch", "audio", "tv", "camera",
    "gaming", "pc_components", "storage", "peripherals", "robotics_components", "networking",
    "power_accessories", "smart_home", "appliance", "home_kitchen", "personal_care",
    "fitness_sports", "furniture", "luggage_bags", "automotive", "fashion", "books_stationery", "general"
}

class BackendValidator:
    @staticmethod
    def validate_goal(goal: GoalRecord, raw_text: str = "") -> Tuple[bool, float, List[str]]:
        """
        Validates parsed GoalRecord against strict physical & logical boundaries.
        Returns (is_valid, confidence, errors)
        """
        errors = []
        confidence = 1.0

        # 1. Category validation
        if not goal.category or goal.category == "general":
            confidence -= 0.15

        # 2. Budget sanity & guardrails
        if goal.max_price_inr is not None:
            if goal.max_price_inr <= 0:
                errors.append("Price must be a positive integer.")
                confidence = 0.0
            elif goal.category in ["desktop_pc", "laptop"] and goal.max_price_inr < 5000:
                # Contradiction guardrail: e.g. PC under ₹500
                errors.append(f"Budget ₹{goal.max_price_inr:,} is unrealistically low for a functioning PC/laptop.")
                confidence -= 0.5
        else:
            # If not a relative search with sort flag, missing budget reduces confidence
            if not goal.filter_strategy and goal.sort_by == "value":
                confidence -= 0.1

        # 3. Hardware specifications check
        req = goal.requirements
        if req:
            if req.min_ram_gb is not None:
                if isinstance(req.min_ram_gb, int):
                    if req.min_ram_gb not in VALID_RAM_VALUES:
                        errors.append(f"Unrealistic RAM configuration: {req.min_ram_gb} GB.")
                        confidence -= 0.3
                elif req.min_ram_gb != "MAX":
                    errors.append(f"Invalid RAM spec: {req.min_ram_gb}")
                    confidence -= 0.2

        # 4. Round-Trip Reconstruction Check (Part 6.7 #3)
        # Reconstruct sentence from parsed goal and verify that crucial intent keywords weren't dropped
        if raw_text:
            raw_lower = raw_text.lower()
            critical_keywords = ["gaming", "pc", "laptop", "minecraft", "roblox", "gta", "wedding", "gym", "office", "4k", "fhd"]
            goal_dump_str = f"{goal.category} {goal.requirements.model_dump_json()} {goal.preferences}".lower()

            for kw in critical_keywords:
                if kw in raw_lower and kw not in goal_dump_str:
                    errors.append(f"Critical intent keyword '{kw}' dropped during extraction.")
                    confidence -= 0.25

        confidence = max(0.0, min(1.0, round(confidence, 2)))
        is_valid = len(errors) == 0 and confidence >= 0.85

        return is_valid, confidence, errors

backend_validator = BackendValidator()
