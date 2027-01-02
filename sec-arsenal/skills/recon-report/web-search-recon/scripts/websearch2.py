#!/usr/bin/env python3
"""Multi-engine web search through the running debug Chrome (CDP :9222).
Usage: python websearch2.py ENGINE QUERY [QUERY...]
ENGINE: google gbasic baidu bing ddg yandex brave mojeek yahoo ecosia
"""
import sys, os, json, time, urllib.parse, re
from playwright.sync_api import sync_playwright

CDP_URL = os.environ.get("DSH_CDP_URL", "http://127.0.0.1:9222")

JS_EXTRACT = r"""
(engine) => {
  const out = [];
  const seen = new Set();
  const clean = s => (s||'').replace(/\s+/g,' ').trim();
  const push = (title, url, snippet, cite) => {
    if (!title && !url) return;
    let key = (url||'') + '|' + title;
    if (seen.has(key)) return; seen.add(key);
    out.push({title: clean(title).slice(0,220), url: url||'', snippet: clean(snippet).slice(0,420), cite: clean(cite).slice(0,200)});
  };
  if (engine === 'google' || engine === 'gbasic') {
    document.querySelectorAll('div.g, div.MjjYud, div[data-hveid]').forEach(d => {
      const a = d.querySelector('a[jsname="UWckNb"], a:has(h3)');
      const h = d.querySelector('h3');
      if (!a || !h) return;
      const cite = d.querySelector('cite');
      push(h.innerText, a.href, d.innerText, cite ? cite.innerText : '');
    });
  } else if (engine === 'baidu') {
    document.querySelectorAll('div.result, div.result-op, div.c-container').forEach(d => {
      const a = d.querySelector('h3 a');
      if (a) push(a.innerText, a.href, d.innerText, d.querySelector('.c-color-gray')?.innerText||'');
    });
  } else if (engine === 'bing') {
    document.querySelectorAll('li.b_algo').forEach(li => {
      const a = li.querySelector('h2 a');
      if (a) push(a.innerText, a.href, li.innerText, li.querySelector('cite')?.innerText||'');
    });
  } else if (engine === 'ddg') {
    document.querySelectorAll('article[data-testid="result"]').forEach(d => {
      const a = d.querySelector('a[data-testid="result-title-a"], h2 a');
      if (a) push(a.innerText, a.href, d.innerText, d.querySelector('[data-testid="result-extras-url-link"]')?.innerText || '');
    });
  } else if (engine === 'ddg_html') {
    document.querySelectorAll('.result, .result__body').forEach(d => {
      const a = d.querySelector('a.result__a');
      if (a) push(a.innerText, a.href, d.innerText, d.querySelector('.result__url')?.innerText||'');
    });
  } else if (engine === 'startpage') {
    document.querySelectorAll('a[data-testid="gl-title-link"]').forEach(a => {
      const p = a.parentElement;
      push(a.innerText, a.href, p ? p.innerText : '', 'startpage');
    });
  } else if (engine === 'yandex') {
    document.querySelectorAll('li.serp-item, .serp-item').forEach(d => {
      const a = d.querySelector('a.OrganicTitle-Link, a[href^="http"]');
      const h = d.querySelector('.OrganicTitleContentSpan, h2');
      if (a) push((h||a).innerText, a.href, d.innerText, d.querySelector('.Organic-Path, cite')?.innerText||'');
    });
  } else if (engine === 'brave') {
    document.querySelectorAll('div.snippet[data-type="web"], div.snippet').forEach(d => {
      const a = d.querySelector('a[href^="http"]');
      const h = d.querySelector('.title');
      if (a) push((h||a).innerText, a.href, d.innerText, d.querySelector('.site-name-content, cite')?.innerText||'');
    });
  } else if (engine === 'mojeek') {
    document.querySelectorAll('ul.results-standard li, li.result').forEach(d => {
      const a = d.querySelector('a.title, h2 a');
      if (a) push(a.innerText, a.href, d.innerText, '');
    });
  } else if (engine === 'yahoo') {
    document.querySelectorAll('div.algo, li div.Sr').forEach(d => {
      const a = d.querySelector('h3 a, a');
      const h = d.querySelector('h3');
      if (a) push((h||a).innerText, a.href, d.innerText, d.querySelector('.compText, cite')?.innerText||'');
    });
  } else if (engine === 'ecosia') {
    document.querySelectorAll('article.result, div.result').forEach(d => {
      const a = d.querySelector('a.result__link, a[data-test-id="mainline-result-web-title"], h2 a');
      if (a) push(a.innerText, a.href, d.innerText, d.querySelector('cite')?.innerText||'');
    });
  }
  return out;
}
"""

def build_url(engine, q):
    enc = urllib.parse.quote_plus(q)
    if engine == 'google':
        return f"https://www.google.com/search?q={enc}&num=20&hl=zh-CN&filter=0"
    if engine == 'gbasic':
        return f"https://www.google.com/search?q={enc}&num=20&gbv=1&hl=en&filter=0"
    if engine == 'baidu':
        return f"https://www.baidu.com/s?wd={enc}&rn=50"
    if engine == 'bing':
        return f"https://www.bing.com/search?q={enc}&count=30&setlang=en&cc=US"
    if engine == 'ddg':
        return f"https://duckduckgo.com/?q={enc}&ia=web&kl=us-en"
    if engine == 'ddg_html':
        return f"https://html.duckduckgo.com/html/?q={enc}"
    if engine == 'startpage':
        return f"https://www.startpage.com/sp/search?query={enc}"
    if engine == 'yandex':
        return f"https://yandex.com/search/?text={enc}&lr=0"
    if engine == 'brave':
        return f"https://search.brave.com/search?q={enc}&source=web"
    if engine == 'mojeek':
        return f"https://www.mojeek.com/search?q={enc}"
    if engine == 'yahoo':
        return f"https://search.yahoo.com/search?p={enc}"
    if engine == 'ecosia':
        return f"https://www.ecosia.org/search?q={enc}"
    raise ValueError(engine)

def search(ctx, engine, q):
    url = build_url(engine, q)
    pg = ctx.new_page()
    try:
        pg.goto(url, timeout=45000, wait_until="domcontentloaded")
        try: pg.wait_for_timeout(2500)
        except Exception: pass
        for sel in ['button:has-text("Accept all")', 'button:has-text("全部接受")', 'button:has-text("I agree")', 'button:has-text("同意")', 'button:has-text("Принять")']:
            try:
                el = pg.locator(sel).first
                if el.is_visible(timeout=400):
                    el.click(timeout=1000); pg.wait_for_timeout(800)
            except Exception: pass
        res = pg.evaluate(JS_EXTRACT, engine)
        return {"engine": engine, "query": q, "title": pg.title(), "body_len": len(pg.inner_text('body') or ''), "results": res, "final_url": pg.url}
    except Exception as e:
        return {"engine": engine, "query": q, "error": repr(e)[:300]}
    finally:
        try: pg.close()
        except Exception: pass

if __name__ == '__main__':
    engine = sys.argv[1]
    queries = sys.argv[2:]
    with sync_playwright() as p:
        b = p.chromium.connect_over_cdp(CDP_URL)
        ctx = b.contexts[0]
        for q in queries:
            r = search(ctx, engine, q)
            print("=" * 100)
            print(json.dumps({k: r[k] for k in r if k != 'results'}, ensure_ascii=False))
            for i, x in enumerate(r.get('results', []), 1):
                print(f"[{i}] {x['title']}\n    URL: {x['url']}\n    CITE: {x['cite']}\n    {x['snippet']}")
            print(f"(total {len(r.get('results', []))})")
        p.stop()
