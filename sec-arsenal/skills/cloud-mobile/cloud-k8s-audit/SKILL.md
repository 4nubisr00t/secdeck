---
name: cloud-k8s-audit
description: 对象存储暴露、云元数据临时凭据边界、K8s RBAC/SA/特权容器与挂载逃逸、CI/CD 供应链凭据泄露审计
---

# 云原生与 Kubernetes 配置审计

## 适用边界
- 适用：云上对象存储权限与公开暴露、云主机元数据与临时凭据的权限边界、Kubernetes RBAC / ServiceAccount / 特权容器与挂载逃逸、CI/CD 流水线与供应链凭据泄露检查；输入可以是配置文件（Terraform、Helm、K8s YAML、流水线 YAML）或已授权的只读探测。
- 不适用：纯 Web 应用漏洞 → 交对应 Web 技能；只有架构图、没有配置与凭据时，只能产出检查清单，不下结论。
- 原则：配置只表达意图，最终以生效策略和运行时观测为准；只读探测，不写入、不删除、不扩大权限。

## 核心原理
- 云上权限 = 身份（谁）× 策略（允许什么动作）× 资源策略（谁能访问）× 网络可达性，四者缺一不算暴露。
- 元数据服务是 SSRF 的放大器：能到达端点 ≠ 能拿到凭据 ≠ 凭据有越权，需三段分别取证。
- K8s 风险面：RBAC 危险动词（`escalate`、`bind`、`impersonate`、`create pods`、`get secrets`）× 工作负载身份 × Pod 安全上下文 × 节点挂载。
- 供应链：不可信输入（外部 PR、依赖包、镜像层）能否进入持有密钥或高权限身份的构建步骤。

## 判据表：对象存储权限与公开暴露

| 检查项 | 命令 / 请求 | 暴露判据 |
| --- | --- | --- |
| 匿名列举 | `aws s3api list-objects-v2 --bucket <bucket> --no-sign-request --endpoint-url <endpoint>` | 返回对象清单即公开可列 |
| 匿名读对象 | `curl -sI https://<bucket>.<endpoint>/<known-key>` | 200 且返回内容 |
| 桶策略 | `aws s3api get-bucket-policy --bucket <bucket>` | `Principal:"*"` 且无 `aws:SourceVpce`/Referer/IP 条件 |
| 公共访问块 | `aws s3api get-public-access-block --bucket <bucket>` | 四项未开启且策略允许公开 |
| ACL | `aws s3api get-bucket-acl --bucket <bucket>` | `AllUsers`/`AuthenticatedUsers` 被授予 READ/WRITE |
| 签名 URL | 检查 `X-Amz-Expires`、绑定对象、是否可改 key | 有效期过长、未绑定对象、可换 key 读其他对象 |
| 写入面 | `aws s3api put-object --bucket <bucket> --key probe.txt --body probe.txt`（授权探测） | 匿名或低权身份可写，影响数据完整性 |
| 版本与删除 | `list-object-versions`、`get-bucket-versioning` | 可列举历史版本或删除未受保护对象 |

补充：`curl -s "https://<bucket>.<endpoint>/?max-keys=5"` 的 `ListBucketResult` 与 `AccessDenied`、`NoSuchBucket` 差异只用于枚举判断，不等于暴露。

## 判据表：云元数据与临时凭据权限边界

| 云 | 端点 / 请求 | 取证点 |
| --- | --- | --- |
| 通用链路本地 | `http://169.254.169.254/latest/meta-data/` | 返回内容、是否需要 token |
| IMDSv2 | `PUT /latest/api/token` 带 `X-aws-ec2-metadata-token-ttl-seconds` | 是否强制 token，无 token 是否 401 |
| 角色凭据 | `/latest/meta-data/iam/security-credentials/<role>` | `AccessKeyId`、`SecretAccessKey`、`Token`、`Expiration` |
| 带 Header 的元数据 | `curl -H "Metadata-Flavor: Google" http://<metadata-host>/computeMetadata/v1/instance/service-accounts/default/token` | 是否要求该 Header |
| 身份令牌端点 | `curl -H "Metadata: true" "http://169.254.169.254/metadata/identity/oauth2/token?api-version=<v>&resource=<res>"` | 返回 token 的作用域 |
| 用户数据 | `/latest/user-data` | 启动脚本中的凭据与初始化密钥 |

拿到临时凭据后的权限边界验证（只读）：

```bash
aws sts get-caller-identity
aws iam list-attached-role-policies --role-name <role>
aws iam simulate-principal-policy --policy-source-arn <role-arn> \
  --action-names s3:GetObject secretsmanager:GetSecretValue --resource-arns <arn>
```

