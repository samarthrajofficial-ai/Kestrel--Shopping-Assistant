import hmac
import os
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from typing import Optional
from sqlalchemy.orm import Session
from database import get_db
from models import PriceWatch, Product
from services.alerts_worker import alerts_worker

router = APIRouter(tags=["Price Alerts"])
MAX_ACTIVE_WATCHES_PER_CLIENT = 50

class CreateWatchRequest(BaseModel):
    product_id: str
    store: str
    title: str
    target_price: int
    current_price: int
    notify_email: Optional[str] = None
    restock_watch: Optional[bool] = False
    is_recurring: Optional[bool] = False
    is_out_of_stock: Optional[bool] = False

@router.post("/watch")
async def create_watch_endpoint(
    request_data: CreateWatchRequest,
    req: Request,
    db: Session = Depends(get_db)
):
    client_token = req.headers.get("X-Kestrel-Client-Token")
    if not client_token or not client_token.strip():
        raise HTTPException(status_code=400, detail="X-Kestrel-Client-Token header required")
    if request_data.target_price <= 0 or request_data.current_price < 0:
        raise HTTPException(status_code=422, detail="Prices must be non-negative and target_price must be positive")
    user_id = None

    is_oos = bool(request_data.is_out_of_stock or request_data.restock_watch)
    product = db.query(Product).filter(Product.product_id == request_data.product_id).first()
    if product:
        product.current_price = request_data.current_price
        product.in_stock = not is_oos
        product.captured_at = datetime.now(timezone.utc)
    else:
        product = Product(
            product_id=request_data.product_id,
            store=request_data.store,
            title=request_data.title,
            current_price=request_data.current_price,
            in_stock=not is_oos,
        )
        db.add(product)

    existing_watch = db.query(PriceWatch).filter(
        PriceWatch.client_token == client_token,
        PriceWatch.product_id == request_data.product_id,
        PriceWatch.store == request_data.store,
        PriceWatch.is_active == True
    ).first()
    if existing_watch:
        existing_watch.target_price = request_data.target_price
        existing_watch.last_price = request_data.current_price
        existing_watch.is_out_of_stock = is_oos
        existing_watch.restock_watch = request_data.restock_watch or False
        existing_watch.is_recurring = request_data.is_recurring or False
        if request_data.notify_email:
            existing_watch.notify_email = request_data.notify_email
        db.commit()
        db.refresh(existing_watch)
        return {"success": True, "watch_id": existing_watch.watch_id}

    active_count = db.query(PriceWatch).filter(
        PriceWatch.client_token == client_token,
        PriceWatch.is_active == True
    ).count()
    if active_count >= MAX_ACTIVE_WATCHES_PER_CLIENT:
        raise HTTPException(status_code=429, detail=f"Maximum active price watches ({MAX_ACTIVE_WATCHES_PER_CLIENT}) reached for this client")

    watch = PriceWatch(
        product_id=request_data.product_id,
        store=request_data.store,
        title=request_data.title,
        target_price=request_data.target_price,
        last_price=request_data.current_price,
        notify_email=request_data.notify_email,
        restock_watch=request_data.restock_watch or False,
        is_recurring=request_data.is_recurring or False,
        is_out_of_stock=is_oos,
        client_token=client_token,
        user_id=user_id
    )
    db.add(watch)
    db.commit()
    db.refresh(watch)
    return {"success": True, "watch_id": watch.watch_id}

@router.get("/watch/check")
async def trigger_alerts_check_endpoint(
    req: Request,
    db: Session = Depends(get_db)
):
    """Internal service monitor endpoint protected by X-Kestrel-Internal-Secret."""
    internal_key = req.headers.get("X-Kestrel-Internal-Secret")
    expected = os.getenv("KESTREL_INTERNAL_SECRET")
    if not expected or not internal_key or not hmac.compare_digest(internal_key, expected):
        raise HTTPException(status_code=403, detail="Forbidden: Valid internal monitoring secret required")

    triggered = alerts_worker.process_price_watches(db)
    return {"processed": True, "triggered_count": len(triggered), "alerts": triggered}

@router.get("/watch/alerts")
async def get_client_alerts_endpoint(
    req: Request,
    db: Session = Depends(get_db)
):
    """Retrieves triggered price-drop alerts for the extension to display native desktop notifications."""
    client_token = req.headers.get("X-Kestrel-Client-Token")
    if not client_token:
        raise HTTPException(status_code=400, detail="X-Kestrel-Client-Token required")

    watches = db.query(PriceWatch).filter(
        PriceWatch.client_token == client_token,
        PriceWatch.is_triggered == True
    ).all()

    alerts = []
    for w in watches:
        alerts.append({
            "watch_id": w.watch_id,
            "product_id": w.product_id,
            "title": w.title,
            "store": w.store,
            "target_price": w.target_price,
            "last_price": w.last_price,
            "is_out_of_stock": getattr(w, "is_out_of_stock", False),
            "last_alert_sent_at": w.last_alert_sent_at.isoformat() if getattr(w, "last_alert_sent_at", None) else None
        })
    return {"alerts": alerts}

@router.delete("/watch/{watch_id}")
async def delete_watch_endpoint(
    watch_id: str,
    req: Request,
    product_id: Optional[str] = None,
    store: Optional[str] = None,
    db: Session = Depends(get_db)
):
    """Deletes price watch. Requires caller to be the verified creator via client_token or JWT.
    Also falls back to matching (client_token, product_id[, store]) if a local watch_id was sent."""
    client_token = req.headers.get("X-Kestrel-Client-Token")
    user_id = None

    watch = db.query(PriceWatch).filter(PriceWatch.watch_id == watch_id).first()
    if not watch and client_token:
        lookup_pid = product_id or watch_id
        q = db.query(PriceWatch).filter(
            PriceWatch.client_token == client_token,
            PriceWatch.product_id == lookup_pid
        )
        if store:
            q = q.filter(PriceWatch.store == store)
        watch = q.first()
    if not watch:
        raise HTTPException(status_code=404, detail="Watch not found")

    is_owner = False
    if watch.client_token and client_token and watch.client_token == client_token:
        is_owner = True
    elif watch.user_id and user_id and watch.user_id == user_id:
        is_owner = True

    if not is_owner:
        raise HTTPException(status_code=403, detail="Forbidden: You do not have permission to delete this price watch")

    db.delete(watch)
    db.commit()
    return {"success": True, "deleted": watch_id}
