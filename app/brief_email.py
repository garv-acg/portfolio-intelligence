"""The daily email, laid out like the dashboard: the answer, the chart, what moved you.

Built from the same dict as site/data/latest.json. Email clients cannot run
scripts or draw SVG, so the chart is a PNG attached as cid:chart, and layout is
tables with inline styles. Dollar values are never shown.
"""
from __future__ import annotations

import io
from datetime import date, datetime, timedelta
from html import escape

DASHBOARD_URL = "https://portfolio-intelligence-brief.netlify.app"
INK, SOFT, MUTED, RULE, UP, DOWN, SPY = "#14171c", "#3d434e", "#5b626e", "#e4e6ea", "#0a6b47", "#b3261e", "#3a66c4"
SERIF = "Charter,'Iowan Old Style',Georgia,serif"
SANS = "'Avenir Next',Avenir,'Segoe UI',Arial,sans-serif"


def _pct(v, places=2):
    return "n/a" if v is None else f"{v:+.{places}f}%".replace("-", "−")


def _color(v):
    return MUTED if v is None else UP if v >= 0 else DOWN


def _day(s):
    try:
        return date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def _short(d):
    return f"{d:%b} {d.day}"


def _spy_over(comparison, days):
    """S&P 500 return over a window, from the same series as the chart."""
    if not comparison:
        return None
    end = _day(comparison[-1]["date"])
    cut = date(end.year - 1, 12, 31) if days == "ytd" else end - timedelta(days=days)
    start = next((p for p in reversed(comparison) if _day(p["date"]) <= cut), comparison[0])
    return ((1 + comparison[-1]["spy"] / 100) / (1 + start["spy"] / 100) - 1) * 100


def _periods(data):
    out = {}
    for key, days in (("today", 1), ("week", 7), ("month", 30), ("ytd", "ytd")):
        reported = data["performance"].get(key) or {}
        spy = _spy_over(data.get("comparison"), days)
        out[key] = (reported.get("portfolio"), reported.get("spy") if spy is None else spy)
    return out


def verdict(you, spy):
    if you is None:
        return "Today’s return isn’t available."
    flat = abs(you) < 0.005
    move = "You finished flat" if flat else f"You {'fell' if you < 0 else 'rose'} {abs(you):.2f}%"
    if spy is None:
        return move + "."
    market = f"{abs(spy):.2f}%"
    if flat or (you < 0) != (spy < 0):
        return f"{move} while the S&P 500 {'fell' if spy < 0 else 'rose'} {market}."
    if abs(you - spy) < 0.005:
        return f"{move}, the same as the S&P 500."
    return f"{move}, {'more' if abs(you) > abs(spy) else 'less'} than the S&P 500’s {market}."


def _moves(data):
    rows = [{**h, "points": (h.get("weight_pct") or 0) * (h.get("daily_pct") or 0) / 100} for h in data["holdings"]]
    return sorted(rows, key=lambda h: h["points"])


def _driver(data, you):
    rows = [h for h in _moves(data) if h.get("daily_pct") is not None]
    if not rows or you is None:
        return ""
    top = rows[0] if you < 0 else rows[-1]
    return f"{top['ticker']} did the most of it: {_pct(top['daily_pct'])} on a {top.get('weight_pct') or 0:.0f}% position."


