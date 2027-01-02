---
id: kubernetes-rbac-and-container-escape
title: "Kubernetes RBAC 与容器逃逸审计：6443/10250/10255/2379/2375 暴露面、ServiceAccount Token、auth can-i 与 privileged/hostPath 边界矩阵"
category: 08-Cloud
subcategory: kubernetes-rbac-container-escape
granularity: matrix
summary: "K8s 控制面与 Kubelet/etcd/Docker 端口只读核验、Pod 内 ServiceAccount Token（servicetoken）路径、RBAC 高危动词 pods/create secrets/get pods/exec impersonate escalate bind、容器边界 privileged hostPath hostPID hostNetwork CAP_SYS_ADMIN CAP_SYS_PTRACE docker.sock/containerd.sock 审计矩阵"
prerequisites:
  - "已获得授权的集群只读凭据（kubeconfig 或 Pod 内 ServiceAccount）及待核查的 Pod/工作负载清单、RBAC 对象"
  - "端口核验只做 version/healthz 与受限的只读列表确认；不执行 exec、不创建 Pod、不读取业务 Secret 内容、不修改集群对象"
  - "容器边界审计需能读取 Pod spec/securityContext 与节点挂载信息；逃逸链只作前置条件与风险判定，不在真实节点上执行"
reliability: high
tags: [kubernetes, k8s, rbac, kubelet, container-escape, privileged, hostpath, servicetoken, serviceaccount, auth-can-i, etcd, docker-sock, containerd, hostpid, hostnetwork, cap-sys-admin, cap-sys-ptrace, namespace]
sources:
  - "hack-skills/skills/kubernetes-pentesting/SKILL.md"
  - "hack-skills/skills/container-escape-techniques/SKILL.md"
  - "hack-skills/skills/sandbox-escape-techniques/SKILL.md"
  - "hack-skills/skills/ssrf-server-side-request-forgery/SKILL.md"
  - "PayloadsAllTheThings/Server Side Request Forgery/SSRF-Cloud-Instances.md"
  - "cloudflare-security-audit/skills/security-audit/CLOUD-AND-DEPLOYMENT.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

端口与暴露面矩阵（只做只读确认；下列路径均不包含创建、exec、写入、删除动作）：

| 端口 | 协议/组件 | 只读特征路径与预期响应 | 暴露含义与判定 |
|---|---|---|---|
| 6443（备选 8443） | Kubernetes API Server HTTPS | `GET /version`、`/healthz`、`/api`、`/apis`；匿名可读资源需 `GET /api/v1/namespaces` 返回 200 且含 `items` | `/version` 匿名 200 只说明版本/健康面可达，不等于可匿名读资源；`/api/v1/namespaces` 401/403 = 匿名读 `ruled_out`；200 = `confirmed`。8080 为历史 insecure 端口，现代集群默认关闭，仅作识别 |
| 10250 | Kubelet HTTPS（执行/读 API） | `GET /pods`、`GET /healthz`、`GET /metrics`（只读）；`/run/{ns}/{pod}/{container}` 为 exec、`/containerLogs/...` 为日志，均不在只读核验范围 | 是否匿名可读取决于 kubelet `--anonymous-auth` 与 `--authorization-mode`（现代发行版多收紧）；`GET /pods` 200 = `confirmed` 匿名读；401/403 = 该匿名读路径 `ruled_out` |
| 10255 | Kubelet 历史只读 HTTP 端口 | `GET /pods`、`/healthz`、`/metrics`；由 `--read-only-port` 控制，现代发行版常设为 `0` 关闭 | 连接拒绝/超时多为已关闭；200 返回 `/pods` = `confirmed` 只读暴露（无需认证）；只暴露 `/healthz` 不足以断言可读 Pod |
| 2379（2380 为 peer） | etcd client API | `GET /version`、`GET /health`；v3 数据面主要是 gRPC（`/v3/kv/range` 为 POST），v2 为 `/v2/keys` 且需显式启用 | `/version` 200 = HTTP 网关可达（`confirmed` 仅限可达）；是否可读数据取决于 TLS/客户端证书与 v2/v3 认证；不要全量 dump `/v2/keys`；仅有 2379 开放不能直接写“etcd 未授权” |
| 2375（2376 为 TLS） | Docker Engine API（明文 TCP） | `GET /version`、`GET /info`、`GET /v1.24/containers/json`（只做只读列表） | `/version` 200 = 未鉴权 daemon API 可达（`confirmed`）；Docker API 等价节点 root，但本文只做只读确认，绝不 POST `/containers/create`；2376 需 TLS 客户端证书，不能与 2375 混判 |

