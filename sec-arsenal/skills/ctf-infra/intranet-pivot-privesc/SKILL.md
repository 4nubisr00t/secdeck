---
name: intranet-pivot-privesc
description: 授权内网评估：主机信息收集、Linux/Windows提权核查、凭据配置审计、服务发现与隧道转发、AD权限关系
---

# 内网推进：主机画像、提权核查与隧道转发

## 适用边界
- 适用：授权内网评估中已获得一个立足点（低权 shell、普通域账号、单台主机），需要做主机信息收集、Linux/Windows 本地提权核查、凭据与配置文件审计、内网服务发现与合规隧道转发、AD 基础权限关系审计。
- 不适用：未授权的公网目标；只有单条命令的漏洞复现（交对应专项技能）。
- 纪律：只读枚举优先，提权与横向每一步留存命令与输出；隧道只经授权跳板，控制并发与流量，不批量拖取业务数据。

## 核心原理
- 推进顺序：立足点 → 主机画像 → 本地提权 / 凭据获取 → 内网可达面 → 域内权限关系，每一步都要有可复核的证据。
- 提权 = 发现「高权限上下文可被低权限输入影响」的配置面：SUID、capabilities、sudo、计划任务、服务路径、内核版本、令牌特权。
- 凭据的价值取决于它能在哪台主机、以什么权限登录；AD 的价值取决于从当前主体沿 ACL 边能走到哪些高价值对象。

## 判据表：主机信息收集

| 面 | Linux 命令 | Windows 命令 |
| --- | --- | --- |
| 身份 | `id; whoami; sudo -l` | `whoami /all; whoami /priv` |
| 系统 | `uname -a; cat /etc/os-release` | `systeminfo; wmic qfe list` |
| 网络 | `ip a; ss -tulpn; ip route` | `ipconfig /all; netstat -ano` |
| 进程 | `ps auxf` | `tasklist /v; Get-Process` |
| 服务/任务 | `systemctl list-units --type=service`；`crontab -l; ls -la /etc/cron*` | `sc query state= all`；`schtasks /query /fo LIST /v` |
| 容器 | `cat /proc/1/cgroup; ls -la /var/run/docker.sock` | `Get-Service docker; wsl -l -v` |
| 用户/组 | `cat /etc/passwd; getent group sudo` | `net user; net localgroup administrators` |
| 环境 | `env; cat ~/.bash_history` | `set; Get-ChildItem Env:` |

## 判据表：Linux 本地提权核查

| 面 | 命令 | 提权信号 |
| --- | --- | --- |
| SUID/SGID | `find / -perm -4000 -type f 2>/dev/null` | 命中 GTFOBins 可交互程序（find/vim/nmap/python 等） |
| Capabilities | `getcap -r / 2>/dev/null` | `cap_setuid`、`cap_setgid`、`cap_dac_read_search`、`cap_sys_admin`、`cap_sys_ptrace` |
| sudo | `sudo -l` | `NOPASSWD`、`(ALL) ALL`、通配符、`env_keep` 含 `LD_PRELOAD`、sudo 版本过旧 |
| 计划任务 | `ls -la /etc/cron*; cat /etc/crontab` | root 任务执行用户可写脚本、PATH 可劫持、通配符注入 |
| 服务与单元 | `systemctl list-unit-files; find /etc/systemd -writable` | 用户可写 unit 或 `ExecStart` 指向可写路径 |
| 敏感文件 | `ls -la /etc/passwd /etc/shadow /etc/ld.so.preload` | 可写即直接提权；`/etc/sudoers.d` 可写 |
| 内核 | `uname -r`；`linux-exploit-suggester` | 版本对应公开漏洞，需实际编译验证 |
| 凭据 | `grep -RInE 'password\|secret\|token' /var/www /opt /home 2>/dev/null` | 明文口令 + 可登录目标 |
| 容器 | `docker ps`、`ls -la /var/run/docker.sock` | 可访问 docker.sock 等同 root |

## 判据表：Windows 本地提权核查

