// Formatting and the line chart, shared by the dashboard and the Control Center.
window.PI = (function () {
  "use strict";

  const DAY = 86400000;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (v) => typeof v === "number" && isFinite(v);
  const pct = (v, d = 2) => (num(v) ? (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(d) + "%" : "n/a");
  const tone = (v) => (!num(v) ? "muted" : v >= 0 ? "up" : "down");
  const asDate = (s) => new Date(String(s).slice(0, 10) + "T00:00");
  const short = (s) => asDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const link = (url, text) => (/^https?:\/\//i.test(url || "") ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));

  // ── Chart ───────────────────────────────────────────────────────────────
  const RANGES = { "1M": 30, "3M": 91, "1Y": 366 };
  const NAMES = { "1M": "1 month", "3M": "3 months", "1Y": "1 year" };
  // series: [{key, label, color, width}]; rows: [{date, <key>: cumulative %}]
  function lineChart(box, rows, series, state) {
    const last = rows.length ? asDate(rows[rows.length - 1].date) : null;
    const first = last ? Math.max(0, rows.findIndex((p) => asDate(p.date) >= last - RANGES[state.range] * DAY)) : 0;
    const shown = series.filter((l) => l.key !== "qqq" || state.nasdaq);
    const base = rows[first];
    const pts = rows.slice(first).map((p) => shown.reduce((out, l) => {
      // Returns restart from zero at the left edge; drawdowns (rebase: false) do not.
      out[l.key] = state.rebase === false ? p[l.key] : ((1 + p[l.key] / 100) / (1 + base[l.key] / 100) - 1) * 100;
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

  return { DAY, esc, num, pct, tone, asDate, short, link, lineChart, SPY_LINE };
})();
