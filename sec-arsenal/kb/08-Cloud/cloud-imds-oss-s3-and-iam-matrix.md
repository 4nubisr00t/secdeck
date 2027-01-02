---
id: cloud-imds-oss-s3-and-iam-matrix
title: "云实例元数据 IMDSv2 与对象存储审计：AWS / 阿里云 / 腾讯云 / GCP / Azure、凭证前缀、STS GetCallerIdentity 与 S3/OSS/COS 桶策略"
category: 08-Cloud
subcategory: cloud-imds-storage-iam
granularity: matrix
summary: "五云 IMDS 端点与必需 Header、IMDSv2 PUT token 流程、AKIA/ASIA/LTAI/AKID 凭据前缀识别、sts get-caller-identity 只读归属核验、S3/OSS/COS 桶 ACL、Bucket Policy 与签名 URL 安全检查表"
prerequisites:
  - "已在授权范围内获得云主机/容器的本地只读访问，或获得可用于验证的 URL 抓取点、对象存储域名、桶名与签名 URL 样本"
  - "身份核验只使用只读 STS/TokenInfo 类接口；不创建、修改、删除任何云资源，不上传或覆盖对象"
  - "对象存储检查仅对明确的测试桶或自有业务桶做最小化匿名 HEAD 与策略读取，避免全量列举与敏感对象下载"
reliability: high
tags: [imdsv2, imds, metadata, 169.254.169.254, sts, getcalleridentity, akia, asia, ltai, akid, oss, cos, s3, bucket-policy, presigned-url, aws, aliyun, tencent-cloud, gcp, azure]
sources:
  - "PayloadsAllTheThings/Server Side Request Forgery/SSRF-Cloud-Instances.md"
  - "PayloadsAllTheThings/Server Side Request Forgery/README.md"
  - "PayloadsAllTheThings/API Key Leaks/README.md"
  - "hack-skills/skills/ssrf-server-side-request-forgery/SKILL.md"
  - "hack-skills/skills/kubernetes-pentesting/SKILL.md"
  - "hack-skills/skills/upload-insecure-files/SKILL.md"
  - "cloudflare-security-audit/skills/security-audit/CLOUD-AND-DEPLOYMENT.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

证据口径：标「本地核验」的行已在本知识库引用的本地资料中核对；标「通用知识」的行未在本地资料中逐字核验，落地前须以云厂商当前官方文档复核。`169.254.169.254` 是链路本地元数据地址，下列端点只有从实例/容器内部（或能到达实例链路本地地址的 SSRF）才可达。

| 云 | 元数据端点（基础路径） | 必需 Header / 方法 | 实例身份路径 | 本地核验 |
|---|---|---|---|---|
| AWS EC2 IMDSv1 | `http://169.254.169.254/latest/meta-data/` | 无，GET | `.../iam/security-credentials/` → 角色名 → `.../iam/security-credentials/ROLE` | 本地核验 |
| AWS EC2 IMDSv2 | `http://169.254.169.254/latest/api/token` → `/latest/meta-data/` | 先 `PUT` token，Header `X-aws-ec2-metadata-token-ttl-seconds: 21600`；再 GET 带 `X-aws-ec2-metadata-token: TOKEN` | 同上；缺 token 时返回 401 | 本地核验 |
| AWS IPv6 IMDS | `http://[fd00:ec2::254]/latest/meta-data/` | 同 IMDS 版本规则 | Nitro 实例显式启用 IPv6 元数据时可用 | 本地核验 |
| AWS ECS Task | `http://169.254.170.2/v2/credentials/<RELATIVE_URI>` | 无固定头；URI 来自环境变量 `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` | 返回任务角色临时凭据 | 本地核验 |
| 阿里云 ECS | `http://100.100.100.200/latest/meta-data/` | 普通模式无头；加固模式可能要求 token（见下） | `.../ram/security-credentials/` → 角色名 → 角色凭据 | 基础路径本地核验；token 机制为通用知识 |
| 腾讯云 CVM | `http://metadata.tencentyun.com/latest/meta-data/`（等价 IP `169.254.0.23`） | 普通模式无头 | `.../cam/security-credentials/` → 角色名 → 角色凭据 | 通用知识，未在本地资料核验 |
| GCP Compute Engine | `http://metadata.google.internal/computeMetadata/v1/`（或 `http://169.254.169.254/computeMetadata/v1/`） | GET 带 `Metadata-Flavor: Google`（PaTT 另记旧替代头 `X-Google-Metadata-Request: True`） | `instance/service-accounts/default/token` 返回 OAuth2 access token | 本地核验 |
| Azure VM / VMSS | `http://169.254.169.254/metadata/instance?api-version=2021-12-13` | GET 带 `Metadata: true`；`api-version` 必填 | `.../metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://management.azure.com/` | 本地核验（版本号各资料不同，须按环境复核） |

