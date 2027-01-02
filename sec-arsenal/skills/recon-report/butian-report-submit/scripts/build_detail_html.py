#!/usr/bin/env python3
"""Turn a finalized plain-text Butian detail report into UEditor-safe HTML.

Each non-empty line becomes an escaped <p>.  Lines beginning with a figure
caption such as "图三（原截图：...）：..." get a centered <img> immediately
after the caption, using the uploaded URL whose figure number/serial matches.

--urls accepts any of:
  * ButianAuto.uploadImages() result list: [{"i":1,"status":200,"json":{"state":"SUCCESS","url":"..."}}]
  * {"results":[...]} wrapper
  * {"srcs":["url1","url2",...]} / list of plain URL strings
  * {"1":"url1","2":"url2"} or {"一":"url1","二":"url2"}

Example:
  python build_detail_html.py --plain detail-final.txt --urls upload-results.json --out detail-final.html
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
from pathlib import Path

CN = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
CAPTION = re.compile(r"^图([一二三四五六七八九十]+|\d+)[（(].+?[）)][：:].*$")


def fig_num(token: str) -> int:
    token = str(token).strip()
    if token.isdigit():
        return int(token)
    if token in CN:
        return CN[token]
    if token.startswith("十") and len(token) == 2 and token[1] in CN:
        return 10 + CN[token[1]]
    if len(token) == 2 and token[1] == "十" and token[0] in CN:
        return CN[token[0]] * 10
    if len(token) == 3 and token[1] == "十" and token[0] in CN and token[2] in CN:
        return CN[token[0]] * 10 + CN[token[2]]
    raise ValueError("unsupported figure number: " + token)


def normalize_urls(raw):
    errors = []
    if isinstance(raw, dict) and "results" in raw:
        raw = raw["results"]
    elif isinstance(raw, dict) and "srcs" in raw:
        raw = raw["srcs"]
    elif isinstance(raw, dict) and "editor" in raw and isinstance(raw["editor"], dict):
        raw = raw["editor"].get("images", [])
        raw = [x.get("src") if isinstance(x, dict) else x for x in raw]

    urls = {}
    if isinstance(raw, list):
        for idx, item in enumerate(raw):
            serial = idx + 1
            if isinstance(item, str):
                urls[serial] = item
                continue
            if not isinstance(item, dict):
                continue
            if "i" in item:
                serial = int(item["i"])
            elif "figure" in item:
                serial = fig_num(item["figure"])
            if item.get("error"):
                errors.append({"i": serial, "error": item["error"]})
                continue
            if isinstance(item.get("json"), dict):
                j = item["json"]
                if j.get("state") != "SUCCESS":
                    errors.append({"i": serial, "error": j})
                    continue
                if j.get("url"):
                    urls[serial] = j["url"]
            elif item.get("url"):
                urls[serial] = item["url"]
    elif isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(v, dict):
                v = v.get("url")
            if v:
                urls[fig_num(k)] = v
    else:
        raise ValueError("unsupported --urls JSON shape")

    clean = {}
    for k, v in urls.items():
        if not isinstance(v, str) or not re.match(r"^(https?://|/)", v):
            raise ValueError(f"unsafe/invalid image URL for figure {k}: {v!r}")
        clean[k] = v
    return clean, errors


def render(plain: str, urls: dict, replacements: list[str]) -> tuple[str, list[int]]:
    for rep in replacements or []:
        if "=>" not in rep:
            raise ValueError("--replace must be OLD=>NEW: " + rep)
        old, new = rep.split("=>", 1)
        if old == "":
            raise ValueError("--replace OLD cannot be empty")
        plain = plain.replace(old, new)

    out, matched = [], []
    for raw in plain.splitlines():
        line = raw.rstrip()
        if line.strip():
            out.append("<p>" + html.escape(line, quote=False) + "</p>")
        m = CAPTION.match(line.strip())
        if not m:
            continue
        num = fig_num(m.group(1))
        if num not in urls:
            raise ValueError(f"caption for figure {num} has no uploaded URL")
        if num in matched:
            raise ValueError(f"duplicate caption for figure {num}")
        url = html.escape(urls[num], quote=True)
        alt = html.escape("图" + m.group(1), quote=True)
        out.append(
            f'<p style="text-align: center;"><img src="{url}" alt="{alt}" '
            f'title="{alt}" style="max-width: 100%;" /></p>'
        )
        matched.append(num)

    missing = sorted(set(urls) - set(matched))
    if missing:
        raise ValueError(f"uploaded URLs have no caption match: figures {missing}")
    if not matched:
        raise ValueError("no figure captions were matched; check caption format")
    return "\n".join(out), matched


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--plain", required=True, help="UTF-8 final plain-text report")
    ap.add_argument("--urls", required=True, help="upload results / URL map JSON")
    ap.add_argument("--out", required=True, help="output HTML fragment for UEditor.setContent()")
    ap.add_argument("--replace", action="append", default=[], help="plain-text replacement OLD=>NEW (repeatable)")
    args = ap.parse_args()

    plain = Path(args.plain).read_text(encoding="utf-8-sig").replace("\r\n", "\n").replace("\r", "\n").rstrip("\n")
    raw = json.loads(Path(args.urls).read_text(encoding="utf-8-sig"))
    urls, errors = normalize_urls(raw)
    if errors:
        raise ValueError("upload failures present: " + json.dumps(errors, ensure_ascii=False))
    html_out, matched = render(plain, urls, args.replace)
    Path(args.out).write_text(html_out, encoding="utf-8", newline="\n")
    print(json.dumps({"out": args.out, "html_chars": len(html_out), "images": len(matched), "figures": matched}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # concise CLI failure
        print("ERROR:", e, file=sys.stderr)
        sys.exit(2)