旁路识别：10257（controller-manager）、10259（scheduler）、10256（kube-proxy healthz）、5000/5001（registry）、2380（etcd peer）只在资产清单中标注，不主动探测管理面；任何端口开放都只证明“可达”，不自动等于“未授权可操作”。

Pod 内 ServiceAccount Token 与挂载点：

| 凭据/挂载 | 路径或来源 | 关键字段/格式 | 校验与版本边界 |
|---|---|---|---|
| 默认 ServiceAccount Token | `/var/run/secrets/kubernetes.io/serviceaccount/token`；同目录 `ca.crt`、`namespace` | JWT 三段式；payload 的 `iss`、`sub` 形如 `system:serviceaccount:NAMESPACE:SA`、`aud`、`exp`；`kubernetes.io` 声明内含 namespace 与 serviceaccount 名 | 只解码 payload 看声明，不当验签；`automountServiceAccountToken: false` 可关闭挂载 |
| 投影/绑定 token | kubelet 按 TokenRequest 投影并轮换，通常短有效期 | `aud` 绑定接收方；过期后由 kubelet 刷新 | Kubernetes 1.24 起默认不再为每个 SA 自动创建长期 Secret token；历史 `kubernetes.io/service-account-token` Secret 可能长期有效，需单独识别 |
| 云工作负载身份 | EKS IRSA：`/var/run/secrets/eks.amazonaws.com/serviceaccount/token`，环境变量 `AWS_ROLE_ARN`、`AWS_WEB_IDENTITY_TOKEN_FILE` | 面向云 STS 的 audience；GKE/Azure Workload Identity 类似，路径由 webhook/环境变量注入 | 云 token 不能当 K8s API token；K8s token 也不能直接换云凭据；不要跨 audience 混用 |
| 环境变量定位 | `KUBERNETES_SERVICE_HOST`、`KUBERNETES_SERVICE_PORT` | 指向 `kubernetes.default.svc` 或 ClusterIP | 容器内访问 API 的常规入口；与 `--kubeconfig` 读到的集群不是一回事 |

RBAC 高危动词表（`kubectl auth can-i` 只查询当前身份权限，不执行动作）：

