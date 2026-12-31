---
name: web-auth-session
description: Web 登录、JWT/OAuth/Session、找回密码与权限绕过审计
---

# web-auth-session

## 首步硬动作
1. 抓取完整登录/刷新/登出请求，记录 Cookie 属性、JWT header/payload 与签名校验行为。
2. 检查默认口令、用户名枚举、重置令牌熵、刷新令牌轮换与 logout 后旧令牌是否失效。
3. 把有效凭据/令牌/越权关系写入 board_commit_fact(kind=cred 或 vuln)。

## 领域自然分裂点
- 不同角色/租户的越权面相互独立时用 subagent_spawn 并行验证。
- 同一 token 存在算法混淆与密钥泄露两种假设时用 subagent_fork 分叉。

## 常见死坑与实跑验收标准
- 只改前端隐藏字段或 200 响应不代表越权，必须用另一账号真实回包比对。
- 连续撞同一登录接口 3 次无差异先停手查限流/验证码与注册流程，必要时 kb_search。
- 验收：confirmed 需两账号/两令牌对照响应、可复现请求或落盘脚本；仅猜测的 JWT 弱点标 open_proof_gap。
