"""Exercise the shipped extractors on local, synthetic marketplace markup."""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def check(browser, store, url, body):
    page = browser.new_page()
    page.route("**/*", lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=body))
    page.goto(url)
    page.context.set_offline(True)
    page.set_default_timeout(5000)
    page.evaluate("""() => {
      window.captured = [];
      window.chrome = window.chrome || {};
      window.chrome.runtime = {sendMessage: async ({item}) => {
        window.captured.push(item);
        return {ok:true};
      }};
    }""")
    for script in ("lib/offers.js", "content/common.js", f"content/{store}.js"):
        page.add_script_tag(path=str(ROOT / script))
    page.wait_for_function("captured.length === 1")
    page.locator("#offer").evaluate("e => e.textContent = 'Bank Offer 15% instant discount'")
    page.wait_for_function("captured.length === 2")
    if store == "flipkart":
        page.evaluate("""() => {
            history.replaceState({}, "", "?pid=WHITE&ref=ignored");
            document.querySelector("h1 span").textContent = "White headphones";
        }""")
        page.wait_for_function("captured.length === 3")
    items = page.evaluate("captured")
    assert items[0]["offers"][0]["pct"] == 10
    assert items[1]["offers"][0]["pct"] == 15
    assert all(i["price"] == 1499 for i in items)
    assert all("ref=" not in i["url"] for i in items)
    if store == "flipkart":
        assert [i["url"].split("?")[-1] for i in items] == ["pid=BLUE", "pid=BLUE", "pid=WHITE"]
    page.context.close()
    print(store, "passed", len(items), "captures")


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=sys.argv[1] if len(sys.argv) > 1 else None)
        offer = '<li id="offer">Bank Offer 10% instant discount</li>'
        check(browser, "flipkart", "https://www.flipkart.com/headphones/p/itmabc?pid=BLUE&ref=ad",
              '<h1><span>Blue headphones</span></h1><div class="Nx9bqj">₹1,499</div>' + offer)
        check(browser, "amazon", "https://www.amazon.in/dp/B0TEST1234?ref=ad",
              '<span id="productTitle">Headphones</span><div id="priceblock_ourprice">₹1,499</div>' + offer)
        browser.close()
