"use strict";
// Tests DOM injection escaping, URL sanitization, and input validation in overlay.js and popup.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { read } = require("./helpers");

function makeElement(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    id: "",
    className: "",
    innerHTML: "",
    textContent: "",
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    options: [],
    children: [],
    style: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, on) { if (on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    listeners: {},
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    scrollIntoView() {},
    attachShadow() {
      const sr = {
        children: [],
        listeners: {},
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        querySelector(sel) {
          if (sel === ".pp") return sr.children.find((c) => c.className === "pp") || null;
          return null;
        },
      };
      el._shadowRoot = sr;
      return sr;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

test("overlay.js: escapes untrusted fields, sanitizes cross-store URLs, and rejects invalid item URLs", async () => {
  const winListeners = {};
  const sent = [];
  const docEl = makeElement("html");
  const body = makeElement("body");
  docEl.contains = (node) => body.children.includes(node);

  const sandbox = {
    console: { warn() {}, log() {}, error() {} },
    URL,
    setTimeout,
    clearTimeout,
    document: {
      documentElement: docEl,
      body,
      createElement: makeElement,
    },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sent.push(msg);
          if (msg.type === "PP_CROSS_SEARCH") {
            cb({
              results: [
                {
                  site: 'flipkart" onclick="alert(1)',
                  title: '<img src=x onerror=alert(1)>Phone',
                  price: 19999,
                  url: "javascript:alert(1)",
                },
              ],
            });
          } else {
            cb({ ok: true });
          }
        },
      },
      storage: {
        local: {
          get(keys, cb) {
            cb({
              overlayCollapsed: false,
              watchlist: {},
              trackedItems: [],
            });
          },
          set() {},
        },
        sync: {
          get(keys, cb) {
            cb({ settings: { overlayEnabled: true, cards: [{ bank: "HDFC", cardType: "credit" }] } });
          },
        },
        onChanged: { addListener() {} },
      },
    },
    addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const f of ["lib/history.js", "lib/offers.js", "lib/reviews.js", "lib/unitprice.js", "content/overlay.js"]) {
    vm.runInContext(read(f), ctx, { filename: f });
  }

  // Invalid item URL is ignored.
  winListeners["pricepilot:item"][0]({ detail: { url: "javascript:alert(1)", title: "Bad", price: 100, site: "amazon" } });
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(body.children.length, 0);

  // Valid URL with injected XSS payloads in numeric/text fields and history with NaN point.
  const url = "https://www.amazon.in/dp/B0TEST1234";
  sandbox.chrome.storage.local.get = (keys, cb) => cb({
    overlayCollapsed: false,
    watchlist: {},
    trackedItems: [],
    priceHistory: {
      [url]: [
        { t: "2026-10-01T00:00:00Z", p: 1000 },
        { t: "2026-10-05T00:00:00Z", p: NaN },
        { t: "2026-10-10T00:00:00Z", p: 900 },
      ],
    },
  });

  winListeners["pricepilot:item"][0]({
    detail: {
      url,
      title: 'Phone <img src=x onerror=alert(1)>',
      site: "amazon",
      price: 900,
      mrp: 1500,
      discountPct: '<img src=x onerror=alert(1)>',
      rating: '<svg onload=alert(1)>',
      ratingCount: 10,
      offers: [{ raw: '<b>10% off</b><script>alert(1)</script>', bank: "HDFC", kind: "instant", pct: 10, flat: null, maxDiscount: 500, minSpend: null, cardType: "credit" }],
    },
  });
  await new Promise((r) => setTimeout(r, 400));

  assert.equal(body.children.length, 1);
  const pp = body.children[0]._shadowRoot.querySelector(".pp");
  const html = pp.innerHTML;
  assert.ok(html.length > 0);
  assert.ok(!/<img\b/i.test(html), "unescaped <img> in overlay HTML");
  assert.ok(!/<svg[^>]*onload/i.test(html), "unescaped <svg onload> in overlay HTML");
  assert.ok(!/<script\b/i.test(html), "unescaped <script> in overlay HTML");
  assert.ok(!/javascript:/i.test(html), "unsafe javascript: href in overlay HTML");
  assert.ok(!/MNaN\b/.test(html), "NaN coordinate in sparkline SVG");
});

