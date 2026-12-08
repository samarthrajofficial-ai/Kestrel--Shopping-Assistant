import logging
from fastapi import APIRouter, HTTPException, Depends
from schemas import IntentParseRequest, IntentParseResponse
from services.intent import intent_service
from services.rate_limiter import rate_limiter
from models import User

logger = logging.getLogger("kestrel.intent")

router = APIRouter(tags=["Intent"])

@router.post("/parse-intent", response_model=IntentParseResponse)
async def parse_intent_endpoint(request: IntentParseRequest, user: User = Depends(rate_limiter.check_rate_limit)):
    try:
        goal, confidence, source = await intent_service.parse_intent(
            raw_text=request.raw_text,
            current_category=request.current_category or "general"
        )
        return IntentParseResponse(
            success=True,
            goal=goal,
            source=source,
            confidence=confidence
        )
    except Exception as e:
        logger.error(f"Error parsing intent: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Unable to parse shopping intent at this time. Please try again.")
