"use strict";
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { load, read } = require("./helpers.js");

async function exercise() {
  const worker = load([]);
  const { g, ctx, local } = worker;
  let onMessage;
  const ignore = () => {};
  const event = { addListener: ignore };
  Object.assign(g.chrome, {
    action: { setBadgeText: ignore, setBadgeBackgroundColor: ignore },
    runtime: { id: "demo", onMessage: { addListener(f) { onMessage = f; } },
               onStartup: event, onInstalled: event },
    alarms: { onAlarm: event }, notifications: { onClicked: event },
  });
  g.chrome.storage.onChanged = event;
  g.importScripts = (...paths) => paths.forEach(p => vm.runInContext(read(p), ctx));
  vm.runInContext(read("background.js"), ctx);
  const urls = Array.from({ length: 25 }, (_, i) => "https://www.amazon.in/dp/DEMO" + i);
  const send = (url, msg) => new Promise((resolve) => {
    if (!onMessage(structuredClone(msg), { id: "demo", url }, resolve)) resolve(undefined);
  });
  const tabs = urls.map(url => {
    const { g: page } = load(["lib/history.js", "content/common.js"], { location: { href: url } });
    page.chrome.storage = g.chrome.storage;
    page.chrome.runtime = { sendMessage: msg => send(url, msg) };
    return page.PricePilotCommon;
  });
  await Promise.all(tabs.map((tab,i) => tab.upsertItem({url:urls[i], price:10+i})));
  const missing = urls.filter((u, i) => !local.trackedItems.some(it=>it.url===u && it.price===10+i)
    || local.priceHistory[u]?.[0]?.p !== 10+i).length;
  if (!missing) {
    const snapshot = JSON.stringify(local);
    const rejected = await send(urls[0], {type:"PP_CAPTURE",item:{url:"https://example.invalid/" }});
    assert.equal(rejected.ok, false);
    assert.equal(JSON.stringify(local), snapshot);
    await Promise.all(tabs.map((_, i) => tabs[0].upsertItem({url:urls[0],price:i+100})));
    assert.equal(local.trackedItems.length, 25);
    assert.equal(local.priceHistory[urls[0]].length, 26);
    assert.equal(local.trackedItems.find(it=>it.url===urls[0]).price,124);
  }
  assert.equal(missing, 0);
}

const { test } = require("node:test");

test("concurrent tab captures keep each item and its samples", exercise);

test("simultaneous history writes retain every change", async () => {
  const {g}=load(["lib/history.js"]);
  const h=g.PricePilotHistory;
  const ids=Array.from({length:25},(_,i)=>"item-"+i);
  await Promise.all(ids.map((id,i)=>h.addPoint(id,100+i)));
  let missing=0;
  for(const [i,id] of ids.entries()){
    const points=await h.getHistory(id);
    if(points.length!==1||points[0].p!==100+i)missing++;
  }
  const changes=Array.from({length:10},(_,i)=>i+990);
  await Promise.all(changes.map(n=>h.addPoint("same",n)));
  const saved=(await h.getHistory("same")).map(x=>x.p);
  const lost=changes.filter(v=>!saved.includes(v)).length;
  assert.equal(missing, 0);
  assert.equal(lost, 0);
  assert.deepEqual(Array.from(saved), changes);
});
