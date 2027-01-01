"""The Sunday digest: how the week went, stock by stock, what is ahead, and a checkup.

Same look and building blocks as the daily email (app/brief_email.py).
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta
from html import escape

from app.brief_email import (
    DASHBOARD_URL, INK, MUTED, RULE, SANS, SERIF, SOFT, SPY,
    _color, _conditions, _day, _h2, _item, _pct, _periods, _short, _table, chart_png, verdict,
)


# News feeds mix in stories about other companies. A holding listed here only shows
# headlines that name it; one not listed shows whatever its feed returns.
NAMES = {"AAPL": "Apple", "AMZN": "Amazon", "AVGO": "Broadcom", "GE": "GE Aerospace", "NVDA": "Nvidia", "SPOT": "Spotify"}


def _names_it(ticker, title):
    if ticker not in NAMES:
        return True
    return bool(re.search(rf"\b({re.escape(NAMES[ticker])}|{ticker})\b", title, re.IGNORECASE if len(ticker) > 2 else 0))


def _headline(you, spy):
    if you is None:
        return "This week’s return isn’t available."
    return "This week " + verdict(you, spy).replace("You ", "you ", 1)


def _last_months(comparison, days=91):
    """The last three months, restarted from zero."""
    if not comparison:
        return []
    cut = _day(comparison[-1]["date"]) - timedelta(days=days)
    rows = [p for p in comparison if _day(p["date"]) >= cut]
    base = rows[0]
    return [{"date": p["date"], **{k: ((1 + p[k] / 100) / (1 + base[k] / 100) - 1) * 100 for k in ("portfolio", "spy")}} for p in rows]


def _stocks(data, news, since):
    """Each holding's week, biggest effect first, with what was reported about it."""
    out = []
    for h in data["holdings"]:
        ticker, move, weight = h["ticker"], h.get("weekly_pct"), h.get("weight_pct") or 0
        stories, seen = [], set()
        for n in sorted(news, key=lambda n: (n.get("source_rank") or 0, str(n.get("published"))), reverse=True):
            name, day = str(n.get("title") or ""), _day(n.get("published"))
            if str(n.get("ticker", "")).upper() == ticker and name and _names_it(ticker, name) and name not in seen and day and day >= since:
                seen.add(name)
                stories.append((name, str(n.get("link") or "")))
        filings = [(f"Filed {f.get('Form')} with the SEC ({f.get('Type')})", str(f.get("url") or ""))
                   for f in data.get("sec_filings", []) if f.get("Ticker") == ticker and (_day(f.get("Date")) or since - timedelta(1)) >= since]
        out.append({"ticker": ticker, "move": move, "weight": weight,
                    "points": None if move is None else move * weight / 100, "items": filings[:2] + stories[:2]})
    return sorted(out, key=lambda s: abs(s["points"] or 0), reverse=True)


def _ahead(data, start, days=10):
    end = start + timedelta(days=days)
    events = [(_day(e.get("Date")), f"{e.get('Ticker')} reports earnings (estimated date)") for e in data.get("catalysts", [])]
    # Official releases never fall on a weekend, so a weekend date in the calendar file is a mistake.
    events += [(d, str(m.get("event"))) for m in data.get("macro_events", [])
               if (d := _day(m.get("release_date"))) and d.weekday() < 5]
    events += [(_day(d.get("Ex-Div Date")), f"{d.get('Ticker')} goes ex-dividend" + (" (estimated date)" if d.get("_estimated") else ""))
               for d in data.get("dividend_calendar", [])]
    return sorted((d, name) for d, name in events if d and start < d <= end)


