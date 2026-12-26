const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../core.js");

const DAY = 864e5;
const now = 100 * DAY;

const item = (o) => ({ id: "1", name: "Cola", size: "20 oz", sku: "", barcode: "", qty: 10, par: 5, reorder: 12, onOrder: 0, cost: 100, ...o });
// One unit of Cola for $1.00, sold yesterday.
const sale = (o) => ({ at: now - DAY, sub: 100, tax: 0, total: 100, pay: "cash", voided: null, lines: [{ itemId: "1", name: "Cola", price: 100, qty: 1, cost: 60 }], ...o });
const shelfCount = (items, more) => JSON.stringify({ items, ...more });
const cola = { brand: "Acme", name: "Cola", size: "20 oz", price: "2.49", qty: 8, barcode: "0123", category: "Drinks", adult: false };

describe("money", () => {
  test("typed amounts become whole cents", () => {
    assert.equal(C.cents("1,234.50"), 123450);
    assert.equal(C.cents(".5"), 50);
  });

  test("anything that isn't an amount is null, never zero", () => {
    for (const bad of ["abc", "", "-3"]) assert.equal(C.cents(bad), null, bad);
  });

  test("tax is rounded once per rate, and an item's own rate wins, even 0%", () => {
    const lines = [{ price: 199, qty: 3, rate: null }, { price: 500, qty: 1, rate: 0 }];
    assert.deepEqual(C.totals(lines, 10.25), { sub: 1097, tax: 61, total: 1158 });
  });

  test("no tax rate set means no tax", () => {
    assert.equal(C.totals([{ price: 100, qty: 1, rate: null }], null).tax, 0);
  });
});

describe("reordering", () => {
  test("an item is low at its reorder level, unless more is already on the way", () => {
    assert.equal(C.isLow(item({ qty: 5 })), true);
    assert.equal(C.isLow(item({ qty: 5, onOrder: 12 })), false);
  });

  test("no reorder level is different from a level of 0", () => {
    assert.equal(C.isLow(item({ par: null, qty: 0 })), false);
    assert.equal(C.isLow(item({ par: 0, qty: 0 })), true);
  });

  test("orders come in whole packs", () => {
    assert.equal(C.suggest(item({ qty: 5 })), 12);
    assert.equal(C.suggest(item({ qty: -10 })), 24);
  });

  test("without a pack size, order up to twice the reorder level", () => {
    assert.equal(C.suggest(item({ qty: 5, reorder: null })), 5);
  });
});

describe("spreadsheets", () => {
  test("commas, quotes and new lines survive a round trip", () => {
    const rows = [["a,b", 'c"d', "e\nf"], ["-5", "x", ""]];
    assert.deepEqual(C.parseCsv(C.csv(rows)), rows);
  });

  test("text that looks like a formula can't run", () => {
    assert.equal(C.csv([["=1+1"]]), `"'=1+1"`);
  });

  test("reads the starter sheet", () => {
    const list = C.readImport(fs.readFileSync(path.join(__dirname, "fixtures", "inventory_starter.csv"), "utf8"), "x.csv");
    assert.equal(list.length, 5);
    assert.equal(list[0].par, 6);
    assert.equal(list[0].reorder, 12);
    assert.equal(list[0].adult, true);
    assert.equal(list[0].price, null);
    assert.equal(list[2].adult, false);
  });

  test("accepts a quantity column with a location in its name", () => {
    assert.equal(C.readImport("Item Name,Current Quantity Main St\nCola,7", "x.csv")[0].qty, 7);
  });

  test("refuses a file with stock for several locations", () => {
    assert.throws(() => C.readImport("Item Name,Current Quantity A,Current Quantity B\nCola,7,8", "x.csv"), /several/);
  });

  test("skips archived items", () => {
    const list = C.readImport("Item Name,Archived,Stock Alert Count Main St,Product Code\nCola,N,6,0123\nOld,Y,1,9", "x.csv");
    assert.equal(list.length, 1);
    assert.equal(list[0].par, 6);
    assert.equal(list[0].barcode, "0123");
  });

  test("refuses barcodes a spreadsheet app has shortened", () => {
    assert.throws(() => C.readImport("Item Name,Barcode\nCola,4.9E+10", "x.csv"), /shortened/);
  });
});

describe("Shelf Count files", () => {
  test("reads a backup", () => {
    const [got] = C.readImport(shelfCount([cola]), "b.json");
    assert.equal(got.name, "Acme Cola");
    assert.equal(got.cat, "Drinks");
    assert.equal(got.price, 249);
    assert.equal(got.adult, false);
  });

  test("refuses the website copy, which has no real counts", () => {
    assert.throws(() => C.readImport(shelfCount([], { public: true }), "b.json"), /website copy/);
  });
});