补充识别点（均只做读取）：AWS `latest/user-data`、`latest/dynamic/instance-identity/document`（含 accountId/region/instanceId）；GCP `instance/service-accounts/default/scopes`、`instance/attributes/?recursive=true`；Azure 无 Header 的历史路径 `metadata/v1/instanceinfo` 仅作“旧行为是否仍可用”的旁证，不当作凭据可读证明；GCP `v1beta1` 免头旧行为为历史差异，现代环境应以 403/404 处理，不当默认绕过。

Token 流程差异矩阵：

| 云 | 取 Token | 使用 Token | 关键失败条件 |
|---|---|---|---|
| AWS IMDSv2 | `PUT /latest/api/token`，Header `X-aws-ec2-metadata-token-ttl-seconds`（1–21600 秒） | 请求头 `X-aws-ec2-metadata-token` | 实例选项 `HttpTokens=required` 时 v1 GET 返回 401；`HttpPutResponseHopLimit` 默认 1 时，跨网络跃点的容器/代理难以取得 token；带 `X-Forwarded-For` 的 PUT 可能被拒 |
| 阿里云加固模式 | `PUT /latest/api/token`，Header `X-aliyun-ecs-metadata-token-ttl-seconds` | 请求头 `X-aliyun-ecs-metadata-token` | 以上为通用知识，未在本地资料核验；实例是否开启加固模式、TTL 范围与返回码须以官方文档/控制台为准 |
| GCP | 无 token 交换 | 静态头 `Metadata-Flavor: Google` | 缺头通常 403；仅支持 URL 抓取、不能加 Header 的 SSRF 无法直接读 v1 路径 |
| Azure | 无 token 交换 | 静态头 `Metadata: true` + `api-version` | 缺头/缺版本 400；自动附加 `X-Forwarded-*` 可能被拒 |
| 腾讯云 | 普通模式无 token 交换 | 无 | 通用知识，未本地核验；仅作端点识别，不把“无 Token”当已确认事实 |

云凭据前缀/形态识别表（前缀只用于定位，不等于有效；严禁把真实 Secret 写入报告/日志）：

