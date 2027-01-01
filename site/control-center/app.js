// Four pages: Holdings, Research, Strategy, Daily run.
// Anything the daily run already worked out comes from ../data/latest.json (instant);
// edits, factor scores and strategy tools go to the API.
(function () {
  "use strict";

  const { esc, num, pct, tone, asDate, short, link, lineChart, SPY_LINE, still, fadeIn, reorder } = window.PI;
  const main = document.getElementById("main");
  const $ = (sel, root = main) => root.querySelector(sel);
  const $$ = (sel, root = main) => [...root.querySelectorAll(sel)];

  const money = (v) => (num(v) ? (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "n/a");
  const qty = (v) => (num(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 3 }) : "n/a");
  const colored = (v, d) => `<span class="${tone(v)}">${pct(v, d)}</span>`;
  const plain = (v, d = 1) => (num(v) ? v.toFixed(d) + "%" : "n/a");
  const empty = (text) => `<p class="muted">${text}</p>`;

  function table(head, rows, cls = "") {
    if (!rows.length) return empty("Nothing to show.");
    return `<div class="scroll"><table class="data ${cls}"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  // The API password is typed once and kept in this browser, never in the published files.
  let password = "";
  try { password = localStorage.getItem("cc-password") || ""; } catch (e) { /* private window */ }
  let asking = null;

  function askPassword(wrong) {
    asking ??= new Promise((resolve, reject) => {
      const dialog = document.createElement("dialog");
      dialog.setAttribute("aria-labelledby", "pw-title");
      dialog.innerHTML = `
        <h2 id="pw-title">Enter the Control Center password</h2>
        <p class="muted">${wrong ? "That password didn’t work." : "This protects your holdings and trades. This browser will remember it."}</p>
        <form method="dialog"><label class="wide">Password<input type="password" autocomplete="current-password" required></label>
        <div class="actions wide"><button class="primary" value="ok">Unlock</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
      document.body.appendChild(dialog);
      dialog.onclose = () => {
        const typed = dialog.querySelector("input").value.trim();
        const ok = dialog.returnValue === "ok" && typed;
        dialog.remove();
        asking = null;
        if (!ok) return reject(new Error("The password is needed to load this. Reload the page to enter it."));
        password = typed;
        try { localStorage.setItem("cc-password", typed); } catch (e) { /* private window */ }
        resolve();
      };
      dialog.showModal();
    });
    return asking;
  }

  async function api(path, method = "GET", body) {
    const sent = password;
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (sent) headers.Authorization = "Bearer " + sent;
    let response;
    try {
      response = await fetch(window.API_BASE + path, { method, cache: "no-store", headers, body: body ? JSON.stringify(body) : undefined });
    } catch (err) {
      throw new Error("Couldn’t reach the server. It sleeps when idle, so wait a minute and try again.");
    }
    if (response.status === 401) {
      // The request was refused before it did anything, so sending it again is safe.
      if (password === sent) await askPassword(Boolean(sent));
      return api(path, method, body);
    }
    if (!response.ok) {
      const detail = await response.json().then((j) => j.detail).catch(() => "");
      throw new Error(typeof detail === "string" && detail ? detail : `The server returned an error (${response.status}).`);
    }
    return response.json();
  }

  let dataPromise;
  const daily = () => (dataPromise ??= fetch("../data/latest.json", { cache: "no-store" })
    .then((r) => { if (!r.ok) throw new Error("Today’s data couldn’t be loaded."); return r.json(); })
    .catch((err) => { dataPromise = null; throw err; }));

  // Runs an async step into a box, with a waiting message and a readable failure.
  async function into(box, work, waiting = "Loading…") {
    box.innerHTML = `<p class="muted" role="status">${waiting}</p>`;
    try {
      await work();
      fadeIn(box);
    } catch (err) {
      box.innerHTML = `<p class="note" role="alert">${esc(err.message)}</p>`;
    }
  }

  function say(el, text, bad) {
    el.textContent = text;
    el.className = "msg " + (bad ? "down" : "muted");
  }

  function head(title, sub) {
    return `<h1>${title}</h1><p class="sub">${sub}</p>`;
  }

  function tabs(box, names, draw) {
    box.innerHTML = `<div class="tabs" role="group">${names.map((n, i) => `<button type="button" data-tab="${n}" aria-pressed="${!i}">${n}</button>`).join("")}</div><div class="panel"></div>`;
    const panel = $(".panel", box);
    $$("[data-tab]", box).forEach((b) => (b.onclick = () => {
      $$("[data-tab]", box).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      draw[b.dataset.tab](panel);
      fadeIn(panel);
    }));
    draw[names[0]](panel);
  }

  // ── Holdings ────────────────────────────────────────────────────────────
  function afterTrade(holdings, trade) {
    const held = holdings.find((h) => h.ticker === trade.ticker);
    const before = held?.shares || 0;
    const shares = +(before + (trade.action === "sell" ? -trade.shares : trade.shares)).toFixed(6);
    // Buys change the average cost; sells leave it alone.
    const cost = trade.action === "sell" ? held?.cost_basis || 0 : (before * (held?.cost_basis || 0) + trade.shares * trade.price) / shares;
    return { before, shares, cost: +cost.toFixed(4) };
  }

  function applyTrade(holdings, trade) {
    const next = afterTrade(holdings, trade);
    const others = holdings.filter((h) => h.ticker !== trade.ticker);
    if (next.shares <= 0) return others;
    const row = { ticker: trade.ticker, shares: next.shares, cost_basis: next.cost };
    return holdings.some((h) => h.ticker === trade.ticker) ? holdings.map((h) => (h.ticker === trade.ticker ? row : h)) : others.concat(row);
  }

  async function pageHoldings() {
    main.innerHTML = head("Holdings", "What you own feeds the dashboard and both emails.") + '<div id="holdings-body"></div>';
    await into($("#holdings-body"), async () => {
      const [holdings, trades, today] = await Promise.all([api("/api/portfolio/holdings"), api("/api/portfolio/transactions"), daily().catch(() => null)]);
      drawHoldings(holdings, trades, today);
    }, "Loading your holdings…");
  }

  function drawHoldings(holdings, trades, today, notice = "") {
    const priced = new Map((today?.holdings || []).map((h) => [h.ticker, h]));
    const rows = holdings.map((h) => {
      const price = priced.get(h.ticker)?.price;
      const value = num(price) ? price * h.shares : null;
      const gain = num(price) && h.cost_basis ? (price / h.cost_basis - 1) * 100 : null;
      return [esc(h.ticker), qty(h.shares), money(h.cost_basis), money(price), money(value), colored(gain, 1)];
    });

    $("#holdings-body").innerHTML = `
      <h2>What you own</h2>
      <div id="own">${table(["Stock", "Shares", "Average cost", "Last close", "Value", "Gain"], rows)}
        <div class="actions"><button type="button" id="edit">Correct these numbers</button></div></div>
      <p class="msg muted" id="own-msg" role="status">${esc(notice)}</p>

      <h2>Record a trade</h2>
      <form id="trade" novalidate>
        <label>Date<input type="date" name="date" value="${new Date().toLocaleDateString("en-CA")}" required></label>
        <label>Stock<input name="ticker" list="tickers" autocomplete="off" required></label>
        <label>Type<select name="action"><option value="buy">Buy</option><option value="sell">Sell</option><option value="dividend">Reinvested dividend</option></select></label>
        <label>Shares<input type="number" name="shares" step="any" min="0" required></label>
        <label>Price per share<input type="number" name="price" step="any" min="0" required></label>
        <label class="wide">Note<input name="notes" autocomplete="off"></label>
        <label class="check"><input type="checkbox" name="sync" checked> Also update what I own</label>
        <p class="wide muted" id="preview" aria-live="polite"></p>
        <button type="submit" class="primary">Record trade</button>
      </form>
      <datalist id="tickers">${holdings.map((h) => `<option value="${esc(h.ticker)}">`).join("")}</datalist>
      <p class="msg" id="trade-msg" role="status"></p>

      <h2>Trade history</h2>
      ${table(["Date", "Stock", "Type", "Shares", "Price", "Note"], [...trades].sort((a, b) => String(b.date).localeCompare(String(a.date))).map((t) =>
        [esc(String(t.date).slice(0, 10)), esc(t.ticker), esc(t.action), qty(+t.shares), money(+t.price), esc(t.notes && t.notes !== "nan" ? t.notes : "")]))}`;

    $("#edit").onclick = () => editHoldings(holdings, trades, today);

    const form = $("#trade"), msg = $("#trade-msg");
    const read = () => {
      const f = new FormData(form);
      const dividend = f.get("action") === "dividend";
      return {
        date: f.get("date"), ticker: String(f.get("ticker")).trim().toUpperCase(),
        action: dividend ? "buy" : f.get("action"),
        shares: parseFloat(f.get("shares")), price: parseFloat(f.get("price")),
        notes: String(f.get("notes")).trim() || (dividend ? "Dividend" : ""), sync: f.has("sync"),
      };
    };
    const problem = (t) => {
      if (!t.date || !t.ticker) return "Enter a date and a stock.";
      if (!(t.shares > 0) || !(t.price > 0)) return "Shares and price must be more than zero.";
      const owned = holdings.find((h) => h.ticker === t.ticker)?.shares || 0;
      if (t.sync && t.action === "sell" && t.shares > owned + 1e-9) return `You only own ${qty(owned)} shares of ${t.ticker}.`;
      return "";
    };
    form.oninput = () => {
      const t = read(), preview = $("#preview");
      if (!t.sync || problem(t)) { preview.textContent = t.sync ? "" : "Only the history will change, not what you own."; return; }
      const next = afterTrade(holdings, t);
      preview.textContent = next.shares <= 0 ? `${t.ticker} will be removed from what you own.`
        : `${t.ticker} will go from ${qty(next.before)} to ${qty(next.shares)} shares, at an average cost of ${money(next.cost)}.`;
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const t = read(), wrong = problem(t);
      if (wrong) return say(msg, wrong, true);
      const button = $("button[type=submit]", form);
      button.disabled = true;
      say(msg, "Saving…");
      const { sync, ...trade } = t;
      try {
        await api("/api/portfolio/transactions", "POST", trade);
      } catch (err) {
        button.disabled = false;
        return say(msg, err.message, true);
      }
      let owned = holdings, note = "Trade recorded.";
      if (sync) {
        try {
          owned = applyTrade(holdings, t);
          await api("/api/portfolio/holdings", "PUT", owned);
          note = "Trade recorded and what you own is updated.";
        } catch (err) {
          owned = holdings;
          note = `Trade recorded, but what you own was not updated: ${err.message} Use “Correct these numbers”, and don’t record the trade again.`;
        }
      }
      drawHoldings(owned, [trade].concat(trades), today, note);
      // Point out the row that just changed.
      if (!still()) $$("#own tbody tr").find((tr) => tr.cells[0].textContent === trade.ticker)
        ?.animate([{ backgroundColor: "color-mix(in srgb, var(--spy) 28%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1600, easing: "ease-out" });
      $("#own-msg").scrollIntoView({ block: "center" });
    };
  }

  function editHoldings(holdings, trades, today) {
    const row = (h) => `<tr>
      <th scope="row"><input class="t" value="${esc(h.ticker)}" aria-label="Stock"></th>
      <td><input class="s" type="number" step="any" min="0" value="${h.shares ?? ""}" aria-label="Shares"></td>
      <td><input class="c" type="number" step="any" min="0" value="${h.cost_basis ?? ""}" aria-label="Average cost"></td>
      <td><button type="button" class="remove" aria-label="Remove ${esc(h.ticker) || "this row"}">Remove</button></td></tr>`;
    $("#own").innerHTML = `
      <div class="scroll"><table class="data"><thead><tr><th scope="col">Stock</th><th scope="col">Shares</th><th scope="col">Average cost</th><th scope="col"><span class="sr">Remove</span></th></tr></thead>
      <tbody>${holdings.map(row).join("")}</tbody></table></div>
      <div class="actions"><button type="button" id="add">Add a stock</button><button type="button" id="cancel">Cancel</button><button type="button" id="save" class="primary">Save</button></div>`;
    const body = $("#own tbody"), msg = $("#own-msg");
    body.onclick = (e) => e.target.closest(".remove")?.closest("tr").remove();
    $("#add").onclick = () => body.insertAdjacentHTML("beforeend", row({ ticker: "" }));
    $("#cancel").onclick = () => drawHoldings(holdings, trades, today);
    $("#save").onclick = async (e) => {
      const rows = $$("tr", body).map((tr) => ({
        ticker: $(".t", tr).value.trim().toUpperCase(), shares: parseFloat($(".s", tr).value), cost_basis: parseFloat($(".c", tr).value) || 0,
      })).filter((r) => r.ticker || r.shares);
      if (rows.some((r) => !r.ticker || !(r.shares > 0))) return say(msg, "Every row needs a stock and more than zero shares.", true);
      e.target.disabled = true;
      say(msg, "Saving…");
      try {
        await api("/api/portfolio/holdings", "PUT", rows);
        drawHoldings(rows, trades, today, "Saved.");
      } catch (err) {
        e.target.disabled = false;
        say(msg, err.message, true);
      }
    };
  }

  // ── Research ────────────────────────────────────────────────────────────
  const change = (series, from) => {
    const last = series[series.length - 1];
    return num(last) && num(from) ? (last / from - 1) * 100 : null;
  };

  function stocksPanel(d, box) {
    const dates = (d.comparison || []).map((p) => asDate(p.date));
    if (dates.length < 2) { box.innerHTML = empty("Price history appears after the next daily run."); return; }
    const end = dates[dates.length - 1];
    const periods = { Week: new Date(end - 7 * window.PI.DAY), Month: new Date(end - 30 * window.PI.DAY), Year: new Date(end.getFullYear(), 0, 0) };
    const state = { period: "Year", stock: d.holdings[0]?.ticker, chart: { range: "1Y" } };

    function draw() {
      const at = Math.max(0, dates.map((x) => x <= periods[state.period]).lastIndexOf(true));
      const spy = change(d.comparison.map((p) => 1 + p.spy / 100), 1 + d.comparison[at].spy / 100);
      const rows = d.holdings.map((h) => {
        const closes = d.prices?.[h.ticker] || [];
        return { ticker: h.ticker, own: change(closes, closes[at]) };
      }).sort((a, b) => (b.own ?? -1e9) - (a.own ?? -1e9));
      box.innerHTML = `
        <div class="tabs" role="group" aria-label="Period">${Object.keys(periods).map((p) => `<button type="button" data-period="${p}" aria-pressed="${p === state.period}">${p}</button>`).join("")}</div>
        <p class="muted">The S&amp;P 500 returned ${pct(spy)} over this period. Select a stock to chart it.</p>
        ${table(["Stock", "Return", "Ahead of S&P by"], rows.map((r) => [
          `<button type="button" class="ticker" data-stock="${esc(r.ticker)}" aria-pressed="false">${esc(r.ticker)}</button>`,
          colored(r.own), num(r.own) && num(spy) ? colored(r.own - spy) : "n/a"]))}
        <h2 id="chart-title"></h2><div class="chart" id="stock-chart"></div>`;
      $$("[data-period]", box).forEach((b) => (b.onclick = () => { state.period = b.dataset.period; reorder(box, draw); $(`[data-period="${state.period}"]`, box).focus(); }));
      $$("[data-stock]", box).forEach((b) => (b.onclick = () => { state.stock = b.dataset.stock; chart(); $("#chart-title", box).scrollIntoView({ block: "nearest" }); }));
      chart();
    }

    function chart() {
      const closes = d.prices?.[state.stock] || [];
      let base, spyBase;
      const rows = d.comparison.flatMap((p, i) => {
        if (!num(closes[i])) return [];
        base ??= closes[i];
        spyBase ??= p.spy;
        return [{ date: p.date, stock: (closes[i] / base - 1) * 100, spy: ((1 + p.spy / 100) / (1 + spyBase / 100) - 1) * 100 }];
      });
      $("#chart-title", box).textContent = `${state.stock} against the S&P 500`;
      lineChart($("#stock-chart", box), rows, [{ key: "stock", label: state.stock, color: "var(--you)", width: 2.5 }, SPY_LINE], state.chart);
    }
    draw();
  }

  function drawdowns(series) {
    let peak = -Infinity;
    return series.map((v) => { peak = Math.max(peak, 1 + v / 100); return ((1 + v / 100) / peak - 1) * 100; });
  }

  function riskPanel(d, box) {
    const c = d.comparison || [];
    if (c.length < 2) { box.innerHTML = empty("Price history appears after the next daily run."); return; }
    const you = drawdowns(c.map((p) => p.portfolio)), spy = drawdowns(c.map((p) => p.spy));
    const rows = c.map((p, i) => ({ date: p.date, you: you[i], spy: spy[i] }));
    const stat = (label, value, note) => `<div><dt>${label}</dt><dd>${value}</dd><small>${note}</small></div>`;
    const bars = (list, name) => table([name, "Share of portfolio"], list.map((x) => [
      esc(x.ticker || x.sector), `<span class="meter"><i style="--w:${Math.min(100, x.weight_pct)}%"></i></span>${plain(x.weight_pct)}`]));
    const corr = d.correlation || {};

    box.innerHTML = `
      <dl class="stats">
        ${stat("Biggest fall in the past year", plain(-Math.min(...you)), `S&amp;P 500: ${plain(-Math.min(...spy))}`)}
        ${stat("Below your peak now", plain(-you[you.length - 1]), `S&amp;P 500: ${plain(-spy[spy.length - 1])}`)}
        ${stat("Largest position", plain(Math.max(...d.holdings.map((h) => h.weight_pct || 0))), esc([...d.holdings].sort((a, b) => b.weight_pct - a.weight_pct)[0]?.ticker))}
      </dl>
      <h2>How far below the peak</h2><div class="chart" id="dd"></div>
      <h2>Where the money is</h2>${bars([...d.holdings].sort((a, b) => b.weight_pct - a.weight_pct), "Stock")}${bars(d.sector_exposure || [], "Sector")}
      <h2>Which stocks move together</h2>
      <p class="muted">Daily returns over the last 60 trading days. 1.00 means in step, 0 means no link. Darker means more alike.</p>
      ${corr.matrix?.length ? `<div class="scroll"><table class="data corr"><thead><tr><th></th>${corr.tickers.map((t) => `<th scope="col">${esc(t)}</th>`).join("")}</tr></thead><tbody>${corr.tickers.map((t, i) =>
        `<tr><th scope="row">${esc(t)}</th>${corr.matrix[i].map((v, j) => (i === j ? "<td></td>" : `<td style="--heat:${Math.round(Math.max(0, v) * 55)}%">${v.toFixed(2)}</td>`)).join("")}</tr>`).join("")}</tbody></table></div>` : empty("Not enough price history.")}`;
    lineChart($("#dd", box), rows, [{ key: "you", label: "You", color: "var(--you)", width: 2.5 }, SPY_LINE], { range: "1Y", rebase: false });
  }

  let factorCache;
  function factorsPanel(box) {
    return into(box, async () => {
      factorCache ??= await api("/api/factors");
      const s = factorCache.signals || [];
      box.innerHTML = `
        <p class="muted">A score from 0 to 100 built from recent price behaviour: momentum 35%, strength against the S&amp;P 500 25%, calm (low volatility) 20%, closeness to the three-month high 15%, upcoming events 5%. It describes the past few weeks and predicts nothing.</p>
        ${table(["Stock", "Score", "Past month", "Against S&amp;P", "Volatility", "Off 3-month high"], s.map((r) => [
          esc(r.ticker), `<span class="meter"><i style="--w:${r.composite_score}%"></i></span>${r.composite_score.toFixed(0)}`,
          colored(r.momentum_21d_pct, 1), colored(r.relative_strength_21d_pct, 1), plain(r.volatility_21d_pct), plain(-r.drawdown_pct)]))}`;
    }, "Scoring your stocks. This takes about 20 seconds…");
  }

  function marketPanel(d, box) {
    const r = d.regime || {}, rt = d.rates || {}, fg = d.fear_greed || {};
    const stat = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    const releases = (d.macro_events || []).filter((m) => {
      const day = asDate(m.release_date);
      return day >= asDate(d.generated_at) && day.getDay() % 6 !== 0;   // official releases aren't at weekends
    });
    box.innerHTML = `
      <dl class="stats">
        ${stat("10-year Treasury", plain(rt.ten_year_yield, 2))}${stat("VIX", num(rt.vix) ? rt.vix.toFixed(1) : "n/a")}
        ${stat("Fear and greed", num(fg.score) ? Math.round(fg.score) : "n/a")}${stat("Market regime", esc(r.label || "n/a"))}
      </dl>
      <h2>Sectors</h2>${table(["Sector", "Week", "Month"], (d.sector_rotation || []).map((s) => [esc(s.Sector), esc(s.Weekly), esc(s.Monthly)]))}
      <h2>Economic releases ahead</h2>${table(["Release", "Date", "Expected", "Last"], releases.map((m) => [esc(m.event), short(m.release_date), esc(m.expected), esc(m.actual)]))}
      <h2>Recent filings from your companies</h2>${table(["Company", "Filing", "Filed"], (d.sec_filings || []).map((f) => [esc(f.Ticker), link(f.url, `${f.Form}, ${f.Type}`), short(f.Date)]))}`;
  }

  async function pageResearch() {
    main.innerHTML = head("Research", "How each stock is doing, where the risk sits, and what the market is doing.") + '<div id="research-body"></div>';
    await into($("#research-body"), async () => {
      const d = await daily();
      $("#research-body").innerHTML = `<p class="muted">Figures as of the ${short(new Date(d.generated_at).toLocaleDateString("en-CA"))} run.</p><div id="tabs"></div>`;
      tabs($("#tabs"), ["Stocks", "Risk", "Factors", "Market"], {
        Stocks: (box) => stocksPanel(d, box), Risk: (box) => riskPanel(d, box),
        Factors: factorsPanel, Market: (box) => marketPanel(d, box),
      });
    });
  }

  // ── Strategy ────────────────────────────────────────────────────────────
  const LIMITS = [
    ["max_position_weight", "Most in any one stock", 10, 40, 25],
    ["max_sector_weight", "Most in any one sector", 20, 70, 45],
    ["min_position_weight", "Least worth holding", 0, 10, 2],
    ["rebalance_threshold", "Ignore changes smaller than", 1, 10, 3],
  ];

  function pageStrategy() {
    main.innerHTML = head("Strategy", "Try out a different mix of the stocks you own. Nothing here places a real trade, and none of it is advice.") + `
      <ol class="steps">
        <li><h2>Set your limits</h2><div class="body">
          <div class="fields">${LIMITS.map(([id, label, lo, hi, v]) => `<label>${label}: <output id="o-${id}">${v}%</output><input type="range" id="${id}" min="${lo}" max="${hi}" value="${v}"></label>`).join("")}</div>
          <div class="actions"><button type="button" class="primary" id="suggest">Suggest a mix</button></div></div></li>
        <li id="step-mix" data-locked><h2>See the suggested mix</h2><div class="body" id="mix"></div></li>
        <li id="step-test" data-locked><h2>Test the method on the past</h2><div class="body">
          <p class="muted">This replays a simpler version of the scoring method on the stocks you own today, changing the mix every few weeks. It does <strong>not</strong> use your limits above (it always caps a stock at 22%), and because you already know these stocks did well enough to keep, the past will look kinder than it was.</p>
          <div class="fields">
            <label>How far back<select id="look"><option value="90">3 months</option><option value="180" selected>6 months</option><option value="365">1 year</option></select></label>
            <label>Change the mix<select id="freq"><option value="5">Weekly</option><option value="21" selected>Monthly</option><option value="63">Quarterly</option></select></label>
            <button type="button" class="primary" id="test">Run the test</button>
          </div><div id="result"></div></div></li>
        <li id="step-paper"><h2>Paper trade it</h2><div class="body" id="paper"></div></li>
      </ol>`;

    LIMITS.forEach(([id]) => ($("#" + id).oninput = (e) => ($("#o-" + id).textContent = e.target.value + "%")));

    let trades = [];
    $("#suggest").onclick = async (e) => {
      const button = e.target, limits = Object.fromEntries(LIMITS.map(([id]) => [id, +$("#" + id).value / 100]));
      button.disabled = true;
      $("#step-mix").removeAttribute("data-locked");
      await into($("#mix"), async () => {
        const d = await api("/api/construction", "POST", limits);
        if (d.status !== "Ready") throw new Error(d.message || "No suggestion is available right now.");
        trades = d.trades || [];
        const over = d.targets.filter((t) => t.target_weight_pct > limits.max_position_weight * 100 + 0.1).map((t) => t.ticker)
          .concat((d.sector_targets || []).filter((s) => s.target_weight_pct > limits.max_sector_weight * 100 + 0.1).map((s) => s.sector));
        $("#mix").innerHTML = `
          ${over.length ? `<p class="note">These limits can’t all be met with the stocks you own: ${over.map(esc).join(", ")} still goes over.</p>` : ""}
          <p class="muted">Higher-scoring, calmer stocks get more. Changing to this mix would move ${plain(d.summary.turnover_pct, 0)} of the portfolio.</p>
          ${table(["Stock", "You have", "Suggested", "To get there"], d.targets.map((t) => {
            const trade = trades.find((x) => x.ticker === t.ticker);
            return [esc(t.ticker), plain(t.current_weight_pct), plain(t.target_weight_pct),
              trade ? `${trade.trade_value >= 0 ? "Buy" : "Sell"} ${money(Math.abs(trade.trade_value))}` : "Leave it"];
          }))}
          <div class="actions">${trades.length ? '<button type="button" id="queue">Add these to paper trading</button>' : empty("Every difference is smaller than your threshold.")}</div>
          <p class="msg" id="queue-msg" role="status"></p>`;
        $("#step-test").removeAttribute("data-locked");
        const queue = $("#queue");
        if (queue) queue.onclick = async () => {
          queue.disabled = true;
          try {
            const res = await api("/api/construction/save-recommendations", "POST", { trades });
            say($("#queue-msg"), `Added ${res.saved} to step 4 for you to approve or reject.`);
            paper();
          } catch (err) {
            queue.disabled = false;
            say($("#queue-msg"), err.message, true);
          }
        };
      }, "Working out a mix. This takes about 30 seconds…");
      button.disabled = false;
    };

    $("#test").onclick = async (e) => {
      const button = e.target;
      button.disabled = true;
      await into($("#result"), async () => {
        const d = await api("/api/backtesting", "POST", { benchmark: "SPY", lookback_days: +$("#look").value, rebalance_frequency_days: +$("#freq").value, transaction_cost_bps: 10, initial_capital: 10000 });
        if (d.status !== "Ready") throw new Error(d.message || "The test couldn’t run.");
        const m = d.metrics, first = d.equity_curve[0];
        const rows = d.equity_curve.map((p) => ({ date: p.date, method: (p.strategy_value / first.strategy_value - 1) * 100, spy: (p.benchmark_value / first.benchmark_value - 1) * 100 }));
        $("#result").innerHTML = `
          <p class="sub">In this replay the method returned ${colored(m.strategy_total_return_pct)} and the S&amp;P 500 ${colored(m.benchmark_total_return_pct)}. Its worst fall was ${plain(-m.max_drawdown_pct)}, against ${plain(-m.benchmark_max_drawdown_pct)} for the S&amp;P.</p>
          <div class="chart" id="bt-chart"></div>`;
        lineChart($("#bt-chart"), rows, [{ key: "method", label: "Method", color: "var(--you)", width: 2.5 }, SPY_LINE], { range: "1Y" });
      }, "Replaying the past…");
      button.disabled = false;
    };

    paper();
  }

  function paper() {
    const box = $("#paper");
    return into(box, async () => {
      const [summary, pending, ledger] = await Promise.all([
        api("/api/execution/summary"), api("/api/execution/recommendations?status=Pending"), api("/api/execution/ledger")]);
      box.innerHTML = `
        <p class="muted">A practice ledger. Approving records a pretend trade so you can see later how it would have gone.</p>
        <div class="fields"><label>Pretend cash balance<input type="number" id="cash" step="any" value="${summary.cash_balance}"></label><button type="button" id="save-cash">Update balance</button></div>
        <h3>Waiting for you</h3>
        ${pending.length ? table(["Stock", "Trade", "Price to record", "Decision"], pending.map((r) => [
          esc(r.ticker), `${esc(r.action)} ${money(Math.abs(r.trade_value))}`,
          `<input type="number" step="any" data-price="${r.id}" aria-label="Price for ${esc(r.ticker)}" placeholder="optional">`,
          `<button type="button" data-decide="approve" data-id="${r.id}">Approve</button> <button type="button" data-decide="reject" data-id="${r.id}">Reject</button>`]))
          : empty("Nothing waiting. Add a suggested mix from step 2.")}
        <p class="msg" id="paper-msg" role="status"></p>
        <h3>Pretend trades so far</h3>
        ${ledger.length ? table(["When", "Stock", "Trade", "Price"], ledger.map((t) => [esc(String(t.executed_at).slice(0, 10)), esc(t.ticker), `${esc(t.action)} ${money(Math.abs(t.trade_value))}`, t.simulated_price == null ? "n/a" : money(t.simulated_price)])) : empty("None yet.")}`;
      const act = async (button, work) => {
        button.disabled = true;
        try { await work(); paper(); } catch (err) { button.disabled = false; say($("#paper-msg"), err.message, true); }
      };
      $("#save-cash").onclick = (e) => act(e.target, () => api("/api/execution/cash", "POST", { value: +$("#cash").value || 0 }));
      $$("[data-decide]", box).forEach((b) => (b.onclick = () => act(b, () => api(`/api/execution/recommendations/${b.dataset.id}/${b.dataset.decide}`, "POST",
        { note: "", simulated_price: parseFloat($(`[data-price="${b.dataset.id}"]`, box).value) || null }))));
    }, "Loading the practice ledger…");
  }

  // ── Daily run ───────────────────────────────────────────────────────────
  async function pageRun() {
    main.innerHTML = head("Daily run", "Your Mac builds the dashboard and sends the email at 4:30 PM.") + '<div id="status"></div><div id="today"></div>';
    into($("#status"), async () => {
      const { last_run: run, dashboard_url: url } = await api("/api/newsletter/status");
      if (!run) { $("#status").innerHTML = empty("No run has been recorded yet."); return; }
      const mark = (v) => (v == null ? '<span class="muted">Skipped</span>' : v ? '<span class="up">Done</span>' : '<span class="down">Failed</span>');
      const failed = [run.generate_ok, run.send_ok, run.deploy_ok].includes(false);
      $("#status").innerHTML = `
        <h2>${failed ? "The last run had a problem" : "The last run worked"}</h2>
        <p class="muted">${new Date(run.recorded_at).toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
        <dl class="stats"><div><dt>Built</dt><dd>${mark(run.generate_ok)}</dd></div><div><dt>Dashboard published</dt><dd>${mark(run.deploy_ok)}</dd></div><div><dt>Email sent</dt><dd>${mark(run.send_ok)}</dd></div></dl>
        ${run.error ? `<p class="note">${esc(run.error)}</p>` : ""}
        <p>${link(url, "Open the published dashboard")}</p>`;
    }, "Checking the last run. The server can take a minute to wake…");
    into($("#today"), async () => {
      const d = await daily();
      const alerts = (d.alerts || []).filter((a) => a.type !== "Regime Shift");
      $("#today").innerHTML = `<h2>Alerts from the latest run</h2>
        ${alerts.length ? `<ul class="list">${alerts.map((a) => `<li><strong>${esc(a.ticker)}</strong> ${esc(a.detail)}</li>`).join("")}</ul>` : empty("No alerts.")}
        <h2>Why there’s no send button</h2>
        <p class="sub">Sending from the web could email you twice, and it would mean copying your passwords onto a public server.</p>`;
    });
  }

  // ── Shell ───────────────────────────────────────────────────────────────
  const PAGES = { holdings: pageHoldings, research: pageResearch, strategy: pageStrategy, run: pageRun };

  function go(focus) {
    const id = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : "holdings";
    $$(".nav-bar nav a", document).forEach((a) => (a.hash === "#" + id ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    document.title = `${$(`.nav-bar nav a[href="#${id}"]`, document).textContent}, Control Center`;
    // Each page uses its own ids, so a slow reply for the last page has nowhere to draw.
    main.innerHTML = "";
    PAGES[id]();
    if (focus) main.focus();
  }

  const button = document.getElementById("theme");
  const setTheme = (t) => { document.documentElement.dataset.theme = t; button.setAttribute("aria-pressed", String(t === "dark")); };
  let saved = null;
  try { saved = localStorage.getItem("pi-theme"); } catch (e) { /* private window */ }
  setTheme(saved || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  button.onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    setTheme(next);
    try { localStorage.setItem("pi-theme", next); } catch (e) { /* private window */ }
  };

  window.addEventListener("hashchange", () => go(true));
  go(false);
})();
