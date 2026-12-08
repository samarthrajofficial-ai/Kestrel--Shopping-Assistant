from typing import Optional
from fastapi import APIRouter, Query, Depends, HTTPException
from services.price_analytics import price_analytics
from services.rate_limiter import rate_limiter
from models import User

router = APIRouter(tags=["Price Analytics"])

@router.get("/price-history/{product_id}")
async def get_price_history_endpoint(
    product_id: str,
    current_price: int = Query(default=35000),
    days: int = Query(default=90),
    store: Optional[str] = Query(default="amazon.in"),
    title: Optional[str] = Query(default=None),
    demo: bool = Query(default=False),
    user: User = Depends(rate_limiter.check_rate_limit)
):
    if current_price <= 0 or days < 1 or days > 365:
        raise HTTPException(status_code=422, detail="current_price must be positive and days must be between 1 and 365")
    return price_analytics.get_price_history(product_id, current_price, days, store=store, title=title, demo=demo)

@router.get("/buy-vs-wait/{product_id}")
async def get_buy_vs_wait_endpoint(
    product_id: str,
    current_price: int = Query(default=35000),
    price: Optional[int] = Query(default=None),
    category: str = Query(default="general"),
    user: User = Depends(rate_limiter.check_rate_limit)
):
    effective_price = price if price is not None else current_price
    if effective_price <= 0:
        raise HTTPException(status_code=422, detail="current_price must be positive")
    return price_analytics.predict_buy_vs_wait(product_id, effective_price, category)
