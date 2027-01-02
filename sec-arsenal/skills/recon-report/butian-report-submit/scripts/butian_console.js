/*
 * 补天 Loo 表单 / UEditor 浏览器端小工具。
 * 用法：整段粘贴进已打开补天提交页的 DevTools Console，然后调用 window.ButianAuto.*。
 * 不包含任何账号、Cookie、token，也不会自动提交表单。
 */
(() => {
  if (window.ButianAuto) return window.ButianAuto;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const byName = (name, selector = '[name]') =>
    Array.from(document.querySelectorAll(selector)).find((el) => el.name === name || el.id === name);

  function setValue(target, value) {
    const el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) throw new Error('missing element: ' + target);
    const proto = el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    desc.set.call(el, value == null ? '' : String(value));
    fire(el, 'input');
    fire(el, 'change');
    return el.value;
  }

  async function setSelect(name, value, { timeout = 8000, interval = 150, postWait = 200 } = {}) {
    const deadline = Date.now() + timeout;
    const wanted = String(value);
    while (Date.now() < deadline) {
      const s = byName(name, 'select');
      if (s) {
        const opt = Array.from(s.options).find((o) => o.value === wanted || o.textContent.trim() === wanted);
        if (opt) {
          s.value = opt.value;
          const label = s.selectedOptions[0] ? s.selectedOptions[0].textContent.trim() : '';
          fire(s, 'input');
          fire(s, 'change');
          if (postWait) await sleep(postWait);
          return { name, value: s.value, text: label };
        }
      }
      await sleep(interval);
    }
    throw new Error('select option not found: ' + name + '=' + wanted);
  }

  function setCheck(name, want = true) {
    const el = byName(name, 'input[type="checkbox"]') || document.getElementById(name);
    if (!el) throw new Error('missing checkbox: ' + name);
    const target = !!want;
    if (el.checked !== target) el.click();
    if (el.checked !== target) el.checked = target;
    fire(el, 'change');
    return { name: el.name || el.id, checked: el.checked };
  }

  function getEditor(key = 'detail') {
    if (typeof UE === 'undefined' || !UE.getEditor) throw new Error('UEditor (UE) not initialized');
    const ed = UE.getEditor(key);
    if (!ed || !ed.document) throw new Error('UEditor not usable: ' + key);
    return ed;
  }

  function setDetail(html, key = 'detail') {
    const ed = getEditor(key);
    ed.setContent(String(html));
    return { key, htmlLen: ed.getContent().length, textLen: ed.document.body.innerText.length };
  }

  function verifyEditorImages(key = 'detail') {
    const ed = getEditor(key);
    return Array.from(ed.document.querySelectorAll('img')).map((img) => ({
      src: img.src,
      alt: img.alt || '',
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      ok: img.complete && img.naturalWidth > 0
    }));
  }

  function snapshot(key = 'detail') {
    const controls = Array.from(document.querySelectorAll('input,textarea,select')).map((e) => ({
      tag: e.tagName,
      type: e.type || '',
      name: e.name || '',
      id: e.id || '',
      value: e.value == null ? '' : e.value,
      checked: !!e.checked,
      selectedText: e.tagName === 'SELECT' && e.selectedOptions[0] ? e.selectedOptions[0].textContent.trim() : '',
      visible: !!e.offsetParent
    }));
    let editor = { error: 'not initialized' };
    try {
      const ed = getEditor(key);
      const content = ed.getContent();
      editor = { htmlLen: content.length, content, images: verifyEditorImages(key) };
    } catch (e) {
      editor = { error: String(e) };
    }
    return { url: location.href, capturedAt: new Date().toString(), controls, editor };
  }

  async function uploadOne(name, index, options) {
    const {
      base = 'http://127.0.0.1:8765',
      endpoint = '/Home/Ueditor/index?action=uploadimage&encode=utf-8',
      timeout = 30000,
      prefix = 'fig'
    } = options;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const local = await fetch(base.replace(/\/$/, '') + '/' + encodeURIComponent(name), { signal: ctrl.signal });
      if (!local.ok) throw new Error('local ' + local.status);
      const blob = await local.blob();
      const extMatch = name.match(/\.[a-z0-9]+$/i);
      const ext = extMatch ? extMatch[0] : '.png';
      const fd = new FormData();
      fd.append('upfile', blob, prefix + String(index + 1) + ext);
      const res = await fetch(endpoint, { method: 'POST', body: fd, credentials: 'include', signal: ctrl.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { /* keep raw */ }
      if (res.status !== 200 || !json || json.state !== 'SUCCESS' || !json.url) {
        throw new Error('upload status=' + res.status + ' body=' + text.slice(0, 300));
      }
      return { i: index + 1, name, bytes: blob.size, status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  }

  async function uploadImages(names, { retries = 2, ...options } = {}) {
    const results = [];
    for (let i = 0; i < names.length; i++) {
      let lastError = '';
      let done = null;
      for (let attempt = 0; attempt <= retries && !done; attempt++) {
        try {
          done = await uploadOne(names[i], i, options);
        } catch (e) {
          lastError = String(e && e.message ? e.message : e);
        }
      }
      results.push(done || { i: i + 1, name: names[i], error: lastError });
    }
    return results;
  }

  window.ButianAuto = {
    sleep, fire, byName, setValue, setSelect, setCheck,
    getEditor, setDetail, verifyEditorImages, snapshot, uploadImages
  };
  return window.ButianAuto;
})();
