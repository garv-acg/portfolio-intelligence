from __future__ import annotations

import csv
import io
import json
import os
from datetime import date, timedelta
from pathlib import Path

import yfinance as yf
from dotenv import load_dotenv

# The backup sources read their keys from .env. The pipeline asks for earnings
# before anything else has loaded it, so load it here.
load_dotenv(Path(__file__).resolve().parents[2] / ".env")


def _fetch_av_earnings(tickers: list[str], days_ahead: int) -> list[dict]:
    """Fetch upcoming earnings from Alpha Vantage earnings calendar CSV."""
    try:
        import requests
        key = os.getenv("ALPHAVANTAGE_API_KEY", "").strip()
        if not key:
            return []
        url = f"https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&horizon=3month&apikey={key}"
        r = requests.get(url, timeout=15, headers={"User-Agent": "Mozilla/5.0"})
        if r.status_code != 200:
            return []
        ticker_set = {t.upper() for t in tickers}
        today = date.today()
        end = today + timedelta(days=days_ahead)
        events = []
        reader = csv.DictReader(io.StringIO(r.text))
        for row in reader:
            sym = str(row.get("symbol", "")).upper()
            if sym not in ticker_set:
                continue
            d_str = str(row.get("reportDate", ""))[:10]
            try:
                d = date.fromisoformat(d_str)
                if today <= d <= end:
                    events.append({"ticker": sym, "date": d_str, "source": "Alpha Vantage"})
            except Exception:
                continue
        return events
    except Exception:
        return []


def _fetch_fmp_earnings(tickers: list[str], days_ahead: int) -> list[dict]:
    """Next report date per ticker from FMP. The free plan covers only some tickers."""
    key = os.getenv("FMP_API_KEY", "").strip()
    if not key:
        return []
    import requests
    today = date.today()
    end = today + timedelta(days=days_ahead)
    events = []
    for ticker in tickers:
        try:
            r = requests.get("https://financialmodelingprep.com/stable/earnings",
                             params={"symbol": ticker, "limit": 4, "apikey": key}, timeout=15)
            if r.status_code != 200:
                continue
            days = sorted(date.fromisoformat(row["date"][:10]) for row in r.json())
            next_day = next((d for d in days if d >= today), None)
            if next_day and next_day <= end:
                events.append({"ticker": ticker, "date": str(next_day), "source": "FMP"})
        except Exception:
            # Not the message: it can contain the request URL, which holds the key.
            continue
    return events


# The last date each ticker was seen with, so one bad day at the sources
# doesn't drop earnings from the dashboard and emails.
_CACHE_FILE = Path(__file__).resolve().parents[2] / "data_cache" / "earnings_cache.json"


def _read_cache() -> dict:
    try:
        data = json.loads(_CACHE_FILE.read_text())
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _with_remembered(tickers: list[str], events: list[dict], days_ahead: int) -> list[dict]:
    today = date.today()
    end = today + timedelta(days=days_ahead)
    cache = _read_cache()
    found = {e["ticker"].upper() for e in events}
    for ticker in tickers:
        seen = cache.get(ticker.upper())
        if ticker.upper() in found or not seen:
            continue
        try:
            if today <= date.fromisoformat(seen["date"]) <= end:
                events.append({"ticker": ticker, "date": seen["date"],
                               "source": f"{seen['source']}, as of {seen['seen']}"})
        except Exception:
            continue
    return events


def _remember(events: list[dict]) -> None:
    try:
        cache = _read_cache()
        for e in events:
            cache[e["ticker"].upper()] = {"date": e["date"], "source": e["source"], "seen": str(date.today())}
        _CACHE_FILE.parent.mkdir(exist_ok=True)
        _CACHE_FILE.write_text(json.dumps(cache, indent=2))
    except Exception:
        pass


def get_upcoming_earnings(tickers: list[str], days_ahead: int = 14) -> list[dict]:
    """Best-effort earnings lookup: Yahoo, then FMP, then Alpha Vantage, then the last date seen."""
    today = date.today()
    end = today + timedelta(days=days_ahead)
    events: list[dict] = []

    for ticker in tickers:
        try:
            cal = yf.Ticker(ticker).calendar
            earnings_date = None

            if isinstance(cal, dict):
                earnings_date = cal.get("Earnings Date")
                if isinstance(earnings_date, list) and earnings_date:
                    earnings_date = earnings_date[0]

            if earnings_date is None:
                continue

            if hasattr(earnings_date, "date"):
                earnings_day = earnings_date.date()
            else:
                earnings_day = earnings_date

            if today <= earnings_day <= end:
                events.append({"ticker": ticker, "date": str(earnings_day), "source": "Yahoo Finance"})
        except Exception as exc:
            print(f"Earnings: Yahoo failed for {ticker} ({type(exc).__name__})")
            continue

    # Fill whatever is missing from the backups, in order.
    for backup in (_fetch_fmp_earnings, _fetch_av_earnings):
        found = {e["ticker"].upper() for e in events}
        missing = [t for t in tickers if t.upper() not in found]
        if missing:
            events.extend(backup(missing, days_ahead))

    _remember(events)
    return _with_remembered(tickers, events, days_ahead)


def get_earnings_preview(ticker: str) -> dict:
    """
    Best-effort earnings preview for a single ticker: consensus EPS estimate
    for the next report and the most recent quarter's actual vs estimate
    (beat/miss). Returns a dict with None values when data is unavailable —
    callers should render '—' rather than fail.
    """
    out = {
        "eps_estimate": None,
        "last_eps_actual": None,
        "last_eps_estimate": None,
        "last_surprise_pct": None,
        "revenue_estimate": None,
    }
    try:
        t = yf.Ticker(ticker)
        ed = t.earnings_dates
        if ed is None or ed.empty:
            return out

        today_ts = ed.index.tz_localize(None) if ed.index.tz is not None else ed.index
        import pandas as pd
        now = pd.Timestamp.now()

        future_rows = ed[ed.index.tz_localize(None) >= now] if ed.index.tz is not None else ed[ed.index >= now]
        past_rows   = ed[ed.index.tz_localize(None) <  now] if ed.index.tz is not None else ed[ed.index <  now]

        if not future_rows.empty:
            row = future_rows.iloc[-1]  # nearest upcoming (rows are descending)
            est_col = next((c for c in ["EPS Estimate"] if c in row.index), None)
            if est_col and pd.notna(row[est_col]):
                out["eps_estimate"] = float(row[est_col])

        if not past_rows.empty:
            row = past_rows.iloc[0]  # most recent past report
            if "Reported EPS" in row.index and pd.notna(row["Reported EPS"]):
                out["last_eps_actual"] = float(row["Reported EPS"])
            if "EPS Estimate" in row.index and pd.notna(row["EPS Estimate"]):
                out["last_eps_estimate"] = float(row["EPS Estimate"])
            if "Surprise(%)" in row.index and pd.notna(row["Surprise(%)"]):
                out["last_surprise_pct"] = float(row["Surprise(%)"]) * 100 if abs(float(row["Surprise(%)"])) < 1 else float(row["Surprise(%)"])
    except Exception:
        pass
    return out