| 前缀或形态 | 归属与类型 | 识别要点 | 只读核验 |
|---|---|---|---|
| `AKIA` + 16 位大写字母数字 | AWS 长期 Access Key ID（IAM 用户） | 总长 20；PaTT 的 `AKIA[0-9A-Z]{16}` 规则已本地核验 | `aws sts get-caller-identity`（需配套 Secret） |
| `ASIA` + 16 位 | AWS STS 临时 Access Key ID | 必须同时有 `X-Amz-Security-Token`/`aws_session_token`，缺 Token 会签名失败 | 同上，并带 session token |
| `AIDA`/`AROA`/`AIPA`/`AGPA`/`ANPA`/`APKA` | AWS 用户/角色/实例配置文件/组/策略/访问密钥的标识符 | 不是 Access Key，不能直接签名；只能作为资源线索 | 不适用；不要拿去调用 STS |
| `LTAI` / `STS.` 前缀 | 阿里云 RAM 长期 AccessKey ID / STS 临时 AccessKeyId | `LTAI` 配 AccessKey Secret；`STS.` 还需 `SecurityToken` 与会话绑定 | `aliyun sts GetCallerIdentity`（通用知识，CLI 写法按版本复核） |
| `AKID` + 32 位（常见 36 字符） | 腾讯云 SecretId（CAM/COS/API） | 配套 SecretKey；COS 签名 URL 的 `q-ak` 也会暴露该前缀 | `tccli sts GetCallerIdentity`（通用知识，未本地核验） |
| `AIza` + 35 位 / `ya29.` 开头 | Google API key（非 IAM 凭据）/ OAuth2 access token（短期，常见于 GCP 元数据 `default/token`） | `AIza` 的权限取决于启用的 API、API 限制与配额；`ya29.` 是短期 token | API key 仅在授权且必要时机调用只读 API；`ya29.` 用 PaTT 所记 `tokeninfo?access_token=TOKEN` 看 scope/exp，注意该调用会把 token 交给 Google |
| `-----BEGIN PRIVATE KEY-----` / `BEGIN RSA PRIVATE KEY` | PEM 私钥（常见于 GCP 服务账号 JSON、OAuth 应用） | 与 `client_email`/`private_key_id` 同现时多为服务账号 JSON | 离线解析 JSON 字段；不应上线调用验证，按泄露事件处理 |
| Azure 无固定前缀 | 服务主体 `clientId/clientSecret/tenantId`、存储 `AccountKey`（base64）、SAS `sv=&sig=`、AAD JWT `eyJ...` | 用结构字段而非前缀识别；JWT 仅本地解码看 `tid/oid/aud/scp` | `az account show`；JWT 离线解码 payload（不验签不证明有效） |

只读身份与归属核验对照：

| 云 | 只读核验命令/接口 | 观察字段 | 注意 |
|---|---|---|---|
| AWS | `aws sts get-caller-identity --output json` | `Account`、`Arn`（`assumed-role/...` 表示临时角色）、`UserId` | 该接口不需要 IAM 权限；临时凭据必须带 session token |
| 阿里云 | `aliyun sts GetCallerIdentity --profile PROFILE` | `AccountId`、`Arn`、`IdentityType`、`PrincipalId` | 通用知识；确保 profile 指向待核验凭据，不回显 Secret |
| 腾讯云 | `tccli sts GetCallerIdentity` | `AccountId`、`Arn`、`UserId`、`Type` | 通用知识，未本地核验；若子命令不存在改用官方 API 只读版本 |
| GCP | `gcloud auth list --filter=status:ACTIVE`；或对 `ya29.` token 调 tokeninfo | 活跃账号、`scope`、`expires_in`/`exp`、`aud`/`azp` | scope 含 `cloud-platform` 表示高权限；tokeninfo 为外部只读调用 |
| Azure | `az account show --output json`；本地解码 JWT payload | `tenantId`、`user.name`、`id`；JWT 的 `tid`/`oid`/`aud`/`scp` | 不调用写接口；JWT payload 可伪造，是否有效以服务端返回为准 |

S3 / OSS / COS 公开面与签名 URL 检查表：

