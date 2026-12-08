"""
SQLAlchemy 2.0 Database Models for Enterprise Scale
Supports PostgreSQL in production with connection pooling and SQLite for local development.
"""

import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    Column, String, Integer, Boolean, DateTime, Text, ForeignKey, JSON, Index
)
from sqlalchemy.orm import declarative_base, relationship

Base = declarative_base()

def utcnow():
    return datetime.now(timezone.utc)

class User(Base):
    __tablename__ = "users"

    id = Column(String(64), primary_key=True, default=lambda: f"u_{uuid.uuid4().hex[:12]}")
    client_token = Column(String(128), unique=True, index=True, nullable=False)
    email = Column(String(128), unique=True, index=True, nullable=True)
    password_hash = Column(String(256), nullable=True)
    oauth_provider = Column(String(32), nullable=True)
    oauth_id = Column(String(128), index=True, nullable=True)
    is_verified = Column(Boolean, default=False)
    tier = Column(String(16), default="FREE", nullable=False)  # FREE or PRO
    daily_requests_count = Column(Integer, default=0)
    last_request_date = Column(String(10), default="")  # YYYY-MM-DD
    created_at = Column(DateTime(timezone=True), default=utcnow)
    last_active_at = Column(DateTime(timezone=True), default=utcnow)

    goals = relationship("Goal", back_populates="user", cascade="all, delete-orphan")
    watches = relationship("PriceWatch", back_populates="user", cascade="all, delete-orphan")

class Goal(Base):
    __tablename__ = "goals"

    goal_id = Column(String(64), primary_key=True, default=lambda: f"g_{uuid.uuid4().hex[:10]}")
    user_id = Column(String(64), ForeignKey("users.id"), index=True, nullable=True)
    category = Column(String(64), nullable=False, index=True)
    raw_text_scrubbed = Column(Text, nullable=True)
    requirements = Column(JSON, default=dict)
    max_price_inr = Column(Integer, nullable=True)
    sort_by = Column(String(32), default="value")
    preferences = Column(JSON, default=dict)
    status = Column(String(32), default="ACTIVE", index=True)  # ACTIVE, PURCHASED, PURCHASED_EXTERNAL, DISMISSED, EXPIRED
    source = Column(String(32), default="USER_TEXT")
    filter_strategy = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    user = relationship("User", back_populates="goals")

class Product(Base):
    __tablename__ = "products"

    product_id = Column(String(128), primary_key=True)
    store = Column(String(64), nullable=False, index=True)
    url = Column(Text, nullable=True)
    title = Column(Text, nullable=False)
    brand = Column(String(128), nullable=True, index=True)
    category = Column(String(64), nullable=True, index=True)
    current_price = Column(Integer, nullable=False)
    mrp = Column(Integer, nullable=True)
    currency = Column(String(8), default="INR")
    specs = Column(JSON, default=dict)
    description_bullets = Column(JSON, default=list)
    seller = Column(String(128), nullable=True)
    in_stock = Column(Boolean, default=True)
    captured_at = Column(DateTime(timezone=True), default=utcnow)

    price_history = relationship("PriceHistory", back_populates="product", cascade="all, delete-orphan")

class PriceHistory(Base):
    __tablename__ = "price_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    product_id = Column(String(128), ForeignKey("products.product_id"), index=True, nullable=False)
    store = Column(String(64), nullable=False)
    price = Column(Integer, nullable=False)
    captured_at = Column(DateTime(timezone=True), default=utcnow, index=True)

    product = relationship("Product", back_populates="price_history")

    __table_args__ = (
        Index("idx_product_captured", "product_id", "captured_at"),
    )

class PriceWatch(Base):
    __tablename__ = "price_watches"

    watch_id = Column(String(64), primary_key=True, default=lambda: f"w_{uuid.uuid4().hex[:10]}")
    user_id = Column(String(64), ForeignKey("users.id"), index=True, nullable=True)
    client_token = Column(String(128), index=True, nullable=True)
    product_id = Column(String(128), index=True, nullable=False)
    store = Column(String(64), nullable=False)
    title = Column(Text, nullable=False)
    target_price = Column(Integer, nullable=False)
    last_price = Column(Integer, nullable=False)
    notify_email = Column(String(128), nullable=True)
    notify_browser = Column(Boolean, default=True)
    restock_watch = Column(Boolean, default=False)
    is_recurring = Column(Boolean, default=False)
    is_out_of_stock = Column(Boolean, default=False)
    is_active = Column(Boolean, default=True, index=True)
    is_triggered = Column(Boolean, default=False, index=True)
    last_alert_sent_at = Column(DateTime(timezone=True), nullable=True)
    last_checked_at = Column(DateTime(timezone=True), default=utcnow)
    created_at = Column(DateTime(timezone=True), default=utcnow)

    user = relationship("User", back_populates="watches")

class SmartCart(Base):
    __tablename__ = "smart_carts"

    cart_id = Column(String(64), primary_key=True)
    user_id = Column(String(64), nullable=True)
    creator_client_token = Column(String(128), index=True, nullable=True)
    title = Column(String(256), nullable=False)
    goal_summary = Column(Text, nullable=True)
    items = Column(JSON, default=list)
    created_at = Column(DateTime(timezone=True), default=utcnow)
    expires_at = Column(DateTime(timezone=True), nullable=True)