describe("recounts and imports", () => {
  test("matches a barcode despite a leading zero, and adds up repeats", () => {
    const [counted] = C.readImport(shelfCount([cola]), "b.json");
    const r = C.compare([item({ barcode: "123" }), item({ id: "2", name: "Tea" })], [{ ...counted, qty: 4 }, { ...counted, qty: 3 }, { name: "New", size: "", qty: 1 }]);
    assert.equal(r.diffs.length, 1);
    assert.equal(r.diffs[0].diff, -3);
    assert.equal(r.fresh.length, 1);
    assert.deepEqual(r.missing.map((i) => i.id), ["2"]);
  });

  test("two flavors with the same name but different barcodes stay apart", () => {
    const drink = (barcode, qty) => ({ name: "Sports drink", size: "20 oz", barcode, qty });
    const r = C.compare([], [drink("111", 6), drink("222", 6), drink("222", 1)]);
    assert.deepEqual(r.fresh.map((x) => x.qty), [6, 7]);
    assert.equal(C.compare([item({ barcode: "111" })], [{ name: "Cola", size: "20 oz", barcode: "222", qty: 1 }]).fresh.length, 1);
  });

  test("a file fills in blanks and never changes what is there", () => {
    const kept = C.merge(item({ price: 1599, par: 5, cost: null }), { price: 999, par: 1, cost: 700 });
    assert.equal(kept.price, 1599);
    assert.equal(kept.par, 5);
    assert.equal(kept.cost, 700);
    assert.equal(C.merge(item({ price: 300 }), { price: null, size: "" }).price, 300);
  });

  test("a file can turn the ID check on, never off", () => {
    assert.equal(C.merge(item({ adult: true }), { adult: false }).adult, true);
    assert.equal(C.merge(item({ adult: false }), { adult: true }).adult, true);
  });
});

describe("report", () => {
  test("leaves out voided sales and sales before the period", () => {
    const s = (o) => ({ at: 5, sub: 200, tax: 20, total: 220, pay: "cash", voided: null, lines: [{ itemId: "1", name: "Cola", price: 100, qty: 2, cost: 60 }], ...o });
    const r = C.report([s(), s({ voided: 9 }), s({ at: 1 })], [item(), item({ id: "2" })], 3);
    assert.equal(r.count, 1);
    assert.equal(r.cash, 220);
    assert.equal(r.profit, 80);
    assert.deepEqual(r.idle.map((i) => i.id), ["2"]);
  });
});

describe("sales pace", () => {
  test("says nothing until there are 14 days of sales", () => {
    assert.equal(C.pace([sale()], now).ready, false);
    assert.equal(C.pace([], now).ready, false);
    assert.equal(C.pace([], now).days, 0);
  });

  test("averages the last 28 days and ignores voided sales", () => {
    const daily = Array.from({ length: 28 }, (_, n) => sale({ at: now - n * DAY, lines: [{ itemId: "1", price: 100, qty: 2 }] }));
    const p = C.pace([sale({ at: now - 40 * DAY }), ...daily, sale({ voided: 1 })], now);
    assert.equal(p.ready, true);
    assert.equal(p.days, 28);
    assert.equal(p.rate("1"), 2);
    assert.equal(p.rate("none"), 0);
  });

  test("a new item gets no pace until it has 14 days of its own", () => {
    const p = C.pace([sale({ at: now - 27 * DAY }), sale({ at: now - 2 * DAY, lines: [{ itemId: "new", price: 1, qty: 30 }] })], now);
    assert.equal(p.rate("new"), null);
  });

  test("a reorder level covers the delivery wait plus 3 days, at least 1 unit spare", () => {
    assert.equal(C.level(2, 7), 20);
    assert.equal(C.level(0.1, 7), 2);
    assert.equal(C.level(0, 7), null);
    assert.equal(C.level(null, 7), null);
  });
});

describe("what to count", () => {
  const classes = C.classes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], new Map([["a", 80], ["b", 15], ["c", 5]]));

  test("A items make the first 80% of the money, B the next 15%, C the rest", () => {
    assert.deepEqual(["a", "b", "c", "d"].map((id) => classes.get(id)), ["A", "B", "C", "C"]);
  });

  test("never counted comes first, then 21+ weekly and best sellers monthly", () => {
    const count = (itemId, ago) => ({ type: "count", itemId, at: now - ago * DAY });
    const due = C.toCount([{ id: "a" }, { id: "b" }, { id: "x", adult: true }, { id: "c" }], [count("a", 31), count("b", 31), count("x", 8)], classes, now);
    assert.deepEqual(due.map((i) => i.id), ["c", "x", "a"]); // b isn't due for 90 days
  });
});

