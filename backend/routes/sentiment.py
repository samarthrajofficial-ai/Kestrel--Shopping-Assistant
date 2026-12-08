from fastapi import APIRouter, Depends
from pydantic import BaseModel
from services.sentiment import sentiment_service
from services.rate_limiter import rate_limiter
from models import User

router = APIRouter(tags=["Off-Site Sentiment"])

class SentimentRequest(BaseModel):
    title: str
    category: str = "general"

@router.post("/sentiment")
async def get_sentiment_endpoint(request: SentimentRequest, user: User = Depends(rate_limiter.check_rate_limit)):
    return await sentiment_service.analyze_sentiment(request.title, request.category)
