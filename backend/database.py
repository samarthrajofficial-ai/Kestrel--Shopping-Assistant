import logging
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from models import Base

from config import settings

logger = logging.getLogger("kestrel.database")

# Database URL: PostgreSQL in production, SQLite for local dev
DATABASE_URL = settings.DATABASE_URL

# Handle SQLite vs PostgreSQL engine arguments
is_sqlite = DATABASE_URL.startswith("sqlite")

connect_args = {"check_same_thread": False, "timeout": 15} if is_sqlite else {}
pool_kwargs = {} if is_sqlite else {
    "pool_size": 20,
    "max_overflow": 40,
    "pool_recycle": 3600,
    "pool_pre_ping": True
}

engine = create_engine(
    DATABASE_URL,
    connect_args=connect_args,
    **pool_kwargs
)

# Concurrency Hardening for SQLite: WAL Mode & Busy Timeout
if is_sqlite:
    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA busy_timeout=5000;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

def init_db():
    """Creates database schema if not already present."""
    Base.metadata.create_all(bind=engine)
    # Lightweight auto-migration for SQLite development databases
    if is_sqlite:
        with engine.connect() as conn:
            from sqlalchemy import text
            for col_sql in [
                "ALTER TABLE price_watches ADD COLUMN client_token VARCHAR(128)",
                "ALTER TABLE price_watches ADD COLUMN is_triggered BOOLEAN DEFAULT 0",
                "ALTER TABLE price_watches ADD COLUMN last_alert_sent_at DATETIME",
                "ALTER TABLE price_watches ADD COLUMN is_recurring BOOLEAN DEFAULT 0",
                "ALTER TABLE price_watches ADD COLUMN is_out_of_stock BOOLEAN DEFAULT 0",
                "ALTER TABLE smart_carts ADD COLUMN creator_client_token VARCHAR(128)",
                "ALTER TABLE smart_carts ADD COLUMN expires_at DATETIME",
            ]:
                try:
                    conn.execute(text(col_sql))
                    conn.commit()
                except Exception as exc:
                    # Existing columns are expected on subsequent startups;
                    # retain a diagnostic for other migration failures.
                    if "duplicate column name" not in str(exc).lower():
                        logger.warning("SQLite compatibility migration failed: %s", exc)

def get_db():
    """FastAPI Dependency for database session management with auto-cleanup."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
