---
title: Jinja2 SSTI 沙箱逃逸与过滤绕过
category: 01-Web
tags: [ssti, jinja2, rce, python, bypass]
verified: true
---

# Jinja2 SSTI 沙箱逃逸与过滤绕过

- **观察信号**：输入 `{{7*7}}` 返回 `49`，或 `{{7*'7'}}` 返回 `7777777`。
- **绕过清单**：
  - 过滤 `.` 与 `[]`：使用 `|attr('__class__')` 或 `request.args` 传参。
  - 过滤下划线 `_`：十六进制编码 `\x5f` 或 `request.args.a` 注入。
  - 过滤 `{{`：改用 `{% print(...) %}`。