def _checkup(data):
    """Plain statements about concentration and overlap. Facts only, no advice."""
    lines = []
    holdings = sorted(data["holdings"], key=lambda h: h.get("weight_pct") or 0, reverse=True)
    if holdings:
        lines.append(f"Your largest position is {holdings[0]['ticker']}, at {holdings[0].get('weight_pct') or 0:.0f}% of the portfolio.")
    sectors = data.get("sector_exposure") or []
    if sectors:
        lines.append(f"{sectors[0]['sector']} is your largest sector, at {sectors[0]['weight_pct']:.0f}%.")
    c = data.get("correlation") or {}
    names, matrix = c.get("tickers") or [], c.get("matrix") or []
    pairs = [(matrix[i][j], names[i], names[j]) for i in range(len(matrix)) for j in range(i + 1, len(matrix))]
    if pairs:
        high, low = max(pairs), min(pairs)
        lines.append(f"Over 60 trading days, {high[1]} and {high[2]} moved most alike ({high[0]:.2f} on a scale where 1.00 is in step). "
                     f"{low[1]} and {low[2]} had the least in common ({low[0]:.2f}).")
    return lines


def render(data: dict, news: list[dict]) -> tuple[str, str, bytes | None]:
    """Returns (html, plain text, chart png or None)."""
    you, spy = _periods(data)["week"]
    comparison = data.get("comparison") or []
    generated = datetime.fromisoformat(data["generated_at"].replace("Z", "+00:00")).astimezone().date()
    closed = _day(comparison[-1]["date"]) if comparison else generated
    since = closed - timedelta(days=6)
    title = f"Week ending {closed:%A, %B} {closed.day}"
    headline = _headline(you, spy)
    stocks = _stocks(data, news, since)
    scored = [s for s in stocks if s["points"] is not None]
    lede = []
    if scored:
        worst, best = min(scored, key=lambda s: s["points"]), max(scored, key=lambda s: s["points"])
        if best["points"] > 0:
            lede.append(f"{best['ticker']} helped the most ({_pct(best['move'])}).")
        if worst["points"] < 0:
            lede.append(f"{worst['ticker']} cost you the most ({_pct(worst['move'])}).")
    lede = " ".join(lede)
    text = [title, "", headline, lede, ""]

    body = (f'<div style="font:14px {SANS};color:{MUTED};">{title}</div>'
            f'<h1 style="margin:22px 0 12px;font:700 34px/1.15 {SERIF};color:{INK};">{escape(headline)}</h1>'
            f'<p style="margin:0;font:19px/1.5 {SERIF};color:{SOFT};">{escape(lede)}</p>')

    recent = _last_months(comparison)
    png = chart_png(recent)
    if png:
        end = recent[-1]
        legend = "".join(
            f'<td style="padding-right:28px;"><div style="font:600 26px {SANS};color:{INK};">{_pct(end[k])}</div>'
            f'<div style="font:14px {SANS};color:{MUTED};"><span style="color:{c};">&#9644;</span> {label}</div></td>'
            for k, c, label in (("portfolio", INK, "You"), ("spy", SPY, "S&amp;P 500")))
        span = f"Last three months, {_short(_day(recent[0]['date']))} to {_short(closed)}"
        body += (f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:30px;"><tr>{legend}</tr></table>'
                 f'<img src="cid:chart" width="556" alt="{span}: you {_pct(end["portfolio"])}, S&amp;P 500 {_pct(end["spy"])}" '
                 f'style="display:block;width:100%;max-width:556px;height:auto;margin-top:12px;border:0;">'
                 f'<div style="font:13px {SANS};color:{MUTED};margin-top:6px;">{span}</div>')
        text += [f"{span}: you {_pct(end['portfolio'])}, S&P 500 {_pct(end['spy'])}", ""]

    body += _h2("Stock by stock") + (f'<p style="margin:0 0 4px;font:14px {SANS};color:{MUTED};">'
                                     "Biggest effect on you first. The headlines are from the same week and may not be the cause.</p>")
    text += ["Stock by stock"]
    for s in stocks:
        links = "".join(
            f'<div style="margin-top:6px;">' + (f'<a href="{escape(u)}" style="color:{INK};">{escape(t)}</a>' if u.startswith("http") else escape(t)) + "</div>"
            for t, u in s["items"]) or f'<div style="margin-top:6px;color:{MUTED};">No news or filings found.</div>'
        body += _item(
            _table(f'<tr><td style="font:700 17px {SANS};color:{INK};">{escape(s["ticker"])}'
                   f'<span style="font:14px {SANS};color:{MUTED};"> &nbsp;{s["weight"]:.0f}% of portfolio</span></td>'
                   f'<td align="right" style="font:600 17px {SANS};color:{_color(s["move"])};">{_pct(s["move"])}</td></tr>') + links)
        text += [f"  {s['ticker']} {_pct(s['move'])}"] + [f"    {t}" + (f"\n    {u}" if u else "") for t, u in s["items"]]

    events = _ahead(data, generated)
    body += _h2("The week ahead")
    text += ["", "The week ahead"]
    if events:
        body += _table("".join(
            f'<tr><td width="64" style="padding:9px 0;border-bottom:1px solid {RULE};font:15px {SANS};color:{MUTED};">{_short(d)}</td>'
            f'<td style="padding:9px 0;border-bottom:1px solid {RULE};font:15px {SANS};color:{INK};">{escape(n)}</td></tr>' for d, n in events))
        text += [f"  {_short(d)}  {n}" for d, n in events]
    else:
        body += _item("Nothing scheduled in the next ten days.")
        text += ["  Nothing scheduled in the next ten days."]

    body += _h2("Portfolio checkup") + "".join(_item(escape(line)) for line in _checkup(data))
    text += ["", "Portfolio checkup"] + [f"  {line}" for line in _checkup(data)]

    cell = f"padding:9px 0;border-bottom:1px solid {RULE};font:14px {SANS};"
    rows = "<tr>" + "".join(
        f'<th align="{"left" if i == 0 else "right"}" style="{cell}font-weight:400;color:{MUTED};">{c}</th>'
        for i, c in enumerate(("Stock", "Month", "Year", "Your gain", "Off high"))) + "</tr>"
    for h in sorted(data["holdings"], key=lambda h: h.get("weight_pct") or 0, reverse=True):
        high = h.get("dist_52w_high_pct")
        rows += (f'<tr><td style="{cell}font-weight:700;color:{INK};">{escape(h["ticker"])}</td>'
                 + "".join(f'<td align="right" style="{cell}color:{_color(h.get(k))};">{_pct(h.get(k), 1)}</td>'
                           for k in ("monthly_pct", "ytd_pct", "pnl_pct"))
                 + f'<td align="right" style="{cell}color:{INK};">{"n/a" if high is None else f"{abs(high):.0f}%"}</td></tr>')
    body += _table(rows, "margin-top:8px;")

    conditions = _conditions(data)
    if conditions:
        body += f'<p style="margin:24px 0 0;font:14px {SANS};color:{MUTED};">Market: {escape(conditions)}.</p>'
        text += ["", f"Market: {conditions}."]
    body += (f'<p style="margin:32px 0 0;"><a href="{DASHBOARD_URL}" style="display:inline-block;background:{INK};color:#ffffff;'
             f'font:600 15px {SANS};text-decoration:none;padding:12px 20px;border-radius:6px;">Open the full dashboard</a></p>'
             f'<p style="margin:32px 0 0;font:13px {SANS};color:{MUTED};">Factual monitoring only. No investment advice.</p>')
    text += ["", f"Full dashboard: {DASHBOARD_URL}", "Factual monitoring only. No investment advice."]

    html = (f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>Weekly Portfolio Digest</title></head>'
            f'<body style="margin:0;padding:0;background:#ffffff;">'
            f'<div style="display:none;max-height:0;overflow:hidden;">{escape(lede)}</div>'
            f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"><tr><td align="center">'
            f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">'
            f'<tr><td align="left" style="padding:24px 22px 48px;">{body}</td></tr></table></td></tr></table></body></html>')
    return html, "\n".join(text), png
