/* Shop Counter: the sums and matching rules, no screen code. Money is whole cents. */
const Core = (() => {
  const cents = (v) => {
    const s = String(v ?? "").replace(/[$,\s]/g, "");
    return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Math.round(+s * 100) : null;
  };
  const num = (v) => { const s = String(v ?? "").replace(/,/g, "").trim(); return s !== "" && Number.isFinite(+s) ? +s : null; };
  const whole = (v) => { const n = num(v); return n === null ? null : Math.round(n); };
  // The same product can scan as UPC (12 digits) or EAN (13, with a leading 0).
  const code = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "").toLowerCase();
  const key = (i) => `${i.name}|${i.size || ""}`.toLowerCase().replace(/\s+/g, " ").trim();

  // Tax is rounded once per rate, not per line.
  function totals(lines, defRate) {
    const by = new Map();
    let sub = 0, tax = 0;
    for (const l of lines) {
      const amt = l.price * l.qty, r = l.rate ?? defRate ?? 0;
      sub += amt; by.set(r, (by.get(r) || 0) + amt);
    }
    for (const [r, amt] of by) tax += Math.round(amt * r / 100);
    return { sub, tax, total: sub + tax };
  }

  const isLow = (i) => i.par !== null && i.par !== undefined && i.qty + (i.onOrder || 0) <= i.par;
  // Enough to get above the reorder level, in whole packs when a pack size is set.
  function suggest(i) {
    const have = i.qty + (i.onOrder || 0), need = i.par + 1 - have;
    if (need <= 0) return 0;
    return i.reorder > 0 ? i.reorder * Math.ceil(need / i.reorder) : Math.max(need, i.par * 2 - have);
  }

  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    text = text.replace(/^﻿/, "");
    for (let p = 0; p < text.length; p++) {
      const c = text[p];
      if (q) {
        if (c !== '"') cell += c;
        else if (text[p + 1] === '"') { cell += '"'; p++; }
        else q = false;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[p + 1] === "\n") p++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim()));
  }

  const NAMES = {
    name: ["item name", "name", "item"], size: ["variation name", "variation", "size"], brand: ["brand"], sku: ["sku"],
    barcode: ["gtin (barcode)", "gtin", "barcode", "upc", "product code"], cat: ["category", "categories", "reporting category"],
    supplier: ["supplier", "default vendor name", "vendor"], price: ["price"], cost: ["unit cost", "default unit cost", "cost"],
    qty: ["current quantity", "qty", "quantity", "stock"], par: ["stock alert count", "minimum", "par"],
    reorder: ["reorder qty", "reorder"], adult: ["age restricted 21+", "adult", "21+"], rate: ["tax rate %", "tax rate"], archived: ["archived"]
  };
  const t = (v) => String(v ?? "").trim();
  const clean = (r) => ({
    name: [t(r.brand), t(r.name)].filter(Boolean).join(" "), size: t(r.size), sku: t(r.sku), barcode: t(r.barcode),
    cat: t(r.cat ?? r.category), supplier: t(r.supplier), price: cents(r.price), cost: cents(r.cost), qty: whole(r.qty),
    par: whole(r.par), reorder: whole(r.reorder), rate: num(r.rate),
    adult: t(r.adult) === "" ? null : /^(y|yes|true|1)$/i.test(t(r.adult))
  });

  function readImport(text, fileName) {
    if (/\.json$/i.test(fileName)) {
      const d = JSON.parse(text);
      if (d.kind === "shop-counter") throw new Error("That is a Shop Counter backup. Use Restore a backup instead.");
      if (d.public) throw new Error("That is the website copy, which has no real counts. Use the Shelf Count backup.");
      if (!Array.isArray(d.items)) throw new Error("No item list found in that file.");
      return safe(d.items.map(clean).filter((i) => i.name));
    }
    const [head, ...rows] = parseCsv(text);
    if (!head) throw new Error("That file is empty.");
    const h = head.map((c) => c.trim().toLowerCase()), at = {};
    for (const [f, opts] of Object.entries(NAMES)) {
      const p = opts.map((o) => h.indexOf(o)).find((x) => x >= 0);
      if (p !== undefined) at[f] = p;
    }
    for (const [f, start, label] of [["qty", "current quantity", "Current Quantity"], ["par", "stock alert count", "Stock Alert Count"]]) {
      if (at[f] !== undefined) continue; // Square adds the location to these columns' names
      const hits = h.map((c, p) => c.startsWith(start) ? p : -1).filter((p) => p >= 0);
      if (hits.length > 1) throw new Error(`That file has stock for several locations. Keep one ${label} column.`);
      if (hits.length) at[f] = hits[0];
    }
    if (at.name === undefined) throw new Error("No item name column found.");
    const live = at.archived === undefined ? rows : rows.filter((r) => !/^(y|yes|true)$/i.test(t(r[at.archived])));
    return safe(live.map((r) => clean(Object.fromEntries(Object.entries(at).map(([f, p]) => [f, r[p]])))).filter((i) => i.name));
  }
  const safe = (list) => { // Excel shortens long barcodes to 4.9E+10, which makes different items look the same
    if (list.some((i) => /^\d+(\.\d+)?e\+?\d+$/i.test(i.barcode))) throw new Error("A spreadsheet app shortened the barcodes in that file. Set that column to Text and save it again.");
    return list;
  };

  // Match by barcode, then SKU, then name + size. The same item twice in a file: counts add up.
  function compare(items, incoming) {
    const maps = [new Map(), new Map(), new Map()];
    const keys = (i) => [i.barcode && code(i.barcode), i.sku && i.sku.toLowerCase(), key(i)];
    const index = (i, v) => keys(i).forEach((k, n) => { if (k && !maps[n].has(k)) maps[n].set(k, v); });
    const other = (e, i) => { const c = (e.old && e.old.barcode) || (e.in && e.in.barcode); return c && i.barcode && code(c) !== code(i.barcode); };
    const find = (i) => { const k = keys(i); for (let n = 0; n < 3; n++) { const e = k[n] && maps[n].get(k[n]); if (e && !(n === 2 && other(e, i))) return e; } }; // same name, different barcode: two flavors, not one item
    items.forEach((i) => index(i, { old: i, in: null }));
    // one shared entry per old item, whichever key finds it
    const fresh = [], matched = [];
    for (const i of incoming) {
      const hit = find(i);
      if (!hit) { const e = { old: null, in: { ...i } }; fresh.push(e); index(i, e); }
      else if (hit.in) { if (i.qty !== null) hit.in.qty = (hit.in.qty || 0) + i.qty; }
      else { hit.in = { ...i }; matched.push(hit); }
    }
    const diffs = matched.filter((e) => e.in.qty !== null && e.in.qty !== e.old.qty)
      .map((e) => ({ item: e.old, expected: e.old.qty, counted: e.in.qty, diff: e.in.qty - e.old.qty }));
    const hit = new Set(matched.map((e) => e.old.id));
    return { fresh: fresh.map((e) => e.in), matched, diffs, missing: items.filter((i) => !hit.has(i.id)) };
  }
  // A file only fills in blanks. It never changes a price, and never turns the ID check off.
  const blank = (v) => v === null || v === undefined || v === "";
  function merge(old, inc) {
    const o = { ...old };
    for (const f of ["size", "sku", "barcode", "cat", "supplier", "price", "cost", "par", "reorder", "rate"]) if (blank(o[f]) && !blank(inc[f])) o[f] = inc[f];
    o.adult = !!(o.adult || inc.adult); return o;
  }

  function report(sales, items, from, to = Infinity) {
    const live = sales.filter((s) => !s.voided && s.at >= from && s.at < to), by = new Map();
    const r = { count: live.length, sub: 0, tax: 0, total: 0, cash: 0, card: 0, profit: 0, costed: 0 };
    for (const s of live) {
      r.sub += s.sub; r.tax += s.tax; r.total += s.total; r[s.pay] += s.total;
      for (const l of s.lines) {
        const amt = l.price * l.qty, k = l.itemId || "other:" + l.name;
        const e = by.get(k) || { name: l.name, size: l.size, qty: 0, amt: 0 };
        e.qty += l.qty; e.amt += amt; by.set(k, e);
        if (l.cost !== null && l.cost !== undefined) { r.profit += amt - l.cost * l.qty; r.costed += amt; }
      }
    }
    r.top = [...by.values()].sort((a, b) => b.amt - a.amt).slice(0, 10);
    r.idle = items.filter((i) => i.qty > 0 && !by.has(i.id)).sort((a, b) => b.qty * (b.cost || 0) - a.qty * (a.cost || 0));
    return r;
  }

  /* ---------- planning: how fast things sell ---------- */
  const DAY = 864e5;
  // Units a day over the last 28 days, or since the first sale if that is sooner. Under 14 days it is a guess, so say nothing.
  function pace(sales, now) {
    const live = sales.filter((s) => !s.voided), first = live.reduce((a, s) => Math.min(a, s.at), Infinity);
    const days = Math.min(28, Math.floor((now - first) / DAY) + 1), from = now - days * DAY, units = new Map(), money = new Map(), since = new Map();
    for (const s of live) for (const l of s.lines) if (l.itemId) since.set(l.itemId, Math.min(since.get(l.itemId) ?? Infinity, s.at));
    if (!(days >= 14)) return { ready: false, days: Number.isFinite(days) ? days : 0, rate: () => null, money };
    for (const s of live) if (s.at > from && s.at <= now) for (const l of s.lines) if (l.itemId) {
      units.set(l.itemId, (units.get(l.itemId) || 0) + l.qty); money.set(l.itemId, (money.get(l.itemId) || 0) + l.qty * l.price);
    }
    return { ready: true, days, money, rate: (id) => { // a new item is judged on its own days, not on the weeks before it arrived
      if (!units.has(id)) return 0;
      const own = Math.floor((now - since.get(id)) / DAY) + 1; return own < 14 ? null : units.get(id) / Math.min(days, own);
    } };
  }
  // Enough to last until the delivery comes, plus 3 days of sales spare (at least 1).
  const level = (rate, lead) => rate > 0 ? Math.ceil(rate * lead + Math.max(1, rate * 3)) : null;
  // A = the items making the first 80% of sales money, B = the next 15%, C = the rest.
  function classes(items, money) {
    const total = [...money.values()].reduce((a, v) => a + v, 0), m = new Map(); let run = 0;
    for (const i of [...items].sort((a, b) => (money.get(b.id) || 0) - (money.get(a.id) || 0))) {
      m.set(i.id, !money.get(i.id) ? "C" : run < total * .8 ? "A" : run < total * .95 ? "B" : "C"); run += money.get(i.id) || 0;
    }
    return m;
  }
  // Count the important things often: 21+ weekly, A monthly, B every 3 months, C twice a year.
  function toCount(items, moves, cls, now, n = 10) {
    const last = new Map(); for (const m of moves) if (m.type === "count") last.set(m.itemId, Math.max(last.get(m.itemId) || 0, m.at));
    const every = (i) => i.adult ? 7 : { A: 30, B: 90, C: 180 }[cls.get(i.id)] || 180;
    return items.map((i) => ({ i, late: last.has(i.id) ? (now - last.get(i.id)) / DAY / every(i) : 1000 - every(i) / 1000 })).filter((x) => x.late >= 1)
      .sort((a, b) => b.late - a.late).slice(0, n).map((x) => x.i);
  }

  /* ---------- prices and money ---------- */
  const margin = (i) => i.price > 0 && i.cost !== null && i.cost !== undefined ? (i.price - i.cost) / i.price * 100 : null;
  // The price that reaches the target, rounded up to end in 9.
  const priceFor = (cost, target) => Math.ceil((cost / (1 - target / 100) + 1) / 10 - 1e-9) * 10 - 1;
  const thin = (items, target) => items.filter((i) => margin(i) !== null && margin(i) < target).sort((a, b) => margin(a) - margin(b));
  const shelf = (items) => items.reduce((a, i) => a + Math.max(0, i.qty) * (i.cost || 0), 0);

  /* ---------- cash drawer ---------- */
  // Each sale, void and cash note belongs to one close (closeId, voidClose), so a wrong clock can't drop one.
  // `from` only matters for the very first close: anything older was never in a drawer we counted.
  function drawer(sales, moves, opening, from = -Infinity) {
    const sum = (a, f) => a.reduce((n, x) => n + f(x), 0), by = (a, p) => sum(a.filter((s) => s.pay === p), (s) => s.total);
    const mine = sales.filter((s) => !s.closeId && s.at >= from), live = mine.filter((s) => !s.voided);
    const undone = sales.filter((s) => s.voided && !s.voidClose && (s.closeId || s.at < from) && s.voided >= from);
    const hand = moves.filter((m) => m.type === "cash" && !m.closeId && m.at >= from);
    const r = { opening, cash: by(live, "cash"), card: by(live, "card"), count: live.length, sub: sum(live, (s) => s.sub), tax: sum(live, (s) => s.tax),
      voids: mine.length - live.length + undone.length, back: by(undone, "cash"), cardBack: by(undone, "card"),
      paidIn: sum(hand.filter((m) => m.delta > 0), (m) => m.delta), paidOut: -sum(hand.filter((m) => m.delta < 0), (m) => m.delta) };
    return { ...r, expected: opening + r.cash - r.back + r.paidIn - r.paidOut };
  }
  // The latest birthday that makes someone 21 today. On Feb 29 that is Feb 28.
  function born21(now) { const d = new Date(now), day = d.getDate(); d.setFullYear(d.getFullYear() - 21); if (d.getDate() !== day) d.setDate(0); return d; }
  const dayDiff = (date, today) => Math.round((Date.parse(date + "T12:00Z") - Date.parse(today + "T12:00Z")) / DAY);

  // Quote every cell, and stop spreadsheet apps running text as a formula.
  const csv = (rows) => rows.map((r) => r.map((v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n");

  // Restore an in-progress sale after reload against the current catalog.
  // Catalog items pick up their latest shelf details (including updated prices);
  // deleted items are skipped; "Other item" lines stay as entered.
  function restoreCart(saved, items) {
    if (!Array.isArray(saved)) return { lines: [], repriced: 0, dropped: 0 };
    const byId = new Map(items.map((i) => [i.id, i]));
    const lines = [];
    let repriced = 0, dropped = 0;
    for (const l of saved) {
      if (!l || typeof l !== "object" || !Number.isInteger(l.qty) || l.qty < 1) continue;
      if (l.itemId === null) {
        if (typeof l.name === "string" && l.name.trim() && Number.isInteger(l.price) && l.price >= 0) {
          lines.push({ itemId: null, name: l.name, size: "", cat: "", price: l.price, cost: null, rate: l.rate ?? null, adult: !!l.adult, qty: l.qty });
        }
        continue;
      }
      const item = byId.get(l.itemId);
      if (!item) { dropped++; continue; }
      const price = item.price !== null && item.price !== undefined ? item.price : l.price;
      if (!Number.isInteger(price) || price < 0) { dropped++; continue; }
      if (Number.isInteger(l.price) && price !== l.price) repriced++;
      lines.push({ itemId: item.id, name: item.name, size: item.size, cat: item.cat, price, cost: item.cost, rate: item.rate, adult: !!item.adult, qty: l.qty });
    }
    return { lines, repriced, dropped };
  }

  return { cents, num, whole, code, key, totals, isLow, suggest, parseCsv, readImport, compare, merge, report, csv, pace, level, classes, toCount, margin, priceFor, thin, shelf, drawer, born21, dayDiff, restoreCart };
})();
if (typeof module !== "undefined") module.exports = Core;
