from typing import Optional, List, Dict, Any, Union
from pydantic import BaseModel, Field

class GoalRequirements(BaseModel):
    use_cases: Optional[List[str]] = Field(default_factory=list)
    min_cpu: Optional[str] = None
    min_ram_gb: Optional[Union[int, str]] = None
    gpu_required: Optional[bool] = False
    resolution: Optional[str] = None
    reference_product: Optional[str] = None
    reference_specs: Optional[Dict[str, Any]] = None

class GoalRecord(BaseModel):
    goal_id: str
    category: str
    raw_text_scrubbed: Optional[str] = None
    requirements: Optional[GoalRequirements] = Field(default_factory=GoalRequirements)
    max_price_inr: Optional[int] = None
    sort_by: Optional[str] = "value"
    preferences: Optional[Dict[str, Any]] = Field(default_factory=dict)
    status: str = "ACTIVE"
    source: str = "USER_TEXT"
    filter_strategy: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    expires_at: Optional[str] = None

class ProductReview(BaseModel):
    rating: Optional[float] = 5.0
    text: str

class ParsedProductRecord(BaseModel):
    product_id: str
    store: str
    url: Optional[str] = None
    title: str
    brand: Optional[str] = None
    price: int
    mrp: Optional[int] = None
    currency: str = "INR"
    specs: Optional[Dict[str, Any]] = Field(default_factory=dict)
    description_bullets: Optional[List[str]] = Field(default_factory=list)
    reviews: Optional[List[ProductReview]] = Field(default_factory=list)
    seller: Optional[str] = None
    return_policy: Optional[str] = None
    warranty: Optional[str] = None
    in_stock: Optional[bool] = True
    captured_at: Optional[str] = None

class IntentParseRequest(BaseModel):
    raw_text: str
    current_category: Optional[str] = "general"

class IntentParseResponse(BaseModel):
    success: bool
    goal: GoalRecord
    source: str
    confidence: float

class ChatRequest(BaseModel):
    question: str
    product: Optional[ParsedProductRecord] = None
    goal: Optional[GoalRecord] = None
    mode: Optional[str] = "page"
    history: Optional[List[Dict[str, str]]] = Field(default_factory=list)
    search_reference: Optional[Dict[str, Any]] = None
    active_search_query: Optional[str] = None

class ChatResponse(BaseModel):
    answer: str
    confidence: Optional[float] = 0.95
    sources: Optional[List[str]] = Field(default_factory=list)
    products: Optional[List[Dict[str, Any]]] = Field(default_factory=list)

class CompareRequest(BaseModel):
    product_id: Optional[str] = None
    title: str
    price: int
    store: Optional[str] = None
    current_store: Optional[str] = None

class CrossStoreMatch(BaseModel):
    store: str
    price: int
    cheaperBy: int
    url: str
    is_sample: bool = False
    is_live: bool = True
    is_search_url: bool = False

class CompareResponse(BaseModel):
    matches: List[CrossStoreMatch]
    best_deal: Optional[CrossStoreMatch] = None

class ReviewSummaryRequest(BaseModel):
    product: ParsedProductRecord

class ReviewSummaryResponse(BaseModel):
    pros: List[str]
    cons: List[str]
    frequent_complaints: List[str]
    verdict: str
    analysis_type: str = "customer_reviews"  # "customer_reviews" | "specification_analysis" | "insufficient_data"
    review_count: int = 0
