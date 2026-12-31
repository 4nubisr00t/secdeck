---
name: mobile-miniapp-audit
description: Android APK、小程序与移动端本地存储/通信审计
---

# mobile-miniapp-audit

## 首步硬动作
1. 确认包名、签名、权限与入口组件，解包后先读 manifest 与字符串。
2. 检查硬编码密钥、证书固定、导出组件、WebView/DeepLink 与本地存储。
3. 把关键配置、端点与证据路径写入 board_commit_fact(kind=loot/vuln)。

## 领域自然分裂点
- APK、小程序包与后端 API 三个独立面用 subagent_spawn 分治。
- 同一密钥存在前端硬编码与服务端泄露两条假设时用 subagent_fork。

## 常见死坑与实跑验收标准
- 只看到字符串不等于可利用，需验证组件导出/鉴权或动态调用回包。
- 反编译大包会爆上下文，先列文件树与 grep 再用 read offset/limit。
- 验收：confirmed 需解包配置、调用链或真机/模拟器回包证据。