| 平台 | 只读策略/ACL 观察点 | 公开判定要点 | 最小化匿名验证 |
|---|---|---|---|
| AWS S3 | `get-bucket-acl`、`get-bucket-policy`、`get-bucket-policy-status`、`get-public-access-block` | ACL Grants 含 `AllUsers`/`AuthenticatedUsers` 的 READ/WRITE；Bucket Policy `Principal:"*"` 且 Action 含 `s3:GetObject`/`s3:ListBucket`/`s3:PutObject`；四项 Public Access Block 是否全 `true`；Object Ownership 是否禁用 ACL | 对测试对象发匿名 `HEAD`/`GET`（Range 取少量字节），不要列举整桶；注意“已知 key 可读”不等于“可列举” |
| 阿里云 OSS | Bucket ACL（`private`/`public-read`/`public-read-write`）、Bucket Policy（`oss:GetObject`、`oss:PutObject`、`oss:ListObjects` 等 Action，Resource `acs:oss:*:*:BUCKET/*`） | `public-read` 至少放开匿名读对象，是否可匿名列举不能仅凭 ACL 文案推断；`public-read-write` 允许匿名写入，风险最高；策略 `Principal` 含 `*` 才可能匿名 | `HEAD https://BUCKET.oss-REGION.aliyuncs.com/OBJECT`；不要实际写入验证 `public-read-write` |
| 腾讯云 COS | Bucket ACL（`private`/`public-read`/`public-read-write`）、Bucket Policy（`cos:GetObject`、`cos:PutObject`、`cos:GetBucket` 等 Action，Resource `qcs::cos:REGION:uid/APPID:BUCKET-APPID/*`） | 同上；`APPID` 是桶名后缀的一部分；匿名权限还可以来自 Bucket Policy 而非 ACL | `HEAD https://BUCKET-APPID.cos.REGION.myqcloud.com/OBJECT`；策略/ACL 读取走已签名只读 API |
| 签名 URL（S3） | SigV4：`X-Amz-Algorithm`/`X-Amz-Credential`/`X-Amz-Date`/`X-Amz-Expires`/`X-Amz-SignedHeaders`/`X-Amz-Signature`；SigV2：`AWSAccessKeyId`/`Expires`/`Signature` | 有效期是否过长（SigV4 最大 604800 秒）、是否含临时凭据 `X-Amz-Security-Token`、`SignedHeaders` 是否遗漏 `content-type`（上传可被改为 HTML）、是否只签单对象还是前缀/批量 | 仅在测试桶用已作废或自建签名 URL 验证；不在报告中贴完整签名 |
| 签名 URL（OSS/COS） | OSS：`OSSAccessKeyId`/`Expires`/`Signature`，或 V4 `x-oss-signature-version`/`x-oss-credential`/`x-oss-expires`/`x-oss-signature`；COS：`q-sign-algorithm`/`q-ak`/`q-sign-time`/`q-header-list`/`q-url-param-list`/`q-signature` | `Expires`/`q-sign-time` 是否过长；`q-header-list` 未含 `content-type` 时可篡改上传类型；未含关键 query 参数时可追加参数；`q-ak`/`X-Amz-Credential` 暴露 AccessKeyId（非 Secret） | 离线解析 query 并核对签名范围；实际重放只在自有测试桶 |

三态判定基线（全文通用）：

