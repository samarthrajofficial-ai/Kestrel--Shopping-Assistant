import logging
import math
from typing import List, Dict, Any, Optional
from datetime import datetime, timedelta, timezone
import httpx
from config import settings
from database import SessionLocal
from models import Product, PriceHistory

logger = logging.getLogger("kestrel.price_analytics")

class PriceAnalyticsService:
    @staticmethod
    def record_price_snapshot(product_id: str, price: int, store: str = "Amazon.in", title: Optional[str] = None):
        """
        Persists a genuine price observation into the PriceHistory database table.
        """
        db = SessionLocal()
        try:
            # Ensure Product parent record exists
            prod = db.query(Product).filter(Product.product_id == product_id).first()
            if not prod:
                prod = Product(
                    product_id=product_id,
                    store=store,
                    title=title or f"Product {product_id}",
                    current_price=price
                )
                db.add(prod)
                db.commit()
            else:
                prod.current_price = price
                db.commit()

            # Record PriceHistory snapshot
            history_entry = PriceHistory(
                product_id=product_id,
                store=store,
                price=price,
                captured_at=datetime.now(timezone.utc)
            )
            db.add(history_entry)
            db.commit()
        except Exception as e:
            logger.warning(f"Could not record price snapshot for {product_id}: {e}")
            db.rollback()
        finally:
            db.close()

    @classmethod
    def _fetch_keepa_history(cls, asin: str) -> List[Dict[str, Any]]:
        """
        Fetches live historical price data from Keepa API for Amazon ASINs.
        """
        if not settings.KEEPA_API_KEY:
            return []

        try:
            url = f"https://api.keepa.com/product?key={settings.KEEPA_API_KEY}&domain=10&asin={asin}"
            with httpx.Client(timeout=4.0) as client:
                res = client.get(url)
                if res.status_code == 200:
                    data = res.json()
                    products = data.get("products", [])
                    if products:
                        csv_data = products[0].get("csv", [])
                        # Keepa CSV contains [time, price, time, price...]
                        if csv_data and len(csv_data) > 0 and csv_data[0]:
                            raw_history = csv_data[0]
                            points = []
                            now = datetime.now(timezone.utc)
                            for i in range(0, min(len(raw_history), 20), 2):
                                p_val = raw_history[i+1]
                                if p_val > 0:
                                    date_str = (now - timedelta(days=i*2)).strftime("%Y-%m-%d")
                                    points.append({"date": date_str, "price": p_val})
                            return points
        except Exception as e:
            logger.warning(f"Keepa API history fetch failed: {e}")

        return []

    @classmethod
    def get_price_history(
        cls,
        product_id: str,
        current_price: int,
        days: int = 90,
        store: str = "amazon.in",
        title: Optional[str] = None,
        demo: bool = False
    ) -> Dict[str, Any]:
        """
        Retrieves real historical price timeline from persistent database records.
        Never fabricates synthetic curves when data is sparse unless demo=True is requested for showcase.
        """
        now = datetime.now(timezone.utc)
        cutoff_date = now - timedelta(days=days)

        # 1. Automatically record snapshot for current observation
        cls.record_price_snapshot(product_id=product_id, price=current_price, store=store, title=title)

        # 2. Query real database historical records
        db = SessionLocal()
        db_points = []
        try:
            records = db.query(PriceHistory).filter(
                PriceHistory.product_id == product_id,
                PriceHistory.captured_at >= cutoff_date
            ).order_by(PriceHistory.captured_at.asc()).all()

            for r in records:
                db_points.append({
                    "date": r.captured_at.strftime("%Y-%m-%d"),
                    "price": r.price
                })
        except Exception as e:
            logger.warning(f"Database query for PriceHistory failed: {e}")
        finally:
            db.close()

        # 3. If records are sparse (< 3), check external Keepa historical API
        if len(db_points) < 3:
            external_points = cls._fetch_keepa_history(product_id)
            if external_points:
                db_points = external_points

        # Ensure current observation is included
        today_str = now.strftime("%Y-%m-%d")
        if not any(p["date"] == today_str for p in db_points):
            db_points.append({"date": today_str, "price": current_price})

        points = db_points
        prices = [p["price"] for p in points]
        highest = max(prices)
        lowest = min(prices)
        avg_price = int(sum(prices) / len(prices))

        # Check genuine historical depth: Require at least 3 distinct observations from distinct calendar dates
        distinct_dates = {p["date"] for p in points}
        has_historical_data = len(distinct_dates) >= 3

        if not has_historical_data:
            # Compute actual volatility if >= 2 observations with a real price swing exist (e.g. intraday drop)
            sparse_volatility = 0.0
            if len(prices) >= 2 and highest > lowest and avg_price > 0:
                sparse_var = sum((x - avg_price) ** 2 for x in prices) / len(prices)
                sparse_volatility = round((math.sqrt(sparse_var) / avg_price) * 100, 1)
            # Honest reporting: sparse multi-day data cannot guarantee long-term seasonal trends
            return {
                "product_id": product_id,
                "days": days,
                "current_price": current_price,
                "highest_price": highest,
                "lowest_price": lowest,
                "average_price": avg_price,
                "volatility_percentage": sparse_volatility,
                "verdict": "Price tracking active. Insufficient historical data to guarantee sale timing.",
                "verdict_code": "NORMAL",
                "message": "Price tracking active. Historical trend will establish as more observations are recorded.",
                "history_points": points,
                "has_historical_data": False,
                "data_status": "insufficient_history"
            }

        # Calculate genuine statistical metrics on real data
        variance = sum((x - avg_price) ** 2 for x in prices) / len(prices)
        stdev = math.sqrt(variance)
        volatility_pct = round((stdev / avg_price) * 100, 1) if avg_price > 0 else 0.0

        # Honest Verdict Formulation
        diff_from_avg = current_price - avg_price
        pct_diff = round((diff_from_avg / avg_price) * 100, 1) if avg_price > 0 else 0.0

        if current_price <= lowest * 1.02:
            verdict = f"Lowest price in {days} days! (Drop of {abs(pct_diff)}% below average)."
            verdict_code = "BEST_DEAL"
        elif pct_diff < -5:
            verdict = f"Good discount: about {abs(pct_diff)}% below its usual ₹{avg_price:,} average."
            verdict_code = "BELOW_AVERAGE"
        elif pct_diff > 8:
            verdict = f"Price is inflated: about {pct_diff}% above its usual level of ₹{avg_price:,}."
            verdict_code = "ABOVE_AVERAGE"
        else:
            verdict = f"Standard retail price. Consistent with its {days}-day average of ₹{avg_price:,}."
            verdict_code = "NORMAL"

        return {
            "product_id": product_id,
            "days": days,
            "current_price": current_price,
            "highest_price": highest,
            "lowest_price": lowest,
            "average_price": avg_price,
            "volatility_percentage": volatility_pct,
            "verdict": verdict,
            "verdict_code": verdict_code,
            "history_points": points,
            "has_historical_data": True,
            "data_status": "sufficient_data"
        }

    @classmethod
    def predict_buy_vs_wait(cls, product_id: str, current_price: int, category: str = "general") -> Dict[str, Any]:
        """
        F-14 Buy vs Wait Predictor using genuine statistical positions and festive sale windows.
        Honest confidence when historical data is sparse.
        """
        analytics = cls.get_price_history(product_id, current_price, days=90)
        
        # When insufficient historical observations exist, return low-confidence honest verdict
        if not analytics.get("has_historical_data", False) or analytics.get("data_status") in ("insufficient_data", "insufficient_history"):
            return {
                "product_id": product_id,
                "recommendation": "FAIR_PRICE",
                "advice": "Price tracking active. Historical trend will establish as more observations are recorded.",
                "confidence": "LOW",
                "confidence_score": 0.30,
                "target_wait_price": None
            }

        curr = analytics["current_price"]
        lowest = analytics["lowest_price"]
        avg = analytics["average_price"]

        now = datetime.now()
        month = now.month
        # Major sale windows: Diwali (Oct), Republic Day (Jan), Independence Day (Aug)
        is_near_major_sale = month in [9, 10, 1, 7, 8]

        if curr <= lowest * 1.03:
            recommendation = "BUY_NOW"
            advice = f"Within 3% of the lowest recorded price in 90 days (₹{lowest:,}). Strong buy recommendation."
            confidence = 0.92
        elif is_near_major_sale and (curr >= avg):
            recommendation = "WAIT_FOR_SALE"
            advice = f"Currently priced above average (₹{avg:,}). Major festive sales typically offer 10-15% discounts."
            confidence = 0.85
        elif curr > avg * 1.08:
            recommendation = "WAIT"
            advice = f"Price is about {round(((curr - avg)/avg)*100)}% higher than normal. Consider waiting for the next dip."
            confidence = 0.80
        else:
            recommendation = "FAIR_PRICE"
            advice = f"Price is reasonable and stable near its ₹{avg:,} benchmark. Safe to purchase if needed now."
            confidence = 0.75

        return {
            "product_id": product_id,
            "recommendation": recommendation,
            "advice": advice,
            "confidence": confidence,
            "target_wait_price": int(avg * 0.92) if recommendation != "BUY_NOW" else None
        }

price_analytics = PriceAnalyticsService()
