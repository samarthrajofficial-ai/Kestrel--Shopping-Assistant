import os
from pathlib import Path
from dotenv import load_dotenv

# Load .env file from backend directory if present
env_path = Path(__file__).parent / ".env"
load_dotenv(dotenv_path=env_path)

class Settings:
    PROJECT_NAME: str = "Kestrel Backend API"
    VERSION: str = "1.0.0"
    ENVIRONMENT: str = os.getenv("ENVIRONMENT", "development")
    
    # Secret Keys (kept strictly on server)
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    GROQ_API_KEY_FALLBACK: str = os.getenv("GROQ_API_KEY_FALLBACK", "")
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
    
    # Primary Model config
    GROQ_MODEL: str = os.getenv("GROQ_MODEL", "llama-3.1-8b-instant")
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-2.0-flash")
    
    # Distributed Redis & Database
    REDIS_URL: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    _raw_db: str = os.getenv("DATABASE_URL", "")
    if not _raw_db or _raw_db in ("sqlite:///./kestrel.db", "sqlite:///kestrel.db"):
        DATABASE_URL: str = f"sqlite:///{os.path.join(os.path.dirname(os.path.abspath(__file__)), 'kestrel.db').replace(os.sep, '/')}"
    else:
        DATABASE_URL: str = _raw_db

    # Real External API Keys
    SERPER_API_KEY: str = os.getenv("SERPER_API_KEY", "")
    SERPER_API_KEY_FALLBACK: str = os.getenv("SERPER_API_KEY_FALLBACK", "")
    SERPAPI_API_KEY: str = ""  # Deprecated & disabled: use SERPER_API_KEY -> SERPER_API_KEY_FALLBACK
    YOUTUBE_API_KEY: str = os.getenv("YOUTUBE_API_KEY", "")
    SEARCH_API_KEY: str = os.getenv("SEARCH_API_KEY", "")
    KEEPA_API_KEY: str = os.getenv("KEEPA_API_KEY", "")

    # Notification & Email Dispatch (Resend / SMTP)
    RESEND_API_KEY: str = os.getenv("RESEND_API_KEY", "")
    ALERT_FROM_EMAIL: str = os.getenv("ALERT_FROM_EMAIL", "alerts@kestrelshopping.com")

    # Internal Worker Monitoring Secret
    KESTREL_INTERNAL_SECRET: str = os.getenv("KESTREL_INTERNAL_SECRET", "")

    # Rate Limits (free tier)
    DAILY_LLM_LIMIT: int = int(os.getenv("DAILY_LLM_LIMIT", "15"))

    def get_groq_keys(self) -> list:
        keys = []
        for k in (self.GROQ_API_KEY, self.GROQ_API_KEY_FALLBACK):
            val = (k or "").strip()
            if val and val not in keys:
                keys.append(val)
        return keys

    def get_serper_keys(self) -> list:
        keys = []
        for k in (self.SERPER_API_KEY, self.SERPER_API_KEY_FALLBACK):
            val = (k or "").strip()
            if val and val not in keys:
                keys.append(val)
        return keys

settings = Settings()