| 权限（verb + resource/subresource） | 风险 | 升级/越权路径与硬约束 | 只读核验 |
|---|---|---|---|
| `create pods`（core） | 高 | 创建带 `privileged`/`hostPath`/`hostPID` 的新 Pod 以接触节点；受 PSA/准入、调度、镜像拉取与配额约束 | `kubectl auth can-i create pods -n NAMESPACE` |
| `create pods/exec` | 高 | 进入已有 Pod，读取其环境、挂载与 SA token；不等于集群管理员，取决于目标 Pod 的权限与网络 | `kubectl auth can-i create pods/exec -n NAMESPACE` |
| `get secrets` / `list secrets` | 高 | 读取 SA token、镜像拉取凭据、TLS 私钥与业务密钥；命名空间级与全集群级不同 | `kubectl auth can-i get secrets -n NAMESPACE`；`kubectl auth can-i list secrets --all-namespaces` |
| `create serviceaccounts/token` | 高 | 为任意 SA 签发 TokenRequest 凭据，可冒用其权限；可指定短有效期但仍是新凭据 | `kubectl auth can-i create serviceaccounts/token -n NAMESPACE`（不要实际 create token） |
| `get`/`create nodes/proxy` | 高 | 通过 API Server 代理访问 Kubelet API，可能绕过直连网络限制 | `kubectl auth can-i get nodes/proxy`；`kubectl auth can-i create nodes/proxy` |
| `get`/`list nodes` | 中 | 获取节点 IP、主机名、状态与容量，为直连 Kubelet/etcd/容器运行时提供目标 | `kubectl auth can-i get nodes` |
| `impersonate` users/groups/serviceaccounts | 高 | 以管理员或其他主体身份调用 API；通常需 `users`、`groups`、`serviceaccounts` 上的 impersonate 动词 | `kubectl auth can-i impersonate users`；`kubectl auth can-i impersonate groups` |
| `escalate` roles/clusterroles | 高 | 创建或更新超出自身权限的 Role/ClusterRole；RBAC 的提权防护要求否则必须已拥有全部权限 | `kubectl auth can-i escalate roles -n NAMESPACE`；`kubectl auth can-i escalate clusterroles` |
| `bind` roles/clusterroles | 高 | 把高权限 Role/ClusterRole 绑定给自己或同伙；否则需已拥有该角色全部权限 | `kubectl auth can-i bind roles -n NAMESPACE`；`kubectl auth can-i bind clusterroles` |
| `create`/`update` rolebindings、clusterrolebindings | 高 | 通过新绑定授予权限；与 `bind` 组合可直接提权 | `kubectl auth can-i create clusterrolebindings`；`kubectl auth can-i create rolebindings -n NAMESPACE` |
| `create` deployments/daemonsets/statefulsets/jobs/cronjobs | 高 | 控制器代为创建 Pod；作者可在 Pod 模板里选择 `serviceAccountName`、hostPath、特权容器，等价于间接的 Pod 创建能力 | `kubectl auth can-i create daemonsets -n NAMESPACE` 等逐项核对 |

容器边界配置审计矩阵（`kubectl get pod POD -n NAMESPACE -o json` 或渲染后的 Deployment/DaemonSet 模板）：

