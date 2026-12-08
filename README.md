# Kestrel Shopping Assistant

Kestrel is a Chrome Manifest V3 extension paired with a FastAPI backend for intent-aware product evaluation, cross-store price comparison, review synthesis, coupon discovery, and price-drop monitoring.

## Overview

- **Browser Extension (`extension/`):**
  - **On-Page Overlay & Search Badges:** Injects compact fit indicators on supported Indian e-commerce product and search pages (`amazon.in`, `flipkart.com`, `myntra.com`, `croma.com`, `reliancedigital.in`, `vedantcomputers.com`, `mdcomputers.in`, and generic stores) using isolated DOM containers.
  - **Side Panel Workspace:** Provides a unified **Ask & Find** assistant, multi-merchant price comparison, review pros/cons summary, price history & buy/wait guidance, coupon stacking calculator, saved buying criteria, watchlist alerts, and order tracking.
  - **Local Fallback & Privacy Controls:** Includes client-side PII scrubbing, rule-based intent parsing, and a local fit-evaluation engine when the backend is offline.

- **Backend Service (`backend/`):**
  - **FastAPI API:** Exposes endpoints for intent parsing, grounded product Q&A, cross-store comparison, review/sentiment aggregation, coupon lookup, price history, smart carts, and price alerts.
  - **Storage & Caching:** Uses SQLAlchemy with SQLite by default for zero-config local runs (with PostgreSQL and Redis supported via environment configuration).
  - **Providers:** Routes LLM tasks through Groq with optional Gemini fallback, and product/price discovery through Serper and direct merchant parsers.

## Project Structure

```text
├── extension/              # Chrome Manifest V3 extension
│   ├── manifest.json
│   ├── background.js       # Service worker, context sync, message routing
│   ├── content/            # Page badge renderer and store-specific adapters
│   ├── lib/                # Fit evaluation, normalization, storage, scrubbers
│   ├── sidepanel/          # Side panel UI (HTML/CSS/JS)
│   └── options/            # Extension settings and local data controls
├── backend/                # FastAPI backend service
│   ├── main.py             # Application entrypoint, health/metrics, scheduler
│   ├── routes/             # API routers (chat, compare, intent, reviews, alerts, etc.)
│   ├── services/           # LLM, pricing, search, sentiment, analytics, smart cart
│   ├── requirements.txt
│   └── .env.example
└── start_kestrel.bat       # Windows launcher for the local backend
```

## Getting Started

### Prerequisites

- **Python 3.10+**
- **Google Chrome** (or Chromium)
- API keys for **Groq** and **Serper** (configured in `backend/.env`)

### 1. Configure and Start the Backend

Copy the example environment file and add your keys:

```powershell
copy backend\.env.example backend\.env
```

Edit `backend/.env` and set at minimum:

```env
GROQ_API_KEY=your_groq_api_key
SERPER_API_KEY=your_serper_api_key
```

Optional keys (`GEMINI_API_KEY`, `YOUTUBE_API_KEY`, `RESEND_API_KEY`) enable secondary LLM fallback, YouTube review lookup, and email alert delivery.

Start the backend server on Windows using the launcher:

```powershell
.\start_kestrel.bat
```

Or run Uvicorn directly:

```powershell
cd backend
pip install -r requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Verify the server is healthy at `http://127.0.0.1:8000/health` (API docs are available at `http://127.0.0.1:8000/docs`).

### 2. Load the Extension in Chrome

1. Open `chrome://extensions/` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` directory.
4. Open a supported store (for example `https://www.amazon.in` or `https://www.flipkart.com`) and open the Kestrel side panel.

## Known Limitations

- **Retailer bot protection & dynamic layouts:** Some third-party sites (for example WAF-protected distributors) may return HTTP 403 to automated fetches or change DOM price selectors over time.
- **Search snippet freshness:** Cross-store prices discovered via web search snippets can lag behind live retailer checkout or variant pricing until the destination page is opened.
- **Local backend dependency:** Live AI Q&A, cross-store scraping, and review synthesis require the FastAPI backend to be running; otherwise, the extension falls back to local heuristics.
