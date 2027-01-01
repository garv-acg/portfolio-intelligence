// Renders data/latest.json. Values in dollars stay hidden until asked for.
(function () {
  "use strict";

  const app = document.getElementById("app");
  const DAY = 86400000;
  let showValue = false;
  let data;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (v) => typeof v === "number" && isFinite(v);
  const pct = (v, d = 2) => (num(v) ? (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(d) + "%" : "n/a");
  const tone = (v) => (!num(v) ? "muted" : v >= 0 ? "up" : "down");
  const money = (v) => {
    if (!num(v)) return "n/a";
    const text = (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return showValue ? text : "$•,•••";
  };
  const asDate = (s) => new Date(String(s).slice(0, 10) + "T00:00");
  const short = (s) => asDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const link = (url, text) => (/^https?:\/\//i.test(url || "") ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
  const list = (items, cls = "list") => `<ul class="${cls}">${items.join("")}</ul>`;

  // S&P 500 figures come from the comparison series so both sides include dividends.
  function spyOver(days) {
    const s = data.comparison || [];
    if (!s.length) return null;
    const last = s[s.length - 1];
    const end = asDate(last.date);
    const cut = days === "ytd" ? new Date(end.getFullYear(), 0, 0) : new Date(end - days * DAY);
    const start = [...s].reverse().find((p) => asDate(p.date) <= cut) || s[0];
    return ((1 + last.spy / 100) / (1 + start.spy / 100) - 1) * 100;
  }

  function periods() {
    const p = data.performance || {};
    return [["today", 1], ["week", 7], ["month", 30], ["ytd", "ytd"]].reduce((out, [key, days]) => {
      const reported = p[key] || {};
      const spy = spyOver(days);
      out[key] = { you: reported.portfolio, spy: spy ?? reported.spy };
      return out;
    }, {});
  }

  function verdict({ you, spy }) {
    if (!num(you)) return "Today’s return isn’t available.";
    const size = Math.abs(you).toFixed(2) + "%";
    const move = Math.abs(you) < 0.005 ? "You finished flat" : `You ${you < 0 ? "fell" : "rose"} ${size}`;
    if (!num(spy)) return move + ".";
    const market = Math.abs(spy).toFixed(2) + "%";
    if (Math.abs(you) < 0.005) return `${move} while the S&P 500 ${spy < 0 ? "fell" : "rose"} ${market}.`;
    if ((you < 0) !== (spy < 0)) return `${move} while the S&P 500 ${spy < 0 ? "fell" : "rose"} ${market}.`;
    if (Math.abs(you - spy) < 0.005) return `${move}, the same as the S&P 500.`;
    return `${move}, ${Math.abs(you) > Math.abs(spy) ? "more" : "less"} than the S&P 500’s ${market}.`;
  }

  function moves() {
    return data.holdings.map((h) => ({ ...h, points: ((h.weight_pct || 0) * (h.daily_pct || 0)) / 100 }));
  }

  function driver(today) {
    const all = moves().filter((h) => num(h.daily_pct));
    if (!all.length || !num(today)) return "";
    const top = all.sort((a, b) => (today < 0 ? a.points - b.points : b.points - a.points))[0];
    return `${esc(top.ticker)} did the most of it: ${pct(top.daily_pct)} on a ${top.weight_pct.toFixed(0)}% position. `;
  }

  function moveTable() {
    const all = moves().sort((a, b) => a.points - b.points);
    const widest = Math.max(...all.map((h) => Math.abs(h.points))) || 1;
    return `<table class="moves"><caption class="sr">Each holding’s effect on today, its move and its weight</caption>${all.map((h) =>
      `<tr><th scope="row"><button type="button" class="ticker" data-stock="${esc(h.ticker)}">${esc(h.ticker)}</button></th>
       <td class="bar" aria-label="${h.points.toFixed(2)} points"><span class="${tone(h.points)}" style="--w:${((Math.abs(h.points) / widest) * 50).toFixed(1)}%"></span></td>
       <td class="${tone(h.daily_pct)}">${pct(h.daily_pct)}</td><td>${num(h.weight_pct) ? h.weight_pct.toFixed(0) + "%" : "n/a"}</td></tr>`).join("")}</table>`;
  }

  // ── Chart ───────────────────────────────────────────────────────────────
  const RANGES = { "1M": 30, "3M": 91, "1Y": 366 };
  const NAMES = { "1M": "1 month", "3M": "3 months", "1Y": "1 year" };
  const chartState = { range: "1Y", nasdaq: false };

  // series: [{key, label, color, width}]; rows: [{date, <key>: cumulative %}]
  function lineChart(box, rows, series, state) {
    const last = rows.length ? asDate(rows[rows.length - 1].date) : null;
    const first = last ? Math.max(0, rows.findIndex((p) => asDate(p.date) >= last - RANGES[state.range] * DAY)) : 0;
    const shown = series.filter((l) => l.key !== "qqq" || state.nasdaq);
    const base = rows[first];
    const pts = rows.slice(first).map((p) => shown.reduce((out, l) => {
      out[l.key] = ((1 + p[l.key] / 100) / (1 + base[l.key] / 100) - 1) * 100;
      return out;
    }, { date: p.date }));
    if (pts.length < 2) {
      box.innerHTML = '<p class="muted">Not enough price history to draw this yet.</p>';
      return;
    }
    const values = pts.flatMap((p) => shown.map((l) => p[l.key])).concat(0);
    const lo = Math.min(...values), hi = Math.max(...values);
    const y = (v) => 300 - ((v - lo) / (hi - lo || 1)) * 300;
    const path = (key) => pts.map((p, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * 1000).toFixed(1)},${y(p[key]).toFixed(1)}`).join(" ");
    const end = pts[pts.length - 1];
    const say = (p) => shown.map((l) => `${l.label} ${pct(p[l.key])}`).join(", ");
    const hasNasdaq = series.some((l) => l.key === "qqq");

    box.innerHTML = `
      <div class="legend">
        ${shown.map((l) => `<div><b>${pct(end[l.key])}</b><span><i style="background:${l.color}"></i>${esc(l.label)}</span></div>`).join("")}
        <div class="ranges" role="group" aria-label="Chart range">${Object.keys(RANGES).map((k) =>
          `<button type="button" data-range="${k}" aria-pressed="${k === state.range}">${NAMES[k]}</button>`).join("")}</div>
      </div>
      <div class="plot" tabindex="0" role="img" aria-label="Since ${short(pts[0].date)}: ${esc(say(end))}. Use arrow keys to read each day.">
        <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
          <line class="zero" x1="0" x2="1000" y1="${y(0)}" y2="${y(0)}"/>
          <line class="cursor" x1="0" x2="0" y1="0" y2="300" visibility="hidden"/>
          ${shown.slice().reverse().map((l) => `<path d="${path(l.key)}" stroke="${l.color}" stroke-width="${l.width}"/>`).join("")}
        </svg>
      </div>
      <div class="axis"><span>${short(pts[0].date)}, ${asDate(pts[0].date).getFullYear()}</span><span>${short(end.date)}</span></div>
      <p class="readout" aria-live="polite"></p>
      ${hasNasdaq ? `<button type="button" data-nasdaq aria-pressed="${state.nasdaq}">Compare with Nasdaq-100 (QQQ)</button>` : ""}`;

    const plot = box.querySelector(".plot"), cursor = box.querySelector(".cursor"), readout = box.querySelector(".readout");
    let at = pts.length - 1;
    const point = (i) => {
      at = Math.max(0, Math.min(pts.length - 1, i));
      const x = (at / (pts.length - 1)) * 1000;
      cursor.setAttribute("x1", x); cursor.setAttribute("x2", x); cursor.setAttribute("visibility", "visible");
      readout.textContent = `${short(pts[at].date)}: ${say(pts[at])}`;
    };
    plot.addEventListener("pointermove", (e) => {
      const r = plot.getBoundingClientRect();
      point(Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)));
    });
    plot.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); readout.textContent = ""; });
    plot.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      point(at + (e.key === "ArrowLeft" ? -1 : 1));
    });
    const redraw = (selector) => { lineChart(box, rows, series, state); box.querySelector(selector).focus(); };
    box.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
      state.range = b.dataset.range;
      redraw(`[data-range="${state.range}"]`);
    }));
    box.querySelector("[data-nasdaq]")?.addEventListener("click", () => {
      state.nasdaq = !state.nasdaq;
      redraw("[data-nasdaq]");
    });
  }

  const SPY_LINE = { key: "spy", label: "S&P 500", color: "var(--spy)", width: 2 };

  function drawChart() {
    const rows = data.comparison || [];
    const lines = [{ key: "portfolio", label: "You", color: "var(--you)", width: 2.5 }, SPY_LINE];
    if (rows.length && num(rows[0].qqq)) lines.push({ key: "qqq", label: "Nasdaq-100", color: "var(--qqq)", width: 2 });
    lineChart(document.getElementById("chart"), rows, lines, chartState);
  }

  // ── One stock ───────────────────────────────────────────────────────────
  function openStock(ticker, opener) {
    const h = data.holdings.find((x) => x.ticker === ticker);
    const closes = data.prices?.[ticker] || [];
    let basePrice, baseSpy;
    const rows = (data.comparison || []).flatMap((p, i) => {
      if (!num(closes[i])) return [];
      basePrice ??= closes[i];
      baseSpy ??= p.spy;
      return [{ date: p.date, stock: (closes[i] / basePrice - 1) * 100, spy: ((1 + p.spy / 100) / (1 + baseSpy / 100) - 1) * 100 }];
    });
    const next = (data.catalysts || []).find((c) => c.Ticker === ticker);
    const filings = (data.sec_filings || []).filter((f) => f.Ticker === ticker).slice(0, 5)
      .map((f) => `<li>${link(f.url, `${f.Form}, ${f.Type}`)} <span class="muted">${short(f.Date)}</span></li>`);
    const stories = (data.news || []).filter((n) => n.Ticker === ticker).slice(0, 5);
    const price = (v) => (num(v) ? "$" + v.toFixed(2) : "n/a");
    const facts = [
      ["Price", price(h.price)], ["Share of portfolio", num(h.weight_pct) ? h.weight_pct.toFixed(0) + "%" : "n/a"],
      ["Your average cost", showValue ? price(h.cost_basis) : "$•••"], ["Your gain", `<span class="${tone(h.pnl_pct)}">${pct(h.pnl_pct, 1)}</span>`],
      ["From 52-week high", pct(h.dist_52w_high_pct, 1)], ["Next earnings", next ? short(next.Date) : "not scheduled"],
    ];

    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "stock-name");
    dialog.innerHTML = `
      <div class="top"><h2 id="stock-name">${esc(ticker)} <small class="muted">${esc(h.sector)}</small></h2><button type="button" data-close>Close</button></div>
      <div class="chart"></div>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
      <h3>News</h3>${stories.length ? news(stories) : '<p class="muted">No recent stories.</p>'}
      <h3>SEC filings</h3>${filings.length ? list(filings) : '<p class="muted">No recent filings.</p>'}`;
    document.body.appendChild(dialog);
    dialog.querySelector("[data-close]").onclick = () => dialog.close();
    dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
    dialog.onclose = () => { dialog.remove(); opener.focus(); };
    dialog.showModal();
    lineChart(dialog.querySelector(".chart"), rows, [{ key: "stock", label: ticker, color: "var(--you)", width: 2.5 }, SPY_LINE], { range: "1Y" });
  }

  // ── Sections ────────────────────────────────────────────────────────────
  function attention() {
    const rows = (data.alerts || []).filter((a) => a.type !== "Regime Shift").map((a) =>
      `<li><strong>${esc(a.ticker)}</strong> ${String(a.type).includes("5.02") ? "filed a change in leadership or board (SEC item 5.02)." : esc(a.detail)}</li>`);
    return rows.length ? list(rows) : '<p class="muted">Nothing needs a look today.</p>';
  }

  function upcoming() {
    const known = (v) => v && String(v).toUpperCase() !== "N/A";
    const today = asDate(data.generated_at);
    const events = (data.catalysts || []).map((e) => ({ date: e.Date, name: `${e.Ticker} earnings`, sub: "" })).concat(
      (data.macro_events || []).map((m) => ({
        date: m.release_date, name: m.event,
        sub: [["Last", m.actual], ["Expected", m.expected], ["Before that", m.prior]].filter(([, v]) => known(v)).map(([k, v]) => `${k} ${v}`).join(", "),
      })));
    const rows = events
      .filter((e) => !isNaN(asDate(e.date)) && asDate(e.date) >= today && asDate(e.date) - today <= 45 * DAY)
      .sort((a, b) => asDate(a.date) - asDate(b.date)).slice(0, 8)
      .map((e) => `<li><time datetime="${esc(e.date)}">${short(e.date)}</time><span>${esc(e.name)}${e.sub ? `<small>${esc(e.sub)}</small>` : ""}</span></li>`);
    return rows.length ? list(rows, "list dates") : '<p class="muted">Nothing scheduled in the next 45 days.</p>';
  }

  const news = (items) => list((items || []).map((n) =>
    `<li><strong>${esc(n.Ticker || n.Category || "")}</strong> ${link(n.link || n.url, n.Title || n.title)} <span class="muted">${esc(n.Source || "")}</span></li>`));

  function table(head, rows) {
    if (!rows.length) return '<p class="muted">Nothing to show.</p>';
    return `<div class="scroll"><table class="data"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  const colored = (v, d) => `<span class="${tone(v)}">${pct(v, d)}</span>`;

  const SECTIONS = {
    "Your holdings": () =>
      table(["Holding", "Price", "Week", "Year", "Gain"], data.holdings.map((h) => [
        `${esc(h.ticker)}<small>${esc(h.sector)}</small>`, num(h.price) ? "$" + h.price.toFixed(2) : "n/a", colored(h.weekly_pct), colored(h.ytd_pct, 1),
        `<span class="${tone(h.pnl_pct)}">${pct(h.pnl_pct, 1)}</span><small>${money(h.pnl_dollar)}</small>`,
      ])) + `<p class="muted">Cash ${money(data.cash_value)}</p>`,
    "Concentration": () =>
      table(["Sector", "Share"], (data.sector_exposure || []).map((s) => [esc(s.sector), s.weight_pct.toFixed(1) + "%"])) +
      list((data.risk_notes || []).map((n) => `<li>${esc(n)}</li>`)),
    "Market conditions": () => {
      const r = data.regime || {}, rt = data.rates || {}, fg = data.fear_greed || {};
      const row = (k, v) => [k, v ?? "n/a"];
      return `<p>${esc(r.narrative)}</p>` + table(["Measure", "Now"], [
        row("10-year Treasury", num(rt.ten_year_yield) ? rt.ten_year_yield.toFixed(2) + "%" : null),
        row("Spread over 3-month", num(rt.spread) ? pct(rt.spread) : null),
        row("VIX", num(rt.vix) ? rt.vix.toFixed(1) : null),
        row("Fear and greed", num(fg.score) ? `${Math.round(fg.score)} (${esc(String(fg.rating || "").replace(/_/g, " "))})` : null),
      ]) + list((data.market_themes || []).map((t) => `<li>${esc(t)}</li>`));
    },
    "Filings and dividends": () =>
      `<h3>Recent SEC filings</h3>` + table(["Company", "Form", "Filed"], (data.sec_filings || []).slice(0, 6).map((s) => [esc(s.Ticker), esc(s.Form), esc(s.Date)])) +
      `<h3>Dividends coming</h3>` + table(["Company", "Ex-date", "Per year"], (data.dividend_calendar || []).slice(0, 6).map((d) =>
        [esc(d.Ticker), `${esc(d["Ex-Div Date"])}${d._estimated ? "<small>estimated</small>" : ""}`, esc(d["Ann. Div"])])),
    "Analyst price targets": () =>
      table(["Company", "Now", "Target", "Range"], (data.price_targets || []).map((t) => [esc(t.Ticker), esc(t.Current), esc(t.Target), esc(t.Range)])) +
      list((data.analyst_ratings || []).slice(0, 6).map((r) => `<li><strong>${esc(r.Ticker)}</strong> ${esc(r.Firm)}: ${esc(r.Rating)}, ${esc(r.Action)}</li>`)),
    "How your stocks move together": () => {
      const c = data.correlation || {};
      if (!c.matrix?.length) return '<p class="muted">Not enough price history.</p>';
      return '<p class="muted">Daily returns over the last 60 trading days. 1.00 means two stocks moved in step; 0 means no link.</p>' +
        table([""].concat(c.tickers.map(esc)), c.tickers.map((t, i) => [esc(t)].concat(c.matrix[i].map((v, j) => (i === j ? "" : v.toFixed(2))))));
    },
    "Sector rotation": () => table(["Sector", "Week", "Month"], (data.sector_rotation || []).map((s) =>
      [`${esc(s.Sector)}<small>${esc(s.ETF)}</small>`, esc(s.Weekly), esc(s.Monthly)])),
    "Short interest": () => table(["Company", "Of float", "Days to cover"], (data.short_interest || []).map((s) =>
      [esc(s.Ticker), esc(s["% Float Short"]), esc(s["Days to Cover"])])),
    "Insider buys": () => (data.insider_buys || []).length
      ? table(["Company", "Who", "Date", "Value"], data.insider_buys.map((i) => [esc(i.Ticker), `${esc(i.Insider)}<small>${esc(i.Role)}</small>`, esc(i.Date), esc(i.Value)]))
      : '<p class="muted">No insider purchases reported for your holdings in the last 90 days.</p>',
    "World news": () => news((data.global_news || []).slice(0, 8)),
  };

  function render() {
    const open = [...app.querySelectorAll("details[open] summary")].map((s) => s.textContent);
    const p = periods();
    const when = new Date(data.generated_at);
    const age = Math.floor((Date.now() - when) / DAY);
    // Weekend and holiday runs report the last trading day, not the day they ran.
    const closed = data.comparison?.length ? asDate(data.comparison[data.comparison.length - 1].date) : when;
    const dark = document.documentElement.dataset.theme === "dark";

    app.innerHTML = `
      <div class="top">
        <span>Close of ${closed.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</span>
        <nav>
          <a href="control-center/">Control Center</a>
          <button type="button" id="value" aria-pressed="${showValue}">${showValue ? "Hide value" : "Show value"}</button>
          <button type="button" id="theme" aria-pressed="${dark}">Dark</button>
        </nav>
      </div>
      ${age >= 4 ? `<p class="stale" role="status">These numbers are ${age} days old. The daily run may have stopped.</p>` : ""}
      <h1>${esc(verdict(p.today))}</h1>
      <p class="lede">${driver(p.today.you)}Your portfolio closed at ${money(data.portfolio_value)}.</p>
      <section class="chart" id="chart" aria-label="Your return against the S&P 500"></section>
      <dl class="periods">${[["week", "This week"], ["month", "This month"], ["ytd", "This year"]].map(([k, label]) =>
        `<div><dt>${label}</dt><dd class="${tone(p[k].you)}">${pct(p[k].you)}</dd><dd class="vs">S&amp;P ${pct(p[k].spy)}</dd></div>`).join("")}</dl>
      <h2>What moved you today</h2><p class="hint">Tap a stock for its chart, news and filings.</p>${moveTable()}
      <h2>Worth a look</h2>${attention()}
      <h2>Coming up</h2>${upcoming()}
      <h2>News on what you own</h2>${news((data.news || []).slice(0, 6))}
      <h2>More detail</h2>
      ${Object.entries(SECTIONS).map(([title, body]) => `<details${open.includes(title) ? " open" : ""}><summary>${title}</summary><div>${body()}</div></details>`).join("")}
      <footer>Factual monitoring only. No investment advice.</footer>`;

    drawChart();
    app.querySelectorAll("[data-stock]").forEach((b) => (b.onclick = () => openStock(b.dataset.stock, b)));
    document.getElementById("value").onclick = () => { showValue = !showValue; render(); document.getElementById("value").focus(); };
    document.getElementById("theme").onclick = () => {
      setTheme(dark ? "light" : "dark");
      try { localStorage.setItem("pi-theme", dark ? "light" : "dark"); } catch (e) { /* private window */ }
      render();
      document.getElementById("theme").focus();
    };
  }

  function setTheme(t) { document.documentElement.dataset.theme = t; }

  let saved = null;
  try { saved = localStorage.getItem("pi-theme"); } catch (e) { /* private window */ }
  setTheme(saved || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));

  fetch("data/latest.json", { cache: "no-store" })
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then((json) => { data = json; render(); })
    .catch((err) => {
      console.error(err);
      app.innerHTML = '<p class="loading">Today’s data couldn’t be loaded. Reload the page, or check that the daily run finished.</p>';
    });
})();
