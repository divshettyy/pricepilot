// PricePilot service worker: badge count, cross-store search, watchlist alarms and notifications.
importScripts("lib/history.js", "lib/crossstore.js");

const ALARM = "pp-watch";
const CROSS_TTL_MS = 6 * 3600 * 1000;
const MAX_WATCH = 40;
const MAX_CROSS_CACHE = 100;
const ALLOWED_SITES = new Set(["amazon", "flipkart", "zomato", "swiggy"]);
const ALLOWED_HOST_RE = /(^|\.)(amazon\.in|amazon\.com|flipkart\.com|zomato\.com|swiggy\.com)$/i;

/**
 * Validate that a URL uses https:// and targets an allowed store domain.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isAllowedStoreUrl(raw) {
  if (typeof raw !== "string" || !raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && ALLOWED_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Infer store name from a validated store URL's hostname.
 * @param {string} raw
 * @returns {"amazon"|"flipkart"|"zomato"|"swiggy"|null}
 */
function siteFromUrl(raw) {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (host === "flipkart.com" || host.endsWith(".flipkart.com")) return "flipkart";
    if (host === "amazon.in" || host.endsWith(".amazon.in") || host === "amazon.com" || host.endsWith(".amazon.com")) return "amazon";
    if (host === "zomato.com" || host.endsWith(".zomato.com")) return "zomato";
    if (host === "swiggy.com" || host.endsWith(".swiggy.com")) return "swiggy";
  } catch {}
  return null;
}

/**
 * Set the toolbar badge to the number of tracked items (blank when zero).
 * @param {unknown} items - The tracked-items array from storage (anything else counts as 0).
 */
function setBadge(items) {
  const count = Array.isArray(items) ? items.length : 0;
  chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#2563eb" });
}

/** Read tracked items from local storage and refresh the toolbar badge. */
async function refreshBadge() {
  try {
    const r = await chrome.storage.local.get("trackedItems");
    setBadge(r.trackedItems);
  } catch (err) {
    console.warn("[PricePilot] refreshBadge failed:", err);
  }
}

/**
 * Load user settings from sync storage, merged over defaults.
 * @returns {Promise<{cards:Array, alertsEnabled:boolean, checkIntervalHours:number, overlayEnabled:boolean}>}
 */
async function getSettings() {
  const r = await chrome.storage.sync.get("settings");
  return Object.assign({ cards: [], alertsEnabled: true, checkIntervalHours: 6, overlayEnabled: true }, r.settings || {});
}

/** Create or re-sync the watchlist polling alarm to match the current interval; clears it when alerts are off. */
async function ensureAlarm() {
  const s = await getSettings();
  if (s.alertsEnabled === false) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  const rawHours = Number(s.checkIntervalHours);
  const hours = Number.isFinite(rawHours) && rawHours > 0 ? Math.min(168, Math.max(1, rawHours)) : 6;
  const period = hours * 60;
  const existing = await chrome.alarms.get(ALARM);
  if (!existing || existing.periodInMinutes !== period) {
    chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: period });
  }
}

let iconCache = null;
/**
 * Render the ₹ notification icon once and cache it as a data URL.
 * @returns {Promise<string>} A base64 PNG data URL (1x1 blue fallback if canvas is unavailable).
 */
async function iconUrl() {
  if (iconCache) return iconCache;
  try {
    const c = new OffscreenCanvas(64, 64);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 40px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("₹", 32, 34);
    const blob = await c.convertToBlob({ type: "image/png" });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    iconCache = "data:image/png;base64," + btoa(bin);
  } catch (err) {
    // 1x1 blue PNG fallback
    iconCache = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqP9fDwAEhAH/1LZz0wAAAABJRU5ErkJggg==";
  }
  return iconCache;
}

/**
 * Show a basic desktop notification keyed by the item URL (click opens it).
 * @param {string} url - Item URL, used as the notification id.
 * @param {string} title
 * @param {string} message
 */
