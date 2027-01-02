#!/usr/bin/env python3
"""Google search a query, follow the first organic result, save its text."""
import sys, json, time, urllib.parse
from playwright.sync_api import sync_playwright

CDP = "http://127.0.0.1:9222"

def main():
    query, out = sys.argv[1], sys.argv[2]
    with sync_playwright() as p:
        b = p.chromium.connect_over_cdp(CDP)
        ctx = b.contexts[0]
        pg = ctx.new_page()
        try:
            pg.goto("https://www.google.com/search?q=" + urllib.parse.quote_plus(query) + "&num=10&hl=zh-CN&filter=0", timeout=45000, wait_until="domcontentloaded")
            pg.wait_for_timeout(2500)
            links = pg.eval_on_selector_all('a[jsname="UWckNb"], a:has(h3)', "els => els.map(e => e.href)")
            url = links[0] if links else None
            if not url:
                print("NO_RESULT", file=sys.stderr); sys.exit(1)
            pg.goto(url, timeout=45000, wait_until="domcontentloaded")
            pg.wait_for_timeout(2000)
            txt = pg.inner_text("body")
            with open(out, "w", encoding="utf-8") as f:
                f.write("FINAL_URL: " + pg.url + "\nTITLE: " + pg.title() + "\n\n" + txt)
            print("OK", pg.url, "->", out, len(txt))
        except Exception as e:
            print("ERR", repr(e)[:300], file=sys.stderr); sys.exit(1)
        finally:
            try: pg.close()
            except Exception: pass
        p.stop()

if __name__ == "__main__":
    main()
