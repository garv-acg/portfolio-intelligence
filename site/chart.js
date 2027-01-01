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

  // ── Motion ──────────────────────────────────────────────────────────────
  // Values are never counted up through numbers that didn't happen: changed
  // characters slide into place, lines and rows move from old to new.
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
  const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";

  function fadeIn(el) {
    if (!still()) el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: EASE_OUT });
  }

  // Markup for a value, sliding in only the characters that differ from `before`.
  function roll(text, before) {
    if (before === undefined || before === text || still()) return esc(text);
    return `<span class="sr">${esc(text)}</span><span aria-hidden="true">${[...text].map((c, i) =>
      c === before[before.length - text.length + i] ? esc(c) : `<span class="roll">${esc(c)}</span>`).join("")}</span>`;
  }

  // Runs `change`, then slides each table row from its old place to its new one.
  function reorder(box, change) {
    const rows = () => [...box.querySelectorAll("tbody tr")];
    const top = new Map(rows().map((r) => [r.cells[0].textContent.trim(), r.getBoundingClientRect().top]));
    change();
    if (still()) return;
    rows().forEach((r) => {
      const was = top.get(r.cells[0].textContent.trim());
      const dy = was === undefined ? 0 : was - r.getBoundingClientRect().top;
      if (dy) [...r.cells].forEach((c) => c.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 260, easing: EASE_IN_OUT }));
    });
  }

  // Lines are compared and blended as a fixed number of heights.
  const SAMPLES = 160;
  const sample = (ys) => Array.from({ length: SAMPLES }, (_, i) => {
    const at = (i / (SAMPLES - 1)) * (ys.length - 1), lo = Math.floor(at), hi = Math.min(ys.length - 1, lo + 1);
    return ys[lo] + (ys[hi] - ys[lo]) * (at - lo);
  });
  const trace = (ys) => ys.map((v, i) => `${i ? "L" : "M"}${((i / (ys.length - 1)) * 1000).toFixed(1)},${v.toFixed(1)}`).join(" ");

  function morph(path, from, to, done) {
    let start;
    const step = (now) => {
      if (!path.isConnected) return;
      start ??= now;
      const t = Math.min(1, (now - start) / 260);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const ys = to.map((v, i) => from[i] + (v - from[i]) * e);
      done(ys);
      path.setAttribute("d", trace(ys));
      if (t < 1) requestAnimationFrame(step); else done(to, true);
    };
    requestAnimationFrame(step);
  }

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
    const path = (key) => trace(pts.map((p) => y(p[key])));
    // `state` outlives redraws, so it remembers what was on screen last.
    const before = state.seen, first_draw = !before;
    state.seen = { text: {}, ys: {} };
    shown.forEach((l) => { state.seen.text[l.key] = null; state.seen.ys[l.key] = sample(pts.map((p) => y(p[l.key]))); });
    const end = pts[pts.length - 1];
    const say = (p) => shown.map((l) => `${l.label} ${pct(p[l.key])}`).join(", ");
    const hasNasdaq = series.some((l) => l.key === "qqq");

    shown.forEach((l) => (state.seen.text[l.key] = pct(end[l.key])));
    box.innerHTML = `
      <div class="legend">
        ${shown.map((l) => `<div><b data-key="${l.key}">${roll(pct(end[l.key]), before?.text[l.key])}</b><span><i style="background:${l.color}"></i>${esc(l.label)}</span></div>`).join("")}
        <div class="ranges" role="group" aria-label="Chart range">${Object.keys(RANGES).map((k) =>
          `<button type="button" data-range="${k}" aria-pressed="${k === state.range}">${NAMES[k]}</button>`).join("")}</div>
      </div>
      <div class="plot" tabindex="0" role="img" aria-label="Since ${short(pts[0].date)}: ${esc(say(end))}. Use arrow keys to read each day.">
        <svg class="${first_draw ? "draw" : ""}" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
          <line class="zero" x1="0" x2="1000" y1="${y(0)}" y2="${y(0)}"/>
          <line class="cursor" x1="0" x2="0" y1="0" y2="300" visibility="hidden"/>
          ${shown.slice().reverse().map((l) => `<path data-key="${l.key}" d="${path(l.key)}" stroke="${l.color}" stroke-width="${l.width}"/>`).join("")}
        </svg>
        ${shown.map((l) => `<i class="dot" data-key="${l.key}" style="background:${l.color}" hidden></i>`).join("")}
      </div>
      <div class="axis"><span>${short(pts[0].date)}, ${asDate(pts[0].date).getFullYear()}</span><span>${short(end.date)}</span></div>
      <p class="readout" aria-live="polite"></p>
      ${hasNasdaq ? `<button type="button" data-nasdaq aria-pressed="${state.nasdaq}">Compare with Nasdaq-100 (QQQ)</button>` : ""}`;

    const plot = box.querySelector(".plot"), cursor = box.querySelector(".cursor"), readout = box.querySelector(".readout");
    if (before && !still()) shown.forEach((l) => {
      const from = before.ys[l.key], to = state.seen.ys[l.key], line = box.querySelector(`path[data-key="${l.key}"]`);
      if (!from || from.every((v, i) => Math.abs(v - to[i]) < 0.5)) return;
      morph(line, from, to, (ys, finished) => {
        state.seen.ys[l.key] = ys;   // a second click part-way carries on from here
        if (finished) line.setAttribute("d", path(l.key));
      });
    });
    // The large figures and the dots follow the finger or pointer.
    const figures = (p) => shown.forEach((l) => (box.querySelector(`b[data-key="${l.key}"]`).textContent = pct(p[l.key])));
    const dots = (i) => shown.forEach((l) => {
      const dot = box.querySelector(`.dot[data-key="${l.key}"]`);
      dot.hidden = i === null;
      if (i === null) return;
      dot.style.left = (i / (pts.length - 1)) * 100 + "%";
      dot.style.top = (y(pts[i][l.key]) / 300) * 100 + "%";
    });
    let at = pts.length - 1;
    const point = (i) => {
      at = Math.max(0, Math.min(pts.length - 1, i));
      const x = (at / (pts.length - 1)) * 1000;
      cursor.setAttribute("x1", x); cursor.setAttribute("x2", x); cursor.setAttribute("visibility", "visible");
      readout.textContent = `${short(pts[at].date)}: ${say(pts[at])}`;
      figures(pts[at]); dots(at);
    };
    plot.addEventListener("pointermove", (e) => {
      const r = plot.getBoundingClientRect();
      point(Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)));
    });
    plot.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); readout.textContent = ""; figures(end); dots(null); });
    plot.addEventListener("pointerdown", (e) => { const r = plot.getBoundingClientRect(); point(Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1))); });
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

  return { DAY, esc, num, pct, tone, asDate, short, link, lineChart, SPY_LINE, still, fadeIn, reorder };
})();
