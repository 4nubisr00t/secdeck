#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fingerprint.py — lightweight stack/CMS/framework fingerprinting for free FOFA-lite.

Input: list of domains or URLs (one per line). Output: fingerprints.csv
Fields: host, url, status, title, server, x_powered_by, cms, framework, language,
        stack, js_libs, cookies, meta_generator, meta_keywords, meta_description,
        favicon_mmh3, css_js_paths, template_hash
"""
import argparse, base64, csv, hashlib, os, re, sys, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests
try:
    import mmh3
    def mmh3_b64(data): return mmh3.hash(base64.b64encode(data), seed=0, signed=False)
except Exception:
    def mmh3_b64(data):
        # fallback: md5 is not the same algorithm; mark as sha1 prefix instead
        return int(hashlib.md5(base64.b64encode(data)).hexdigest()[:8], 16)

requests.packages.urllib3.disable_warnings()
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8"}
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
META_GEN_RE = re.compile(r'<meta[^>]+name=["\']generator["\'][^>]*content=["\']([^"\']+)', re.I)
META_GEN_RE2 = re.compile(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]*name=["\']generator["\']', re.I)
META_KW_RE = re.compile(r'<meta[^>]+name=["\']keywords["\'][^>]*content=["\']([^"\']+)', re.I)
META_DESC_RE = re.compile(r'<meta[^>]+name=["\']description["\'][^>]*content=["\']([^"\']+)', re.I)
ASSET_PATH_RE = re.compile(r'(?:src|href)=["\']([^"\']+\.(?:js|css)(?:\?[^"\']*)?)["\']', re.I)
ICON_LINK_RE = re.compile(r'<link[^>]+rel=["\'][^"\']*icon[^"\']*["\'][^>]*href=["\']([^"\']+)["\']', re.I)
ICON_LINK_RE2 = re.compile(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\'][^"\']*icon[^"\']*["\']', re.I)

# label -> regex patterns applied to headers+body+cookies
SIGS = {
    "wordpress": [r"wp-content", r"wp-includes", r"/wp-json"],
    "drupal": [r"drupal", r"sites/default/files", r"/core/misc/drupal"],
    "joomla": [r"joomla", r"/media/jui/", r"option=com_"],
    "discuz": [r"discuz", r"forum\.php", r"static/image/common"],
    "dedecms": [r"dedecms", r"/plus/", r"dedecms"],
    "typecho": [r"typecho", r"/usr/themes/"],
    "zblog": [r"zblog", r"zb_system"],
    "phpcms": [r"phpcms", r"statics/js/"],
    "thinkphp": [r"thinkphp", r"thinkphp"],
    "laravel": [r"laravel", r"csrf-token", r"xsrf-token"],
    "spring": [r"whitelabel error page", r"org\.springframework", r"jsessionid"],
    "django": [r"django", r"csrftoken", r"__admin_media_prefix__"],
    "flask": [r"werkzeug", r"flask"],
    "express": [r"x-powered-by: express", r"express"],
    "nextjs": [r"__next_data__", r"/_next/static", r"next-static"],
    "nuxt": [r"__nuxt__", r"/_nuxt/"],
    "vue": [r"vue(?:\.min)?\.js", r"data-v-", r"__vue__", r"vue\.runtime"],
    "react": [r"react(?:\.production(?:\.min)?)?\.js", r"data-reactroot", r"react-dom"],
    "angular": [r"ng-version", r"angular(?:\.min)?\.js", r"ng-app"],
    "jquery": [r"jquery[.\-]?[\d.]*\.js", r"jquery/", r"jquery-"],
    "bootstrap": [r"bootstrap(?:\.min)?\.css", r"bootstrap(?:\.min)?\.js"],
    "tailwind": [r"tailwind(?:\.min)?\.css", r"tailwindcss"],
    "elementui": [r"element-ui", r"el-button", r"el-input"],
    "antd": [r"antd", r"ant-design"],
    "layui": [r"layui"],
    "swiper": [r"swiper(?:\.min)?\.js", r"swiper\.css"],
    "axios": [r"axios(?:\.min)?\.js"],
    "lodash": [r"lodash(?:\.min)?\.js"],
    "echarts": [r"echarts(?:\.min)?\.js"],
    "ueditor": [r"ueditor"],
    "ckeditor": [r"ckeditor"],
    "bootstrap-table": [r"bootstrap-table"],
    "google-analytics": [r"google-analytics\.com", r"gtag\("],
    "baidu-tongji": [r"hm\.baidu\.com", r"bd-stats"],
    "cnzz": [r"cnzz\.com", r"umeng\.com"],
}
# priority order for primary framework/cms guess
PRIORITY = ["wordpress","drupal","joomla","discuz","dedecms","typecho","zblog","phpcms",
            "thinkphp","laravel","spring","django","flask","express","nextjs","nuxt",
            "vue","react","angular","jquery","bootstrap","elementui","antd","layui"]
LANG_HINTS = {
    "php": [r"\.php", r"x-powered-by: php", r"phpsessid"],
    "java": [r"jsessionid", r"\.jsp", r"spring", r"whitelabel error page"],
    "python": [r"werkzeug", r"django", r"csrfmiddlewaretoken", r"python"],
    "node": [r"x-powered-by: express", r"__next_data__", r"nextjs", r"/_next/"],
    "go": [r"x-powered-by: go", r"go-http-client", r"gin"],
    "aspnet": [r"asp\.net", r"__viewstate", r"x-aspnet"],
}

def clean(s, n=300):
    return re.sub(r"\s+", " ", s or "").strip()[:n]

def get_icon_hash(base_url, body, timeout=8):
    # try <link rel=icon> first, then /favicon.ico
    urls = []
    m = ICON_LINK_RE.search(body) or ICON_LINK_RE2.search(body)
    if m:
        urls.append(urllib.parse.urljoin(base_url, m.group(1)))
    urls.append(urllib.parse.urljoin(base_url, "/favicon.ico"))
    for url in dict.fromkeys(urls):
        try:
            r = requests.get(url, headers=HEADERS, timeout=(5, timeout), allow_redirects=True, verify=False)
            if r.status_code == 200 and 20 <= len(r.content) <= 300000:
                return mmh3_b64(r.content), url
        except Exception:
            pass
    return "", ""

def fingerprint(target, timeout=15):
    if not target.startswith("http"):
        target = "https://" + target
    rec = {"host": urllib.parse.urlsplit(target).netloc, "url": target, "status": "error", "title": "", "server": "", "x_powered_by": "", "cms": "", "framework": "", "language": "", "stack": "", "js_libs": "", "cookies": "", "meta_generator": "", "meta_keywords": "", "meta_description": "", "favicon_mmh3": "", "css_js_paths": "", "template_hash": ""}
    r = None
    for u in ([target] + (["http://" + rec["host"]] if target.startswith("https://") else [])):
        try:
            r = requests.get(u, headers=HEADERS, timeout=(6, timeout), allow_redirects=True, verify=False)
            break
        except Exception:
            r = None
    if r is None:
        return rec
    body = r.text[:400000]
    rec["url"] = r.url
    rec["status"] = r.status_code
    meta = TITLE_RE.search(body)
    rec["title"] = clean(meta.group(1) if meta else "", 200)
    rec["server"] = clean(r.headers.get("server", ""), 120)
    rec["x_powered_by"] = clean(r.headers.get("x-powered-by", ""), 120)
    rec["cookies"] = ";".join(list(r.cookies.keys())[:20])
    mg = META_GEN_RE.search(body) or META_GEN_RE2.search(body)
    rec["meta_generator"] = clean(mg.group(1) if mg else "", 160)
    mkw = META_KW_RE.search(body)
    rec["meta_keywords"] = clean(mkw.group(1) if mkw else "", 240)
    md = META_DESC_RE.search(body)
    rec["meta_description"] = clean(md.group(1) if md else "", 300)
    # signature universe: headers + cookies + first 400KB body
    blob = (" ".join(f"{k}:{v}" for k, v in r.headers.items()) + " " + rec["cookies"] + " " + body).lower()
    found = []
    for label, pats in SIGS.items():
        for p in pats:
            if re.search(p, blob, re.I):
                found.append(label); break
    rec["stack"] = ";".join(found)
    # primary framework: prefer non-library labels first
    for label in PRIORITY:
        if label in found:
            if label in ("wordpress","drupal","joomla","discuz","dedecms","typecho","zblog","phpcms"):
                rec["cms"] = label
            else:
                rec["framework"] = label
            break
    rec["js_libs"] = ";".join([x for x in found if x in ("jquery","bootstrap","vue","react","angular","elementui","antd","layui","swiper","axios","lodash","echarts","ueditor","ckeditor","bootstrap-table")])
    langs = []
    for lang, pats in LANG_HINTS.items():
        if any(re.search(p, blob, re.I) for p in pats):
            langs.append(lang)
    rec["language"] = ";".join(langs)
    # static asset paths
    paths = []
    for m in ASSET_PATH_RE.finditer(body):
        p = m.group(1).split("?")[0].split("#")[0]
        if p and p not in paths:
            paths.append(p)
    paths = sorted(paths)[:30]
    rec["css_js_paths"] = ";".join(paths)
    # favicon
    fav, icon_url = get_icon_hash(r.url, body, timeout=min(8, timeout))
    rec["favicon_mmh3"] = str(fav) if fav != "" else ""
    # template hash: favicon + top-level static paths + generator + primary stack
    base = "|".join([rec["favicon_mmh3"], rec["meta_generator"], rec["cms"], rec["framework"], ";".join(paths[:12])])
    rec["template_hash"] = hashlib.sha1(base.encode("utf-8", "ignore")).hexdigest()[:16] if base.strip("|") else ""
    return rec

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True, help="file with domains/URLs, one per line")
    ap.add_argument("--out", default=os.path.join(os.getcwd(), "output", "fingerprints.csv"))
    ap.add_argument("--threads", type=int, default=12)
    args = ap.parse_args()
    lines = []
    for l in open(args.input, encoding="utf-8", errors="ignore"):
        l = l.strip()
        if l and not l.startswith("#"):
            lines.append(l)
    lines = list(dict.fromkeys(lines))
    rows = []
    with ThreadPoolExecutor(max_workers=args.threads) as ex:
        futs = {ex.submit(fingerprint, x): x for x in lines}
        for i, fut in enumerate(as_completed(futs), 1):
            try:
                rows.append(fut.result())
            except Exception as e:
                rows.append({"host": futs[fut], "url": "", "status": "error", "title": repr(e)[:100]})
            if i % 10 == 0:
                print(f"progress {i}/{len(lines)}", file=sys.stderr, flush=True)
    cols = ["host","url","status","title","server","x_powered_by","cms","framework","language","stack","js_libs","cookies","meta_generator","meta_keywords","meta_description","favicon_mmh3","css_js_paths","template_hash"]
    for r in rows:
        for c in cols:
            r.setdefault(c, "")
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore"); w.writeheader(); w.writerows(rows)
    print("saved", args.out, len(rows))

if __name__ == "__main__":
    main()
