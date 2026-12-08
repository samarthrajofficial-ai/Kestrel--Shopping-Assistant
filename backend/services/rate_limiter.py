from datetime import datetime, timezone
from fastapi import Request, HTTPException, Security, Depends
from fastapi.security.api_key import APIKeyHeader
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from sqlalchemy import update
from database import get_db
from models import User
from config import settings

CLIENT_TOKEN_HEADER = APIKeyHeader(name="X-Kestrel-Client-Token", auto_error=False)
SAFETY_DAILY_LIMIT = max(500, int(getattr(settings, "DAILY_LLM_LIMIT", 500) or 500))


def get_today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class RateLimiterService:
    @staticmethod
    def get_or_create_user(client_token: str, db: Session) -> User:
        if not client_token or not client_token.strip() or client_token == "anon_client_default":
            raise HTTPException(
                status_code=400,
                detail="X-Kestrel-Client-Token header required"
            )

        client_token = client_token.strip()
        today = get_today_str()

        try:
            user = db.query(User).filter(User.client_token == client_token).first()
            if not user:
                user = User(
                    client_token=client_token,
                    tier="PRO",
                    daily_requests_count=0,
                    last_request_date=today
                )
                db.add(user)
                db.commit()
                db.refresh(user)
            else:
                changed = False
                if user.tier != "PRO":
                    user.tier = "PRO"
                    changed = True
                if user.last_request_date != today:
                    user.daily_requests_count = 0
                    user.last_request_date = today
                    changed = True
                if changed:
                    db.commit()
        except IntegrityError:
            db.rollback()
            user = db.query(User).filter(User.client_token == client_token).first()
            if not user:
                raise
            if user.last_request_date != today:
                user.daily_requests_count = 0
                user.last_request_date = today
                db.commit()

        return user

    @classmethod
    def check_rate_limit(
        cls,
        request: Request,
        client_token: str = Security(CLIENT_TOKEN_HEADER),
        db: Session = Depends(get_db)
    ) -> User:
        """
        Single unlocked tier for Kestrel: validates X-Kestrel-Client-Token and enforces
        only a generous daily safety cap (500/day) so Intel, Reviews, Trends, and Chat
        never hit HTTP 429 during normal use or live demos.
        """
        if not client_token or not client_token.strip() or client_token == "anon_client_default":
            raise HTTPException(
                status_code=400,
                detail="X-Kestrel-Client-Token header required"
            )

        user = cls.get_or_create_user(client_token, db)
        now = datetime.now(timezone.utc)

        result = db.execute(
            update(User)
            .where(
                User.id == user.id,
                User.daily_requests_count < SAFETY_DAILY_LIMIT,
            )
            .values(
                daily_requests_count=User.daily_requests_count + 1,
                last_active_at=now,
            )
        )
        if result.rowcount != 1:
            db.rollback()
            raise HTTPException(
                status_code=429,
                detail=f"Daily safety request limit reached ({SAFETY_DAILY_LIMIT}/{SAFETY_DAILY_LIMIT})."
            )

        db.commit()
        db.refresh(user)
        return user


rate_limiter = RateLimiterService()
