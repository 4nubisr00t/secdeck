#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""cluster.py — group fingerprinted assets into same-template / same-stack clusters.

Usage: python cluster.py fingerprints.csv --out clusters.csv --min-size 2
"""
import argparse, csv, os, sys
from collections import defaultdict

GROUPS = [
    ("favicon_mmh3", "favicon"),
    ("template_hash", "template"),
    ("framework", "framework"),
    ("cms", "cms"),
    ("stack", "stack"),
    ("server", "server"),
]
SKIP = {"", "-", "unknown", "none"}
CONF = {"favicon": "high", "template": "high", "framework": "medium", "cms": "medium", "stack": "low", "server": "very_low"}
GENERIC_SERVER = {"cloudflare", "nginx", "apache", "openresty", "microsoft-iis", "litespeed", "caddy", "tengine", "envoy", "gws"}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("--out", default="")
    ap.add_argument("--min-size", type=int, default=2)
    args = ap.parse_args()
    rows = list(csv.DictReader(open(args.input, encoding="utf-8-sig")))
    out = args.out or os.path.splitext(args.input)[0] + "_clusters.csv"
    clusters = []
    for field, label in GROUPS:
        buckets = defaultdict(list)
        for r in rows:
            v = (r.get(field) or "").strip()
            if v.lower() in SKIP:
                continue
            if field == "server" and v.lower() in GENERIC_SERVER:
                continue
            # stack is a semicolon list: use full value for exact same stack
            buckets[v].append(r)
        for key, members in buckets.items():
            if len(members) < args.min_size:
                continue
            hosts = sorted({(m.get("host") or m.get("domain") or "").strip() for m in members if (m.get("host") or m.get("domain"))})
            titles = " | ".join(sorted({(m.get("title") or "")[:60] for m in members if m.get("title")}))
            clusters.append({"cluster_type": label, "confidence": CONF.get(label, ""), "cluster_key": key[:200], "size": len(hosts), "hosts": ";".join(hosts), "titles": titles[:600]})
    rank = {"high": 0, "medium": 1, "low": 2, "very_low": 3}
    clusters.sort(key=lambda x: (rank.get(x["confidence"], 9), -x["size"], x["cluster_type"], x["cluster_key"]))
    cols = ["cluster_type", "confidence", "cluster_key", "size", "hosts", "titles"]
    with open(out, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(clusters)
    print("saved", out, "clusters", len(clusters))
    for c in clusters[:30]:
        print(f"[{c['cluster_type']}/{c['confidence']}] size={c['size']} key={c['cluster_key'][:80]} hosts={c['hosts'][:160]}")

if __name__ == "__main__":
    main()