| 配置/观测点 | 审计字段/观测 | 边界含义与成立前置 | 判定要点 |
|---|---|---|---|
| `privileged` | `securityContext.privileged: true`；容器内 `grep CapEff /proc/self/status`（常见全量示例 `0000003fffffffff`，随内核能力位变化） | 获得近全部 capability 与设备访问；可挂载宿主磁盘或进入宿主命名空间，是逃逸强前置 | 运行中 Pod 确有该字段 → 配置边界 `confirmed`；“已逃逸”仍需独立证据 |
| `hostPath` | `.spec.volumes[].hostPath.path`；常见 `/`、`/var/run/docker.sock`、`/run/containerd/containerd.sock`、`/etc/kubernetes`（静态 Pod 清单与 PKI）、`/var/lib/kubelet`、`/proc` | 直接读写宿主文件；`/` 可读宿主根；可写 `/etc/kubernetes/manifests` 可落地静态 Pod；`readOnly` 仍可能泄露宿主数据 | 有 hostPath 即扩大边界；是否可逃逸取决于路径、可写性与 capability，不把只读挂载一律当“无风险” |
| `hostPID` | `.spec.hostPID: true` | 共享宿主 PID 命名空间，可见宿主进程；要进入宿主挂载/网络命名空间或注入进程通常还需 `CAP_SYS_PTRACE`/`CAP_SYS_ADMIN` 或 privileged；受 YAMA `ptrace_scope`、UID、dumpable 约束 | 单独 hostPID = 信息暴露与攻击面放大；与 ptrace 类 capability 组合才趋于完整逃逸 |
| `hostNetwork` | `.spec.hostNetwork: true` | 共享宿主网络命名空间，可直连节点 loopback 上的 Kubelet/etcd 与云元数据；多数 CNI 的 NetworkPolicy 不约束 hostNetwork Pod | 单独不提供 root；用于确认“节点服务是否因此可达”，需结合目标端口实际响应 |
| `hostIPC` / `shareProcessNamespace` | `.spec.hostIPC: true`、`.spec.shareProcessNamespace: true` | 共享宿主 IPC 或 Pod 内容器间进程命名空间，放大进程与共享内存攻击面 | 记录为放大项，不单独等同于逃逸 |
| `CAP_SYS_ADMIN` | `securityContext.capabilities.add: ["SYS_ADMIN"]`；`CapEff` 对应位 | 可执行 mount、cgroup 操作、eBPF 等；cgroup v1 下可借 `release_agent`，v2 无该文件；容器运行时 seccomp/AppArmor 仍可能拦截 | 局部 capability 往往已足以越界；需与运行时防护一起判，版本相关漏洞另核 |
| `CAP_SYS_PTRACE` | `securityContext.capabilities.add: ["SYS_PTRACE"]`；`CapEff` | 可 ptrace 宿主进程、读写其内存与命名空间引用；与 hostPID/hostNetwork 组合风险高；默认容器能力不含它 | 与 hostPID 组合 → 高；单独存在仍属越界能力，需记录 |
| `docker.sock` 挂载 | hostPath `/var/run/docker.sock` 或 `/run/docker.sock` 挂到容器 | 通过 Unix socket 控制 Docker daemon，等价节点 root；可用 `curl --unix-socket` 只读查询 `/version` 验证，但不得创建容器 | 挂载即“运行时可完全控制”，属 `confirmed` 配置边界；只读挂载也足够控制 daemon |
| `containerd.sock` 挂载 | hostPath `/run/containerd/containerd.sock` 或 `/var/run/containerd/containerd.sock` | CRI 运行时控制面，可管理/创建容器与进程，等价节点级控制 | 与 docker.sock 同级风险；检查是否有工作负载实际挂载并运行 |
| `allowPrivilegeEscalation`/`seccomp`/`readOnlyRootFilesystem`/`runAsNonRoot`/`drop: ALL` | 容器 securityContext 与 Pod 级 `seccompProfile` | 降低提权与逃逸面：`allowPrivilegeEscalation: false` 阻断部分 setuid，`RuntimeDefault` seccomp 限制挂载类 syscall，drop ALL 移除默认能力 | 缺失属硬化不足；只有与可达的越界操作结合才升级为边界缺陷（例如仍 privileged） |

三态判定基线（本主题通用）：

