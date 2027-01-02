#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pivot.py — generate & optionally run same-stack / same-template search pivots.

Reads fingerprints.csv, builds search-engine queries from title, meta generator,
framework/stack, static paths and related: operator. With --run, calls the local
free_search.py (DuckDuckGo/Startpage/Google/Brave/Yahoo) and extracts candidate domains.

Usage:
  python pivot.py fingerprints.csv --keyword "接码平台" --dry-run
  python pivot.py fingerprints.csv --keyword "接码平台" --run --max-queries 8
"""
import argparse, csv, json, os, re, subprocess, sys, urllib.parse
from collections import defaultdict

BAD_HOSTS = ("google.", "duckduckgo.", "startpage.", "brave.", "yahoo.", "baidu.", "bing.",
             "youtube.", "youtu.be", "github.com", "gist.github.com", "zhihu.com", "csdn.net",
             "sohu.com", "163.com", "qq.com", "sina.", "weibo.", "facebook.", "twitter.", "x.com",
             "wikipedia.", "reddit.", "medium.com", "juejin.cn", "cnblogs.com", "douban.com",
             "apple.com", "play.google.com", "apps.apple.com", "similarweb.com", "xranks.com",
             "whois.com", "v2ex.com", "youtube.com", "bilibili.com")
CHALLENGE_TITLES = ("just a moment", "attention required", "access denied", "403 forbidden", "security check", "cloudflare")
DISTINCTIVE_LIBS = ("elementui", "antd", "layui", "ueditor", "ckeditor", "bootstrap-table", "echarts")

def usable_row(r):
    if (r.get("status") or "").strip() not in ("200", ""):
        return False
    t = (r.get("title") or "").lower()
    return not any(x in t for x in CHALLENGE_TITLES)

def usable_path(p):
    pl = p.lower()
    if not p or len(p) > 70:
        return False
    if any(x in pl for x in ("cdn-cgi", "cf.errors", "jquery", "bootstrap", "vue", "react", "element", "layui", "swiper", "axios", "lodash")):
        return False
    # skip hashed chunk files like /_next/static/chunks/0a4-et0qrt_qn.js
    if re.search(r"/[0-9a-z]{6,}[-_][0-9a-z]{6,}\.(?:js|css)$", pl):
        return False
    # keep app-like paths only
    return any(x in pl for x in ("appweb", "signup", "login", "api/", "user/", "static/js/app", "static/css/app")) or pl.endswith((".html", ".php", ".jsp", ".aspx"))

def clean_title(t):
    t = re.sub(r"\s+", " ", t or "").strip()
    parts = re.split(r"\s*[|｜\-—–]\s*", t)
    return (parts[0] or t).strip()[:80]

def generate_queries(rows, keyword="", max_hosts=10, max_queries=20):
    queries = []
    seen = set()
    n = 0
    for r in rows:
        host = (r.get("host") or "").strip()
        if not host or n >= max_hosts or not usable_row(r):
            continue
        n += 1
        title = clean_title(r.get("title", ""))
        meta_gen = (r.get("meta_generator") or "").strip()
        fw = (r.get("framework") or r.get("cms") or "").strip()
        stack = [x for x in (r.get("stack") or "").split(";") if x in DISTINCTIVE_LIBS][:2]
        paths = [p for p in (r.get("css_js_paths") or "").split(";") if p]
        # 1) related:
        q = f"related:{host}"
        if q not in seen:
            seen.add(q); queries.append({"source_host": host, "query": q, "reason": "related"})
        # 2) title exact (first segment)
        if title and len(title) >= 4:
            q = f'intitle:"{title}" -site:{host}'
            if q not in seen:
                seen.add(q); queries.append({"source_host": host, "query": q, "reason": "title"})
        # 3) keyword + framework / distinctive stack (skip ubiquitous jquery/bootstrap)
        labels = ([fw] if fw and fw not in ("jquery", "bootstrap") else []) + stack
        if keyword and labels:
            for label in labels:
                if not label:
                    continue
                q = f'intitle:"{keyword}" "{label}"'
                if q not in seen:
                    seen.add(q); queries.append({"source_host": host, "query": q, "reason": f"keyword+{label}"})
        # 4) meta generator + keyword
        if meta_gen and keyword:
            q = f'intitle:"{keyword}" "{meta_gen}"'
            if q not in seen:
                seen.add(q); queries.append({"source_host": host, "query": q, "reason": "generator+keyword"})
        # 5) distinctive static path
        for p in paths:
            if not usable_path(p):
                continue
            q = f'inurl:"{p}"'
            if q not in seen:
                seen.add(q); queries.append({"source_host": host, "query": q, "reason": "path"})
            break
        # 6) keyword + server (weaker; only if keyword given)
        if keyword:
            q = f'"{keyword}" intext:"{title}"' if title else f'"{keyword}"'
            if q not in seen:
                seen.add(q); queries.append({"source_host": host, "query": q, "reason": "title+keyword"})
        if len(queries) >= max_queries:
            break
    return queries[:max_queries]

def extract_domain(url):
    try:
        h = urllib.parse.urlsplit(url).netloc.lower()
        h = h.split("@")[-1].split(":")[0]
        if h.startswith("www."):
            h = h[4:]
        return h
    except Exception:
        return ""

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input", help="fingerprints.csv")
    ap.add_argument("--keyword", default="", help="niche keyword, e.g. 接码平台 / receive sms")
    ap.add_argument("--max-hosts", type=int, default=10)
    ap.add_argument("--max-queries", type=int, default=20)
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    default_search = os.environ.get("WEB_SEARCH_SCRIPT") or os.path.join(
        str(__import__("pathlib").Path(__file__).resolve().parents[2]),
        "web-search-recon", "scripts", "free_search.py")
    ap.add_argument("--search-script", default=default_search)
    ap.add_argument("--out-queries", default="")
    ap.add_argument("--out-candidates", default="")
    args = ap.parse_args()
    rows = list(csv.DictReader(open(args.input, encoding="utf-8-sig")))
    qs = generate_queries(rows, args.keyword, args.max_hosts, args.max_queries)
    base = os.path.splitext(args.input)[0]
    qpath = args.out_queries or (base + "_pivot_queries.csv")
    with open(qpath, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["source_host", "query", "reason"]); w.writeheader(); w.writerows(qs)
    print(f"queries: {len(qs)} -> {qpath}")
    for q in qs:
        print(f"  [{q['source_host']}] {q['reason']}: {q['query']}")
    if args.dry_run or not args.run:
        return
    cpath = args.out_candidates or (base + "_pivot_candidates.csv")
    candidates = []
    for i, q in enumerate(qs, 1):
        print(f"[run {i}/{len(qs)}] {q['query']}", file=sys.stderr)
        try:
            p = subprocess.run([sys.executable, args.search_script, q["query"], "--json", "-n", "10"],
                               capture_output=True, text=True, timeout=120, encoding="utf-8", errors="ignore")
            data = json.loads(p.stdout) if p.stdout.strip() else {}
        except Exception as e:
            print("  ERR", repr(e)[:120], file=sys.stderr)
            continue
        engine = data.get("engine") or ""
        for r in data.get("results", []) or []:
            url = r.get("url", "")
            dom = extract_domain(url)
            if not dom:
                continue
            flag = "bad" if any(dom == b or dom.startswith(b) for b in BAD_HOSTS) else ""
            candidates.append({"source_host": q["source_host"], "query": q["query"], "reason": q["reason"], "engine": engine, "title": r.get("title", "")[:160], "url": url, "domain": dom, "flag": flag})
    # dedupe by domain+query
    seen = set(); uniq = []
    for c in candidates:
        k = (c["domain"], c["query"])
        if k in seen: continue
        seen.add(k); uniq.append(c)
    with open(cpath, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["source_host", "query", "reason", "engine", "title", "url", "domain", "flag"]); w.writeheader(); w.writerows(uniq)
    print(f"candidates: {len(uniq)} -> {cpath}")

if __name__ == "__main__":
    main()
