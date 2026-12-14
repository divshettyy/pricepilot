"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load, plain } = require("./helpers");

const O = load(["lib/offers.js"]).g.PricePilotOffers;
const one = (t) => plain(O.parseOffers([t]))[0];
const HDFC10 = "10% Instant Discount up to ₹1,500 on HDFC Bank Credit Card Transactions. Min purchase value ₹5,000";

test("parseOffers: percent offer with cap, minimum spend and card type", () => {
  const o = one(HDFC10);
  assert.deepEqual(
    { bank: o.bank, kind: o.kind, pct: o.pct, flat: o.flat, maxDiscount: o.maxDiscount, minSpend: o.minSpend, cardType: o.cardType },
    { bank: "HDFC", kind: "instant", pct: 10, flat: null, maxDiscount: 1500, minSpend: 5000, cardType: "credit" });
  assert.equal(o.raw, HDFC10);
});

test("parseOffers: flat amount, debit card", () => {
  const o = one("Flat ₹750 off on ICICI Bank Debit Cards");
  assert.equal(o.bank, "ICICI");
  assert.equal(o.kind, "instant");
  assert.equal(o.flat, 750);
  assert.equal(o.pct, null);
  assert.equal(o.cardType, "debit");
});

test("parseOffers: number and currency formats", () => {
  assert.equal(one("Flat Rs. 1,250 off on SBI Credit Cards").flat, 1250);
  assert.equal(one("Flat INR 2000 off on Kotak Bank Cards").flat, 2000);
  assert.equal(one("Rs 500 instant discount on Axis Bank Credit Cards").flat, 500);
  assert.equal(one("7.5% off up to Rs.1,00,000 on HSBC Credit Cards").pct, 7.5);
  assert.equal(one("7.5% off up to Rs.1,00,000 on HSBC Credit Cards").maxDiscount, 100000); // Indian grouping
  assert.equal(one("10% off on orders above ₹2,999 with RBL Bank cards").minSpend, 2999);
  assert.equal(one("5% off, minimum transaction of Rs 3,000, Yes Bank Debit Card").minSpend, 3000);
});

test("parseOffers: 'rs' inside a word is not a currency", () => {
  // "members 500 off" must not read as "Rs 500 off"
  const o = one("5% back for Prime members 500 off coupons excluded, HDFC Bank Credit Card");
  assert.equal(o.pct, 5);
  assert.equal(o.flat, null);
  assert.deepEqual(plain(O.parseOffers(["Top offers 2024 on HDFC Bank cards"])), []);
});

test("parseOffers: a ceiling without a percent is not a guaranteed flat saving", () => {
  const o = one("Up to ₹1,500 discount on SBI Credit Cards");
  assert.equal(o.flat, null);
  assert.equal(o.maxDiscount, 1500);
  assert.equal(O.bestNetPrice(20000, [o], [{ bank: "SBI", cardType: "credit" }]), null);
});

test("parseOffers: cashback, EMI and non-offers", () => {
  const cb = one("5% Cashback on Flipkart Axis Bank Card");
  assert.equal(cb.bank, "Flipkart Axis");
  assert.equal(cb.kind, "cashback");
  assert.equal(cb.cardType, "any");
  assert.equal(one("No Cost EMI on Bajaj Finserv EMI Card").kind, "emi");
  assert.deepEqual(plain(O.parseOffers(["Free delivery tomorrow", "", null, "short"])), []);
});

test("parseOffers: co-branded and multi-word banks resolve before their parent", () => {
  assert.equal(one("5% back on Amazon Pay ICICI Bank credit card").bank, "Amazon Pay ICICI");
  assert.equal(one("10% off on IDFC FIRST Bank Credit Cards").bank, "IDFC First");
  assert.equal(one("10% off on Bank of Baroda Credit Cards").bank, "Bank of Baroda");
  assert.equal(one("10% off with AMEX credit cards").bank, "American Express");
  assert.equal(one("10% off on State Bank of India debit cards").bank, "SBI");
  assert.equal(one("10% off on select Credit Cards").bank, "Unspecified");
  assert.equal(one("10% off on all orders above ₹500").bank, null);
});