| 状态 | K8s 场景成立条件 | 不得升级为 confirmed 的情形 |
|---|---|---|
| `confirmed` | `auth can-i <verb> <resource>` 返回 yes 且 `--list` 交叉吻合；匿名 `GET /api/v1/namespaces`（或 Kubelet `/pods`）200；运行中 Pod 确有 privileged/hostPath(`/`)/runtime socket 且所在命名空间无拒绝性准入 | 仅 `/version` 200；仅 RBAC 允许但未确认准入放行；仅看到 YAML 清单不知道是否运行；`can-i` yes 不等于已逃逸 |
| `ruled_out` | `auth can-i` 为 no 且 `--list` 不含该动作；匿名 `/api/v1/namespaces` 与 Kubelet `/pods` 均 401/403；10255/2375 连接拒绝；Pod spec 无危险字段且 restricted 准入生效 | 只测 `/healthz`；端口从外部不可达就断言内部也不可达；只读 `can-i` 结果被当成运行时授权验证 |
| `open_proof_gap` | 无 kubectl/无 kubeconfig；`--list` 受 resourceNames 限制无法确定；端口开放但未验证响应内容；Kubelet 401 无法区分认证/授权失败；准入实际生效未知；socket 挂载但进程未响应；有权限但缺镜像/调度/设备前置 | 不用推测补齐；写清缺哪条只读证据与最小复核动作 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- RBAC 是只允许、可叠加、无显式拒绝的白名单模型：Role/RoleBinding 限命名空间；ClusterRole 可被 ClusterRoleBinding 授予集群范围，或被 RoleBinding 授予单命名空间；`rules` 中的 `verbs`/`resources`/`resourceNames` 与 `apiGroups` 共同决定结果。`kubectl auth can-i` 默认走 SelfSubjectAccessReview，`--list` 走 SelfSubjectRulesReview，均只代表当前身份；要验证“是否集群管理员”，看是否能在目标命名空间执行具体动作（如 `create pods/exec`、`get secrets`、`create clusterrolebindings`），不要只看通配符字符串。
- RBAC 的提权护栏：创建/更新 Role 时若携带自身未拥有的权限，需要 `escalate`；创建 RoleBinding 绑定某角色而自身没有该角色权限时，需要 `bind`。`serviceaccounts/token` 的 create 能替任意 SA 签发凭据，`impersonate` 能直接换身份，`pods/exec` 与 `pods/create` 能把权限转成工作负载内的代码执行；这些动词即便不在 ClusterRole 的 `*` 中，也可能单独构成完整提权链。审计时同时看 RoleBinding 的 `subjects` 是否包含 `system:serviceaccounts`、`system:authenticated` 等宽泛组。
- 工作负载作者可以选择 `serviceAccountName` 与 `automountServiceAccountToken`：即使没有 `secrets/get`，只要能创建工作负载并调度，就可能把命名空间内更高权限 SA 的 token 挂进自己的 Pod。约束是准入是否限制 SA 选择、PSA/策略是否禁止特权字段、控制器是否强制固定 SA；审计必须覆盖 Deployment/DaemonSet/Job/CronJob 这些“代创 Pod”路径，而不只检查直接 `pods/create`。
- Pod 内凭据边界：投影 token 是短时、audience 绑定的 JWT，默认位于 `/var/run/secrets/kubernetes.io/serviceaccount/token`；历史 Secret 型 token 可能长期有效。解码 payload 只能看 `iss/sub/aud/exp`，不能验证签名，也不能证明服务端接受它。云工作负载身份（如 IRSA）使用独立的 token 文件与云 audience，与 K8s API 的 token 不可互换；不要把云 token 当 API 凭据，也不要把 K8s token 送去换云凭据。
- Kubelet API 是独立于 API Server RBAC 的节点本地面：10250 的 `/pods` 返回 Pod 清单（名称、命名空间、容器、镜像、部分卷信息），属于敏感只读能力；`/run/...` 与 `/containerLogs/...` 分别是 exec 与日志读取，不在只读核验内。是否匿名可读取决于 kubelet 的认证/授权配置；10255 是历史只读 HTTP 端口且现代发行版常关闭。外部“端口开放”只说明可达，不能替代对 `/pods` 响应码与内容的核对。
- etcd 2379：`/version`、`/health` 是 HTTP 网关的只读端点；v3 键值读走 gRPC 且通常需证书/认证；v2 `/v2/keys` 仅在显式启用旧 API 时存在。TLS 与客户端证书是否强制决定数据面是否可读；`/version` 200、端口开放、甚至 TLS 握手成功，都不等于能读出 Secret，必须按实际认证结果判定。
- Docker 2375：默认 daemon 只监听 Unix socket；把 2375 明文开到网络上等于未鉴权 root 级控制面。只读验证 `GET /version` 与（授权时）`GET /v1.24/containers/json` 即可；`/containers/create`、`/start`、`/exec` 全部是写操作，不在本手册命令范围。2376 是 TLS 端口，需要客户端证书，不能用 2375 的结论替代。
- 容器边界不是单一开关：容器内 root 不等于宿主 root；默认容器能力不含 `CAP_SYS_ADMIN`/`CAP_SYS_PTRACE`，也通常被 seccomp/AppArmor 约束。`privileged` 接近取消这些约束；`hostPath` 的路径与可写性决定影响；`hostPID` 单独主要是可见性，需 ptrace 类能力才稳定跨入宿主命名空间；`hostNetwork` 主要是网络可达性；runtime socket 挂载是等价 root 的控制面；capability 与这些配置是“相乘”关系，判定要列组合而非逐项打勾。
- 准入与运行时路径不一致会击穿结论：Pod Security Admission 的 `privileged`/`baseline`/`restricted` 标签、ValidatingAdmissionPolicy/OPA/Kyverno、webhook `failurePolicy: Ignore`、被排除的命名空间、ephemeral containers、静态 Pod 与控制器创建的 Pod 可能适用不同约束。`create pods` 被允许但 privileged Pod 被拒绝时，RBAC 权限与逃逸条件要分开报告；已有特权 Pod 或另一条控制器路径仍可能成立。
- 运行时版本漏洞（runc/containerd/cgroup 历史 CVE）只在版本命中且配置满足时成立，不与“privileged 配置错误”混淆；本表不把版本 CVE 当作默认判据，需要时另行核对版本与补丁，且不在真实节点执行验证载荷。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```bash
# 1) RBAC 只读自检：--list 看全部规则；具体动词逐项确认；均不执行对应动作
kubectl auth can-i --list
kubectl auth can-i --list -n NAMESPACE
kubectl auth can-i create pods -n NAMESPACE
kubectl auth can-i create pods/exec -n NAMESPACE
kubectl auth can-i get secrets -n NAMESPACE
kubectl auth can-i list secrets --all-namespaces
kubectl auth can-i create serviceaccounts/token -n NAMESPACE
kubectl auth can-i impersonate users
kubectl auth can-i escalate roles -n NAMESPACE
kubectl auth can-i bind clusterroles
kubectl auth can-i create clusterrolebindings
kubectl auth can-i get nodes/proxy
```

