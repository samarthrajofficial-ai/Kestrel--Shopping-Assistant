from fastapi import APIRouter
from typing import Dict, Any, List

router = APIRouter(tags=["Store Selectors & Active Coupons"])

STORE_SELECTORS: Dict[str, Dict[str, Any]] = {
    "amazon": {
        "title": ["#productTitle", "h1.a-size-large"],
        "price": [".a-price .a-price-whole", "#priceblock_ourprice", "#priceblock_dealprice", ".priceToPay"],
        "mrp": [".a-text-price .a-offscreen", ".basisPrice .a-offscreen"],
        "insertion_point": ["#corePriceDisplay_desktop_feature_div", "#apex_desktop", "#price"],
        "specs_table": ["#productDetails_techSpec_section_1 tr", "#prodDetails tr"],
        "reviews": ["[data-hook='review']"]
    },
    "flipkart": {
        "title": [".B_NuCI", ".VU-ZEz", "h1 span"],
        "price": ["._30jeq3", ".Nx9bqj", "._16Jk6d"],
        "mrp": ["._3I9_wc", ".yRaY8j", "._2p6HMp"],
        "insertion_point": ["._30jeq3", ".Nx9bqj", "._2c2244"],
        "specs_table": ["._1sKcOP", "._14cfVK", ".row"],
        "reviews": ["._2wzgFH", ".EPCmJX"]
    },
    "mdcomputers": {
        "title": [".product-title", "h1"],
        "price": [".price-new", ".price"],
        "mrp": [".price-old"],
        "insertion_point": [".price-group"],
        "specs_table": [".table-striped tr"],
        "reviews": []
    },
    "croma": {
        "title": ["h1.product-title", "h1[class*='title' i]", "h1"],
        "price": ["#pdp-product-price", "[data-testid='new-price']", ".new-price .amount", ".pdp-price-info .amount", ".cp-price .amount", "span.amount"],
        "mrp": ["#old-price", ".old-price .amount", ".old-price", "[class*='mrp' i]"],
        "insertion_point": [".pdp-price-info", ".cp-price", "h1"],
        "specs_table": [".cp-specification tr", "table tr"],
        "reviews": []
    },
    "reliancedigital": {
        "title": [".pdp__title", "h1[class*='title' i]", "h1"],
        "price": [".pdp__offerPrice", "[data-testid='price']", "span[class*='Price' i]"],
        "mrp": [".pdp__mrpPrice", "[class*='mrp' i]"],
        "insertion_point": [".pdp__priceSection", "h1"],
        "specs_table": [".pdp__tab-info tr", "table tr"],
        "reviews": []
    }
}

STORE_COUPONS: Dict[str, List[Dict[str, Any]]] = {
    "amazon": [
        {"code": "AMZWELCOME10", "discount_percentage": 10, "max_discount": 1000, "min_cart": 2000, "description": "Community Shared: 10% off on electronics", "source": "Community Shared"},
        {"code": "FESTIVE500", "discount_flat": 500, "min_cart": 5000, "description": "Community Shared: Flat ₹500 off during festive shopping", "source": "Community Shared"},
        {"code": "SAVE100", "discount_flat": 100, "min_cart": 1000, "description": "Community Shared: Instant ₹100 cart discount", "source": "Community Shared"}
    ],
    "flipkart": [
        {"code": "FLIPKART500", "discount_flat": 500, "min_cart": 4999, "description": "Community Shared: ₹500 instant discount on electronics", "source": "Community Shared"},
        {"code": "SUPERCOIN100", "discount_flat": 100, "min_cart": 1500, "description": "Community Shared: ₹100 discount using SuperCoins", "source": "Community Shared"},
        {"code": "BIGSAVING10", "discount_percentage": 10, "max_discount": 1500, "min_cart": 3000, "description": "Community Shared: 10% discount on cart value", "source": "Community Shared"}
    ],
    "croma": [
        {"code": "CRNEWELEC", "discount_flat": 750, "min_cart": 7000, "description": "Community Shared: Flat ₹750 off on appliances", "source": "Community Shared"},
        {"code": "CROMA500", "discount_flat": 500, "min_cart": 5000, "description": "Community Shared: ₹500 instant store coupon", "source": "Community Shared"}
    ],
    "mdcomputers": [
        {"code": "BUILDPC500", "discount_flat": 500, "min_cart": 15000, "description": "Community Shared: ₹500 off on custom PC rigs", "source": "Community Shared"},
        {"code": "MDFREESHIP", "discount_flat": 250, "min_cart": 5000, "description": "Community Shared: Free insured component shipping", "source": "Community Shared"}
    ]
}

@router.get("/selectors/{store}")
async def get_store_selectors(store: str):
    clean = store.lower().replace(".in", "").replace(".com", "").replace("www.", "")
    return STORE_SELECTORS.get(clean, {})