async function notify(url, title, message) {
  try {
    chrome.notifications.create(url, {
      type: "basic",
      iconUrl: await iconUrl(),
      title,
      message,
      priority: 1,
    });
  } catch (err) {
    console.warn("[PricePilot] notify failed:", err);
  }
}

/**
 * Poll each watched URL (up to MAX_WATCH), record the latest price, and fire
 * target-hit or price-drop notifications. Fetches with credentials omitted and
 * paces requests 3s apart.
 */
async function checkWatchlist() {
  const s = await getSettings();
  if (s.alertsEnabled === false) return;
  const r = await chrome.storage.local.get("watchlist");
  const watch = r.watchlist || {};
  const urls = Object.keys(watch).slice(0, MAX_WATCH);
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const w = watch[url] || {};
    if (!isAllowedStoreUrl(url)) continue;
    try {
      const prev = await PricePilotHistory.getHistory(url);
      const last = prev.length ? prev[prev.length - 1].p : null;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      let res;
      try {
        res = await fetch(url, { credentials: "omit", signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (res.ok) {
        const html = await res.text();
        const site = ALLOWED_SITES.has(w.site) ? w.site : siteFromUrl(url);
        const price = PricePilotCross.extractPriceFromHtml(site, html);
        if (price != null) {
          await PricePilotHistory.addPoint(url, price);
          const name = String(w.title || "Watched item").slice(0, 80);
          const target = w.targetPrice != null && Number.isFinite(Number(w.targetPrice)) ? Number(w.targetPrice) : null;
          if (target != null && price <= target) {
            await notify(url, "Target price hit", `${name} is now ₹${price.toLocaleString("en-IN")} (target ₹${target.toLocaleString("en-IN")}).`);
          } else if (w.notifyOnAnyDrop && last != null && price < last) {
            await notify(url, "Price dropped", `${name}: ₹${last.toLocaleString("en-IN")} → ₹${price.toLocaleString("en-IN")}.`);
          }
        }
      }
    } catch (err) {
      console.warn("[PricePilot] watch check failed:", url, err);
    }
    if (i < urls.length - 1) await new Promise((res) => setTimeout(res, 3000));
  }
}

/**
 * Cross-store search with a 6h local cache keyed by query + excluded site.
 * @param {string} query - Product search text.
 * @param {string} [excludeSite] - Store to omit (the one the user is already on).
 * @returns {Promise<Array>} Matching results from other stores.
 */
async function crossSearch(query, excludeSite) {
  if (typeof query !== "string" || !query.trim()) return [];
  const ex = excludeSite === "amazon" || excludeSite === "flipkart" ? excludeSite : "";
  const key = `${ex}|${query.toLowerCase().trim()}`;
  const r = await chrome.storage.local.get("crossCache");
  const cache = r.crossCache && typeof r.crossCache === "object" ? r.crossCache : {};
  const hit = Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : null;
  const hitAge = hit ? Date.now() - Date.parse(hit.at) : NaN;
  if (hit && Number.isFinite(hitAge) && hitAge >= 0 && hitAge < CROSS_TTL_MS && Array.isArray(hit.results)) {
    return hit.results;
  }
  const results = await PricePilotCross.searchAll(query, ex || undefined);
  cache[key] = { at: new Date().toISOString(), results };
  // prune expired or malformed entries, then cap total size
  for (const k of Object.keys(cache)) {
    const age = Date.now() - Date.parse(cache[k] && cache[k].at);
    if (!(Number.isFinite(age) && age >= 0 && age <= CROSS_TTL_MS)) delete cache[k];
  }
  const keys = Object.keys(cache);
  if (keys.length > MAX_CROSS_CACHE) {
    keys.sort((a, b) => (Date.parse(cache[a].at) || 0) - (Date.parse(cache[b].at) || 0));
    for (let i = 0; i < keys.length - MAX_CROSS_CACHE; i++) delete cache[keys[i]];
  }
  await chrome.storage.local.set({ crossCache: cache });
  return results;
}

// Each message reads and replaces the entire watchlist. Run the full
// read-modify-write in arrival order, including the initial install.
let watchWrites = Promise.resolve();
function queueWatchWrite(write) {
  const result = watchWrites.then(write);
  watchWrites = result.catch(() => {});
  return result;
}

function editWatchlist(edit) {
  return queueWatchWrite(async () => {
    const { watchlist } = await chrome.storage.local.get("watchlist");
    const watch = watchlist && typeof watchlist === "object" && !Array.isArray(watchlist)
      ? watchlist : {};
    edit(watch);
    await chrome.storage.local.set({ watchlist: watch });
  });
}

chrome.runtime.onInstalled.addListener(() => queueWatchWrite(async () => {
  const r = await chrome.storage.local.get(["trackedItems", "priceHistory", "watchlist"]);
  const init = {};
  if (!Array.isArray(r.trackedItems)) init.trackedItems = [];
  if (!r.priceHistory) init.priceHistory = {};
  if (!r.watchlist) init.watchlist = {};
  if (Object.keys(init).length) await chrome.storage.local.set(init);
  await refreshBadge();
  await ensureAlarm();
}));

chrome.runtime.onStartup.addListener(() => {
  refreshBadge();
  ensureAlarm();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.trackedItems) setBadge(changes.trackedItems.newValue || []);
  if (area === "sync" && changes.settings) ensureAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) checkWatchlist();
});

