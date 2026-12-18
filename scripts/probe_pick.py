import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    b = pw.chromium.launch()
    page = b.new_page(viewport={"width": 1400, "height": 900})
    msgs = []
    page.on("console", lambda m: msgs.append(f"{m.type}: {m.text[:100]}") if "occt" in m.text.lower() or "выбор" in m.text.lower() or "error" in m.type else None)
    page.on("pageerror", lambda e: msgs.append("PAGEERROR: " + str(e)[:150]))
    page.goto("http://localhost:5173/", wait_until="networkidle")
    page.wait_for_timeout(1500)
    page.fill("#fillet", "2")
    page.wait_for_timeout(800)
    page.click("#filletEdgesBtn")
    page.wait_for_timeout(500)
    print("btn text after click:", page.locator("#filletEdgesBtn").text_content())
    page.wait_for_timeout(2500)
    print("btn text late:", page.locator("#filletEdgesBtn").text_content())
    print("status:", (page.text_content("#status") or "")[:130])
    print("msgs:", msgs[:6])
    b.close()