| 状态 | 云场景成立条件 | 不得升级为 confirmed 的情形 |
|---|---|---|
| `confirmed` | 只读命令复现：元数据返回角色名且 STS 归属为被测账号；或匿名 HEAD 对业务对象返回 200/206；或策略明确 `Principal:"*"` + 公开 Action 且匿名读取成功 | 仅发现 `AKIA` 字符串、仅凭桶名猜测、仅看到公开访问配置但未验证匿名结果 |
| `ruled_out` | 对同一路径做了对照：IMDSv1/v2 与 token 流程均 401/403/404 且配置显示端点禁用；桶策略均私有、匿名 HEAD 403；凭据经 STS 返回 `InvalidClientTokenId`/`ExpiredToken` | 只测一个 URL、只凭 ACL 文案、SSRF 无法加 Header 却宣称“IMDSv2 不可利用” |
| `open_proof_gap` | 只看清单/代码/截图；无权限读 Bucket Policy；只能 GET 不能 PUT；缺角色名；只有前缀没有 Secret；CLI 不可用或子命令版本不符 | 不得用推测补齐；记录缺口与所需最小复核动作 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- 元数据可达性取决于网络路径与 IMDS 配置，不取决于云厂商名气：EC2 的 `MetadataOptions.HttpEndpoint`（enabled/disabled）、`HttpTokens`（optional/required）、`HttpPutResponseHopLimit` 三者共同决定 v1/v2 行为；只读复核可用 `aws ec2 describe-instances --instance-ids i-EXAMPLE --query 'Reservations[].Instances[].MetadataOptions'`。仅当 SSRF/代理能发 PUT 并回传 token、再带自定义 Header 时，才可把“可读 IMDSv2”记为成立。
- IMDSv2 的 token 是会话级不透明字符串：必须先 `PUT /latest/api/token`，`X-aws-ec2-metadata-token-ttl-seconds` 取值 1–21600 秒，再把返回值原样放入 `X-aws-ec2-metadata-token`；token 不跨实例复用。TTL 设得过长只是增大泄露窗口，不是权限提升。实例角色凭据是临时凭据（`AccessKeyId` 常为 `ASIA`），带 `Token`，会轮换；用 `sts get-caller-identity` 确认归属即可，不应调用任何写 API。
- 元数据端点不止 `169.254.169.254`：ECS 任务凭据在 `169.254.170.2` 且路径来自 `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`；IRSA 走 Web Identity（token 文件 `/var/run/secrets/eks.amazonaws.com/serviceaccount/token`，环境变量 `AWS_ROLE_ARN`/`AWS_WEB_IDENTITY_TOKEN_FILE`，本地 hack-skills 已记）；EKS Pod Identity 在 `169.254.170.23` 且要带授权 token（通用知识，未在一手资料核验）。SSRF 命中 `169.254.170.2` 但读不到相对 URI，只会得到 404，不构成凭据泄露。
- 云侧会拒绝“被代理加过头”的请求：带 `X-Forwarded-For` 的请求取 AWS IMDSv2 token 可能被拒；Azure/Oracle 等对转发头敏感；容器跨跃点默认 hop limit=1 时拿不到 token。绕过这些限制不属于“只读核验”，发现即停在 `open_proof_gap` 并记录环境约束。
- GCP 的 `Metadata-Flavor: Google` 与 Azure 的 `Metadata: true` 是静态必需头，普通“只抓 URL”的 SSRF 无法完成；`v1beta1` 免头、Azure `metadata/v1/instanceinfo` 属历史/备用路径，可能已下线或只暴露非敏感字段。只有实际返回 200 且内容属于目标主体才算证据。
- 云凭据前缀只用于分类定位：`AKIA` 可能是文档示例字符串（例如公开示例 key），`ASIA` 离开配套 session token 无法使用，`AKIA` 与 `AIDA`/`AROA` 等资源标识符不可混用；`LTAI`、`AKID` 需要配套 Secret 才能验证。验证一律走 STS 只读接口；出现 `InvalidClientTokenId`、`SignatureDoesNotMatch`、`ExpiredToken` 时，针对“该凭据有效”的假设判 `ruled_out`，但“发生泄露”本身仍可另记。
- 对象存储的公开性由多层策略共同决定：显式 Deny 优先于 Allow；S3 还受 Bucket Policy、ACL、Public Access Block（账户级与桶级）、Object Ownership（Bucket owner enforced 会禁用 ACL）影响；OSS/COS 由 Bucket ACL、Bucket Policy、RAM/CAM 策略与（若启用）阻止公共访问功能共同决定。只读审计要读“最终生效的公开授权”，不要只看 ACL 一栏。
- ACL 语义差异：`public-read` 至少允许匿名读对象；`public-read-write` 允许匿名写对象，属于最高危配置，但验证时不得用 PUT/Delete 实测；是否能匿名 List 取决于平台与策略，必须用最小化匿名 list 请求（`max-keys` 小值）或读取响应码确认。对象可读（GetObject）与桶可列（ListBucket/ListObjects）是两个独立权限，S3 Bucket Policy 中 Resource 分别为 `arn:aws:s3:::BUCKET/*` 与 `arn:aws:s3:::BUCKET`。
- 签名 URL 的安全边界是“方法 + 对象/前缀 + 有效期 + 被签头/参数”：S3 SigV4 用 `X-Amz-SignedHeaders` 绑定头，未签 `content-type` 的 PUT 预签名可被改类型（若同桶又作为静态站提供，可能成为存储型 XSS）；`X-Amz-Expires` 最大 604800 秒；STS 临时凭据生成的预签名还带 `X-Amz-Security-Token`。OSS/COS 同理检查 `q-header-list`/`q-url-param-list`/签名时间窗与 `Expires`。预签名 POST Policy 的 `conditions` 若用 `starts-with` 放宽 key 前缀或 content-type，实际可上传范围大于界面显示。
- 误报边界：匿名 HEAD 200 可能来自 CDN 缓存、自定义域名回源或 WAF 放行；需核对 `Via`/`X-Cache`/`Server` 头与最终对象标识，必要时用一次性测试对象验证；只有 `AKIA` 前缀而无配套 Secret、只有 Bucket Policy 中的 `Principal:"*"` 但 Action 不涉敏感操作（例如仅 `s3:ListBucket` 且前缀公开静态资源），分别按 `open_proof_gap` 或“非敏感公开资源”记录，不夸大为“云账号接管”。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```bash
# 1) 从被测实例内部只读确认 IMDS；不在外部扫描链路本地地址
# IMDSv2：先取 token（TTL 60 秒足够）；不再重复请求敏感凭据
IMDS_TOKEN=$(curl -sS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' \
  http://169.254.169.254/latest/api/token)
curl -sS -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/instance-id
curl -sS -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/iam/security-credentials/
# 对照：若 HttpTokens=required，下面 v1 请求应返回 401，不要把它当“端点不可用”
curl -sS -o /dev/null -w 'v1_http=%{http_code}\n' http://169.254.169.254/latest/meta-data/instance-id
# 2) 其他四云只读确认（只取实例标识或角色名；腾讯云/阿里云加固模式按官方文档复核）
curl -sS http://100.100.100.200/latest/meta-data/instance-id
curl -sS http://100.100.100.200/latest/meta-data/ram/security-credentials/
curl -sS http://metadata.tencentyun.com/latest/meta-data/instance-id
curl -sS http://metadata.tencentyun.com/latest/meta-data/cam/security-credentials/
curl -sS -H 'Metadata-Flavor: Google' \
  http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token
curl -sS -H 'Metadata: true' \
  'http://169.254.169.254/metadata/instance?api-version=2021-12-13'
# 阿里云加固模式骨架（通用知识，未本地核验）：PUT /latest/api/token + X-aliyun-ecs-metadata-token-ttl-seconds，
# 之后 GET 带 X-aliyun-ecs-metadata-token；若返回 401/404 记 open_proof_gap，不反复尝试。
```