- 判据：SSRF/网络可达 + 返回凭据 + 凭据能执行越权动作 → `confirmed`；端点存在但强制 IMDSv2 且无凭据、或网络策略实测超时 → `ruled_out`。

## 判据表：Kubernetes RBAC / ServiceAccount

| 检查项 | 命令 | 危险信号 |
| --- | --- | --- |
| 当前身份权限 | `kubectl auth can-i --list` | 出现 `*`、`secrets`、`pods/exec`、`serviceaccounts/token` |
| 绑定关系 | `kubectl get clusterrolebindings,rolebindings -A -o wide` | `cluster-admin` 绑定到非管理员组/SA |
| 危险动词 | 审 Role/ClusterRole 的 verbs | `escalate`、`bind`、`impersonate`、`create pods`、`update deployments` |
| SA 令牌 | `kubectl get secret <sa-token> -o jsonpath='{.data.token}' \| base64 -d` | 解码 JWT 看 `sub`、`aud`、`exp`、绑定权限 |
| 匿名访问 | `curl -k https://<apiserver>:6443/api` 不带凭据 | 200 即匿名启用 |
| 节点只读 | `curl -k https://<node>:10255/pods` | 返回 Pod 清单 |
| kubelet API | `curl -k https://<node>:10250/pods` | 401/403 为正常，200 需进一步验证 exec/run |
| 跨命名空间 | `kubectl auth can-i get secrets -n <other-ns> --as=system:serviceaccount:<ns>:<sa>` | 可跨命名空间读取敏感 Secret |

## 判据表：特权容器与挂载逃逸

| 配置 | 检查命令 | 风险判据 |
| --- | --- | --- |
| privileged | `kubectl get pod <pod> -o jsonpath='{range .spec.containers[*]}{.securityContext.privileged}{"\n"}{end}'` | `true` + 可达节点设备/命名空间才算逃逸面 |
| capabilities | `securityContext.capabilities.add` | `SYS_ADMIN`、`SYS_PTRACE`、`NET_ADMIN`、`SYS_MODULE` |
| 主机命名空间 | `hostPID`、`hostNetwork`、`hostIPC` | hostPID 可看节点进程，hostNetwork 可触达节点网络 |
| hostPath | `kubectl get pod <pod> -o jsonpath='{.spec.volumes[*].hostPath.path}'` | `/var/run/docker.sock`、`/`、`/etc`、`/var/log`、`/proc` |
| 运行时套接字 | `mount \| grep -E 'docker.sock\|containerd.sock'` | 可创建特权容器即节点级控制 |
| 以 root 运行 | `runAsUser: 0`、`allowPrivilegeEscalation: true` | 与能力/挂载组合才升级为风险 |
| SA 自动挂载 | `automountServiceAccountToken` 默认 true | 令牌可被业务代码或 SSRF 读取 |
| 只读根文件系统 | `readOnlyRootFilesystem: false` | 单独缺失只算加固项 |

验证方式（仅在授权测试集群）：`kubectl exec -it <pod> -- sh -c 'id; cat /proc/1/cgroup; ls /host'`；或创建最小化测试 Pod 挂载目标 hostPath 读取节点标识文件，完成后立即删除并记录清理。

## 判据表：CI/CD 与供应链凭据泄露

| 检查项 | 位置 | 判据 |
| --- | --- | --- |
| 危险触发器 | `.github/workflows/*.yml` 的 `pull_request_target`、`workflow_run` | 是否检出 PR 代码并执行、是否携带 secrets |
| 脚本注入 | `run:` 中直接插值 `${{ github.event.* }}` | 外部可控字段进入 shell |
| Action 未固定 | `uses: org/action@main` 或仅 tag | 可被上游改写，属加固建议 |
| 密钥继承 | `secrets: inherit`、环境变量中的长期云密钥 | 低权限 job 是否可达高权限密钥 |
| OIDC 信任 | 云角色信任策略的 `sub` 条件 | `repo:*` 或 `repo:<org>/*` 过宽 |
| 依赖源 | `.npmrc`、`pip.conf`、`--extra-index-url` | 混用私有与公共源、可被依赖混淆 |
| 安装脚本 | `postinstall`、`setup.py`、Makefile | 构建期执行任意代码且持有密钥 |
| 历史泄露 | `gitleaks detect --source . -v`、`trufflehog filesystem .` | 已提交密钥是否仍有效 |

## 标准作业顺序
1. 定界：确认授权账号、区域、集群、命名空间与只读凭据，记录探测时间窗。
2. 资产：列出桶、实例、集群、命名空间、工作负载、流水线，标注来源文件或 API。
3. 暴露：对象存储匿名列举/读/写，元数据端点可达性，K8s 匿名端口。
4. 权限：临时凭据换身份后模拟策略；RBAC 绑定与危险动词；SA 令牌解码。
5. 逃逸面：Pod 安全上下文、hostPath、主机命名空间、运行时套接字，标注验证路径。
6. 供应链：流水线触发器、密钥引用、OIDC 信任、依赖源与安装脚本。
7. 归档：每条结论三态标注，探测仅只读，测试对象用完即删并留清理记录。

