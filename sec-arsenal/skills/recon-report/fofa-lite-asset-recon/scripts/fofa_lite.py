#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fofa_lite.py — 0-cost, seed-driven asset recon (low-cost FOFA substitute).

Pipeline:
  domain seeds
    -> free CT / passive-DNS providers (crt.sh, certspotter, subdomain.center,
       hackertarget, rapiddns)
    -> DNS resolution
    -> HTTP/HTTPS liveness + title + server + favicon mmh3 hash
    -> optional ip-api batch ASN/geo enrichment
    -> assets.csv / subdomains.txt / summary.md

Usage:
  python fofa_lite.py --domain example.com
  python fofa_lite.py --domain app.example.com --max-subs 100 --threads 12
  python fofa_lite.py --input seeds.txt --out ./recon-out
"""
import argparse, base64, csv, json, os, re, socket, ssl, sys, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from collections import defaultdict, Counter
import requests

try:
    import mmh3
    def mmh3_b64(data: bytes) -> int:
        return mmh3.hash(base64.b64encode(data), seed=0, signed=False)
except Exception:
    # pure-python fallback for MurmurHash3 x86_32 (seed=0); returns unsigned int
    def mmh3_b64(data: bytes) -> int:
        return _murmur3_x86_32(base64.b64encode(data), 0) & 0xffffffff

def _murmur3_x86_32(key: bytes, seed: int = 0) -> int:
    c1, c2 = 0xcc9e2d51, 0x1b873593
    h = seed & 0xffffffff
    n = len(key) & ~3
    for i in range(0, n, 4):
        k = int.from_bytes(key[i:i+4], "little")
        k = (k * c1) & 0xffffffff
        k = ((k << 15) | (k >> 17)) & 0xffffffff
        k = (k * c2) & 0xffffffff
        h ^= k
        h = ((h << 13) | (h >> 19)) & 0xffffffff
        h = (h * 5 + 0xe6546b64) & 0xffffffff
    tail = key[n:]
    k = 0
    if len(tail) >= 3: k ^= tail[2] << 16
    if len(tail) >= 2: k ^= tail[1] << 8
    if len(tail) >= 1:
        k ^= tail[0]
        k = (k * c1) & 0xffffffff
        k = ((k << 15) | (k >> 17)) & 0xffffffff
        k = (k * c2) & 0xffffffff
        h ^= k
    h ^= len(key)
    h ^= h >> 16
    h = (h * 0x85ebca6b) & 0xffffffff
    h ^= h >> 13
    h = (h * 0xc2b2ae35) & 0xffffffff
    h ^= h >> 16
    return h

requests.packages.urllib3.disable_warnings()
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8"}
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)

def log(*a):
    print(*a, file=sys.stderr, flush=True)

def clean_title(s):
    return re.sub(r"\s+", " ", s or "").strip()[:200]

def valid_host(h, domain):
    h = h.strip().lower().rstrip(".")
    if not h or "*" in h or " " in h or "/" in h or ":" in h:
        return None
    if h == domain or h.endswith("." + domain):
        return h
    return None

def _get(url, timeout=20, method="get", **kw):
    last = None
    for attempt in range(3):
        try:
            if method == "post":
                r = requests.post(url, headers=HEADERS, timeout=timeout, **kw)
            else:
                r = requests.get(url, headers=HEADERS, timeout=timeout, **kw)
            if r.status_code in (429, 502, 503, 504):
                last = Exception(f"HTTP {r.status_code}")
                time.sleep(2 + attempt * 2)
                continue
            return r
        except Exception as e:
            last = e
            time.sleep(2 + attempt * 2)
    raise last

# ---------- free providers ----------
def prov_crtsh(domain):
    r = _get("https://crt.sh/?q=%25." + domain + "&output=json", timeout=30)
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    out = set()
    for row in r.json():
        for field in ("name_value", "common_name"):
            for n in str(row.get(field) or "").splitlines():
                if n.strip():
                    out.add(n.strip())
    return out

def prov_certspotter(domain):
    r = _get("https://api.certspotter.com/v1/issuances?domain=" + domain + "&include_subdomains=true&expand=dns_names", timeout=30)
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    out = set()
    for row in r.json():
        for n in row.get("dns_names", []) or []:
            out.add(n)
    return out

def prov_subdomaincenter(domain):
    r = _get("https://api.subdomain.center/?domain=" + domain, timeout=30)
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    data = r.json()
    if isinstance(data, list):
        return {str(x) for x in data}
    return set()

def prov_hackertarget(domain):
    r = _get("https://api.hackertarget.com/hostsearch/?q=" + domain, timeout=30)
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    text = r.text.strip()
    if text.lower().startswith("error"):
        raise Exception(text[:80])
    out = set()
    for line in text.splitlines():
        if "," in line:
            out.add(line.split(",", 1)[0].strip())
    return out

def prov_rapiddns(domain):
    r = _get("https://rapiddns.io/subdomain/" + domain + "?full=1", timeout=30)
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    # extract candidate hostnames from HTML
    pat = re.compile(r"[a-zA-Z0-9_\-]+(?:\.[a-zA-Z0-9_\-]+)*\." + re.escape(domain), re.I)
    return {m.group(0) for m in pat.finditer(r.text)}

PROVIDERS = [
    ("crtsh", prov_crtsh),
    ("certspotter", prov_certspotter),
    ("subdomaincenter", prov_subdomaincenter),
    ("hackertarget", prov_hackertarget),
    ("rapiddns", prov_rapiddns),
]

def collect_subdomains(domain, max_subs=300):
    host_sources = defaultdict(set)
    stats = {}
    with ThreadPoolExecutor(max_workers=len(PROVIDERS)) as ex:
        futs = {ex.submit(fn, domain): name for name, fn in PROVIDERS}
        for fut in as_completed(futs):
            name = futs[fut]
            try:
                names = fut.result()
                k = 0
                for raw in names:
                    h = valid_host(raw, domain)
                    if h:
                        host_sources[h].add(name)
                        k += 1
                stats[name] = {"status": "ok", "returned": k}
                log(f"[provider] {name}: ok, {k} valid names")
            except Exception as e:
                stats[name] = {"status": "error", "error": repr(e)[:160]}
                log(f"[provider] {name}: ERROR {repr(e)[:120]}")
    host_sources[domain].add("apex")
    hosts = sorted(host_sources)
    # keep apex + shortest names first if truncating
    if len(hosts) > max_subs:
        apex = [domain]
        rest = sorted([h for h in hosts if h != domain], key=lambda x: (x.count("."), len(x), x))[:max_subs - 1]
        hosts = sorted(apex + rest)
    return hosts, host_sources, stats

def resolve(host):
    ips = []
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
        for info in infos:
            ip = info[4][0]
            if ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return ips

def fetch_favicon(url, timeout=8):
    try:
        r = requests.get(url, headers=HEADERS, timeout=(5, timeout), allow_redirects=True, verify=False)
        if r.status_code == 200 and 20 <= len(r.content) <= 300000:
            return mmh3_b64(r.content)
    except Exception:
        pass
    return ""

def probe_host(host, timeout=10):
    rec = {"host": host, "status": "dns_fail", "http_status": "", "final_url": "", "title": "", "server": "", "favicon_mmh3": "", "ips": ""}
    ips = resolve(host)
    rec["ips"] = ";".join(ips)
    if not ips:
        return rec
    for scheme in ("https", "http"):
        url = f"{scheme}://{host}/"
        try:
            r = requests.get(url, headers=HEADERS, timeout=(5, timeout), allow_redirects=True, verify=False)
            rec["http_status"] = r.status_code
            rec["final_url"] = r.url[:300]
            rec["server"] = (r.headers.get("server") or "")[:100]
            m = TITLE_RE.search(r.text[:250000])
            rec["title"] = clean_title(m.group(1) if m else "")
            if r.status_code in (403, 429) and ("Just a moment" in rec["title"] or "Attention Required" in rec["title"] or "Cloudflare" in rec["title"]):
                rec["status"] = "alive_cf"
            elif r.status_code >= 500:
                rec["status"] = "server_error"
            else:
                rec["status"] = "alive"
            icon_url = urllib.parse.urljoin(r.url, "/favicon.ico")
            rec["favicon_mmh3"] = fetch_favicon(icon_url, timeout=timeout)
            return rec
        except Exception:
            continue
    rec["status"] = "timeout"
    return rec

def enrich_ips(ips, timeout=25):
    ips = [ip for ip in dict.fromkeys(ips) if ip]
    out = {}
    for i in range(0, len(ips), 100):
        chunk = ips[i:i+100]
        try:
            r = requests.post("http://ip-api.com/batch?fields=status,query,country,regionName,city,isp,org,as,asname",
                              json=chunk, headers=HEADERS, timeout=timeout)
            if r.status_code == 200:
                for row in r.json():
                    q = row.get("query")
                    if q:
                        out[q] = row
        except Exception as e:
            log("[ip-api] error", repr(e)[:120])
    return out

def process_domain(domain, out_root, max_subs=300, threads=16, do_asn=True):
    outdir = os.path.join(out_root, domain)
    os.makedirs(outdir, exist_ok=True)
    log(f"[+] domain: {domain}")
    hosts, host_sources, provider_stats = collect_subdomains(domain, max_subs)
    log(f"[+] hosts after provider merge: {len(hosts)}")
    with ThreadPoolExecutor(max_workers=threads) as ex:
        futs = [ex.submit(probe_host, h) for h in hosts]
        records = []
        for fut in as_completed(futs):
            try:
                records.append(fut.result())
            except Exception as e:
                log("[probe] err", repr(e)[:100])
    records.sort(key=lambda r: (r["host"] != domain, r["host"]))
    all_ips = []
    for r in records:
        all_ips.extend([x for x in r["ips"].split(";") if x])
    ipinfo = enrich_ips(all_ips) if do_asn else {}
    rows = []
    for r in records:
        ip = (r["ips"].split(";")[0] if r["ips"] else "")
        info = ipinfo.get(ip, {})
        rows.append({
            "host": r["host"], "ip": ip, "ips": r["ips"], "status": r["status"],
            "http_status": r["http_status"], "title": r["title"], "server": r["server"],
            "final_url": r["final_url"], "favicon_mmh3": r["favicon_mmh3"],
            "asn": info.get("as", ""), "org": info.get("org", ""),
            "country": info.get("country", ""), "city": info.get("city", ""),
            "sources": ",".join(sorted(host_sources.get(r["host"], []))),
        })
    cols = ["host", "ip", "ips", "status", "http_status", "title", "server", "final_url", "favicon_mmh3", "asn", "org", "country", "city", "sources"]
    csv_path = os.path.join(outdir, "assets.csv")
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
    with open(os.path.join(outdir, "subdomains.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(hosts) + "\n")
    counts = Counter(r["status"] for r in rows)
    summary = [
        f"# {domain} asset recon summary", "",
        f"- hosts: {len(hosts)}",
        f"- resolved: {sum(1 for r in rows if r['ips'])}",
        f"- http_alive: {counts.get('alive',0)}",
        f"- http_alive_cf: {counts.get('alive_cf',0)}",
        f"- dns_fail: {counts.get('dns_fail',0)}",
        f"- timeout: {counts.get('timeout',0)}",
        f"- server_error: {counts.get('server_error',0)}",
        f"- unique favicon hashes: {len({r['favicon_mmh3'] for r in rows if r['favicon_mmh3']})}",
        "", "## providers", ""
    ] + [f"- {k}: {v}" for k, v in provider_stats.items()]
    open(os.path.join(outdir, "summary.md"), "w", encoding="utf-8").write("\n".join(summary) + "\n")
    return {"domain": domain, "outdir": outdir, "hosts": len(hosts), "counts": dict(counts), "providers": provider_stats, "rows": rows}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", action="append", help="root domain (repeatable)")
    ap.add_argument("--input", help="file with one root domain per line")
    ap.add_argument("--out", default=os.path.join(os.getcwd(), "output"))
    ap.add_argument("--max-subs", type=int, default=300)
    ap.add_argument("--threads", type=int, default=16)
    ap.add_argument("--no-asn", action="store_true")
    args = ap.parse_args()
    domains = list(args.domain or [])
    if args.input:
        domains += [l.strip() for l in open(args.input, encoding="utf-8") if l.strip() and not l.startswith("#")]
    domains = list(dict.fromkeys(d.lower() for d in domains))
    if not domains:
        ap.error("provide --domain or --input")
    for d in domains:
        process_domain(d, args.out, args.max_subs, args.threads, not args.no_asn)

if __name__ == "__main__":
    main()
