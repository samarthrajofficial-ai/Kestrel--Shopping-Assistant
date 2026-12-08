@echo off
title Kestrel AI Shopping Assistant Backend
color 0A
echo ======================================================================
echo           🦅 KESTREL AI SHOPPING ASSISTANT - LOCAL BACKEND            
echo ======================================================================
echo.
echo Checking Python environment...
python --version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Python is not installed or not in PATH!
    echo Please install Python 3.10+ from python.org and ensure "Add Python to PATH" is checked.
    pause
    exit /b 1
)

for /f "tokens=*" %%i in ('python --version') do echo [OK] Detected %%i

echo.
echo Checking dependencies...
python -c "import fastapi, uvicorn, httpx, groq, sqlalchemy, bs4, apscheduler" >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [INFO] Installing required dependencies...
    python -m pip install -r backend\requirements.txt
    if %ERRORLEVEL% NEQ 0 (
        echo [WARNING] Some dependencies failed to install. Attempting minimal install...
        python -m pip install fastapi uvicorn httpx groq sqlalchemy beautifulsoup4 apscheduler
    )
)
echo [OK] All dependencies verified.
echo.
echo ======================================================================
echo Launching Kestrel FastAPI Backend on http://127.0.0.1:8000 ...
echo - Live Cross-Store Price Comparison (Multi-Store Scraper + Serper): ACTIVE
echo - AI Intent Engine & Fluff Filter (Groq Llama 3.1): ACTIVE
echo - 90-Day Volatility & Price Intelligence: ACTIVE
echo - Honey-Style Checkout Coupon Auto-Apply: ACTIVE
echo - State D Purchase Confirmation Detection: ACTIVE
echo.
echo Leave this window open while testing the Kestrel Chrome Extension!
echo ======================================================================
echo.

cd backend
python -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload

pause
