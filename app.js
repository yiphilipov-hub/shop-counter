/* Shop Counter: register, stock, supplier orders and reports. Everything stays on this device (IndexedDB). */
(() => {
  const $ = (s) => document.querySelector(s);
  const demo = new URLSearchParams(location.search).has("demo");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const usd = (c) => c === null || c === undefined ? "–" : (c < 0 ? "-$" : "$") + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const plain = (c) => c === null || c === undefined ? "" : (c / 100).toFixed(2);
  const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
  const toast = (m) => { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(t.h); t.h = setTimeout(() => t.classList.remove("on"), 2600); };

  const fail = (m) => { const e = document.querySelector("#dlg[open] .err"); if (e) e.textContent = m; else toast(m); return false; }; // a message under a dialog can't be seen

  /* ---------- looks: one color and icon per kind of category ---------- */
  const svg = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
  const LOOKS = [
    [/beer|\bale\b|lager|cider|seltzer/i, 1, '<path d="M6 8h9v12H6zM15 11h3v6h-3M9 12v5M12 12v5M6 8c-1-3 2-4 3-3 1-2 5-2 5 1 2 0 2 2 1 2"/>'],
    [/wine|liquor|spirit|whisk|vodka/i, 2, '<path d="M8 3h8l1 6a5 5 0 0 1-10 0zM12 14v6M8 20h8"/>'],
    [/drink|soda|water|juice|coffee|\btea\b|beverage/i, 3, '<path d="M6 8h12l-1.5 12h-9zM5 8h14M12 8l2-5h3"/>'],
    [/snack|candy|chip|chocolate|cookie/i, 4, '<circle cx="12" cy="12" r="4.5"/><path d="M8 10L3 7.5v9L8 14M16 10l5-2.5v9L16 14"/>'],
    [/grocer|food|dairy|produce|frozen|bakery/i, 5, '<path d="M4 10h16l-2 10H6zM8 10l3-6M16 10l-3-6M10 14v3M14 14v3"/>'],
    [/home|house|clean|paper|kitchen/i, 6, '<path d="M4 11l8-7 8 7v9H4zM10 20v-6h4v6"/>'],
    [/vape|pods?\b|liquid|tobacco|cigar|hookah|smok|wraps?\b|lighter|disposable/i, 7, '<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 1-3-1-5 1-9z"/>'],
    [/health|beauty|medic|pharm|care/i, 8, '<path d="M9 4h6v5h5v6h-5v5H9v-5H4V9h5z"/>']
  ];
  const TAG = '<path d="M4 4h8l8 8-8 8-8-8z"/><circle cx="8.5" cy="8.5" r="1.2"/>';
  const look = (c) => { // a name we don't know gets a tag icon, and always the same color
    const l = LOOKS.find((x) => x[0].test(c || "")); if (l) return { k: l[1], icon: svg(l[2]) };
    return { k: c ? 1 + [...c.toLowerCase()].reduce((a, x) => (a * 31 + x.charCodeAt(0)) % 997, 7) % 8 : 7, icon: svg(TAG) };
  };
  const badge = (i) => { const l = look(i.cat); return `<span class="ic k${l.k}">${l.icon}</span>`; };
  const nameCell = (i) => `<td class="t">${badge(i)}<span>${esc(i.name)} <span class="sub">${esc(i.size)}</span></span></td>`;
  const touch = matchMedia("(pointer:coarse)").matches; // on a tablet or phone, focusing the search box would pop up the keyboard
  const ready = () => { if (!touch) $("#find").focus(); };
  const done = (title, text, ms) => { const d = $("#done"); d.innerHTML = `<div>${svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>')}<b>${title}</b><span>${text}</span></div>`; d.classList.add("on"); clearTimeout(d.h); d.h = setTimeout(() => d.classList.remove("on"), ms); };

  /* ---------- storage ---------- */
  const STORES = ["items", "sales", "moves", "closes", "meta"], LISTS = STORES.slice(0, 4);
  const CFG = { shop: "", tax: null, target: 25, lead: {} }; // target margin %, and delivery days by supplier
  const CART_KEY = demo ? "shop-counter-cart-demo" : "shop-counter-cart";
  let db, items = [], sales = [], moves = [], closes = [], cfg = { ...CFG };
  let cart = [], cat = "", pending = null, tab = "sell", showSales = 50, ticketOpen = false, cartLoaded = false;
  const saveCart = () => {
    try {
      if (cart.length) localStorage.setItem(CART_KEY, JSON.stringify(cart));
      else localStorage.removeItem(CART_KEY);
    } catch {}
  };
  const restoreSavedCart = () => {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(CART_KEY) || "null"); } catch {}
    const res = Core.restoreCart(raw, items);
    cart = res.lines;
    if (res.repriced || res.dropped) {
      saveCart();
      const notes = [];
      if (res.repriced) notes.push(`${res.repriced} ${res.repriced === 1 ? "price" : "prices"} updated`);
      if (res.dropped) notes.push(`${res.dropped} removed ${res.dropped === 1 ? "item" : "items"} skipped`);
      toast("Sale restored: " + notes.join(", "));
    }
  };
  const drafts = {}; // typed counts and order amounts, kept while someone serves a customer
  const tabs = "BroadcastChannel" in window ? new BroadcastChannel("shop-counter" + (demo ? "-demo" : "")) : null;
  const open = () => new Promise((ok, no) => {
    const r = indexedDB.open(demo ? "shop-counter-demo" : "shop-counter", 2);
    r.onupgradeneeded = () => {
      const have = r.result.objectStoreNames;
      LISTS.forEach((s) => have.contains(s) || r.result.createObjectStore(s, { keyPath: "id" }));
      if (!have.contains("meta")) r.result.createObjectStore("meta");
    };
    r.onsuccess = () => { db = r.result; db.onversionchange = () => { db.close(); location.reload(); }; ok(); };
    r.onblocked = () => toast("Close this tool's other tabs, then reload.");
    r.onerror = () => no(r.error);
  });
  // One transaction per action, so a sale and its stock change save together or not at all.
  const write = (fn) => new Promise((ok, no) => {
    const t = db.transaction(STORES, "readwrite"), s = Object.fromEntries(STORES.map((n) => [n, t.objectStore(n)]));
    t.oncomplete = () => { if (tabs) tabs.postMessage(1); ok(); };
    t.onabort = t.onerror = () => no(t.error || new Error("could not save"));
    try { fn(s); } catch (e) { no(e); t.abort(); } // half a change must not stay
  });
  const read = (n, fn) => new Promise((ok, no) => { const r = fn(db.transaction(n).objectStore(n)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const changeQty = (s, id, delta, more) => {
    const g = s.items.get(id);
    g.onsuccess = () => { const i = g.result; if (!i) return; i.qty += delta; if (more) more(i); s.items.put(i); };
  };
  // A count says what is there now, so it must not depend on what this tab last saw.
  const setQty = (s, id, n, type, more) => {
    const g = s.items.get(id);
    g.onsuccess = () => { const i = g.result; if (!i) return; const d = n - i.qty; i.qty = n; if (more) more(i); s.items.put(i); if (d || type === "count") move(s, id, type, d); };
  };
  const move = (s, itemId, type, delta, more) => s.moves.put({ id: uid(), at: Date.now(), itemId, type, delta, cost: items.find((i) => i.id === itemId)?.cost ?? null, ...more });
  async function load() {
    [items, sales, moves, closes] = await Promise.all(LISTS.map((n) => read(n, (s) => s.getAll())));
    cfg = { ...CFG, ...(await read("meta", (s) => s.get("cfg"))) };
    closes.sort((a, b) => (b.n || 0) - (a.n || 0) || b.at - a.at);
    items.sort((a, b) => a.name.localeCompare(b.name));
    sales.sort((a, b) => b.at - a.at);
    if (!cartLoaded) { cartLoaded = true; restoreSavedCart(); }
    draw();
  }
  // One at a time: a double tap must not count or order twice.
  const guard = (fn, lock = true) => { let busy = false; return async (e) => {
    if (e && e.type === "submit") e.preventDefault();
    if (busy && lock) return; busy = true;
    try { await fn(e); } catch (x) { console.error(x); toast("That didn't work: " + x.message); }
    busy = false;
  }; };
  if (tabs) tabs.onmessage = () => load().catch(() => {});

  /* ---------- tabs ---------- */
  function draw() {
    document.querySelectorAll("main").forEach((m) => { m.hidden = m.id !== tab; });
    document.querySelectorAll("[data-tab]").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $("#shop").textContent = (demo ? cfg.shop.replace(" (sample)", "") : cfg.shop) || "Shop Counter"; // the Sample tag says it on screen; printed sheets keep the word
    $("#lowCount").textContent = items.filter(Core.isLow).length || "";
    $("#todayCount").textContent = expiring().filter((x) => x.days <= 7).length || "";
    ({ today: drawToday, sell: drawSell, stock: drawStock, order: drawOrder, report: drawReport, setup: drawSetup })[tab]();
  }
  $("nav").onclick = (e) => {
    const b = e.target.closest("[data-tab]"); if (!b) return;
    tab = b.dataset.tab; draw();
    scrollTo(0, 0); if (tab === "sell") ready();
  };
  $("nav").onkeydown = (e) => {
    const list = [...$("nav").querySelectorAll('[role="tab"]')];
    const i = list.indexOf(e.target.closest('[role="tab"]'));
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    let next = -1;
    if (step) next = (i + step + list.length) % list.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = list.length - 1;
    if (next < 0) return;
    e.preventDefault();
    tab = list[next].dataset.tab; draw(); list[next].focus();
  };

  /* ---------- dialogs ---------- */
  const dlg = $("#dlg"), cancel = `<button type="button" data-close>Cancel</button>`;
  function dialog(html, submit) {
    dlg.innerHTML = `<form>${html}</form>`;
    const f = dlg.querySelector("form"), err = document.createElement("p"), head = f.querySelector("h2");
    err.className = "err"; err.setAttribute("role", "alert"); f.lastElementChild.before(err);
    f.onkeydown = (e) => { if (e.key === "Enter" && e.target.tagName !== "BUTTON") e.preventDefault(); }; // a scanner ends with Enter: only a press on the button saves
    let busy = false;
    f.onsubmit = async (e) => {
      e.preventDefault(); if (busy) return; busy = true; // a double tap must not save twice
      try { if (await submit(f) !== false) dlg.close(); } catch (x) { console.error(x); fail("Not saved: " + x.message); }
      busy = false;
    };
    f.querySelector("[data-close]").onclick = () => dlg.close();
    if (!dlg.open) dlg.showModal();
    if (document.activeElement.tagName === "BUTTON") { head.tabIndex = -1; head.focus(); }
    return f;
  }

  /* ---------- sell ---------- */
  const match = (i, q) => !q || [i.name, i.size, i.cat, i.sku, i.barcode, i.supplier].join(" ").toLowerCase().includes(q.toLowerCase());
  const inCart = (id) => cart.filter((l) => l.itemId === id).reduce((n, l) => n + l.qty, 0);
  function drawSell() {
    const cats = [...new Set(items.map((i) => i.cat).filter(Boolean))].sort();
    if (!cats.includes(cat)) cat = "";
    $("#cats").innerHTML = ["", ...cats].map((c) => `<button data-c="${esc(c)}" class="${c === cat ? "on" : ""}">${c ? `<span class="ic k${look(c).k}">${look(c).icon}</span>` : ""}${esc(c || "All")}</button>`).join("") + `<button data-other>Other item</button>`;
    const q = $("#find").value.trim();
    const matches = items.filter((i) => (!cat || i.cat === cat) && match(i, q));
    const shown = matches.slice(0, 120);
    const hint = shown.length < matches.length ? `Showing ${shown.length} of ${matches.length}. Type a name to narrow it down.` : "";
    if ($("#sellLimit").textContent !== hint) $("#sellLimit").textContent = hint;
    $("#tiles").innerHTML = shown.map((i) => {
      const left = i.qty - inCart(i.id);
      return `<button data-id="${esc(i.id)}" class="k${look(i.cat).k}"><span class="top">${badge(i)}<span class="nm">${esc(i.name)}<small>${esc(i.size)}${i.adult ? " · 21+" : ""}</small></span></span>
        <span class="foot">${i.price === null ? "No price" : usd(i.price)}<small class="${left <= (i.par ?? 0) ? "low" : ""}">${left} left</small></span></button>`;
    }).join("") || (items.length ? "<p>No item matches.</p>" : "<p>No stock yet. Bring in a count from Setup, or add items in Stock.</p>");
    $("#lines").innerHTML = cart.map((l, n) => `<div class="line"><b>${esc(l.name)}</b><b>${usd(l.price * l.qty)}</b>
      <span class="sub">${esc(l.size)} ${usd(l.price)} each${l.adult ? " · 21+" : ""}</span>
      <span class="step"><button data-n="${n}" data-d="-1" aria-label="One less ${esc(l.name)}">−</button>${l.qty}<button data-n="${n}" data-d="1" aria-label="One more ${esc(l.name)}">+</button></span></div>`).join("")
      || "<p>Scan or tap an item to start a sale.</p>";
    const t = Core.totals(cart, cfg.tax);
    $("#totals").innerHTML = `<div><span>Subtotal</span><span>${usd(t.sub)}</span></div>
      <div><span>Tax${cfg.tax === null ? " (usual rate not set)" : ""}</span><span>${usd(t.tax)}</span></div>
      <div class="sum"><span>Total</span><span>${usd(t.total)}</span></div>`;
    const n = cart.reduce((a, l) => a + l.qty, 0), box = $("#ticket");
    if (!n) ticketOpen = false;
    box.classList.toggle("empty", !n); box.classList.toggle("open", ticketOpen);
    $("#ticketBar").setAttribute("aria-expanded", ticketOpen);
    $("#ticketBar").innerHTML = `<span>${n} ${n === 1 ? "item" : "items"}<small>${ticketOpen ? "Hide" : "Show"} list</small></span><b>${usd(t.total)}</b>`;
    ["#payCash", "#payCard", "#clearSale"].forEach((b) => { $(b).disabled = !cart.length; });
  }
  function add(i) {
    if (i.price === null) { toast("Set a price first"); return editItem(i.id); }
    const l = cart.find((x) => x.itemId === i.id);
    if (l) l.qty++;
    else cart.push({ itemId: i.id, name: i.name, size: i.size, cat: i.cat, price: i.price, cost: i.cost, rate: i.rate, adult: !!i.adult, qty: 1 });
    if (i.qty - inCart(i.id) < 0) toast("More sold than counted. Check the shelf later.");
    saveCart();
    drawSell();
    const tile = [...$("#tiles").children].find((x) => x.dataset && x.dataset.id === i.id);
    if (tile && tile.animate && !matchMedia("(prefers-reduced-motion:reduce)").matches) tile.animate([{ transform: "scale(.95)", boxShadow: "0 0 0 3px #14694b" }, { transform: "none", boxShadow: "0 0 0 3px #14694b00" }], { duration: 380, easing: "ease-out" });
  }
  $("#ticketBar").onclick = () => { ticketOpen = !ticketOpen; drawSell(); };
  $("#tiles").onclick = (e) => { const b = e.target.closest("[data-id]"); if (b) { $("#find").value = ""; add(items.find((i) => i.id === b.dataset.id)); } };
  document.addEventListener("keydown", (e) => { // a scan works wherever the last tap was
    if (tab !== "sell" || dlg.open || e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    $("#find").focus(); $("#find").select();
  });
  $("#cats").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.other !== undefined) return otherItem();
    cat = b.dataset.c; drawSell();
  };
  $("#lines").onclick = (e) => {
    const b = e.target.closest("[data-d]"); if (!b) return;
    const l = cart[+b.dataset.n]; l.qty += +b.dataset.d;
    if (l.qty < 1) cart.splice(+b.dataset.n, 1);
    saveCart();
    drawSell();
  };
  $("#find").oninput = () => drawSell();
  $("#find").onkeydown = (e) => { // a USB barcode scanner types the code, then Enter
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = e.target.value.trim(); if (!q) return;
    const exact = items.filter((i) => (i.barcode && Core.code(i.barcode) === Core.code(q)) || (i.sku && i.sku.toLowerCase() === q.toLowerCase()));
    const list = exact.length ? exact : /^\d{8,}$/.test(q) ? [] : items.filter((i) => match(i, q));
    if (list.length === 1) { e.target.value = ""; add(list[0]); }
    else { toast(list.length ? "More than one match. Tap the right one." : "Not in the stock list: " + q); e.target.select(); }
  };
  $("#clearSale").onclick = () => { cart = []; saveCart(); drawSell(); };

  const otherItem = () => dialog(`<h2>Other item</h2>
    <div class="grid"><label>What is it?<input name="what" required maxlength="60"></label><label>Price<input name="price" inputmode="decimal" required></label></div>
    <label class="check"><input type="checkbox" name="adult">21+ item</label>
    <div class="row"><button class="go">Add to sale</button>${cancel}</div>`, (f) => {
    const price = Core.cents(f.price.value);
    if (price === null) return fail("Enter a price like 4.99");
    cart.push({ itemId: null, name: f.what.value.trim(), size: "", cat: "", price, cost: null, rate: null, adult: f.adult.checked, qty: 1 });
    saveCart();
    drawSell();
  });

  const born21 = () => Core.born21(Date.now()).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" });
  function checkout(pay) {
    const t = Core.totals(cart, cfg.tax), adult = cart.some((l) => l.adult), cash = pay === "cash";
    const f = dialog(`<h2>${cash ? "Cash sale" : "Card sale"}</h2><p class="big">${usd(t.total)}</p>
      ${cash ? `<label>Cash received<input name="tender" inputmode="decimal" value="${plain(t.total)}"></label><p class="split"><span>Change</span><b id="change">$0.00</b></p>`
        : "<p>Charge this amount on the card terminal. Save the sale once the terminal says approved.</p>"}
      ${adult ? `<label class="check warn"><input type="checkbox" name="idok" required>ID checked, born on or before ${born21()}</label>` : ""}
      <div class="row"><button class="go">${cash ? "Save sale" : "Approved, save sale"}</button>${cancel}</div>`, async () => {
      const tender = cash ? Core.cents(f.tender.value) : t.total;
      if (tender === null || tender < t.total) return fail("Cash received is less than the total");
      if (tender > t.total + 100000) return fail("Check the cash amount. It's over $1,000 more than the total.");
      const sale = { id: uid(), at: Date.now(), lines: cart.map((l) => ({ ...l, rate: l.rate ?? cfg.tax ?? 0 })), ...t, pay, tender, change: tender - t.total, idChecked: adult, voided: null };
      await write((s) => { s.sales.put(sale); sale.lines.forEach((l) => l.itemId && changeQty(s, l.itemId, -l.qty)); });
      cart = []; saveCart(); $("#find").value = ""; await load();
      done("Sale done", sale.change ? `Change ${usd(sale.change)}` : `${usd(sale.total)} ${pay}`, sale.change ? 3500 : 1600);
    });
    if (cash) {
      f.tender.oninput = () => { const c = Core.cents(f.tender.value); $("#change").textContent = c === null || c < t.total ? "Not enough" : usd(c - t.total); };
      f.tender.select();
    }
  }
  $("#payCash").onclick = () => checkout("cash");
  $("#payCard").onclick = () => checkout("card");

  /* ---------- stock ---------- */
  function drawStock() {
    const q = $("#stockFind").value.trim(), v = $("#stockView").value, low = (i) => i.par !== null && i.qty <= i.par;
    const list = items.filter((i) => match(i, q) && (v === "all" || (v === "low" && low(i)) || (v === "nopar" && i.par === null) || (v === "noprice" && i.price === null)));
    $("#stockTable").innerHTML = `<thead><tr><th>Item</th><th>Supplier</th><th class="n">Price</th><th class="n">Cost</th><th class="n">Reorder at</th><th class="n">In stock</th><th></th></tr></thead><tbody>`
      + (list.map((i) => `<tr><td class="t">${badge(i)}<span><b>${esc(i.name)}</b><br><span class="sub">${esc([i.size, i.cat].filter(Boolean).join(" · "))}</span></span></td>
        <td class="wide" data-l="Supplier">${esc(i.supplier || "–")}</td><td class="n" data-l="Price">${usd(i.price)}</td><td class="n" data-l="Cost">${usd(i.cost)}</td><td class="n" data-l="Reorder at">${i.par ?? "–"}</td>
        <td class="n ${low(i) ? "low" : ""}" data-l="In stock">${i.qty}</td><td class="act"><div class="row" style="margin:0;flex-wrap:nowrap"><button data-edit="${esc(i.id)}" aria-label="Edit ${esc(i.name)}">Edit</button><button data-out="${esc(i.id)}" aria-label="Take out ${esc(i.name)}">Take out</button></div></td></tr>`).join("") || `<tr><td colspan="7">Nothing to show.</td></tr>`) + "</tbody>";
  }
  $("#stockFind").oninput = $("#stockView").onchange = () => drawStock();
  $("#addItem").onclick = () => editItem();
  $("#stockTable").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.edit) editItem(b.dataset.edit); else takeOut(b.dataset.out); };
  const WHY = { damaged: "Damaged", expired: "Out of date", stolen: "Stolen", used: "Used in the shop" };
  function takeOut(id) {
    const i = items.find((x) => x.id === id);
    dialog(`<h2>Take out ${esc(i.name)}</h2><p>For stock that left without a sale.</p><div class="grid"><label>How many?<input name="n" inputmode="numeric" value="1"></label>
      <label>Why?<select name="why">${Object.entries(WHY).map(([k, l]) => `<option value="${k}" ${k === "expired" && i.expiry && i.expiry <= day() ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
      <div class="row"><button class="go">Take out</button>${cancel}</div>`, async (f) => {
      const n = Core.whole(f.n.value);
      if (!(n > 0)) return fail("Enter how many");
      if (n > i.qty) return fail(`Only ${i.qty} in stock. If the shelf has more, fix the count in Edit first.`);
      const why = f.why.value;
      await write((s) => { changeQty(s, id, -n, (o) => { if (o.qty <= 0) o.expiry = ""; }); move(s, id, why, -n); });
      await load(); toast("Taken out of stock");
    });
  }

  function editItem(id) {
    const i = items.find((x) => x.id === id) || { name: "", size: "", cat: "", supplier: "", sku: "", barcode: "", price: null, cost: null, qty: 0, par: null, reorder: null, rate: null, adult: false, onOrder: 0, expiry: "" };
    const t = (n, l, v, m = "text") => `<label>${l}<input name="${n}" value="${esc(v)}" inputmode="${m}"></label>`;
    dialog(`<h2>${id ? "Edit item" : "Add item"}</h2><div class="grid">
      ${t("itemName", "Name", i.name)}${t("size", "Size", i.size)}${t("cat", "Category", i.cat)}${t("supplier", "Supplier", i.supplier)}
      ${t("price", "Price", plain(i.price), "decimal")}${t("cost", "What the shop pays", plain(i.cost), "decimal")}
      ${t("qty", "In stock", i.qty, "numeric")}${t("par", "Reorder at", i.par ?? "", "numeric")}${t("reorder", "Pack size to order", i.reorder ?? "", "numeric")}
      ${t("rate", "Own tax rate %", i.rate ?? "", "decimal")}${t("barcode", "Barcode", i.barcode, "numeric")}${t("sku", "SKU", i.sku)}
      <label>Soonest date on the shelf<input name="expiry" type="date" value="${esc(i.expiry)}"></label></div><p class="sub" id="marg"></p>
      <label class="check"><input type="checkbox" name="adult" ${i.adult ? "checked" : ""}>21+ item, ask for ID</label>
      <div class="row"><button class="go">Save item</button>${cancel}</div>`, async (f) => {
      const e = f.elements, g = (n) => e[n].value.trim();
      if (!g("itemName")) return fail("Add a name");
      for (const [n, parse, label] of [["price", Core.cents, "Price"], ["cost", Core.cents, "Cost"], ["qty", Core.whole, "In stock"], ["par", Core.whole, "Reorder at"], ["reorder", Core.whole, "Pack size"], ["rate", Core.num, "Tax rate"]]) {
        const v = parse(g(n));
        if (g(n) && (v === null || (n !== "qty" && v < 0))) return fail(`${label} is not a valid number`);
      }
      const next = { name: g("itemName"), size: g("size"), cat: g("cat"), supplier: g("supplier"), sku: g("sku"), barcode: g("barcode"),
        price: Core.cents(g("price")), cost: Core.cents(g("cost")), par: Core.whole(g("par")), reorder: Core.whole(g("reorder")), rate: Core.num(g("rate")), adult: e.adult.checked, expiry: e.expiry.value };
      const qty = Core.whole(g("qty")) ?? 0, itemId = id || uid();
      await write((s) => {
        if (!id) { s.items.put({ ...i, ...next, id: itemId, qty }); if (qty) move(s, itemId, "adjust", qty, { cost: next.cost }); }
        else if (qty !== i.qty) setQty(s, id, qty, "adjust", (o) => Object.assign(o, next));
        else changeQty(s, id, 0, (o) => Object.assign(o, next)); // the number wasn't touched, so leave it alone
      });
      await load(); toast("Item saved");
    });
    const f = dlg.querySelector("form"), show = () => {
      const x = { price: Core.cents(f.price.value), cost: Core.cents(f.cost.value) }, m = Core.margin(x);
      $("#marg").textContent = m === null ? "" : `You keep ${Math.round(m)}% of the price.${m < cfg.target ? ` For ${cfg.target}%, charge ${usd(Core.priceFor(x.cost, cfg.target))}.` : ""}`;
    };
    f.price.oninput = f.cost.oninput = show; show();
  }

  /* ---------- order ---------- */
  const bySupplier = (list) => {
    const m = new Map();
    list.forEach((i) => { const k = i.supplier || "No supplier set"; m.set(k, [...(m.get(k) || []), i]); });
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  };
  const lead = (i) => cfg.lead[i.supplier || ""] ?? 7;
  const lasts = (i) => { const r = Core.pace(sales, Date.now()).rate(i.id); if (!r) return "–"; const d = Math.max(0, Math.floor(i.qty / r)); return d === 1 ? "1 day" : d > 90 ? "90+ days" : d + " days"; };
  const better = () => { const p = Core.pace(sales, Date.now()); return p.ready ? items.map((i) => ({ i, to: Core.level(p.rate(i.id), lead(i)) })).filter((x) => x.to !== null && x.to !== x.i.par) : []; };
  function drawLevels() {
    const p = Core.pace(sales, Date.now()), list = better(), sup = [...new Set(items.map((i) => i.supplier || ""))].sort();
    if (!items.length) return "";
    if (!p.ready) return `<section><h2>Reorder levels from your sales</h2><p>After 14 days of sales, this suggests a level for every item. ${p.days ? `So far: ${p.days}.` : ""}</p></section>`;
    return `<section><h2>Reorder levels from your sales</h2><p>Enough to last until the delivery comes, plus 3 days spare. Based on the last ${p.days} days. If an item ran out in that time, set it a little higher.</p>
      <div class="grid" style="margin-bottom:12px">${sup.map((s) => `<label>${esc(s || "No supplier set")}, days to arrive<input data-lead="${esc(s)}" type="number" min="0" max="90" value="${cfg.lead[s] ?? 7}"></label>`).join("")}</div>
      ${list.length ? `<div class="scroll"><table class="cards in"><thead><tr><th>Item</th><th class="n">Level now</th><th class="n">Suggested</th><th></th></tr></thead><tbody>${list.map(({ i, to }) => `<tr>${nameCell(i)}<td class="n" data-l="Level now">${i.par ?? "–"}</td><td class="n" data-l="Suggested">${to}</td><td class="n end"><button data-level="${esc(i.id)}" aria-label="Use ${to} for ${esc(i.name)}">Use</button></td></tr>`).join("")}</tbody></table></div><div class="row" style="margin:12px 0 0"><button data-level="all">Use all ${list.length}</button></div>` : "<p><b>Every level already matches.</b></p>"}</section>`;
  }
  function drawOrder() {
    const low = bySupplier(items.filter(Core.isLow)), coming = items.filter((i) => i.onOrder > 0), nopar = items.filter((i) => i.par === null).length;
    $("#orderBody").innerHTML = (low.map(([name, list], n) => {
      const sum = list.reduce((a, i) => a + (i.cost || 0) * Core.suggest(i), 0), known = list.every((i) => i.cost !== null);
      return `<section><h2>${esc(name)}</h2><div class="scroll"><table class="cards in"><thead><tr><th>Item</th><th class="n">In stock</th><th class="n">Lasts about</th><th class="n">Reorder at</th><th class="n">Order</th></tr></thead><tbody>
        ${list.map((i) => `<tr>${nameCell(i)}<td class="n low" data-l="In stock">${i.qty}</td><td class="n" data-l="Lasts about">${lasts(i)}</td><td class="n" data-l="Reorder at">${i.par}</td>
          <td class="n end" data-l="Order"><input data-oq="${esc(i.id)}" data-g="${n}" type="number" min="0" step="1" value="${esc(drafts["o" + i.id] ?? Core.suggest(i))}" aria-label="Order quantity for ${esc(i.name)}"></td></tr>`).join("")}
        </tbody></table></div><p class="fine">Suggested order: about ${usd(sum)}${known ? "" : ", not counting items with no cost"}.</p>
        <div class="row" style="margin:12px 0 0"><button class="go" data-ordered="${n}">Mark as ordered</button><button data-copy="${n}">Copy list</button></div></section>`;
    }).join("") || "<section><h2>Nothing to order</h2><p>Every item with a reorder level is above it.</p></section>")
      + (coming.length ? `<section><h2>On the way</h2><div class="scroll"><table class="cards in"><tbody>${coming.map((i) => `<tr>${nameCell(i)}<td data-l="Supplier">${esc(i.supplier || "–")}</td><td class="n" data-l="Ordered">${i.onOrder}</td><td class="n end"><button data-got="${esc(i.id)}" aria-label="Receive ${esc(i.name)}">Receive</button></td></tr>`).join("")}</tbody></table></div></section>` : "")
      + (nopar ? `<p class="warn">${nopar} items have no reorder level, so they never show up here. Set one in Stock.</p>` : "") + drawLevels();
  }
  $("#orderBody").onchange = guard(async (e) => {
    const k = e.target.dataset.lead; if (k === undefined) return;
    const n = Core.whole(e.target.value); if (n === null || n < 0 || n > 90) return toast("Use 0 to 90 days");
    await write((s) => s.meta.put({ ...cfg, lead: { ...cfg.lead, [k]: n } }, "cfg")); await load();
  }, false);
  $("#orderBody").oninput = (e) => { if (e.target.dataset.oq) drafts["o" + e.target.dataset.oq] = e.target.value; };
  $("#orderBody").onclick = guard(async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.level) {
      const use = better().filter((x) => b.dataset.level === "all" || x.i.id === b.dataset.level);
      await write((s) => use.forEach((x) => changeQty(s, x.i.id, 0, (o) => { o.par = x.to; })));
      await load(); return toast(use.length === 1 ? "Level updated" : `${use.length} levels updated`);
    }
    if (b.dataset.got) {
      const i = items.find((x) => x.id === b.dataset.got);
      dialog(`<h2>Receive ${esc(i.name)}</h2><div class="grid"><label>How many arrived?<input name="n" inputmode="numeric" value="${i.onOrder}"></label><label>Date on it, if any<input name="expiry" type="date"></label></div>
        <p class="fine">Ordered: ${i.onOrder}. Anything short comes off the order, and is suggested again if stock is low.</p>
        <div class="row"><button class="go">Add to stock</button>${cancel}</div>`, async (f) => {
        const n = Core.whole(f.n.value);
        if (n === null || n < 0) return fail("Enter how many arrived");
        await write((s) => { changeQty(s, i.id, n, (o) => { const d = f.expiry.value; o.onOrder = 0; if (n && (o.qty - n <= 0 || (d && (!o.expiry || d < o.expiry)))) o.expiry = d; }); if (n) move(s, i.id, "receive", n); });
        await load(); toast("Stock updated");
      });
      return;
    }
    const g = b.dataset.ordered ?? b.dataset.copy; if (g === undefined) return;
    const rows = [...document.querySelectorAll(`[data-g="${g}"]`)].map((x) => ({ i: items.find((y) => y.id === x.dataset.oq), q: Core.whole(x.value) || 0 })).filter((r) => r.q > 0);
    if (!rows.length) return toast("Every quantity is 0");
    if (b.dataset.copy !== undefined) {
      await navigator.clipboard.writeText(`Order${cfg.shop ? " for " + cfg.shop : ""}\n` + rows.map((r) => `${r.q} x ${r.i.name}${r.i.size ? ", " + r.i.size : ""}`).join("\n"));
      return toast("List copied");
    }
    await write((s) => rows.forEach((r) => changeQty(s, r.i.id, 0, (o) => { o.onOrder = (o.onOrder || 0) + r.q; })));
    rows.forEach((r) => delete drafts["o" + r.i.id]); await load(); toast("Moved to On the way");
  });

  /* ---------- today: dates, spot counts, closing the drawer ---------- */
  const expiring = () => items.filter((i) => i.expiry && i.qty > 0).map((i) => ({ i, days: Core.dayDiff(i.expiry, day()) })).filter((x) => x.days <= 30).sort((a, b) => a.days - b.days);
  // The first close has no earlier one to start from: take today, or since yesterday morning when it's past midnight.
  const firstFrom = () => since(new Date().getHours() < 6 ? 2 : 1);
  const countList = () => Core.toCount(items, moves, Core.classes(items, Core.pace(sales, Date.now()).money), Date.now());
  const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const overShort = (d) => d === 0 ? "Exact" : d > 0 ? usd(d) + " over" : usd(-d) + " short";
  function drawToday() {
    const ex = expiring(), list = countList(), hand = moves.filter((m) => m.type === "cash" && !m.closeId && (closes[0] || m.at >= firstFrom()));
    const left = (d) => d < 0 ? `<span class="bad">Out of date</span>` : d === 0 ? `<span class="bad">Today</span>` : `<span class="${d <= 7 ? "low" : ""}">${d} ${d === 1 ? "day" : "days"}</span>`;
    $("#todayBody").innerHTML = `<section><h2>Sell or pull soon</h2>${ex.length ? `<div class="scroll"><table class="cards in"><thead><tr><th>Item</th><th class="n">In stock</th><th>Date</th><th></th></tr></thead><tbody>${ex.map(({ i, days }) => `<tr>${nameCell(i)}<td class="n" data-l="In stock">${i.qty}</td><td data-l="Date">${left(days)}</td><td class="n act"><div class="row" style="margin:0;justify-content:flex-end"><button data-edit="${esc(i.id)}">Change price or date</button><button data-out="${esc(i.id)}">Take out</button></div></td></tr>`).join("")}</tbody></table></div>` : "<p>Nothing dated in the next 30 days. Add dates in Stock, or when you receive a delivery.</p>"}</section>
      <section><h2>Count these today</h2>${list.length ? `<p>Count without looking up the number. 21+ items come round every week, best sellers every month.</p><form id="countForm"><div class="scroll"><table class="counts"><tbody>${list.map((i) => `<tr>${nameCell(i)}<td class="n"><input name="${esc(i.id)}" inputmode="numeric" value="${esc(drafts["c" + i.id] ?? "")}" aria-label="Counted: ${esc(i.name)}"></td></tr>`).join("")}</tbody></table></div><div class="row" style="margin:12px 0 0"><button class="go">Save counts</button></div></form>` : "<p>All caught up.</p>"}</section>
      <section><h2>Close the drawer</h2><p>Covers everything since ${closes[0] ? when(closes[0].at) : when(firstFrom())}.</p>
        ${hand.length ? `<table style="margin-bottom:12px"><tbody>${hand.map((m) => `<tr><td>${m.delta > 0 ? "Put in" : "Taken out"}: ${esc(m.note)}</td><td class="n">${usd(Math.abs(m.delta))}</td></tr>`).join("")}</tbody></table>` : ""}
        <div class="row"><button class="go" data-close-day>Count the cash</button><button data-cash="-1">Take cash out</button><button data-cash="1">Put cash in</button></div>
        ${closes.length ? `<div class="scroll"><table class="cards in"><thead><tr><th>Closed</th><th class="n">Expected</th><th class="n">Counted</th><th>Result</th><th></th></tr></thead><tbody>${closes.slice(0, 14).map((c) => `<tr><td class="t">${when(c.at)}</td><td class="n" data-l="Expected">${usd(c.expected)}</td><td class="n" data-l="Counted">${usd(c.counted)}</td><td data-l="Result" class="${Math.abs(c.counted - c.expected) > 500 ? "bad" : ""}">${overShort(c.counted - c.expected)}</td><td class="n end"><button data-sheet="${esc(c.id)}">Print</button></td></tr>`).join("")}</tbody></table></div>` : ""}</section>`;
  }
  $("#todayBody").oninput = (e) => { if (e.target.name) drafts["c" + e.target.name] = e.target.value; };
  $("#todayBody").addEventListener("submit", guard(async (e) => {
    const got = [];
    for (const x of e.target.querySelectorAll("input")) { if (!x.value.trim()) continue; const n = Core.whole(x.value); if (n === null || n < 0) { x.focus(); return toast("Counts should be whole numbers"); } got.push([x.name, n]); }
    if (!got.length) return toast("Fill in at least one count");
    await load(); // another tab may have sold some
    const off = got.map(([id, n]) => ({ i: items.find((i) => i.id === id), n })).map((x) => ({ ...x, d: x.n - x.i.qty }));
    await write((s) => off.forEach((x) => setQty(s, x.i.id, x.n, "count")));
    got.forEach(([id]) => delete drafts["c" + id]);
    const bad = off.filter((x) => x.d), val = bad.reduce((a, x) => a + x.d * (x.i.cost || 0), 0); await load();
    if (!bad.length) return toast("All counts matched");
    dialog(`<h2>${bad.length} of ${off.length} didn't match</h2><table><thead><tr><th>Item</th><th class="n">Should be</th><th class="n">Counted</th><th class="n">Difference</th></tr></thead><tbody>${bad.map((x) => `<tr><td>${esc(x.i.name)}</td><td class="n">${x.i.qty}</td><td class="n">${x.n}</td><td class="n">${x.d > 0 ? "+" : ""}${x.d}</td></tr>`).join("")}</tbody></table><p>${usd(val)} at cost. Stock now uses your counts. A wrong delivery count or a sale rung up as another item can cause this too.</p><div class="row"><button class="go" type="button" data-close>OK</button></div>`, () => {});
  }));
  $("#todayBody").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.edit) editItem(d.edit); else if (d.out) takeOut(d.out); else if (d.sheet) closeSheet(closes.find((c) => c.id === d.sheet));
    else if (d.cash) dialog(`<h2>${d.cash > 0 ? "Put cash in" : "Take cash out"}</h2><div class="grid"><label>Amount<input name="amt" inputmode="decimal" required></label><label>What for?<input name="note" required maxlength="80" placeholder="${d.cash > 0 ? "Change from the bank" : "Paid the ice delivery"}"></label></div><div class="row"><button class="go">Save</button>${cancel}</div>`, async (f) => {
      const c = Core.cents(f.amt.value); if (!c) return fail("Enter an amount like 20.00");
      await write((s) => move(s, null, "cash", c * +d.cash, { note: f.note.value.trim(), cost: null })); await load(); toast("Saved");
    });
    else if ("closeDay" in d) {
      const f = dialog(`<h2>Count the cash</h2><p>Count first. You'll see what it should be after you save.</p><div class="grid"><label>Cash in the drawer at the start<input name="open" inputmode="decimal" required value="${plain(closes[0] ? closes[0].left : null)}"></label><label>Cash in the drawer now<input name="now" inputmode="decimal" required></label><label>Leaving in the drawer for tomorrow<input name="left" inputmode="decimal" required value="${plain(closes[0] ? closes[0].left : null)}"></label></div><label style="margin-top:12px">Note<input name="note" maxlength="140"></label><div class="row"><button class="go">Save and compare</button>${cancel}</div>`, async () => {
        const [open, now, left] = ["open", "now", "left"].map((n) => Core.cents(f.elements[n].value));
        if ([open, now, left].includes(null)) return fail("Enter amounts like 100.00");
        if (left > now) return fail("You can't leave more than you counted");
        let c; const id = uid(), at = Date.now(), note = f.note.value.trim();
        await write((s) => { // read, add up and stamp in one go, so no sale can slip between two closes
          const all = {}, go = (k) => (e) => {
            all[k] = e.target.result; if (Object.keys(all).length < 3) return;
            const last = all.closes.sort((x, y) => (y.n || 0) - (x.n || 0))[0], from = last ? -Infinity : firstFrom();
            c = { id, at, n: (last ? last.n || 0 : 0) + 1, from: Math.min(last ? last.at : from, at), ...Core.drawer(all.sales, all.moves, open, from), counted: now, left, note };
            s.closes.put(c);
            for (const x of all.sales) if (!x.closeId || (x.voided && !x.voidClose)) s.sales.put({ ...x, closeId: x.closeId || id, voidClose: x.voidClose || (x.voided ? id : null) });
            for (const m of all.moves) if (m.type === "cash" && !m.closeId) s.moves.put({ ...m, closeId: id });
          };
          for (const k of ["sales", "moves", "closes"]) s[k].getAll().onsuccess = go(k);
        });
        await load(); const diff = now - c.expected;
        setTimeout(() => { const r = dialog(`<h2>${overShort(diff)}</h2><p>Expected ${usd(c.expected)}, counted ${usd(now)}. Take ${usd(now - left)} to the bank or safe.</p><p>Check that the card terminal's total says ${usd(c.card - c.cardBack)}${c.cardBack ? `, after ${usd(c.cardBack)} refunded on earlier sales` : ""}.</p><div class="row"><button class="go">Print the sheet</button><button type="button" data-close>Done</button></div>`, () => { setTimeout(() => closeSheet(c), 50); }); r.querySelector("button").focus(); }, 0);
      });
    }
  };
  const paper = (html) => { $("#paper").innerHTML = html; window.print(); };
  const rows = (a) => `<table><tbody>${a.map(([k, v]) => `<tr><td>${k}</td><td class="n">${v}</td></tr>`).join("")}</tbody></table>`;
  const closeSheet = (c) => paper(`<h1>${esc(cfg.shop || "Shop")}: end of day</h1><p>${when(c.from)} to ${when(c.at)}</p>
    <h2>Cash drawer</h2>${rows([["Cash at the start", usd(c.opening)], ["Cash sales", usd(c.cash)], ["Cash given back on voided sales", usd(-c.back)], ["Put in", usd(c.paidIn)], ["Taken out", usd(-c.paidOut)], ["Expected", usd(c.expected)], ["Counted", usd(c.counted)], ["<b>Result</b>", `<b>${overShort(c.counted - c.expected)}</b>`], ["Left for the next day", usd(c.left)], ["To the bank or safe", usd(c.counted - c.left)]])}
    <h2>Sales</h2>${rows([["Sales before tax", usd(c.sub)], ["Tax", usd(c.tax)], ["Card sales", usd(c.card)], ["Card refunds on earlier sales", usd(-(c.cardBack || 0))], ["Card terminal should say", usd(c.card - (c.cardBack || 0))], ["Number of sales", c.count], ["Voided sales", c.voids]])}
    ${c.note ? `<h2>Note</h2><p>${esc(c.note)}</p>` : ""}<p style="margin-top:40px">Counted by ______________________</p>`);

  /* ---------- report ---------- */
  const since = (days) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days + 1); return +d; };
  function drawReport() {
    const days = +$("#range").value, from = since(days), r = Core.report(sales, items, from), shown = sales.filter((s) => s.at >= from);
    const fact = (a, b) => `<div><dt>${a}</dt><dd>${b}</dd></div>`, lost = losses(from), thin = Core.thin(items, cfg.target), month = Core.report(sales, items, since(30));
    const monthKnown = sales.length && sales[sales.length - 1].at <= since(30) + 864e5, nocost = items.filter((i) => i.cost === null).length;
    $("#reportBody").innerHTML = `<section><div class="hero"><span>Sales before tax</span><b>${usd(r.sub)}</b><p>${versus(days, r) || (r.sub ? "" : "No sales in this period.")}</p></div>${chart(days)}<dl class="facts">${fact("Tax collected", usd(r.tax))}${fact("Cash taken", usd(r.cash))}${fact("Card taken", usd(r.card))}${fact("Number of sales", r.count)}${fact("Profit before bills", r.costed ? usd(r.profit) : "–")}</dl>
      ${r.sub ? `<p class="fine">Profit covers the ${Math.round(r.costed / r.sub * 100)}% of sales where the item's cost is known.</p>` : ""}</section>
    <div class="two"><section><h2>Money on the shelf</h2>${rows([["All stock, at what the shop paid", usd(Core.shelf(items))], ["Stock with no sale in 30 days", monthKnown ? usd(Core.shelf(month.idle)) : "After 30 days of sales"]])}<p class="fine">${nocost ? `${nocost} items have no cost, so they aren't in here. ` : ""}Slow stock is cash you could put into what sells.</p></section>
    <section><h2>Lost stock</h2>${lost.length ? rows(lost.map(([k, n, v]) => [`${k} <span class="sub">${n} units</span>`, usd(v)])) : "<p>Nothing recorded in this period.</p>"}</section></div>
    <section><h2>Prices to look at</h2>${thin.length ? `<p>These keep less than ${cfg.target}% of the price, the goal set in Setup. Some shops price milk or cola low on purpose.</p><div class="scroll"><table class="cards in"><thead><tr><th>Item</th><th class="n">Price</th><th class="n">Cost</th><th class="n">You keep</th><th class="n">Price for ${cfg.target}%</th><th></th></tr></thead><tbody>${thin.slice(0, 12).map((i) => `<tr>${nameCell(i)}<td class="n" data-l="Price">${usd(i.price)}</td><td class="n" data-l="Cost">${usd(i.cost)}</td><td data-l="You keep" class="n ${i.cost >= i.price ? "bad" : ""}">${i.cost > i.price ? "Loses " + usd(i.cost - i.price) : Math.round(Core.margin(i)) + "%"}</td><td class="n" data-l="Price for ${cfg.target}%">${usd(Core.priceFor(i.cost, cfg.target))}</td><td class="n act"><button data-edit="${esc(i.id)}">Edit</button></td></tr>`).join("")}</tbody></table></div>${thin.length > 12 ? `<p class="fine">And ${thin.length - 12} more.</p>` : ""}` : `<p>Every item with a cost keeps ${cfg.target}% or more.</p>`}</section>
    <div class="two"><section><h2>Top sellers</h2><table><tbody>${r.top.map((t) => `<tr><td>${esc(t.name)} <span class="sub">${esc(t.size)}</span></td><td class="n">${t.qty}</td><td class="n">${usd(t.amt)}</td></tr>`).join("") || "<tr><td>No sales yet.</td></tr>"}</tbody></table></section>
    <section><h2>In stock, not sold</h2>${days < 30 ? `<p class="fine">Use 30 days for a fair look.</p>` : ""}<table><tbody>${!r.count ? "<tr><td>No sales in this period.</td></tr>" : r.idle.slice(0, 10).map((i) => `<tr><td>${esc(i.name)} <span class="sub">${esc(i.size)}</span></td><td class="n">${i.qty}</td><td class="n">${i.cost === null ? "–" : usd(i.cost * i.qty)}</td></tr>`).join("") || "<tr><td>Everything in stock sold at least once.</td></tr>"}</tbody></table></section></div>
    <section><h2>Sales</h2><div class="scroll"><table class="cards in"><tbody>${shown.slice(0, showSales).map((s) => `<tr><td class="sub">${when(s.at)}</td><td class="t last">${esc(s.lines.map((l) => `${l.qty} ${l.name}`).join(", "))}</td><td>${esc(s.pay)}</td><td class="n"><b>${usd(s.total)}</b></td><td class="n end">${s.voided ? "Voided" : `<button data-void="${esc(s.id)}">Void</button>`}</td></tr>`).join("") || "<tr><td>No sales yet.</td></tr>"}</tbody></table></div>
      ${shown.length > showSales ? `<div class="row" style="margin:12px 0 0"><button data-more>Show more</button><span class="sub">${showSales} of ${shown.length}</span></div>` : ""}</section>`;
  }
  /* ---------- sales chart: one bar a day, a week or a month ---------- */
  let bars = [];
  function buckets(days) {
    if (!sales.length) return [];
    const first = sales[sales.length - 1].at, n = Math.max(1, Math.min(days, Core.dayDiff(day(), day(first)) + 1)), starts = [];
    if (days === 1) {
      const now = new Date().getHours(), hrs = sales.filter((s) => s.at >= since(1)).map((s) => new Date(s.at).getHours());
      for (let h = Math.min(8, now, ...hrs); h <= Math.max(now, ...hrs); h++) { const d = new Date(since(1)); d.setHours(h); starts.push(+d); }
    } else if (days <= 30) for (let d = n; d >= 1; d--) starts.push(since(d));
    else if (days <= 90) for (let w = Math.ceil(n / 7); w >= 1; w--) starts.push(since(Math.min(n, w * 7)));
    else { starts.push(since(n)); const d = new Date(since(n)); for (d.setDate(1), d.setMonth(d.getMonth() + 1); +d <= Date.now(); d.setMonth(d.getMonth() + 1)) starts.push(+d); }
    const f = (t, o) => new Date(t).toLocaleDateString([], o), md = { month: "short", day: "numeric" };
    return starts.map((from, x) => {
      const to = starts[x + 1] ?? Infinity, end = to === Infinity ? Date.now() : to - 1;
      const name = days === 1 ? new Date(from).toLocaleTimeString([], { hour: "numeric" }) : days <= 30 ? f(from, { weekday: "short", ...md }) : `${f(from, md)} to ${f(end, md)}`;
      const short = days === 1 ? name : days === 7 ? f(from, { weekday: "short" }) : days === 365 ? f(from, { month: "short" }) : f(from, md);
      return { name, short, sum: sales.reduce((a, s) => a + (!s.voided && s.at >= from && s.at < to ? s.sub : 0), 0) };
    });
  }
  function chart(days) {
    bars = buckets(days); const top = Math.max(0, ...bars.map((b) => b.sum)); if (bars.length < 2 || !top) return "";
    const best = bars.find((b) => b.sum === top), every = bars.length <= 7 ? 1 : Math.ceil(bars.length / 4), unit = { 1: "hour", 7: "day", 30: "day", 90: "week", 365: "month" }[days];
    return `<figure class="chart"><figcaption data-best="Best ${unit}: ${best.name}, ${usd(top)}">Best ${unit}: ${best.name}, ${usd(top)}</figcaption>
      <div class="bars" tabindex="0" role="img" aria-label="Sales by ${unit}. Best ${unit}: ${best.name}, ${usd(top)}. Use the arrow keys to read each one.">${bars.map((b, x) => `<span data-bar="${x}"><i style="height:${b.sum / top * 100}%"></i></span>`).join("")}</div>
      <div class="ticks" aria-hidden="true">${bars.map((b, x) => `<span>${x % every ? "" : `<em>${b.short}</em>`}</span>`).join("")}</div>
      <details><summary>Show as a list</summary><table><tbody>${bars.map((b) => `<tr><td>${b.name}</td><td class="n">${usd(b.sum)}</td></tr>`).join("")}</tbody></table></details></figure>`;
  }
  const point = (n) => { // n is a bar number, or null to go back to the best one
    const c = document.querySelector(".chart figcaption"); if (!c) return;
    document.querySelectorAll("[data-bar]").forEach((x) => x.classList.toggle("on", +x.dataset.bar === n));
    c.textContent = n === null ? c.dataset.best : `${bars[n].name}: ${usd(bars[n].sum)}`;
  };
  for (const ev of ["pointerover", "pointerdown"]) $("#reportBody").addEventListener(ev, (e) => { const b = e.target.closest("[data-bar]"); if (b) point(+b.dataset.bar); });
  $("#reportBody").addEventListener("pointerout", (e) => { if (e.pointerType === "mouse" && e.target.closest(".bars") && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".bars"))) point(null); });
  $("#reportBody").addEventListener("keydown", (e) => {
    const b = e.target.closest(".bars"), step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!b || !step) return;
    e.preventDefault(); const on = b.querySelector(".on"), at = on ? +on.dataset.bar + step : step > 0 ? 0 : bars.length - 1;
    point(Math.max(0, Math.min(bars.length - 1, at))); b.setAttribute("aria-label", document.querySelector(".chart figcaption").textContent);
  });
  const losses = (from) => {
    const m = new Map();
    for (const x of moves) if (x.at >= from && (WHY[x.type] || (x.type === "count" && x.delta))) {
      const k = WHY[x.type] || (x.delta < 0 ? "Missing in counts" : "Extra in counts"), v = m.get(k) || [k, 0, 0];
      v[1] += x.delta; v[2] += x.delta * (x.cost ?? items.find((i) => i.id === x.itemId)?.cost ?? 0); m.set(k, v);
    }
    return [...m.values()];
  };
  function versus(days, r) { // only when the earlier period was fully recorded
    const from = since(days), back = since(days * 2), first = sales.length ? sales[sales.length - 1].at : Infinity;
    if (days === 1 || first > back + 864e5) return "";
    const p = Core.report(sales, items, back, back + Date.now() - from); if (!p.sub) return "";
    const d = Math.round((r.sub - p.sub) / p.sub * 100);
    return ` Sales are ${d === 0 ? "level with" : Math.abs(d) + "% " + (d > 0 ? "up on" : "down on")} the same point in the ${days} days before.`;
  }
  $("#printReport").onclick = () => {
    const days = +$("#range").value, r = Core.report(sales, items, since(days)), low = items.filter(Core.isLow), lost = losses(since(days));
    paper(`<h1>${esc(cfg.shop || "Shop")}: ${days === 1 ? "today" : "last " + days + " days"}</h1><p>${new Date().toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}.${versus(days, r)}</p>
      ${rows([["Sales before tax", usd(r.sub)], ["Tax collected", usd(r.tax)], ["Number of sales", r.count], ["Profit before bills, where cost is known", r.costed ? usd(r.profit) : "–"]])}
      <h2>Top sellers</h2>${rows(r.top.slice(0, 8).map((t) => [`${esc(t.name)} ${esc(t.size)}, ${t.qty}`, usd(t.amt)]))}
      <h2>To order</h2>${low.length ? rows(low.slice(0, 15).map((i) => [`${esc(i.name)} ${esc(i.size)}, ${i.qty} left`, "Order " + Core.suggest(i)])) : "<p>Nothing.</p>"}
      ${lost.length ? `<h2>Lost stock</h2>${rows(lost.map(([k, n, v]) => [`${k}, ${n} units`, usd(v)]))}` : ""}`);
  };
  $("#range").onchange = () => { showSales = 50; drawReport(); };
  $("#reportBody").onclick = (e) => {
    if (e.target.closest("[data-more]")) { showSales += 200; return drawReport(); }
    const ed = e.target.closest("[data-edit]"); if (ed) return editItem(ed.dataset.edit);
    const b = e.target.closest("[data-void]"); if (!b) return;
    const sale = sales.find((s) => s.id === b.dataset.void);
    dialog(`<h2>Void this sale?</h2><p>${usd(sale.total)}, ${esc(sale.pay)}. The items go back into stock. ${sale.pay === "card" ? "Refund the card on the terminal yourself." : "Hand the cash back."}</p>
      <div class="row"><button class="go">Void sale</button><button type="button" data-close>Keep sale</button></div>`, async () => {
      await write((s) => {
        const g = s.sales.get(sale.id);
        g.onsuccess = () => {
          if (g.result.voided) return; // already voided in another tab
          s.sales.put({ ...g.result, voided: Date.now() });
          sale.lines.forEach((l) => l.itemId && changeQty(s, l.itemId, l.qty));
        };
      });
      await load(); toast("Sale voided");
    });
  };

  /* ---------- files ---------- */
  const day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const slug = () => (cfg.shop || "shop").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shop";
  const save = (name, text, type) => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  $("#salesCsv").onclick = () => save(`${slug()}-sales-${day()}.csv`, Core.csv([
    ["sale", "date", "item", "size", "qty", "price each", "line total before tax", "tax rate %", "paid by", "sale tax", "sale total with tax", "voided"],
    ...sales.filter((s) => s.at >= since(+$("#range").value)).flatMap((s) => s.lines.map((l, n) => [s.id, day(s.at) + " " + new Date(s.at).toTimeString().slice(0, 5), l.name, l.size, l.qty, plain(l.price), plain(l.price * l.qty), l.rate, s.pay, n ? "" : plain(s.tax), n ? "" : plain(s.total), s.voided ? "yes" : ""]))
  ]), "text/csv");
  $("#stockCsv").onclick = () => save(`${slug()}-stock-${day()}.csv`, Core.csv([
    ["Item Name", "Variation Name", "SKU", "GTIN (barcode)", "Category", "Supplier", "Price", "Unit Cost", "Current Quantity", "Stock Alert Count", "Reorder Qty", "Age Restricted 21+", "Tax Rate %", "Soonest Date"],
    ...items.map((i) => [i.name, i.size, i.sku, i.barcode, i.cat, i.supplier, plain(i.price), plain(i.cost), i.qty, i.par, i.reorder, i.adult ? "Y" : "N", i.rate, i.expiry])
  ]), "text/csv");
  $("#backup").onclick = () => save(`${slug()}-counter-backup-${day()}.json`, JSON.stringify({ kind: "shop-counter", version: 2, cfg, items, sales, moves, closes }), "application/json");

  const replace = async (d) => {
    await write((s) => { STORES.forEach((n) => s[n].clear()); LISTS.forEach((n) => (d[n] || []).forEach((x) => s[n].put(x))); s.meta.put(d.cfg, "cfg"); });
    cart = []; saveCart(); pending = null; await load();
  };
  const numOrNull = (v) => v === null || v === undefined || Number.isFinite(v);
  const text = (v) => typeof v === "string", textOrNone = (v) => v === null || v === undefined || text(v);
  const validBackup = (d) => d && d.kind === "shop-counter" && d.cfg && [d.items, d.sales, d.moves].every(Array.isArray) && numOrNull(d.cfg.tax)
    && textOrNone(d.cfg.shop) && d.items.every((i) => i && text(i.id) && text(i.name) && [i.size, i.cat, i.supplier, i.sku, i.barcode, i.expiry].every(textOrNone) && Number.isFinite(i.qty) && [i.price, i.cost, i.par, i.reorder, i.rate, i.onOrder].every(numOrNull))
    && d.sales.every((s) => s && text(s.id) && ["cash", "card"].includes(s.pay) && Number.isFinite(s.at) && Array.isArray(s.lines) && [s.sub, s.tax, s.total].every(Number.isFinite) && s.lines.every((l) => l && text(l.name) && Number.isFinite(l.qty) && Number.isFinite(l.price)))
    && d.moves.every((m) => m && text(m.id) && Number.isFinite(m.at) && Number.isFinite(m.delta)) && (d.closes === undefined || (Array.isArray(d.closes) && d.closes.every((c) => c && text(c.id) && ["at", "from", "opening", "cash", "card", "count", "sub", "tax", "voids", "back", "paidIn", "paidOut", "expected", "counted", "left"].every((k) => Number.isFinite(c[k])))))
    && (d.cfg.target === undefined || Number.isFinite(d.cfg.target)) && Object.values(d.cfg.lead || {}).every(Number.isFinite);
  $("#restoreFile").onchange = guard(async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const text = await file.text(); e.target.value = "";
    let d = null; try { d = JSON.parse(text); } catch { /* handled below */ }
    if (!validBackup(d)) return toast("That is not a Shop Counter backup");
    dialog(`<h2>Replace everything here?</h2><p>This device has ${items.length} items and ${sales.length} sales. The backup has ${d.items.length} items and ${d.sales.length} sales.</p>
      <div class="row"><button class="go">Replace with backup</button>${cancel}</div>`, async () => { await replace(d); toast("Backup restored"); });
  });

  /* ---------- setup and import ---------- */
  function drawSetup() {
    $("#shopForm").shop.value = cfg.shop; $("#shopForm").tax.value = cfg.tax ?? ""; $("#shopForm").target.value = cfg.target; $("#demoLink").hidden = demo;
    drawImport();
  }
  function drawImport() {
    const p = pending;
    if (!p) { $("#importPreview").innerHTML = ""; return; }
    const net = p.diffs.reduce((a, d) => a + d.diff, 0), val = p.diffs.reduce((a, d) => a + d.diff * (d.item.cost || 0), 0);
    $("#importPreview").innerHTML = `<h2 style="margin-top:16px">${esc(p.file)}</h2>
      <p>${p.fresh.length} new items, ${p.matched.length} already here, ${p.diffs.length} with a different count.</p>
      ${p.diffs.length ? `<div class="scroll"><table class="cards in"><thead><tr><th>Item</th><th class="n">Should be</th><th class="n">Counted</th><th class="n">Difference</th></tr></thead><tbody>
        ${[...p.diffs].sort((a, b) => a.diff - b.diff).map((d) => `<tr>${nameCell(d.item)}<td class="n" data-l="Should be">${d.expected}</td><td class="n" data-l="Counted">${d.counted}</td><td data-l="Difference" class="n ${d.diff < 0 ? "low" : ""}">${d.diff > 0 ? "+" : ""}${d.diff}</td></tr>`).join("")}
        </tbody></table></div><p><b>Net ${net > 0 ? "+" : ""}${net} units, ${usd(val)} at cost.</b></p>` : ""}
      ${p.matched.length ? `<p>For items already here, the file only fills in blanks. ${p.matched.filter((m) => m.in.price !== null && m.old.price !== null && m.in.price !== m.old.price).length} have a different price in the file. Your prices stay.</p>` : ""}
      ${p.missing.length && p.matched.length ? `<p class="warn">${p.missing.length} items here are not in this file. Their counts stay as they are.</p>` : ""}
      <div class="row">${p.diffs.length ? `<button class="go" data-imp="count">Use the new counts</button><button data-imp="keep">Keep my counts, bring in the rest</button>` : `<button class="go" data-imp="keep">Bring in</button>`}<button data-imp="no">Cancel</button></div>`;
  }
  $("#shopForm").onsubmit = guard(async (e) => {
    e.preventDefault();
    const f = $("#shopForm"), raw = f.tax.value.trim(), tax = Core.num(raw), target = Core.num(f.elements.target.value);
    if (raw && (tax === null || tax < 0 || tax > 50)) return toast("Tax should be a percent, like 10.25");
    if (target === null || target < 0 || target > 90) return toast("Margin should be 0 to 90");
    await write((s) => s.meta.put({ ...cfg, shop: f.shop.value.trim(), tax, target }, "cfg"));
    await load(); toast("Saved");
  });
  $("#importFile").onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try { const text = await file.text(); pending = { ...Core.compare(items, Core.readImport(text, file.name)), file: file.name }; }
    catch (x) { pending = null; toast(x instanceof SyntaxError ? "That file can't be read" : x.message); }
    e.target.value = ""; drawImport();
  };
  $("#importPreview").onclick = guard(async (e) => {
    const how = e.target.dataset.imp; if (!how) return;
    const p = pending; pending = null;
    if (how === "no") return drawImport();
    await write((s) => {
      p.fresh.forEach((i) => s.items.put({ ...i, expiry: "", id: uid(), qty: i.qty ?? 0, adult: !!i.adult, onOrder: 0 }));
      p.matched.forEach((m) => {
        const fill = (o) => Object.assign(o, Core.merge(o, m.in));
        if (how === "count" && m.in.qty !== null) setQty(s, m.old.id, m.in.qty, "count", fill); else changeQty(s, m.old.id, 0, fill);
      });
    });
    await load(); toast("Stock updated");
  });

  /* ---------- sample shop (made-up items, suppliers and sales) ---------- */
  function sample() {
    let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    // name | size | category | supplier | price | cost | in stock | reorder at | pack | 21+
    const ahead = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const dates = { "Whole milk": ahead(3), "Sliced bread": ahead(0), "Large eggs": ahead(12), "Trail mix": ahead(26) }, rates = { Grocery: 1.5, Beer: 12, Wine: 12 };
    const its = `Lager 12-pack|12 oz cans|Beer|Lakeside Beverage|15.99|11.20|58|48|24|1
Pale ale 6-pack|12 oz cans|Beer|Lakeside Beverage|11.49|7.90|14|24|12|1
Red blend|750 ml|Wine|Lakeside Beverage|12.99|8.10|40|24|12|1
Prosecco|750 ml|Wine|Lakeside Beverage|14.99|9.40|41|24|12|1
Cola|20 oz|Cold drinks|City Wholesale|2.49|1.15|31|24|24|0
Sparkling water|1 L|Cold drinks|City Wholesale|1.99|0.85|12|12|12|0
Iced tea|23 oz|Cold drinks|City Wholesale|1.49|0.70|40|12|24|0
Bag of ice|10 lb|Cold drinks|North Ice|3.99|1.60|7|10|30|0
Potato chips|Family size|Snacks|City Wholesale|4.99|2.90|22|8|24|0
Trail mix|6 oz|Snacks|City Wholesale|5.49|3.10|18|4|12|0
Chocolate bar|1.5 oz|Snacks|City Wholesale|1.79|0.95|44|24|36|0
Large eggs|Dozen|Grocery|Farm Direct|4.49|3.05|4|6|12|0
Whole milk|Half gallon|Grocery|Farm Direct|3.79|2.60|8|6|10|0
Sliced bread|20 oz|Grocery|City Wholesale|3.49|3.65|9|5|10|0
Pasta sauce|24 oz|Grocery|City Wholesale|4.29|2.55|16|4|12|0
Paper towels|2 rolls|Home|City Wholesale|5.99|5.10|13|4|12|0
Cocktail umbrellas|144 pack|Home|City Wholesale|6.99|3.20|21|2|12|0`.split("\n").map((r, n) => {
      const [name, size, c, supplier, p, co, q, par, re, a] = r.trim().split("|");
      return { id: "s" + n, name, size, cat: c, supplier, sku: "DEMO-" + (n + 1), barcode: String(990000000001 + n), price: Core.cents(p), cost: Core.cents(co), qty: +q, par: +par, reorder: +re, rate: rates[c] ?? null, adult: a === "1", onOrder: 0, expiry: dates[name] || "" };
    });
    const past = [], pool = its.slice(0, -1); // the umbrellas never sell, so the slow-mover list has something to show
    for (let d = 29; d >= 0; d--) for (let n = 0, k = 9 + Math.floor(rnd() * 9); n < k; n++) {
      const at = new Date(); at.setDate(at.getDate() - d); at.setHours(9 + Math.floor(rnd() * 12), Math.floor(rnd() * 60), 0, 0);
      const m = new Map(), size = 1 + Math.floor(rnd() * 3);
      for (let l = 0; l < size; l++) m.set(pool[Math.floor(rnd() * rnd() * pool.length)], 1 + Math.floor(rnd() * 1.4));
      const lines = [...m].map(([i, qty]) => ({ itemId: i.id, name: i.name, size: i.size, cat: i.cat, price: i.price, cost: i.cost, rate: i.rate ?? 10.5, adult: i.adult, qty }));
      const t = Core.totals(lines, 10.5), pay = rnd() < .35 ? "cash" : "card";
      if (+at <= Date.now()) past.push({ id: `d${d}-${n}`, at: +at, lines, ...t, pay, tender: t.total, change: 0, idChecked: lines.some((l) => l.adult), voided: null });
    }
    const lost = (name, type, delta, ago) => { const i = its.find((x) => x.name === name); return { id: "m" + name, at: Date.now() - ago * 864e5, itemId: i.id, type, delta, cost: i.cost }; };
    return { cfg: { ...CFG, shop: "Corner Store (sample)", tax: 10.5 }, items: its, sales: past, closes: [], moves: [lost("Large eggs", "damaged", -2, 4), lost("Whole milk", "expired", -3, 6), lost("Lager 12-pack", "count", -2, 5)] };
  }
  $("#demoReset").onclick = guard(async () => { await replace(sample()); toast("Sample reset"); });

  (async () => {
    try { await open(); } catch (e) {
      document.body.innerHTML = e && e.name === "VersionError" ? "<main><h2>Connect to the internet</h2><p>This is an older copy of Shop Counter. Go online and reload. Your stock and sales are safe.</p></main>"
        : "<main><h2>Storage is blocked</h2><p>Shop Counter needs browser storage. Turn off private browsing and reload.</p></main>"; return;
    }
    if (!demo && navigator.storage && navigator.storage.persist) navigator.storage.persist();
    $("#demoBar").hidden = !demo;
    if (demo) $("#range").value = "7"; // so the sample doesn't open on an empty day
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
    await load();
    if (demo && !items.length) await replace(sample());
    ready();
  })();
})();
