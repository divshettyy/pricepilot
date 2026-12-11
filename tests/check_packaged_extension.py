"""Open the staged extension in a disposable Chromium profile."""
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def main(extension):
    with sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            "", channel="chromium", headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
        )
        try:
            worker = next(iter(context.service_workers), None) or context.wait_for_event("serviceworker")
            popup = worker.evaluate("chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup)")
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(popup)
            page.get_by_role("tab", name="Settings").click()
            expect(page.locator("#exportData")).to_be_visible()
            assert not errors, errors
        finally:
            context.close()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