test("popup.js: escapes untrusted fields in trackedItems, watchlist, and cards", async () => {
  const byId = {};
  const ids = [
    "itemCount", "itemList", "resultPanel", "compareBtn", "selHint",
    "watchList", "foodPairs", "foodUnmatched",
    "w-price", "v-price", "w-rating", "v-rating", "w-discount", "v-discount", "w-delivery", "v-delivery",
    "resetWeights", "cardBank", "cardType", "addCard", "cardList",
    "alertsEnabled", "overlayEnabled", "checkInterval", "exportData", "clearData",
  ];
  ids.forEach((id) => {
    const e = makeElement("div");
    e.id = id;
    if (id === "cardBank") e.value = "HDFC";
    if (id === "cardType") e.value = "credit";
    byId[id] = e;
  });
  const tabsEl = makeElement("nav");

  const sandbox = {
    console: { warn() {}, log() {}, error() {} },
    URL,
    Set,
    setTimeout,
    clearTimeout,
    document: {
      getElementById: (id) => byId[id] || null,
      querySelector: (sel) => (sel === ".tabs" ? tabsEl : null),
      querySelectorAll: () => [],
      createElement: makeElement,
    },
    chrome: {
      runtime: { lastError: null, sendMessage: (m, cb) => cb({ ok: true }) },
      storage: {
        local: {
          get(keys, cb) {
            cb({
              trackedItems: [
                {
                  url: "javascript:alert(1)",
                  title: '<img src=x onerror=alert(1)>Bad Item',
                  site: 'amazon" onclick="alert(1)',
                  price: 500,
                  rating: '<img src=x onerror=alert(2)>',
                  discountPct: '<script>alert(3)</script>',
                  capturedAt: new Date().toISOString(),
                },
              ],
              priceHistory: {
                "javascript:alert(1)": [{ t: "2026-10-01T00:00:00Z", p: 500 }, { t: "2026-10-02T00:00:00Z", p: NaN }],
              },
              watchlist: {
                "javascript:alert(1)": { targetPrice: 400, site: 'zomato"><img src=x>', title: '<svg onload=alert(1)>' },
              },
            });
          },
          set(obj, cb) { if (cb) cb(); },
        },
        sync: {
          get(keys, cb) {
            cb({
              weights: { price: 0.45, rating: 0.25, discount: 0.2, delivery: 0.1 },
              settings: { cards: [{ bank: '<img src=x>', cardType: '<script>x</script>' }], alertsEnabled: true, checkIntervalHours: 6, overlayEnabled: true },
            });
          },
          set(obj, cb) { if (cb) cb(); },
        },
        onChanged: { addListener() {} },
      },
    },
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const f of ["lib/scoring.js", "lib/history.js", "lib/offers.js", "lib/reviews.js", "lib/unitprice.js", "lib/food.js", "popup/popup.js"]) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  await new Promise((r) => setTimeout(r, 20));

  const combined = byId.itemList.innerHTML + byId.watchList.innerHTML + byId.cardList.innerHTML;
  assert.ok(!/<img\b/i.test(combined), "unescaped <img> in popup HTML");
  assert.ok(!/<script\b/i.test(combined), "unescaped <script> in popup HTML");
  assert.ok(!/<svg[^>]*onload/i.test(combined), "unescaped <svg onload> in popup HTML");
  assert.ok(!/href="javascript:/i.test(combined), "unsafe javascript: href in popup HTML");
  assert.ok(!/MNaN\b/.test(combined), "NaN coordinate in popup sparkline SVG");
});
