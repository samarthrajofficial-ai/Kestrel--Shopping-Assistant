import html
import secrets
from datetime import datetime, timedelta, timezone
from typing import Dict, Any, List, Optional
from sqlalchemy.orm import Session
from models import SmartCart

class SmartCartService:
    @staticmethod
    def create_cart(
        title: str,
        goal_summary: str,
        items: List[Dict[str, Any]],
        db: Session,
        creator_client_token: Optional[str] = None,
        user_id: Optional[str] = None
    ) -> str:
        # High-entropy cryptographically secure token
        cart_id = f"sc_{secrets.token_urlsafe(16)}"
        cart = SmartCart(
            cart_id=cart_id,
            title=title,
            goal_summary=goal_summary,
            items=items,
            creator_client_token=creator_client_token,
            user_id=user_id,
            expires_at=datetime.now(timezone.utc) + timedelta(days=30),
        )
        db.add(cart)
        db.commit()
        return cart_id

    @staticmethod
    def get_cart(cart_id: str, db: Session) -> Optional[SmartCart]:
        cart = db.query(SmartCart).filter(SmartCart.cart_id == cart_id).first()
        if cart and cart.expires_at:
            expiry = cart.expires_at
            if expiry.tzinfo is None:
                expiry = expiry.replace(tzinfo=timezone.utc)
            if expiry <= datetime.now(timezone.utc):
                return None
        return cart

    @staticmethod
    def render_cart_html(cart: SmartCart) -> str:
        """
        Renders public, responsive Smart Cart web dashboard with strict XSS sanitization
        and Content-Security-Policy header/meta enforcement.
        """
        escaped_title = html.escape(cart.title or "Smart Cart")
        escaped_summary = html.escape(cart.goal_summary or "Curated intent recommendations")

        items_html = ""
        for item in (cart.items or []):
            fit_status = item.get("fit_status", "green")
            badge_color = "#10b981" if fit_status == "green" else "#f59e0b" if fit_status == "yellow" else "#ef4444"

            item_title = html.escape(str(item.get('title', 'Product')))
            item_reason = html.escape(str(item.get('reason', '')))
            item_store = html.escape(str(item.get('store', 'Store')))

            # Validate URL protocol strictly to prevent javascript: or data: XSS payloads
            raw_url = str(item.get("url", "#")).strip()
            safe_url = raw_url if raw_url.startswith(("https://", "http://")) else "#"
            safe_url_attr = html.escape(safe_url, quote=True)

            try:
                price_num = int(item.get('price', 0))
                price_display = f"₹{price_num:,}"
            except (ValueError, TypeError):
                price_display = "₹0"

            items_html += f"""
            <div style="background:#fff; border:1px solid #e5e7eb; border-left:4px solid {badge_color}; border-radius:8px; padding:16px; margin-bottom:12px; display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <h3 style="font-size:15px; margin:0 0 6px 0; color:#111827;">{item_title}</h3>
                    <div style="font-size:13px; color:#4b5563; margin-bottom:4px;">{item_reason}</div>
                    <span style="font-size:11px; font-weight:700; background:#f3f4f6; padding:2px 8px; border-radius:9999px; text-transform:uppercase;">{item_store}</span>
                </div>
                <div style="text-align:right; flex-shrink:0; margin-left:12px;">
                    <div style="font-size:18px; font-weight:700; color:#111827; margin-bottom:6px;">{price_display}</div>
                    <a href="{safe_url_attr}" target="_blank" rel="noopener noreferrer" style="background:#2563eb; color:white; padding:6px 14px; border-radius:6px; text-decoration:none; font-size:12px; font-weight:600; display:inline-block; white-space:nowrap;">Go to Deal →</a>
                </div>
            </div>
            """

        return f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src https: data:; script-src 'none';">
    <title>Kestrel Smart Cart - {escaped_title}</title>
    <style>
        body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#f9fafb; margin:0; padding:20px; color:#111827; }}
        .container {{ max-width: 680px; margin: 0 auto; }}
        .header {{ background:#1e293b; color:white; padding:20px; border-radius:10px; margin-bottom:20px; }}
        .brand {{ display:flex; align-items:center; gap:8px; font-size:14px; font-weight:700; }}
        .badge {{ background:#2563eb; color:white; padding:2px 6px; border-radius:4px; font-size:11px; }}
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <div class="brand"><span class="badge">K</span> Kestrel Smart Cart</div>
            <h1 style="font-size:20px; margin:8px 0 4px 0;">{escaped_title}</h1>
            <p style="font-size:13px; color:#94a3b8; margin:0;">Goal: {escaped_summary}</p>
        </div>
        <div>
            {items_html if items_html else '<p style="text-align:center; color:#6b7280;">No products in this cart.</p>'}
        </div>
        <p style="text-align:center; font-size:12px; color:#9ca3af; margin-top:24px;">Powered by Kestrel Shopping Assistant. Recommendations ranked by goal match, not commission.</p>
    </div>
</body>
</html>
"""

smart_cart_service = SmartCartService()