| 面 | 命令 | 提权信号 |
| --- | --- | --- |
| 令牌特权 | `whoami /priv` | `SeImpersonate`、`SeDebug`、`SeBackup`、`SeRestore`、`SeTakeOwnership`、`SeLoadDriver` |
| 未引号服务路径 | `wmic service get name,pathname,startmode \| findstr /i auto` | 路径含空格且无引号、目录用户可写 |
| 服务 ACL | `accesschk.exe -uwcqv "Authenticated Users" * /accepteula` | `SERVICE_CHANGE_CONFIG`、`SERVICE_ALL_ACCESS` |
| 安装器 | `reg query HKLM\SOFTWARE\Policies\Microsoft\Windows\Installer /v AlwaysInstallElevated` | 两处均为 1 |
| 计划任务 | `schtasks /query /fo LIST /v` | 任务脚本或目录用户可写 |
| 目录权限 | `icacls "C:\Program Files\<app>"` | `(F)`/`(M)` 授予低权用户 |
| 凭据 | `cmdkey /list`；`reg query HKLM\...\Winlogon`；`vaultcmd /list` | 保存的凭据、`DefaultPassword` |
| 补丁 | `systeminfo`、`wmic qfe list` | 缺失补丁对应公开提权，需验证可复现 |
| 备份 | `whoami /priv` 含 `SeBackupPrivilege` | 可读 SAM/SYSTEM 或 `ntds.dit` |

## 判据表：凭据与配置文件审计

| 位置 | 命令 | 判据 |
| --- | --- | --- |
| 环境变量 | `env \| grep -iE 'pass\|token\|key'` | 明文凭据且进程可读 |
| 历史记录 | `~/.bash_history`、`ConsoleHost_history.txt` | 命令行中的口令、连接串 |
| 源码与配置 | `.env`、`config.php`、`web.config`、`appsettings.json`、`settings.py` | 数据库口令、API Key、签名密钥 |
| 版本库 | `find / -name .git 2>/dev/null`、`.git/config` | 远程地址含凭据、可克隆私有仓库 |
| SSH | `~/.ssh/id_rsa`、`authorized_keys`、`known_hosts` | 私钥可登录其他主机 |
| 云凭据 | `~/.aws/credentials`、实例元数据 | 有效 AK/SK 及权限范围 |
| 浏览器/客户端 | 配置目录中的 token、cookie 库 | 可复用会话且未过期 |

## 判据表：内网服务发现与隧道转发

| 阶段 | 命令 | 说明 |
| --- | --- | --- |
| 存活 | `nmap -sn <cidr>`、`fping -a -g <cidr> <cidr>`、`arp -a` | 先被动后主动，控制速率 |
| 端口 | `nmap -sT -Pn -p- --min-rate 500 <host>` | 经跳板用 connect 扫描 |
| 指纹 | `nmap -sV -sC -p <ports> <host>` | 版本、脚本结果归档 |
| 常见面 | 445/139、3389、5985/5986、22、3306/1433/6379/9200、6443/10250 | 逐个验证认证要求 |
| SSH 本地转发 | `ssh -L 8080:127.0.0.1:8080 <user>@<jump>` | 访问跳板侧内网服务 |
| SSH 动态 | `ssh -D 1080 -N <user>@<jump>`；`proxychains4 curl` | SOCKS 代理，仅授权流量 |
| SSH 远程 | `ssh -R 9001:127.0.0.1:22 <user>@<jump>` | 反向进入，需授权登记 |
| chisel | `chisel server -p 8080 --reverse`；`chisel client <jump>:8080 R:socks` | 无 SSH 时的替代通道 |
| 探测代理 | `nmap --proxies http://127.0.0.1:8080 -sT <host>` | 仅支持 HTTP 代理的 connect 扫描 |

合规要求：隧道入口与出口记录在案，使用独立端口与账号，任务结束关闭监听并删除临时文件。

## 判据表：AD 基础权限关系审计