```bash
# 2) 只读枚举绑定与通配符角色（只见元数据，不读取 Secret 内容）
kubectl get clusterrolebindings -o wide
kubectl get rolebindings -n NAMESPACE -o wide
kubectl get clusterrole CLUSTER_ROLE -o yaml
kubectl get clusterroles -o json | jq -r '.items[] | select(any(.rules[]?;
  ((.verbs // []) | index("*")) or ((.resources // []) | index("*")))) | .metadata.name'
```

```bash
# 3) Pod 内自检：token 是否存在、JWT payload 声明（只解码不验签）、规则复核 API
SA=/var/run/secrets/kubernetes.io/serviceaccount
ls -l "$SA/token" "$SA/ca.crt" "$SA/namespace" 2>/dev/null
python3 -c 'import base64,json,sys; t=open(sys.argv[1]).read().split(".")[1]; t+="="*(-len(t)%4); print(json.dumps(json.loads(base64.urlsafe_b64decode(t)),indent=2,ensure_ascii=False))' "$SA/token"
# SelfSubjectRulesReview 是只读评审（POST 仅提交评审对象）；TOKEN 用当前 Pod 的 SA token 占位
curl -s --cacert "$SA/ca.crt" -H "Authorization: Bearer TOKEN" -H 'Content-Type: application/json' \
  -X POST https://kubernetes.default.svc/apis/authorization.k8s.io/v1/selfsubjectrulesreviews \
  -d '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectRulesReview","spec":{"namespace":"NAMESPACE"}}'
```

```bash
# 4) 端口只读确认：只访问 version/healthz/匿名列表；不触发 exec、不创建任何对象
curl -sk https://HOST:6443/version
curl -sk -o /dev/null -w 'apiserver_ns_http=%{http_code}\n' https://HOST:6443/api/v1/namespaces
curl -sk -o /dev/null -w 'kubelet_pods_http=%{http_code}\n' https://HOST:10250/pods
curl -s -o /dev/null -w 'kubelet_ro_http=%{http_code}\n' http://HOST:10255/pods
curl -sk https://HOST:2379/version
curl -sk https://HOST:2379/health
curl -s http://HOST:2375/version
# 说明：Kubelet 401/403、10255/2375 连接拒绝、etcd /version 200 均只记录对应结论；
# Docker API 若需确认可读，授权后仅 GET /v1.24/containers/json，不 POST 任何写接口。
```