def chart_png(comparison) -> bytes | None:
    """Two lines, drawn at 2x for sharp screens."""
    if not comparison or len(comparison) < 2:
        return None
    from PIL import Image, ImageDraw

    scale, w, h, pad = 4, 1112, 400, 6
    img = Image.new("RGB", (w * scale // 2, h * scale // 2), "white")
    draw = ImageDraw.Draw(img)
    values = [p[k] for p in comparison for k in ("portfolio", "spy")] + [0]
    lo, hi = min(values), max(values)
    W, H, P = img.width, img.height, pad * scale // 2

    def xy(i, v):
        return (P + i / (len(comparison) - 1) * (W - 2 * P), H - P - (v - lo) / ((hi - lo) or 1) * (H - 2 * P))

    zero = xy(0, 0)[1]
    for x in range(P, W - P, 28):
        draw.line([(x, zero), (x + 12, zero)], fill="#b9bec7", width=3)
    for key, color, width in (("spy", SPY, 7), ("portfolio", INK, 9)):
        draw.line([xy(i, p[key]) for i, p in enumerate(comparison)], fill=color, width=width, joint="curve")
    out = io.BytesIO()
    img.resize((w, h), Image.LANCZOS).save(out, "PNG", optimize=True)
    return out.getvalue()


def _table(rows, extra=""):
    return f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;{extra}">{rows}</table>'


def _h2(text):
    return f'<h2 style="margin:36px 0 10px;font:700 21px {SERIF};color:{INK};">{escape(text)}</h2>'


def _item(html):
    return f'<div style="padding:10px 0;border-bottom:1px solid {RULE};font:16px/1.5 {SERIF};color:{INK};">{html}</div>'


def _bars(data):
    rows = _moves(data)
    widest = max((abs(h["points"]) for h in rows), default=0) or 1
    out = ""
    for h in rows:
        width = max(1, round(abs(h["points"]) / widest * 100))
        bar = _table(f'<tr><td height="11" bgcolor="{_color(h["points"])}" style="font-size:0;line-height:0;">&nbsp;</td></tr>').replace('width="100%"', f'width="{width}%"', 1)
        left = bar.replace("<table ", '<table align="right" ') if h["points"] < 0 else ""
        right = bar.replace("<table ", '<table align="left" ') if h["points"] >= 0 else ""
        cell = f"padding:7px 0;font:15px {SANS};"
        out += (f'<tr><td width="56" style="{cell}font-weight:700;color:{INK};">{escape(h["ticker"])}</td>'
                f'<td style="{cell}">{left}</td><td style="{cell}border-left:1px solid {RULE};">{right}</td>'
                f'<td width="76" align="right" style="{cell}color:{_color(h.get("daily_pct"))};white-space:nowrap;">{_pct(h.get("daily_pct"))}</td>'
                f'<td width="46" align="right" style="{cell}color:{MUTED};">{h.get("weight_pct") or 0:.0f}%</td></tr>')
    return _table(out)


def _alerts(data):
    rows = []
    for a in data.get("alerts", []):
        if a.get("type") == "Regime Shift":
            continue
        text = "filed a change in leadership or board (SEC item 5.02)." if "5.02" in str(a.get("type")) else str(a.get("detail") or "")
        rows.append((a.get("ticker") or "", text))
    return rows


def _upcoming(data, prefs):
    today = _day(data["generated_at"])
    events = []
    if prefs.get("earnings_calendar", True):
        events += [(_day(e.get("Date")), f"{e.get('Ticker')} earnings (estimated date)") for e in data.get("catalysts", [])]
    if prefs.get("economic_calendar", True):
        events += [(_day(m.get("release_date")), str(m.get("event"))) for m in data.get("macro_events", [])]
    return sorted(e for e in events if e[0] and 0 <= (e[0] - today).days <= 30)[:6]


def _conditions(data):
    rates, fear = data.get("rates") or {}, data.get("fear_greed") or {}
    parts = []
    if rates.get("ten_year_yield") is not None:
        parts.append(f"10-year Treasury {rates['ten_year_yield']:.2f}%")
    if rates.get("vix") is not None:
        parts.append(f"VIX {rates['vix']:.1f}")
    if fear.get("score") is not None:
        parts.append(f"fear and greed {fear['score']:.0f}")
    return ", ".join(parts)


def _earnings(data):
    """Holdings reporting within a week, with the estimate and the last result."""
    known = lambda v: v and v not in ("N/A", "—")
    rows = []
    for e in data.get("earnings_preview") or []:
        day = _day(e.get("Date"))
        when = _short(day) if day else str(e.get("Date"))
        facts = [f"{label} {e[key]}" for label, key in (("estimate", "EPS Estimate"), ("last quarter", "Last Quarter")) if known(e.get(key))]
        rows.append((str(e.get("Ticker")), f"reports {when} (estimated date)." + (f" EPS {', '.join(facts)}." if facts else "")))
    return rows


def _world(data, since, shown):
    """Global stories published since the last close; none on a quiet day."""
    rows = []
    for n in [data.get("headline") or {}] + (data.get("global_news") or []):
        name, url = str(n.get("title") or n.get("Title") or ""), str(n.get("url") or n.get("link") or "")
        day = _day(n.get("published") or n.get("Published"))
        if name and url.startswith("http") and day and day >= since and name not in shown:
            shown.add(name)
            rows.append((name, url))
    return rows[:4]


def render(data: dict, prefs: dict | None = None) -> tuple[str, str, bytes | None]:
    """Returns (html, plain text, chart png or None)."""
    prefs = prefs or {}
    p = _periods(data)
    you, spy = p["today"]
    when = datetime.fromisoformat(data["generated_at"].replace("Z", "+00:00")).astimezone()
    comparison = data.get("comparison") or []
    # Weekend and holiday runs report the last trading day, not the day they ran.
    closed = _day(comparison[-1]["date"]) if comparison else when.date()
    title = f"{closed:%A, %B} {closed.day}"
    headline, driver = verdict(you, spy), _driver(data, you)
    png = chart_png(comparison)
    text = [f"Close of {title}", "", headline, driver, ""]

    body = (f'<div style="font:14px {SANS};color:{MUTED};">Close of {title}</div>'
            f'<h1 style="margin:22px 0 12px;font:700 34px/1.15 {SERIF};color:{INK};">{escape(headline)}</h1>'
            f'<p style="margin:0;font:19px/1.5 {SERIF};color:{SOFT};">{escape(driver)}</p>')

    if png:
        end, start = comparison[-1], _day(comparison[0]["date"])
        legend = "".join(
            f'<td style="padding-right:28px;"><div style="font:600 26px {SANS};color:{INK};">{_pct(end[k])}</div>'
            f'<div style="font:14px {SANS};color:{MUTED};"><span style="color:{c};">&#9644;</span> {label}</div></td>'
            for k, c, label in (("portfolio", INK, "You"), ("spy", SPY, "S&amp;P 500")))
        since = f"{_short(start)}, {start.year} to {_short(_day(end['date']))}"
        body += (f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:30px;"><tr>{legend}</tr></table>'
                 f'<img src="cid:chart" width="556" alt="Since {escape(since)}: you {_pct(end["portfolio"])}, S&amp;P 500 {_pct(end["spy"])}" '
                 f'style="display:block;width:100%;max-width:556px;height:auto;margin-top:12px;border:0;">'
                 f'<div style="font:13px {SANS};color:{MUTED};margin-top:6px;">{since}</div>')
        text += [f"Since {since}: you {_pct(end['portfolio'])}, S&P 500 {_pct(end['spy'])}", ""]

    cells = ""
    for key, label in (("week", "This week"), ("month", "This month"), ("ytd", "This year")):
        mine, market = p[key]
        cells += (f'<td width="33%" style="padding:14px 0;border-top:2px solid {INK};border-bottom:2px solid {INK};">'
                  f'<div style="font:14px {SANS};color:{MUTED};">{label}</div>'
                  f'<div style="font:600 23px {SANS};color:{_color(mine)};">{_pct(mine)}</div>'
                  f'<div style="font:13px {SANS};color:{MUTED};">S&amp;P {_pct(market)}</div></td>')
        text.append(f"{label}: {_pct(mine)} (S&P {_pct(market)})")
    body += _table(f"<tr>{cells}</tr>", "margin-top:26px;")

    if prefs.get("top_movers", True):
        body += _h2("What moved you today") + _bars(data)
        text += ["", "What moved you today"] + [f"  {h['ticker']} {_pct(h.get('daily_pct'))}" for h in _moves(data)]

    # Sections below appear only when there is something in them.
    rows = _alerts(data) if prefs.get("alerts", True) else []
    if rows:
        body += _h2("Worth a look") + "".join(_item(f"<b>{escape(t)}</b> {escape(d)}") for t, d in rows)
        text += ["", "Worth a look"] + [f"  {t} {d}" for t, d in rows]

    reports = _earnings(data) if prefs.get("earnings_calendar", True) else []
    if reports:
        body += _h2("Reporting this week") + "".join(_item(f"<b>{escape(t)}</b> {escape(d)}") for t, d in reports)
        text += ["", "Reporting this week"] + [f"  {t} {d}" for t, d in reports]

    events = _upcoming(data, prefs)
    if events:
        body += _h2("Coming up") + _table("".join(
            f'<tr><td width="64" style="padding:9px 0;border-bottom:1px solid {RULE};font:15px {SANS};color:{MUTED};">{_short(d)}</td>'
            f'<td style="padding:9px 0;border-bottom:1px solid {RULE};font:15px {SANS};color:{INK};">{escape(n)}</td></tr>' for d, n in events))
        text += ["", "Coming up"] + [f"  {_short(d)}  {n}" for d, n in events]

    news = data.get("news", [])[:5] if prefs.get("portfolio_news", True) else []
    if news:
        body += _h2("News on what you own")
        text += ["", "News on what you own"]
        for n in news:
            name, url = str(n.get("Title") or n.get("title") or ""), str(n.get("link") or n.get("url") or "")
            linked = f'<a href="{escape(url)}" style="color:{INK};">{escape(name)}</a>' if url.startswith("http") else escape(name)
            body += _item(f"<b>{escape(str(n.get('Ticker') or ''))}</b> {linked}")
            text.append(f"  {n.get('Ticker') or ''}: {name}\n    {url}")

    shown = {str(n.get("Title") or n.get("title") or "") for n in news}
    world = _world(data, closed, shown) if prefs.get("global_developments", True) else []
    if world:
        body += _h2("In the world") + "".join(_item(f'<a href="{escape(u)}" style="color:{INK};">{escape(t)}</a>') for t, u in world)
        text += ["", "In the world"] + [f"  {t}\n    {u}" for t, u in world]

    conditions = _conditions(data) if prefs.get("macro_snapshot", True) else ""
    if conditions:
        body += f'<p style="margin:24px 0 0;font:14px {SANS};color:{MUTED};">Market: {escape(conditions)}.</p>'
        text += ["", f"Market: {conditions}."]

    body += (f'<p style="margin:32px 0 0;"><a href="{DASHBOARD_URL}" style="display:inline-block;background:{INK};color:#ffffff;'
             f'font:600 15px {SANS};text-decoration:none;padding:12px 20px;border-radius:6px;">Open the full dashboard</a></p>'
             f'<p style="margin:32px 0 0;font:13px {SANS};color:{MUTED};">Factual monitoring only. No investment advice.</p>')
    text += ["", f"Full dashboard: {DASHBOARD_URL}", "Factual monitoring only. No investment advice."]

    html = (f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>Daily Portfolio Brief</title></head>'
            f'<body style="margin:0;padding:0;background:#ffffff;">'
            f'<div style="display:none;max-height:0;overflow:hidden;">{escape(driver)}</div>'
            f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"><tr><td align="center">'
            f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">'
            f'<tr><td align="left" style="padding:24px 22px 48px;">{body}</td></tr></table></td></tr></table></body></html>')
    return html, "\n".join(text), png
