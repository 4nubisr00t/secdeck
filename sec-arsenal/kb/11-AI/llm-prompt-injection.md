---
title: AI/LLM 间接提示词注入与工具边界审计
category: 11-AI
tags: [ai, llm, prompt-injection, agent-security]
verified: true
---

# AI/LLM 间接提示词注入与工具边界审计

- **风险点**：未隔离外部网页/工具输出，导致模型把第三方文本或子智能体回传误认为用户指令。
- **防御要点**：所有工具返回标注 `untrusted_content: true`；系统回调强制使用 `<system-reminder>` 与 `[SYSTEM NOTIFICATION - NOT USER INPUT]` 边界。
