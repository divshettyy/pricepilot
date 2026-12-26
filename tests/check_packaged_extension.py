"""Verify the packaged popup and watchlist across a clean Chromium restart."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def main(extension):
    urls = [f"https://www.amazon.in/dp/B0TEST{i:04d}" for i in range(24)]
    with TemporaryDirectory() as profile, sync_playwright() as playwright:
        for first_launch in (True, False):
            context = playwright.chromium.launch_persistent_context(
                profile, channel="chromium", headless=True,
                args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
            )
            try:
                if first_launch:
                    worker = next(iter(context.service_workers), None) or context.wait_for_event("serviceworker")
                    popup = worker.evaluate("chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup)")
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda exc: errors.append(str(exc)))
                page.goto(popup)
                page.get_by_role("tab", name="Settings").click()
                expect(page.locator("#exportData")).to_be_visible()
                if first_launch:
                    # Exercise actual worker messages without loading any store pages.
                    page.evaluate("chrome.storage.sync.set({settings: {alertsEnabled: false}})")
                    results = page.evaluate("""urls => Promise.all(urls.map((url, i) =>
                        chrome.runtime.sendMessage({type: 'PP_WATCH', url, targetPrice: 100+i})
                    ))""", urls)
                    assert all(r["ok"] for r in results)
                saved = page.evaluate("chrome.storage.local.get('watchlist')")["watchlist"]
                assert {url: w["targetPrice"] for url, w in saved.items()} == {
                    url: 100+i for i, url in enumerate(urls)
                }
                assert not errors, errors
            finally:
                context.close()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