```bash
# 5) 容器边界配置只读核查：单 Pod 与全集群危险字段投影
kubectl get pod POD -n NAMESPACE -o json | jq '{hostPID:.spec.hostPID,
  hostNetwork:.spec.hostNetwork, hostIPC:.spec.hostIPC,
  automount:.spec.automountServiceAccountToken,
  volumes:[.spec.volumes[]?|select(.hostPath or .projected or .secret)],
  containers:[.spec.containers[]?|{name,image,securityContext,volumeMounts}]}'
kubectl get pods -A -o json | jq -r '.items[] | select((.spec.hostPID==true) or
  (.spec.hostNetwork==true) or ([.spec.volumes[]?|select(.hostPath)]|length>0) or
  ([.spec.containers[]?.securityContext.privileged]|any)) | "\(.metadata.namespace)/\(.metadata.name)"'
```

```text
# 6) 最小证据字段（按实际填写；不含 token/Secret）
# identity=system:serviceaccount:NAMESPACE:SA | list_has=secrets/get,pods/create |
# specific=create pods/exec:yes | anon_api_ns_http=403 | kubelet_pods_http=200 |
# pod=POD | privileged=true | hostpath=/ | caps=SYS_ADMIN | runtime_sock=none |
# verdict=confirmed|ruled_out|open_proof_gap | missing_proof=...
```

`NAMESPACE`、`POD`、`HOST`、`TOKEN`、`CLUSTER_ROLE`、`SA` 均为占位符；`HOST` 只填授权目标，`/api/v1/namespaces` 与 Kubelet `/pods` 的响应内容仅用于确认可达性，不外传业务数据。

## 失败模式与排障

| 现象 | 根因 | 直接修法 / 判定 |
|---|---|---|
| `kubectl auth can-i` 全为 no，但业务实际可用 | 用了另一份 kubeconfig/context，或 Pod 内 SA 与本地用户不同，或权限来自 impersonate | 先确认当前身份（`kubectl config current-context` / `kubectl auth whoami`），再在 Pod 内用 SA token 复核；不要用本地 no 覆盖集群结论 |
| `/version` 匿名 200 就报“API Server 未授权” | 版本与健康端点可能匿名可达，资源端点仍需认证 | 必须测 `/api/v1/namespaces` 或具体资源列表；401/403 时把“匿名读资源”判 `ruled_out`，只保留“版本暴露”观察 |
| 10250 `/pods` 返回 401/403 | kubelet 启用了认证/授权（可能匿名认证关闭或 webhook 拒绝） | 记 `ruled_out`（匿名读）；端口可达仅作暴露面记录；不要换用 exec/logs 端点绕过只读约束 |
| Kubelet `curl -k` 证书错误/空响应；10255 连接拒绝 | 自签证书、TLS 版本不匹配，或只读端口已关闭/被过滤 | 只读核验仅加 `-k`；连接拒绝按从测试点不可达记录；不要把不可达当“无风险” |
| `can-i create pods` 为 yes，但无法创建 privileged Pod | Pod Security Admission/准入 webhook 拦截了特权字段 | RBAC 权限 `confirmed`；逃逸前置 `open_proof_gap`，核对目标命名空间的 PSA 标签与实际生效策略，勿直接报逃逸 |
| etcd `/version` 200，`/v2/keys` 404/401 | v2 API 未启用，或 TLS 客户端证书/认证强制 | 判 `/version` 仅“HTTP 可达”；数据可读性 `open_proof_gap` 或 `ruled_out`；v3 需凭据，不在只读范围 |
| Pod 有 `hostPID: true` 但无法进入宿主命名空间 | 缺 `CAP_SYS_PTRACE`/`CAP_SYS_ADMIN`，或被 YAMA/UID 检查拦截 | hostPID 单独只记信息暴露；补查 capabilities 与 `privileged`，不要仅凭 hostPID 报“可逃逸” |
| 挂载了 `docker.sock` 但容器内无 docker CLI | 只有 socket，没有客户端；或路径为 containerd.sock | 可在隔离测试环境用 `curl --unix-socket` 只读 `/version` 验证；socket 可访问本身即 `confirmed` 配置边界，禁止创建容器验证 |