test("parseOffers: splits blocks on newlines and 'Bank Offer', drops duplicates", () => {
  const offers = plain(O.parseOffers([
    "Bank Offer 10% off on HDFC Bank Credit Cards Bank Offer Flat ₹500 off on ICICI Bank Debit Cards",
    "10% off on SBI Credit Cards\n10% off on SBI Credit Cards",
  ]));
  assert.deepEqual(offers.map((o) => o.bank), ["HDFC", "ICICI", "SBI"]);
});

test("bestNetPrice: percent saving is capped", () => {
  const offers = O.parseOffers([HDFC10]);
  const r = plain(O.bestNetPrice(20000, offers, [{ bank: "HDFC", cardType: "credit" }]));
  assert.equal(r.savings, 1500);
  assert.equal(r.netPrice, 18500);
  const under = plain(O.bestNetPrice(6000, offers, [{ bank: "HDFC", cardType: "credit" }]));
  assert.equal(under.savings, 600); // below the cap: plain 10%
  assert.equal(under.netPrice, 5400);
});

test("bestNetPrice: minimum spend, wrong card type, no cards", () => {
  const offers = O.parseOffers([HDFC10]);
  assert.equal(O.bestNetPrice(4999, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.notEqual(O.bestNetPrice(5000, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(20000, offers, [{ bank: "HDFC", cardType: "debit" }]), null);
  assert.equal(O.bestNetPrice(20000, offers, [{ bank: "ICICI", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(20000, offers, []), null);
  assert.equal(O.bestNetPrice(20000, offers, null), null);
  assert.equal(O.bestNetPrice(null, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice("", offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(NaN, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(Infinity, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(-500, offers, [{ bank: "HDFC", cardType: "credit" }]), null);
  assert.equal(O.bestNetPrice(20000, [], [{ bank: "HDFC", cardType: "credit" }]), null);
  const unspec = O.parseOffers(["10% off on select Credit Cards"]);
  assert.equal(O.bestNetPrice(20000, unspec, [{ bank: "Unspecified", cardType: "credit" }]), null);
});

test("bestNetPrice: co-brand rules", () => {
  const cobrand = O.parseOffers(["5% Cashback on Flipkart Axis Bank Card"]);
  // a plain Axis card cannot use a Flipkart Axis offer
  assert.equal(O.bestNetPrice(20000, cobrand, [{ bank: "Axis", cardType: "credit" }]), null);
  assert.equal(plain(O.bestNetPrice(20000, cobrand, [{ bank: "Flipkart Axis", cardType: "credit" }])).savings, 1000);
  // a Flipkart Axis card is an Axis card
  const generic = O.parseOffers(["10% off up to ₹500 on Axis Bank Credit Cards"]);
  assert.equal(plain(O.bestNetPrice(20000, generic, [{ bank: "Flipkart Axis", cardType: "credit" }])).savings, 500);
});

test("bestNetPrice: picks the largest saving, skips EMI, bank-agnostic offers need no card", () => {
  const offers = O.parseOffers([
    "No Cost EMI on HDFC Bank Credit Cards",
    "Flat ₹300 off on HDFC Bank Credit Cards",
    "10% off up to ₹1,000 on HDFC Bank Credit Cards",
    "5% off on all orders above ₹500",
  ]);
  const withCard = plain(O.bestNetPrice(8000, offers, [{ bank: "hdfc bank", cardType: "credit" }]));
  assert.equal(withCard.savings, 800);
  assert.equal(withCard.offer.pct, 10);
  const noCard = plain(O.bestNetPrice(8000, offers, []));
  assert.equal(noCard.savings, 400);
  assert.equal(noCard.offer.bank, null);
});

test("bestNetPrice: a saving never exceeds the price, and is rounded to paise", () => {
  const big = O.parseOffers(["Flat ₹750 off on ICICI Bank Debit Cards"]);
  const r = plain(O.bestNetPrice(500, big, [{ bank: "ICICI", cardType: "debit" }]));
  assert.equal(r.savings, 500);
  assert.equal(r.netPrice, 0);
  const pct = O.parseOffers(["7.5% off on HSBC Credit Cards"]);
  const p = plain(O.bestNetPrice(333, pct, [{ bank: "HSBC", cardType: "credit" }]));
  assert.equal(p.savings, 24.98);
  assert.equal(Math.round((p.netPrice + p.savings) * 100) / 100, 333); // the two parts add up to the price
});

test("BANK_NAMES lists the 18 supported banks", () => {
  assert.equal(O.BANK_NAMES.length, 18);
  assert.equal(new Set(O.BANK_NAMES).size, 18);
});

test("above and over exclude the threshold while minimum spend includes it", () => {
  for (const word of ["above", "over"]) {
    const offer = O.parseOffers(["5% off on orders " + word + " ₹500"]);
    assert.equal(O.bestNetPrice(500, offer, []), null);
    assert.ok(O.bestNetPrice(500.01, offer, []));
  }
  const inclusive = O.parseOffers(["5% off with minimum spend of ₹500"]);
  assert.ok(O.bestNetPrice(500, inclusive, []));
});

test("cashback changes effective cost but only an instant offer reduces checkout price", () => {
  for (const [text, expectedCheckout] of [
    ["5% cashback up to ₹100 on all orders", 3000],
    ["5% off up to ₹100 on all orders", 2900],
  ]) {
    const result = O.bestNetPrice(3000, O.parseOffers([text]), []);
    assert.equal(result.itemPriceAtCheckout, expectedCheckout);
    assert.equal(result.netPrice, 2900);
    assert.equal(result.savings, 100);
  }
});

test("checkout estimates separate item offers, fees, delivery and later cashback", () => {
  const credit = [{ bank: "ICICI", cardType: "credit" }];
  const instant = O.parseOffers(["10% off up to ₹90 on ICICI Bank Credit Cards, minimum spend ₹800"]);
  const cash = O.parseOffers(["10% cashback up to ₹90 on ICICI Bank Credit Cards, minimum spend ₹800"]);
  // Synthetic baskets. Labeled totals are calculated independently from the estimator.
  for (const [price, fees, delivery, offers, cards, before, delivered, effective, later] of [
    [800, 30, 40, instant, credit, 750, 790, 750, 0],
    [799, 30, 40, instant, credit, 829, 869, 829, 0],
    [1000, 30, 40, cash, credit, 1030, 1070, 940, 90],
    [800, 30, null, instant, credit, 750, null, 750, 0],
    [800, 30, 0, instant, [{ bank: "ICICI" }], 830, 830, 830, 0],
    [800, 30, 0, instant, [{ bank: "ICICI", cardType: "debit" }], 830, 830, 830, 0],
  ]) {
    const est = O.estimateCheckout(price, fees, delivery, offers, cards);
    assert.deepEqual([est.beforeDelivery, est.withDelivery, est.effectiveBeforeDelivery, est.cashback],
                     [before, delivered, effective, later]);
  }
  const anyCard = O.parseOffers(["Flat ₹20 off with ICICI Bank Cards"]);
  assert.equal(O.estimateCheckout(100, 0, 0, anyCard, [{ bank: "ICICI" }]).withDelivery, 80);
});

test("India date-only offer deadlines are inclusive and checked again at checkout", () => {
  const offers = load(["lib/offers.js"]).g.PricePilotOffers;
  for (const date of ["2026-12-14", "14/12/2026", "14-12-2026"]) {
    const item = offers.parseOffers(["10% instant discount valid until " + date]);
    assert.equal(offers.bestNetPrice(500, item, [], Date.parse("2026-12-14T18:29:59Z")).savings, 50);
    assert.equal(offers.bestNetPrice(500, item, [], Date.parse("2026-12-14T18:30:00Z")), null);
  }
  for (const term of ["Expired", "valid till 31/02/2028", "expires on 01/01/2020", "valid until tomorrow", "valid till 31/12/2099 12:00"]) {
    assert.equal(offers.bestNetPrice(500, offers.parseOffers(["10% instant discount " + term]), []), null);
  }
});
