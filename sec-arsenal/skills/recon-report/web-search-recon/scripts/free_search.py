#!/usr/bin/env python3
"""free_search.py — 0-cost multi-engine search through the running debug Chrome.
Engines (in default fallback order):
  ddg (DuckDuckGo full web), startpage (Google results via Startpage),
  google (direct Google), brave, yahoo, baidu (last, for Chinese long-tail).
Usage:
  python free_search.py "query with operators" [--engine auto|ddg,google,...] [--max 10] [--json]
"""
import sys, os, json, argparse, urllib.parse
from playwright.sync_api import sync_playwright
import websearch2

DEFAULT_ORDER = ["ddg", "startpage", "google", "brave", "yahoo", "baidu"]

def dedupe(results):
    out, seen = [], set()
    for r in results:
        u = r.get("url", "")
        title = r.get("title", "")
        # Google redirect URLs are opaque; dedupe by title+cite in that case
        key = (u, title) if "google.com/goto" not in u else ("goto", title, r.get("cite", ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(r)
    return out

def run(query, engines, max_results=10, as_json=False):
    with sync_playwright() as p:
        b = p.chromium.connect_over_cdp(websearch2.CDP_URL)
        ctx = b.contexts[0] if b.contexts else b.new_context()
        for eng in engines:
            r = websearch2.search(ctx, eng, query)
            res = dedupe(r.get("results", []))[:max_results]
            if not res:
                if not as_json:
                    print(f"[{eng}] no results ({r.get('title','')[:60]})", file=sys.stderr)
                continue
            payload = {"engine": eng, "query": query, "title": r.get("title", ""), "results": res}
            if as_json:
                print(json.dumps(payload, ensure_ascii=False, indent=1))
            else:
                print(f"ENGINE: {eng} | QUERY: {query}")
                for i, x in enumerate(res, 1):
                    print(f"[{i}] {x.get('title','')}")
                    print(f"    URL: {x.get('url','')}")
                    if x.get("cite"):
                        print(f"    CITE: {x.get('cite','')}")
                    print(f"    {x.get('snippet','')[:420]}")
            p.stop()
            return 0
        if as_json:
            print(json.dumps({"query": query, "engine": None, "results": []}, ensure_ascii=False))
        else:
            print("NO RESULTS from engines:", ",".join(engines), file=sys.stderr)
        p.stop()
        return 1

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("query", nargs="?", help="search query; supports operators \"\", site:, intitle:, inurl:, filetype:, OR, -")
    ap.add_argument("-e", "--engine", default="auto", help="auto or comma separated: ddg,startpage,google,brave,yahoo,baidu")
    ap.add_argument("-n", "--max", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--list-engines", action="store_true")
    args = ap.parse_args()
    if args.list_engines:
        print("\n".join(DEFAULT_ORDER)); return 0
    if not args.query:
        ap.error("query is required")
    if args.engine in ("auto", ""):
        engines = DEFAULT_ORDER
    else:
        engines = [x.strip() for x in args.engine.split(",") if x.strip()]
    sys.exit(run(args.query, engines, args.max, args.json))

if __name__ == "__main__":
    main()
