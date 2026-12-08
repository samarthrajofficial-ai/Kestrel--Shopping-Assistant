from fastapi import APIRouter
from typing import List, Dict, Any
from services.coupon_providers import fetch_public_coupons

router = APIRouter(prefix="/coupons", tags=["Coupons"])

STORE_COUPONS: Dict[str, List[Dict[str, Any]]] = {
    "amazon": [
        {"code": "AMZWELCOME10", "description": "Community Tips (Unverified): 10% off up to ₹1,000 on electronics", "discount_pct": 10, "max_discount": 1000, "min_spend": 2000},
        {"code": "AMZNEW10", "description": "Community Tips (Unverified): 10% off on first order", "discount_pct": 10, "max_discount": 1000, "min_spend": 2000},
        {"code": "PRIME15", "description": "Community Tips (Unverified): Prime 15% discount", "discount_pct": 15, "max_discount": 1500, "min_spend": 3500},
        {"code": "FESTIVE500", "description": "Community Tips (Unverified): Flat ₹500 off during festive shopping", "discount_flat": 500, "min_spend": 5000},
        {"code": "FLAT500", "description": "Community Tips (Unverified): Flat ₹500 off on ₹5,000+", "discount_flat": 500, "min_spend": 5000},
        {"code": "SAVE100", "description": "Community Tips (Unverified): Instant ₹100 cart discount on prepaid orders", "discount_flat": 100, "min_spend": 1000}
    ],
    "flipkart": [
        {"code": "FLIPKART500", "description": "Community Tips (Unverified): Flat ₹500 instant discount on electronics and laptops", "discount_flat": 500, "min_spend": 4999},
        {"code": "SUPERCOIN100", "description": "Community Tips (Unverified): Instant ₹100 discount using SuperCoins", "discount_flat": 100, "min_spend": 1500},
        {"code": "BIGSAVING10", "description": "Community Tips (Unverified): 10% instant bank/store discount", "discount_pct": 10, "max_discount": 1500, "min_spend": 3000},
        {"code": "FKDEAL10", "description": "Community Tips (Unverified): 10% instant discount", "discount_pct": 10, "max_discount": 750, "min_spend": 1500},
        {"code": "BIGSAVING", "description": "Community Tips (Unverified): Flat ₹1,000 discount on cart value", "discount_flat": 1000, "min_spend": 10000}
    ],
    "croma": [
        {"code": "CRNEWELEC", "description": "Community Tips (Unverified): Flat ₹750 off on appliances and gadgets", "discount_flat": 750, "min_spend": 7000},
        {"code": "CROMA500", "description": "Community Tips (Unverified): Instant ₹500 store coupon", "discount_flat": 500, "min_spend": 5000}
    ],
    "mdcomputers": [
        {"code": "BUILDPC500", "description": "Community Tips (Unverified): Flat ₹500 off on PC components and rigs", "discount_flat": 500, "min_spend": 10000},
        {"code": "MDFREESHIP", "description": "Community Tips (Unverified): Free insured component shipping", "discount_flat": 250, "min_spend": 5000}
    ],
    "myntra": [
        {"code": "MYNTRA200", "description": "Community Tips (Unverified): Flat ₹200 off on fashion and lifestyle", "discount_flat": 200, "min_spend": 1999},
        {"code": "INSIDER15", "description": "Community Tips (Unverified): 15% off for Myntra Insider members", "discount_pct": 15, "max_discount": 1000, "min_spend": 2500}
    ],
    "general": [
        {"code": "WELCOME10", "description": "Community Tips (Unverified): 10% off on your first order", "discount_pct": 10, "max_discount": 500, "min_spend": 1000},
        {"code": "SAVE50", "description": "Community Tips (Unverified): Instant ₹50 checkout coupon", "discount_flat": 50, "min_spend": 500},
        {"code": "KESTREL5", "description": "Community Tips (Unverified): 5% off", "discount_pct": 5, "max_discount": 500, "min_spend": 1000}
    ]
}

@router.get("/{store}")
async def get_store_coupons(store: str):
    import re
    live = await fetch_public_coupons(store)
    if live:
        return live
    store_key = re.sub(r"[^a-z0-9]", "", store.lower().replace(".in", "").replace(".com", "").replace("www.", ""))
    fallback = STORE_COUPONS.get(store_key, [])
    return [
        {
            **item,
            "store": store_key,
            "source": item.get("source", "Community Tips"),
            "verified": False,
            "requires_checkout_verification": True,
        }
        for item in fallback
    ]