## 判据表：镜像与工作负载配置

| 检查项 | 位置 | 判据 |
| --- | --- | --- |
| 镜像来源 | `spec.containers[].image` | 来自不可信仓库、无 digest、仅 `latest` |
| 拉取策略 | `imagePullPolicy` | `Always` 配合可变 tag 可被上游替换 |
| 仓库认证 | imagePullSecrets | 是否复用到其他命名空间或全局 |
| 准入控制 | ValidatingAdmissionPolicy / OPA / Kyverno | 是否存在绕过路径（Job、CronJob、Operator） |
| Pod 安全标准 | namespace 的 `pod-security.kubernetes.io/enforce` | 未启用或仅 `warn` |
| 网络策略 | `NetworkPolicy` 选择器与端口 | 无策略时元数据与内部服务全通 |
| Secret 使用 | env 明文注入、挂载为文件 | 环境变量可被日志/崩溃报告带出 |
| 临时容器/调试 | `kubectl debug`、ephemeralContainers | 可注入调试容器即等同节点权限面 |

## 工具与 KB 查表时机
- 开工前：`kb_search("kubernetes rbac privilege escalation")`、`kb_search("cloud metadata ssrf credentials")`、`kb_search("github actions pull_request_target secrets")`。
- 命中后 `kb_show(id)` 取完整利用链、版本差异与命令模板。
- 路由：元数据可达来自应用 SSRF → `load_skill("web-ssrf-xxe-deser")`；进入主机/内网提权与横向 → `load_skill("intranet-pivot-privesc")`；镜像/开源依赖 1-day 差分分析 → `load_skill("whitebox-diff-1day")`。
- 已有明确命令时直接执行，不重复查表。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：对象存储暴露面、K8s 集群审计、CI/CD 流水线分属不同资产域且证据互不依赖；或配置静态审计与运行时只读探测需并行。绑定 `skills=["cloud-k8s-audit"]`，按房间追加对应云厂商或容器技能。
- `subagent_fork`：同一元数据端点「可达但无凭据」与「可达且有凭据」两条假设；同一 RBAC 绑定「误配置」与「刻意授权」两种解读；同一公开桶「仅静态资源」与「含敏感数据」两条线。绑定 `skills=["cloud-k8s-audit"]`。
- 分裂后父节点统一汇总资产、账号、区域、集群与每条结论的三态。

## 三态验收标准
- `confirmed`：匿名请求返回真实对象清单或内容；临时凭据经 STS/身份接口验证可执行越权动作；RBAC 用 `kubectl auth can-i` 实证并成功读取敏感资源；CI 中证明外部可控输入进入持有密钥的 job 且能回显或外带（测试环境内）。
- `ruled_out`：写明具体阻断——桶策略明确 Deny 且匿名返回 403、IMDSv2 强制返回 401、NetworkPolicy 实测超时、RBAC 缺少危险动词、OIDC 信任条件已限定仓库与环境。
- `open_proof_gap`：无云账号、集群不可达、无运行时权限、仅有渲染前配置 → 保留最终渲染命令、检查清单与缺口说明，不静默丢弃。

## 常见误报排除
- 桶名出现在前端 JS 不等于可列举 → 必须实测匿名请求。
- 403 `AccessDenied` 与 404 `NoSuchBucket` 的差异只用于枚举，不算暴露。
- 硬编码 AK 但已禁用或仅能读公开静态资源 → 需用只读接口验证权限边界。
- `privileged: true` 本身不等于逃逸 → 需实际能力、挂载与可达的节点资源。
- ServiceAccount 令牌存在不代表可越权 → 以 RBAC 实际绑定为准。
- CI 中 `secrets` 出现在 fork PR 的 job，但该 job 不检出也不执行 PR 代码 → 不构成注入。
- 前端客户端公共配置（如 client key）本就公开 → 需验证其后端资源权限。

## 验证与完成清单
- [ ] 资产清单：账号/区域/桶/集群/命名空间/流水线，标注来源
- [ ] 对象存储逐项匿名列举、读、写测试结果（只读探测为主）
- [ ] 元数据端点可达性与凭据权限边界证据
- [ ] RBAC 绑定与危险动词清单，附 `can-i` 输出
- [ ] Pod 安全上下文与挂载逐项核对，逃逸面标注验证方式
- [ ] CI/CD 触发器、密钥引用、OIDC 信任策略核对
- [ ] 每条结论三态标注，证据与清理记录归档
