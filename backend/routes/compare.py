import inspect
from fastapi import APIRouter, Depends, HTTPException
from schemas import CompareRequest, CompareResponse
from services.pricing import pricing_service
from services.rate_limiter import rate_limiter
from models import User

router = APIRouter(tags=["Compare"])

@router.post("/compare", response_model=CompareResponse)
async def compare_endpoint(request: CompareRequest, user: User = Depends(rate_limiter.check_rate_limit)):
    if request.price <= 0:
        raise HTTPException(status_code=422, detail="price must be positive")
    res = pricing_service.compare_cross_store(
        title=request.title,
        price=request.price,
        current_store=request.store or request.current_store or "amazon.in"
    )
    if inspect.isawaitable(res):
        return await res
    return res