```bash
# 3) 只读身份归属核验：凭据用环境变量传入，禁止把 Secret 写进命令行历史或报告
AWS_ACCESS_KEY_ID=AKIA... AWS_SECRET_ACCESS_KEY=SECRET AWS_SESSION_TOKEN=TOKEN \
  aws sts get-caller-identity --output json
# 阿里云 / 腾讯云（CLI 子命令属通用知识，以本机 --help 为准）
aliyun sts GetCallerIdentity --profile PROFILE
tccli sts GetCallerIdentity
# GCP：本地活跃账号；对临时 token 只用 tokeninfo 看 scope/exp
gcloud auth list --filter=status:ACTIVE
curl -sS "https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=TOKEN"
# Azure：只读账号信息；JWT payload 离线解码（不验签）
az account show --output json
# 4) S3 桶公开面只读审计（需 s3:GetBucketAcl/GetBucketPolicy/GetBucketPolicyStatus/GetPublicAccessBlock）
aws s3api get-bucket-acl --bucket BUCKET --query 'Grants'
aws s3api get-bucket-policy --bucket BUCKET --query 'Policy' --output text
aws s3api get-bucket-policy-status --bucket BUCKET
aws s3api get-public-access-block --bucket BUCKET
# 匿名最小验证：仅 HEAD，不下载；对象为自己可控的测试对象
curl -sSI "https://BUCKET.s3.REGION.amazonaws.com/OBJECT" | head -n 5
```

