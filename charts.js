/* Charts tab: Tracking Whitebark Pine summaries for the project manager.
 * Plain HTML/SVG, no chart library. app.js calls QC_CHARTS.render(list, ctx) with the
 * filtered records whenever the charts tab is showing or the filters change.
 */
window.QC_CHARTS = (() => {
  // Brand land family, read from the current light / dark theme (styles.css --c-* variables):
  // sage = presence, pine (light) or pale green (dark) = absence, gray = other.
  let COL = {};
  function readColours() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    COL = { pres: v("--c-pres"), abs: v("--c-abs"), other: v("--c-other"), grid: v("--c-grid"), warn: v("--c-warn"), light: v("--c-light") };
  }

  let X;
  const t = (k, v) => X.t(k, v);
  const esc = (v) => X.esc(v);
  const num = (v, d = 0) => (v == null || isNaN(v) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
  const pct = (v) => (v == null ? "—" : num(v, v < 10 && v > 0 ? 1 : 0));
  const multi = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
  const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
  const numDay = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  // presenceOnly (WPEF page): one record type, so no presence / absence split and no
  // volunteer chart; every record counts as one series.
  const ONE = () => !!(window.QC_CONFIG || {}).presenceOnly;
  const typeKey = (r) => (ONE() || r.attr.record_type === "Presence" ? "pres" : r.attr.record_type === "Absence" ? "abs" : "other");

  const tableHtml = (head, rows) =>
    `<table class="data"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;
  const legend = (items) =>
    `<div class="legend">${items.map(([c, label, shape]) => `<span><i class="${shape || "dot"}" style="background:${c}"></i>${esc(label)}</span>`).join("")}</div>`;
  const empty = () => ({ html: `<p class="empty">${esc(t("ch_empty"))}</p>`, table: null });

  // ---------- tiles ----------
  function rustStatus(v) {
    const a = multi(v);
    if (!a.length) return null;
    if (a.includes("yes") || a.some((x) => ["swollen_zone", "rodent_mammal_chewing", "roughened_bark", "old_cankers", "sporulating_cankers"].includes(x))) return "signs";
    if (a.some((x) => /^no/.test(x))) return "none";
    return "unknown";
  }
  function tiles(list) {
    const pres = list.filter((r) => r.attr.record_type === "Presence");
    const abs = list.filter((r) => r.attr.record_type === "Absence");
    const vols = new Set(list.map((r) => r.attr.volunteer_id || r.attr.volunteer_name).filter(Boolean));
    const checked = list.filter((r) => r.qc).length, approved = list.filter((r) => r.qc === "Approved").length;
    const share = list.length ? (checked / list.length) * 100 : 0;
    const assessed = pres.map((r) => rustStatus(r.attr.blister_rust)).filter((s) => s === "signs" || s === "none");
    const rust = assessed.filter((s) => s === "signs").length;
    return `
      <div class="tile"><div class="label">${esc(t("tile_records"))}</div><div class="value">${num(list.length)}</div></div>
${ONE() ? "" : `
      <div class="tile"><div class="label">${esc(t("tile_presence"))}</div><div class="value">${num(pres.length)}</div></div>
      <div class="tile"><div class="label">${esc(t("tile_absence"))}</div><div class="value">${num(abs.length)}</div></div>`}
      <div class="tile"><div class="label">${esc(t("tile_volunteers"))}</div><div class="value">${num(vols.size)}</div></div>
      <div class="tile wide"><div class="label">${esc(t("tile_checked"))}</div><div class="value">${num(checked)} <small>/ ${num(list.length)}</small></div>
        <div class="meter"><span style="width:${share}%"></span></div><div class="delta">${esc(t("tile_approved_of", { n: num(approved) }))}</div></div>
      <div class="tile"><div class="label">${esc(t("tile_rust"))}</div><div class="value">${assessed.length ? pct((rust / assessed.length) * 100) + "%" : "—"}</div>
        <div class="delta">${esc(t("tile_rust_of", { n: num(assessed.length) }))}</div></div>`;
  }

  // ---------- 1. records per week ----------
  function weekly(list) {
    const dated = list.filter((r) => r.date);
    if (!dated.length) return empty();
    const monday = (d) => { const n = dayNum(d); return n - ((new Date(n * 864e5).getUTCDay() + 6) % 7); };
    const days = dated.map((r) => r.date).sort();
    const w0 = monday(X.filters.from || days[0]), w1 = monday(X.filters.to || days[days.length - 1]);
    const weeks = [];
    for (let w = w0; w <= w1; w += 7) weeks.push({ w, pres: 0, abs: 0, other: 0 });
    const byW = new Map(weeks.map((x) => [x.w, x]));
    for (const r of dated) { const b = byW.get(monday(r.date)); if (b) b[typeKey(r)]++; }
    const max = Math.max(1, ...weeks.map((b) => b.pres + b.abs + b.other));
    const step = max <= 10 ? 2 : max <= 25 ? 5 : max <= 60 ? 10 : max <= 150 ? 25 : 50;
    const top = Math.ceil(max / step) * step;
    const W = 760, H = 260, Lm = 36, R = 10, T = 12, B = 34;
    const bw = (W - Lm - R) / weeks.length;
    const y = (v) => T + (1 - v / top) * (H - T - B);
    let svg = `<svg viewBox="0 0 ${W} ${H}" class="line" role="img" aria-label="${esc(t("ch_weekly_h"))}">`;
    for (let v = 0; v <= top; v += step)
      svg += `<line x1="${Lm}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${COL.grid}"/><text x="${Lm - 6}" y="${y(v) + 4}" class="tick" text-anchor="end">${num(v)}</text>`;
    let lastMonth = "", lastLabelX = -Infinity;
    weeks.forEach((b, i) => {
      const x = Lm + i * bw, gap = Math.min(2, bw * 0.15);
      let base = 0;
      const tipTxt = ONE() ? t("wk_tip_one", { date: numDay(b.w), n: b.pres })
        : t("wk_tip", { date: numDay(b.w), p: b.pres, a: b.abs, o: b.other ? t("wk_tip_other", { n: b.other }) : "" });
      for (const k of ["pres", "abs", "other"]) {
        if (!b[k]) continue;
        svg += `<rect x="${x + gap / 2}" y="${y(base + b[k])}" width="${Math.max(1, bw - gap)}" height="${y(base) - y(base + b[k])}" fill="${COL[k]}" data-tip="${esc(tipTxt)}"/>`;
        base += b[k];
      }
      if (!base) svg += `<rect x="${x}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent" data-tip="${esc(tipTxt)}"/>`;
      const m = numDay(b.w + 3).slice(0, 7);
      if (m !== lastMonth && x - lastLabelX > 44) {
        lastMonth = m;
        lastLabelX = x;
        svg += `<text x="${x}" y="${H - B + 16}" class="tick">${esc(new Date((b.w + 3) * 864e5).toLocaleDateString("en-US", { month: "short", year: i === 0 || m.endsWith("-01") ? "2-digit" : undefined, timeZone: "UTC" }))}</text>`;
      }
    });
    svg += `</svg>`;
    if (ONE()) return { html: svg, table: [[t("tb_week"), t("tb_records")], weeks.map((b) => [numDay(b.w), b.pres])] };
    const rows = weeks.map((b) => [numDay(b.w), b.pres, b.abs, b.other, b.pres + b.abs + b.other]);
    return {
      html: svg + legend([[COL.pres, t("type_Presence"), "sq"], [COL.abs, t("type_Absence"), "sq"], [COL.other, t("type_other"), "sq"]]),
      table: [[t("tb_week"), t("tb_presence"), t("tb_absence"), t("tb_other"), t("tb_records")], rows],
    };
  }

  // ---------- 2. by national forest ----------
  function forests(list) {
    if (!list.length) return empty();
    const m = new Map();
    for (const r of list) {
      const k = r.forest || t("forest_none");
      if (!m.has(k)) m.set(k, { name: k, n: 0, pres: 0, abs: 0, other: 0, checked: 0, approved: 0 });
      const o = m.get(k);
      o.n++; o[typeKey(r)]++;
      if (r.qc) o.checked++;
      if (r.qc === "Approved") o.approved++;
    }
    const rows = [...m.values()].sort((a, b) => b.n - a.n);
    const max = Math.max(...rows.map((r) => r.n));
    let h = `<div class="fo">`;
    for (const r of rows) {
      const w = (v) => (v / max) * 100;
      const tip = t(ONE() ? "fo_tip_one" : "fo_tip", { forest: r.name, n: r.n, p: r.pres, c: r.checked });
      h += `<div class="fo-row" data-tip="${esc(tip)}"><div class="fo-name">${esc(r.name.replace(/ National Forest$/, " NF"))}</div>
        <div class="fo-bars"><div class="fo-bar">${["pres", "abs", "other"].map((k) => (r[k] ? `<span style="width:${w(r[k])}%;background:${COL[k]}"></span>` : "")).join("")}</div>
        <div class="fo-bar thin"><span style="width:${w(r.checked)}%;background:${COL.pres}"></span><span style="width:${w(r.n - r.checked)}%;background:${COL.light}"></span></div></div>
        <div class="fo-n num">${num(r.n)}<small>${esc(t("tile_checked").toLowerCase())} ${num(r.checked)}</small></div></div>`;
    }
    h += `</div>`;
    if (ONE()) {
      h += legend([[COL.pres, t("fo_records"), "sq"], [COL.light, t("fo_unchecked") + " (thin bar)", "sq"]]);
      return { html: h, table: [[t("tb_forest"), t("tb_records"), t("tb_checked"), t("tb_approved")], rows.map((r) => [r.name, r.n, r.checked, r.approved])] };
    }
    h += legend([[COL.pres, t("type_Presence"), "sq"], [COL.abs, t("type_Absence"), "sq"], [COL.other, t("type_other"), "sq"], [COL.light, t("fo_unchecked") + " (thin bar)", "sq"]]);
    return {
      html: h,
      table: [[t("tb_forest"), t("tb_records"), t("tb_presence"), t("tb_absence"), t("tb_other"), t("tb_checked"), t("tb_approved")],
        rows.map((r) => [r.name, r.n, r.pres, r.abs, r.other, r.checked, r.approved])],
    };
  }

  // ---------- 3. tree health ----------
  function health(list) {
    const pres = list.filter((r) => r.attr.record_type === "Presence");
    if (!pres.length) return empty();
    const tableRows = [];
    const panel = (title, cats, catOf) => {
      const vals = pres.map((r) => catOf(r)).filter((v) => v != null);
      const tot = vals.length;
      let h = `<div class="bt"><h3>${esc(title)}</h3><p class="foot">${esc(t("h_n", { n: num(tot) }))}</p><div class="hb">`;
      for (const [code, label, color] of cats) {
        const n = vals.filter((v) => v === code).length, v = tot ? (n / tot) * 100 : 0;
        tableRows.push([title, label, n, pct(v) + "%"]);
        h += `<div class="hb-row" data-tip="${esc(t("h_tip", { q: label, v: pct(v), n, tot }))}"><div class="hb-label">${esc(label)}</div>
          <div class="hb-track"><span style="width:${v}%;background:${color || COL.pres}"></span></div><div class="hb-val num">${pct(v)}%</div></div>`;
      }
      return h + `</div></div>`;
    };
    const ternary = [["signs", t("h_signs"), COL.warn], ["none", t("h_none"), COL.pres], ["unknown", t("h_unknown"), COL.other]];
    let h = panel(t("h_rust"), ternary, (r) => rustStatus(r.attr.blister_rust));
    h += panel(t("h_mpb"), ternary, (r) => {
      const a = multi(r.attr.mountain_pine_beetle);
      if (!a.length) return null;
      if (a.includes("yes") || a.some((x) => ["pin_holes_in_tree_trunk", "pitch_tubes", "frass", "galleries_under_bark"].includes(x))) return "signs";
      if (a.some((x) => /^no/.test(x))) return "none";
      return "unknown";
    });
    const flagged = [...new Set(pres.map((r) => r.attr.flagged_branches).filter(Boolean))];
    const order = ["Live, healthy tree, no flagged branches", "One or two flagged branches", "1/3 of the tree dead", "2/3 of the tree dead", "More than 2/3 dead",
      "100% dead with red flagged needles still attached", "100% dead with no needles remaining"];
    flagged.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
    h += panel(t("h_flagged"), flagged.map((f, i) => [f, f, i === 0 ? COL.pres : COL.warn]), (r) => r.attr.flagged_branches || null);
    h += panel(t("h_cones"), [["yes", t("h_yes"), COL.pres], ["no", t("h_no"), COL.abs], ["unknown", t("h_unknown"), COL.other]], (r) => {
      const a = multi(r.attr.cone_conelet_presence);
      if (!a.length) return null;
      if (a.includes("Cones") || a.includes("Conelets") || a.includes("yes")) return "yes";
      if (a.includes("I_dont_see_any") || a.includes("no")) return "no";
      return "unknown";
    });
    return { html: `<div class="comp health">${h}</div>`, table: [[t("tb_question"), t("tb_answer"), t("tb_trees"), t("tb_share")], tableRows] };
  }

  // ---------- 4. volunteers ----------
  function volunteers(list) {
    if (!list.length) return empty();
    const m = new Map();
    for (const r of list) {
      const k = r.attr.volunteer_id || r.attr.volunteer_name || "?";
      if (!m.has(k)) m.set(k, { name: X.volunteerOf(r.attr) || "?", id: r.attr.volunteer_id || "", n: 0, pres: 0, abs: 0, last: "", err: 0 });
      const o = m.get(k);
      o.n++;
      if (r.attr.record_type === "Presence") o.pres++;
      if (r.attr.record_type === "Absence") o.abs++;
      if (r.date > o.last) o.last = r.date;
      if (X.counts(r).errors) o.err++;
      if (r.attr.volunteer_name) o.name = r.attr.volunteer_name;
    }
    const rows = [...m.values()].sort((a, b) => b.n - a.n);
    const shown = rows.slice(0, 15), max = shown[0].n;
    let h = `<div class="hb vol">`;
    for (const r of shown)
      h += `<div class="hb-row" data-tip="${esc(`${r.name}: ${r.pres} presence, ${r.abs} absence, last ${r.last}`)}"><div class="hb-label">${esc(r.name)}</div>
        <div class="hb-track"><span style="width:${(r.pres / max) * 100}%;background:${COL.pres}"></span><span style="width:${(r.abs / max) * 100}%;background:${COL.abs}"></span><span style="width:${((r.n - r.pres - r.abs) / max) * 100}%;background:${COL.other}"></span></div>
        <div class="hb-val num">${num(r.n)}</div></div>`;
    h += `</div>`;
    if (rows.length > shown.length) h += `<p class="foot">Top ${shown.length} of ${rows.length} volunteers. The table lists everyone.</p>`;
    return {
      html: h,
      table: [[t("tb_volunteer"), t("tb_vol_id"), t("tb_records"), t("tb_presence"), t("tb_absence"), t("tb_last"), t("tb_issues")],
        rows.map((r) => [r.name, r.id, r.n, r.pres, r.abs, r.last, r.err])],
    };
  }

  // ---------- render ----------
  const BUILDERS = { weekly, forests, health, volunteers };
  function render(list, ctx) {
    X = ctx;
    readColours();
    document.getElementById("ch-tiles").innerHTML = tiles(list);
    for (const card of document.querySelectorAll("#charts .card[data-chart]")) {
      card.hidden = ONE() && card.dataset.chart === "volunteers";
      if (card.hidden) continue;
      let out;
      try {
        out = BUILDERS[card.dataset.chart](list);
      } catch (e) {
        console.error(e);
        out = { html: `<p class="empty">${esc(t("ch_error", { error: e.message }))}</p>`, table: null };
      }
      card.querySelector(".chart-body").innerHTML = out.html;
      const tb = card.querySelector(".chart-table"), btn = card.querySelector(".tbl-btn");
      tb.innerHTML = out.table ? tableHtml(out.table[0], out.table[1]) : "";
      btn.hidden = !out.table;
      btn.textContent = t(tb.hidden ? "ch_table" : "ch_table_hide");
    }
  }

  // Table toggles and the shared hover tooltip.
  document.addEventListener("click", (e) => {
    const b = e.target.closest("#charts .tbl-btn");
    if (!b) return;
    const tb = b.closest(".card").querySelector(".chart-table");
    tb.hidden = !tb.hidden;
    b.textContent = X ? t(tb.hidden ? "ch_table" : "ch_table_hide") : "";
  });
  const tip = () => document.getElementById("tip");
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest && e.target.closest("#charts [data-tip]");
    if (!el) { tip().hidden = true; return; }
    tip().textContent = el.dataset.tip;
    tip().hidden = false;
  });
  document.addEventListener("scroll", () => (tip().hidden = true), true);
  document.addEventListener("mousemove", (e) => {
    const el = tip();
    if (el.hidden) return;
    const w = el.offsetWidth;
    el.style.left = Math.min(window.innerWidth - w - 8, e.clientX + 14) + "px";
    el.style.top = e.clientY + 16 + "px";
  });

  return { render };
})();
