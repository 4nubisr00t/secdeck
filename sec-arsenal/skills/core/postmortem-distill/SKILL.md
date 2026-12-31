---
name: postmortem-distill
description: 显式复盘/经验沉淀：读黑板与运行记录，归类失败根因并用 kb_add 沉淀可复用经验
---

# postmortem-distill

## 首步硬动作
1. 仅在用户显式要求复盘/经验沉淀时触发；先读取 <workspace>/.secdeck/board/INDEX.md、commander-state.md、facts/*.md 与运行轨迹。
2. 逐条统计成功/失败分支与证据，按 KB_MISS / JS_BLIND / LOOP_SAME_VECTOR / PARTIAL_CHAIN / TOOL_GAP / TIMEOUT_TOO_EARLY / RECON_SHALLOW 归因。
3. 只把经过真实验证的可复用技巧、Bypass 或命令通过 kb_add 写入结构化 KB（title/description/detail/commands/tags/source）。绝不凭空编造。

## 领域自然分裂点
- 复盘涉及多个独立失败面（如 Web 与二进制）时用 subagent_spawn 分别统计证据。
- 同一失败存在策略根因与工具缺口两种解释时用 subagent_fork 各写一份根因假设再汇总。

## 常见死坑与实跑验收标准
- 绝不静默修改领域 Skill；只输出精简修订建议，由人类审核后再改。
- 所有结论必须引用事实文件/运行记录路径；调用 kb_search 查重，避免重复写入同一经验。
- 验收：完成后用 kb_search 验证新条目能被中英关键词命中，并用 kb_show 读回完整 detail/commands；未成功落盘不得标完成。
