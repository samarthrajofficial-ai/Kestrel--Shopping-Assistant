from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
from sqlalchemy.orm import Session
from database import get_db
from services.smart_cart import smart_cart_service

router = APIRouter(tags=["Smart Cart"])

class ShareCartRequest(BaseModel):
    title: str
    goal_summary: Optional[str] = "Curated intent recommendations"
    items: List[Dict[str, Any]]

@router.post("/cart/share")
async def share_cart_endpoint(
    request: ShareCartRequest,
    req: Request,
    db: Session = Depends(get_db)
):
    client_token = req.headers.get("X-Kestrel-Client-Token")
    if not client_token or not client_token.strip():
        raise HTTPException(status_code=400, detail="X-Kestrel-Client-Token header required")
    if len(request.items) > 50:
        raise HTTPException(status_code=422, detail="A smart cart may contain at most 50 items")
    user_id = None

    cart_id = smart_cart_service.create_cart(
        title=request.title,
        goal_summary=request.goal_summary or "",
        items=request.items,
        db=db,
        creator_client_token=client_token,
        user_id=user_id
    )
    return {
        "success": True,
        "cart_id": cart_id,
        "share_url": f"/cart/{cart_id}"
    }

@router.get("/cart/{cart_id}", response_class=HTMLResponse)
async def view_cart_endpoint(cart_id: str, db: Session = Depends(get_db)):
    cart = smart_cart_service.get_cart(cart_id, db)
    if not cart:
        raise HTTPException(status_code=404, detail="Smart Cart not found or expired")
    return HTMLResponse(
        content=smart_cart_service.render_cart_html(cart),
        headers={
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src https: data:; script-src 'none';"
        }
    )