chrome.notifications.onClicked.addListener((id) => {
  if (isAllowedStoreUrl(id)) chrome.tabs.create({ url: id });
  chrome.notifications.clear(id);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return false;
  if (msg.type === "PP_CAPTURE") {
    const item = msg.item;
    if (!item || sender.id !== chrome.runtime.id ||
        !isAllowedStoreUrl(sender.url) || !isAllowedStoreUrl(item.url) ||
        new URL(sender.url).origin !== new URL(item.url).origin) {
      sendResponse({ ok: false });
      return false;
    }
    self.PricePilotHistory.saveCapture(item)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === "PP_CROSS_SEARCH") {
    crossSearch(msg.query, msg.excludeSite)
      .then((results) => sendResponse({ results }))
      .catch((err) => sendResponse({ results: [], error: String(err) }));
    return true;
  }
  if (msg.type === "PP_WATCH") {
    if (!isAllowedStoreUrl(msg.url)) {
      sendResponse({ ok: false, error: "Invalid store URL" });
      return false;
    }
    const rawTp = msg.targetPrice;
    const parsedTp = rawTp != null && rawTp !== "" && typeof rawTp !== "boolean" ? Number(rawTp) : NaN;
    const targetPrice = Number.isFinite(parsedTp) && parsedTp >= 0 ? parsedTp : null;
    const site = ALLOWED_SITES.has(msg.site) ? msg.site : siteFromUrl(msg.url);
    const title = typeof msg.title === "string" ? msg.title.slice(0, 300) : "";
    editWatchlist(watch => {
      const existing = Object.prototype.hasOwnProperty.call(watch, msg.url) ? watch[msg.url] : null;
      watch[msg.url] = {
        targetPrice,
        notifyOnAnyDrop: !!msg.notifyOnAnyDrop,
        site,
        title,
        addedAt: (existing && existing.addedAt) || new Date().toISOString(),
      };
    }).then(ensureAlarm).then(() => {
      sendResponse({ ok: true });
    }).catch((err) => {
      sendResponse({ ok: false, error: String(err) });
    });
    return true;
  }
  if (msg.type === "PP_UNWATCH") {
    if (typeof msg.url !== "string" || !msg.url) {
      sendResponse({ ok: false, error: "Invalid URL" });
      return false;
    }
    editWatchlist(watch => {
      if (Object.prototype.hasOwnProperty.call(watch, msg.url)) delete watch[msg.url];
    }).then(() => {
      sendResponse({ ok: true });
    }).catch((err) => {
      sendResponse({ ok: false, error: String(err) });
    });
    return true;
  }
  return false;
});

refreshBadge();