```bash
# 5) OSS / COS 只读检查：ACL 与 Policy 读取需签名凭据；匿名验证只做 HEAD
# ossutil v1.x 常见子命令（以 ossutil help 为准）；v2 用 ossutil api get-bucket-acl / get-bucket-policy
ossutil bucket-acl oss://BUCKET
ossutil bucket-policy oss://BUCKET
curl -sSI "https://BUCKET.oss-REGION.aliyuncs.com/OBJECT" | head -n 5
# COS：通过已鉴权的只读 API 读取 GET /?acl 与 GET /?policy（SDK 可用 getBucketACL / getBucketPolicy）
curl -sSI "https://BUCKET-APPID.cos.REGION.myqcloud.com/OBJECT" | head -n 5
# 任何返回 403/404 都先记为 open_proof_gap 或 ruled_out（按是否完成对照而定），不要在报告中贴签名串
```

```python
# 6) 离线解析签名 URL 骨架：只打印需核对的字段，不打印签名与完整凭据
from urllib.parse import urlparse, parse_qs
raw = "https://BUCKET.s3.REGION.amazonaws.com/OBJECT?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=3600&X-Amz-SignedHeaders=host"
q = parse_qs(urlparse(raw).query)
keys = ["X-Amz-Expires", "X-Amz-Date", "X-Amz-SignedHeaders", "X-Amz-Security-Token",
        "Expires", "q-sign-time", "q-header-list", "q-url-param-list"]
for k in keys:
    if k in q:
        print(k, "=", q[k][0][:64])  # X-Amz-Security-Token 只打印前缀，报告里应打码
```

令牌/凭据占位说明：`AKIA...`、`SECRET`、`TOKEN`、`PROFILE`、`BUCKET`、`OBJECT`、`REGION`、`APPID` 均需替换为授权测试值；示例中的 `AKIA...` 不是任何真实账号的密钥。

## 失败模式与排障

| 现象 | 根因 | 直接修法 / 判定 |
|---|---|---|
| v1 GET 返回 401，但实例明明有角色 | 实例要求 IMDSv2（`HttpTokens=required`） | 先 PUT 取 token 再带 `X-aws-ec2-metadata-token`；若 SSRF 不能 PUT/加头，记 `open_proof_gap` |
| PUT token 返回 403，响应提到 `X-Forwarded-For` 或 hop limit | 代理自动加转发头，或 token 只能从实例本机取 | 去掉代理头/在实例内验证；不要反复尝试，记录网络约束 |
| GCP 403 `Missing Metadata-Flavor` 或 Azure 400 | 必需头/`api-version` 未带，或转发头触发了拒绝 | 按上表补头与版本；纯 URL 抓取器做不到时记 `open_proof_gap` |
| 桶 ACL 看着 private，匿名 HEAD 仍 200 | 公开授权来自 Bucket Policy 或跨账户授权，而非 ACL；也可能是 CDN 缓存 | 读 `get-bucket-policy` 与 `get-bucket-policy-status`；核对 `Via`/`X-Cache` 与对象标识 |
| `get-bucket-policy` 返回 AccessDenied | 当前身份无 `s3:GetBucketPolicy`，不是“无公开策略” | 记 `open_proof_gap`，写明缺少的只读权限；不要把拒答当私有 |
| 发现 `AKIA`/`LTAI`/`AKID` 前缀但 STS 验证失败 | 示例串、已吊销、缺配套 Secret/session token、凭据与账号不匹配 | 对该凭据判 `ruled_out`；仍可单独报告“硬编码/泄露候选”，但不要写“已接管云账号” |
| ossutil/tccli 子命令报错 | CLI 版本差异或未安装；本文阿里云 token 头与腾讯云端点未在本地资料核验 | 以官方当前文档/`--help` 复核后改参；未验证前保持 `open_proof_gap` |
