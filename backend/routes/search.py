import inspect
from fastapi import APIRouter, Depends
from typing import List, Dict, Any
from schemas import GoalRecord
from services.search import search_service
from services.rate_limiter import rate_limiter
from models import User

router = APIRouter(tags=["Search"])

@router.post("/search", response_model=List[Dict[str, Any]])
async def search_endpoint(goal: GoalRecord, user: User = Depends(rate_limiter.check_rate_limit)):
    res = search_service.search_and_rank(goal)
    if inspect.isawaitable(res):
        return await res
    return res