| 检查项 | 命令 | 风险判据 |
| --- | --- | --- |
| 域信息 | `net group "Domain Admins" /domain`；`nltest /dclist:<domain>` | 管理员组成员与域控清单 |
| 采集 | `bloodhound-python -u <user> -p <pass> -d <domain> -ns <dc> -c all` | 生成可分析的关系图 |
| 可写 ACL | BloodHound 边：`GenericAll`、`GenericWrite`、`WriteDACL`、`WriteOwner`、`ForceChangePassword`、`AddMember` | 从当前主体可达高价值对象且无阻断 |
| 凭据可 roast | 用户 `DONT_REQ_PREAUTH`（AS-REP）、含 SPN（Kerberoast） | 弱口令可离线破解 |
| 委派 | `msDS-AllowedToActOnBehalfOfOtherIdentity`、`AllowedToDelegate` | 可冒充高权限用户访问服务 |
| DCSync | 主体拥有 `GetChanges` + `GetChangesAll` | 可导出域内哈希 |
| 会话 | `net sessions`、`query user`、BloodHound 登录会话 | 高权限会话所在主机 |

判据：路径每一跳都有具体 ACE 或属性支撑，且在测试域用工具验证可执行才算 `confirmed`；只存在可写属性但缺少后续利用链记 `open_proof_gap`。

## 工具与 KB 查表时机
- 开工前：`kb_search("linux privilege escalation suid capabilities")`、`kb_search("windows token privilege potato")`、`kb_search("bloodhound genericall abuse")`。
- 命中后 `kb_show(id)` 取完整命令、工具版本与注意事项。
- 协同与查表：SUID/capabilities/sudo/Windows 令牌/AD ACL/Kerberos 细分命令统一用 `kb_search(query)` + `kb_show(id)` 查表；命中容器/K8s 环境逃逸与 RBAC 审计 → `load_skill("cloud-k8s-audit")`；命中内网 Web 管理台 → `load_skill("web-recon")` 或 `load_skill("web-auth-session")`。
- 目录中无对应技能时用本表命令直接推进，不空转。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：主机本地提权与 AD 域关系两条线证据互不依赖、所需凭据不同；隧道搭建与内网服务枚举可独立成房间；多台主机分属不同网段时按主机/网段拆分。绑定 `skills=["intranet-pivot-privesc"]`，按房间追加对应专项技能。
- `subagent_fork`：同一主机「内核漏洞可提权」与「sudo 配置可提权」两条互斥假设；同一凭据「可横向」与「仅本地有效」；同一 ACL 路径「可到达 DA」与「存在阻断 ACE」。绑定 `skills=["intranet-pivot-privesc"]`。
- 分裂后父节点只汇总：主机清单、凭据表、隧道拓扑、每条结论三态与证据文件。

## 三态验收标准
- `confirmed`：提权后 `id`/`whoami` 显示更高权限并留存完整输出；凭据登录目标成功并执行只读命令；经隧道从跳板实测访问到内网服务并拿到响应；AD 路径在测试域用工具验证每一跳可执行。
- `ruled_out`：写明具体阻断——`sudo -l` 无 NOPASSWD、`getcap` 无危险能力、`whoami /priv` 无相关特权、服务 ACL 仅管理员可改、ACL 路径缺少某条边或被 Deny ACE 阻断、目标端口需认证且无凭据。
- `open_proof_gap`：缺交互式 shell、工具被 EDR 拦截、域控不可达、需要重启或破坏性操作才能验证 → 保留命令、输出与缺口说明，不静默丢弃。

## 常见误报排除
- SUID 二进制不在 GTFOBins 且无可控参数 → 非提权点。
- `sudo -l` 需要密码只说明未配置 NOPASSWD，不等于配置错误。
- 内核版本旧不等于存在可用 exploit → 需在隔离环境实际编译运行验证，避免破坏业务。
- `SeImpersonatePrivilege` 存在但无可用本地服务或受限令牌 → 记待验证。
- BloodHound 路径中某条边是继承的容器权限或不可滥用属性 → 需逐边核实。
- 内网端口开放不等于未授权访问 → 必须验证认证与返回数据。
- 可写 AD 属性但无后续利用链 → 只算加固项，不直接定为提权。

## 验证与完成清单
- [ ] 主机画像表：系统、补丁、用户、服务、网络、容器
- [ ] Linux/Windows 提权面逐项核查结果与原始输出
- [ ] 凭据清单：来源、类型、可登录目标、权限范围、验证结果
- [ ] 内网存活与端口清单，标注扫描时间与速率
- [ ] 隧道拓扑图与启停记录，任务结束已关闭监听
- [ ] AD 关系图与每条路径的逐跳证据
- [ ] 每条结论三态标注，证据文件归档