describe("prices", () => {
  test("margin is the share of the price the shop keeps", () => {
    assert.equal(C.margin({ price: 400, cost: 300 }), 25);
    assert.equal(C.margin({ price: null, cost: 3 }), null);
    assert.equal(C.margin({ price: 0, cost: 3 }), null);
  });

  test("a suggested price ends in 9", () => {
    assert.equal(C.priceFor(300, 25), 409);
    assert.equal(C.priceFor(365, 25), 489);
    assert.equal(C.priceFor(149, 0), 149);
  });

  test("a suggested price always reaches the margin", () => {
    for (let cost = 1; cost < 3000; cost += 7) for (const target of [0, 25, 40]) {
      const price = C.priceFor(cost, target);
      assert.ok((price - cost) / price * 100 >= target - 1e-9 && price % 10 === 9, `cost ${cost}, target ${target}, price ${price}`);
    }
  });

  test("shelf value ignores negative stock and unknown costs", () => {
    assert.equal(C.shelf([{ qty: -3, cost: 100 }, { qty: 2, cost: 50 }, { qty: 2, cost: null }]), 100);
  });
});

describe("cash drawer", () => {
  const cash = (o) => ({ type: "cash", at: 11, delta: 0, ...o });

  test("adds up sales, refunds on earlier sales, and cash in and out", () => {
    const sales = [
      sale({ at: 11 }),
      sale({ at: 12, voided: 13 }),
      sale({ at: 5, closeId: "x", voided: 12, total: 70 }), // sold before the last close, refunded after it
      sale({ at: 11, pay: "card", total: 900 }),
      sale({ at: 5, closeId: "x", pay: "card", voided: 12, total: 40 }),
      sale({ at: 5, closeId: "x" }),
      sale({ at: 5, closeId: "x", voided: 6, voidClose: "x" })
    ];
    const d = C.drawer(sales, [cash({ delta: -30 }), cash({ delta: 50 }), cash({ delta: 999, closeId: "x" })], 1000);
    assert.equal(d.expected, 1000 + 100 - 70 + 50 - 30);
    assert.equal(d.card, 900);
    assert.equal(d.cardBack, 40);
    assert.equal(d.voids, 3);
  });

  test("a clock set back doesn't hide a sale", () => {
    assert.equal(C.drawer([sale({ at: 1 })], [], 0).cash, 100);
  });

  test("the first close leaves out sales from before it, but not their refunds", () => {
    const d = C.drawer([sale({ at: 5 }), sale({ at: 20 }), sale({ at: 5, voided: 21, total: 60 })], [], 0, 10);
    assert.equal(d.cash, 100);
    assert.equal(d.back, 60);
  });
});

describe("dates", () => {
  const born = (y, m, d) => { const x = C.born21(new Date(y, m - 1, d, 12)); return [x.getFullYear(), x.getMonth() + 1, x.getDate()]; };

  test("finds the latest birthday that makes someone 21 today", () => {
    assert.deepEqual(born(2026, 12, 13), [2005, 12, 13]);
  });

  test("on February 29 that is February 28", () => {
    assert.deepEqual(born(2028, 2, 29), [2007, 2, 28]);
  });

  test("counts days between dates, across a clock change too", () => {
    assert.equal(C.dayDiff("2026-12-15", "2026-12-13"), 2);
    assert.equal(C.dayDiff("2027-03-15", "2027-03-13"), 2);
    assert.equal(C.dayDiff("2026-12-12", "2026-12-13"), -1);
  });
});

describe("restoring a saved sale", () => {
  test("updates changed prices, skips deleted items, and keeps Other items", () => {
    const saved = [
      { itemId: "1", name: "Cola", price: 150, qty: 2 },
      { itemId: "gone", name: "Old Snack", price: 99, qty: 1 },
      { itemId: null, name: "Custom bag", price: 50, qty: 3, adult: false },
      { itemId: "1", name: "Cola", price: 150, qty: 0 },
    ];
    const catalog = [item({ id: "1", name: "Cola", price: 199, rate: 5, adult: true })];
    const res = C.restoreCart(saved, catalog);
    assert.equal(res.repriced, 1);
    assert.equal(res.dropped, 1);
    assert.equal(res.lines.length, 2);
    assert.equal(res.lines[0].price, 199);
    assert.equal(res.lines[0].rate, 5);
    assert.equal(res.lines[0].adult, true);
    assert.equal(res.lines[0].qty, 2);
    assert.deepEqual(res.lines[1], { itemId: null, name: "Custom bag", size: "", cat: "", price: 50, cost: null, rate: null, adult: false, qty: 3 });
  });

  test("ignores invalid saved payloads", () => {
    assert.deepEqual(C.restoreCart(null, []), { lines: [], repriced: 0, dropped: 0 });
    assert.deepEqual(C.restoreCart("bad", []), { lines: [], repriced: 0, dropped: 0 });
  });
});
