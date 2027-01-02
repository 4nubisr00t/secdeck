---
id: pcap-volatility3-and-timeline-cheatsheet
title: "PCAP、Volatility 3 与事件时间线：tshark, TLS/JA3, Event ID, persistence"
category: 06-Forensics
subcategory: network-memory-timeline
granularity: matrix
summary: "tshark 协议层级/会话/HTTP 对象/DNS 隧道/JA3/TLS 解密速查，Volatility 3 Windows/Linux 插件与 Vol2 迁移，Windows 安全事件 ID 与 Linux/Windows 持久化清单"
prerequisites:
  - "持有只读的 pcap/pcapng、内存转储或导出的 EVTX/日志副本，先记录哈希与采集时间"
  - "已知抓包方向、是否包含 TLS 握手；内存镜像需匹配 Volatility 3 符号表与系统版本"
  - "分析环境具备 tshark、volatility3；Windows 日志查询使用管理员或可读 EVTX 的测试主机"
reliability: high
tags: [pcap, tshark, wireshark, tls, sslkeylogfile, ja3, dns-tunnel, volatility3, memory-forensics, event-id, windows-event-log, persistence, incident-response, timeline]
sources:
  - "hack-skills/skills/traffic-analysis-pcap/SKILL.md"
  - "hack-skills/skills/memory-forensics-volatility/SKILL.md"
  - "hack-skills/skills/memory-forensics-volatility/VOLATILITY_CHEATSHEET.md"
  - "hack-skills/skills/windows-privilege-escalation/SKILL.md"
  - "hack-skills/skills/linux-privilege-escalation/SKILL.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

取证时先锁定“有什么证据、覆盖到哪里”，再下结论。以下字段与插件名以当前稳定版 Wireshark/tshark 与 Volatility 3 为准；旧版字段缺失时标为 `open_proof_gap`，不要用旧教程硬套。

**1. tshark / PCAP 速查（`CAP` 为 capture.pcapng，`OUT` 为隔离输出目录）**

| 目的 | 命令 / 字段 | 版本差异与边界 |
|---|---|---|
| 文件完整性/修复 | `capinfos "$CAP"`；`pcapfix broken.pcap -o fixed.pcap`；`editcap -F pcap in.pcapng out.pcap` | 先看封装、snaplen、时间范围；修复件与原件的哈希都要记录 |
| 协议分层 | `tshark -r "$CAP" -q -z io,phs` | 只说明抓到的流，不说明未抓到/被过滤的流 |
| TCP/UDP 会话 | `tshark -r "$CAP" -q -z conv,tcp`；`-z conv,udp`；`-z endpoints,ip` | 高流量下先按会话聚合；端口/主机排行看异常外联与数据量 |
| HTTP 对象导出 | `mkdir -p "$OUT/http" && tshark -r "$CAP" --export-objects http,"$OUT/http"` | 仅导出已解码为 HTTP 的对象；TLS 必须先解密；重名会覆盖，先清空隔离目录 |
| HTTP 请求清单 | `tshark -r "$CAP" -Y 'http.request' -T fields -E header=y -E separator=, -e frame.number -e http.host -e http.request.method -e http.request.uri` | HTTPS 未解密时 `http.*` 不会出现；HTTP/2/3 可能需要额外解码 |
| POST 载荷 | `tshark -r "$CAP" -Y 'http.request.method=="POST"' -T fields -e frame.number -e http.host -e http.request.uri -e http.file_data` | `http.file_data` 可能是分块/压缩/二进制；按 Content-Encoding 再处理 |
| 跟随流 | `tshark -r "$CAP" -q -z follow,tcp,ascii,0` | 0 是 TCP stream index，不是包号；先 `-z conv,tcp` 找索引；二进制用 `hex` |
| DNS 基线 | `tshark -r "$CAP" -q -z dns,tree`；`-Y 'dns.flags.response==0' -T fields -e frame.time_epoch -e ip.src -e dns.qry.name -e dns.qry.type` | `dns.qry.type` 数值：1=A、16=TXT、28=AAAA、5=CNAME；响应者方向要另看 |
| DNS 隧道线索 | `-Y 'dns.flags.response==0 && dns.qry.name.len > 50'`；`-Y 'dns.qry.type==16'`；按同一父域聚合子域熵值与 NXDOMAIN 比例 | 长域名/TXT 也可能是 CDN、遥测、验证服务；需要时间窗、单主机频次、唯一子域数与载荷可解码性共同支持 |
| TLS 握手 / SNI | `-Y 'tls.handshake.type==1' -T fields -e frame.number -e ip.src -e tcp.dstport -e tls.handshake.extensions_server_name` | type 1=ClientHello、2=ServerHello、11=Certificate；加密 ClientHello/ECH 可隐藏 SNI |
| JA3/JA3S/JA4 | `-e tls.handshake.ja3 -e tls.handshake.ja3_full -e tls.handshake.ja3s -e tls.handshake.ja4` | JA3 字段自 Wireshark 3.6+；JA4 自 4.2+；JA3 是 ClientHello 字段的 MD5 指纹，不是身份认证 |
| 凭据线索 | `tshark -r "$CAP" -q -z credentials`；`-Y 'http.authbasic'` | 仅解出协议自带明文/Basic 等；NTLM/Kerberos 需另行解析，不要盲扫隐私数据 |
| 时间序列统计 | `tshark -r "$CAP" -q -z io,stat,1`；`-z expert` | 1 秒桶可看抖动/信标；专家项是提示不是定性结论 |
| TCP 重组/异常 | `-Y 'tcp.analysis.retransmission'`；`-Y 'tcp.flags.syn==1 && tcp.flags.ack==0'` | 丢包/重传会影响应用层解析；重传不等于攻击 |

**2. TLS 解密路线与硬前提**

| 路线 | 配置/命令 | 必须满足 | 不适用/失败表现 |
|---|---|---|---|
| `SSLKEYLOGFILE` | 客户端启动前 `export SSLKEYLOGFILE="$PWD/keys.log"`（PowerShell：`$env:SSLKEYLOGFILE="$PWD\keys.log"`）；再读包：`tshark -r "$CAP" -o tls.keylog_file:keys.log -Y 'http.request' -T fields -e http.host -e http.request.uri` | 客户端支持并实际写出密钥日志；抓包包含完整握手与同一会话；客户端随机数/秘密匹配 | 客户端闭源/不支持、在设置变量前已启动、会话在抓包前建立；仍显示 `tls.app_data` 无 `http.*` |
| RSA 私钥（仅静态 RSA 密钥交换） | GUI：Preferences → Protocols → TLS → RSA keys list；tshark UAT：`tshark -r "$CAP" -o tls.keys_list:"SERVER_IP,443,http,server.key" -Y 'http.request' -T fields -e http.host -e http.request.uri` | 服务端证书对应的私钥；ServerHello 选择 `TLS_RSA_*`；握手与加密记录都在包内 | ECDHE/DHE、TLS 1.3、会话恢复等前向保密场景不能用服务器私钥解；只有证书没有私钥也不行 |
| 仅拿到 TLS 密文 | 不解密，仅分析 SNI、证书、JA3、包长/时序、DNS/QUIC 元数据 | 可做资产和轮廓关联 | 不能恢复 HTTP 路径/请求体；结论只能是流量元数据级 |

**3. Volatility 3：Windows 核心插件与 Vol2→Vol3 迁移**

| 目的 | Volatility 2 | Volatility 3（当前命令） | 关键约束 |
|---|---|---|---|
| 系统/镜像信息 | `imageinfo` | `windows.info`；镜像横幅 `banners.Banners` | Vol3 自动按符号表识别；旧 profile 名不再需要 |
| 进程枚举 | `pslist` / `psscan` / `pstree` | `windows.pslist` / `windows.psscan` / `windows.pstree` | `psscan` 可捞已退出/隐藏项；与 `pslist` 差异不能单独证明 DKOM |
| 命令行/环境 | `cmdline` / `envars` | `windows.cmdline` / `windows.envars` | `cmdline` 是进程启动参数；不是 cmd.exe 键入历史 |
| 控制台/历史 | `cmdscan` / `consoles` | `windows.cmdscan` / `windows.consoles` | 插件与内核版本相关；`cmdscan` 捕获历史，`consoles` 为缓冲区内容；旧资料把它写成 `cmdline` 是混淆 |
| DLL/隐藏模块 | `dlllist` / `ldrmodules` | `windows.dlllist` / `windows.ldrmodules` | `ldrmodules` 全 False 提示未链接模块；JIT/反射加载需结合 VAD/文件验证 |
| 注入/异常内存 | `malfind` / `vadinfo` | `windows.malfind` / `windows.vadinfo` | RWX 或无文件 backing 是线索，.NET/JIT/加壳软件会误报 |
| 进程内存转储 | `memdump -p PID` | `windows.memmap --dump --pid PID` | 输出为进程地址空间镜像，不是单个可执行文件 |
| 网络 | `netscan`（Vista+） | `windows.netscan`；`windows.netstat` | 时间点快照；不保证残留所有已关闭连接 |
| 文件/文件转储 | `filescan` / `dumpfiles -Q OFFSET` | `windows.filescan` / `windows.dumpfiles --virtaddr ADDR` | `--virtaddr` 用 filescan 输出地址；先确认地址对应目标对象 |
| 凭据 | `hashdump` / `lsadump` / `cachedump` | `windows.hashdump` / `windows.lsadump` / `windows.cachedump` | 依赖相关 hive 页仍在镜像；结果敏感，按最小化原则保管 |
| 注册表 | `hivelist` / `printkey` / `userassist` | `windows.registry.hivelist` / `windows.registry.printkey --key "PATH"` / `windows.registry.userassist` | 路径大小写不敏感；需要先定位 hive；`--key` 参数带引号 |
| 服务/计划任务 | `svcscan` / 计划任务外部解析 | `windows.svclist` / `windows.scheduled_tasks` | 结合 7045/4697 与磁盘文件时间线验证 |
| 时间线 | `timeliner` | `timeliner.Timeliner` | 受插件覆盖范围限制；时间戳需统一到 UTC 并保留来源 |

**4. Volatility 3：Linux 核心插件与迁移**

| 目的 | Vol2 旧名 | Vol3 当前命令 | 关键约束 |
|---|---|---|---|
| 进程/树 | `linux_pslist` / `linux_pstree` | `linux.pslist` / `linux.pstree` | 需要匹配内核的 ISF 符号；内核版本不符会报符号错误 |
| 进程参数/辅助 | `linux_psaux` | `linux.psaux` / `linux.envars` | 进程名可被改写；与 `pslist`/`psscan` 交叉 |
| 网络套接字 | `linux_netstat` | `linux.sockstat`；也可看 `linux.sockscan` | 命名空间/内核结构差异会影响输出；只作内存快照 |
| Shell 历史 | `linux_bash` | `linux.bash` | 只覆盖仍驻留的 bash 历史缓冲；不是磁盘 `.bash_history` 的替代 |
| 加载模块 | `linux_lsmod` | `linux.lsmod`；`linux.check_modules` | 隐藏模块对比需结合 `/proc/modules` 与内核链表 |
| 注入/ELF | `linux_malfind` / `linux_find_file` | `linux.malfind` / `linux.elfs` | ELF 枚举不是执行证明；先看映射权限与路径 |
| 钩子/rootkit | `linux_check_syscall` / `linux_check_afinfo` | `linux.check_syscall` / `linux.check_afinfo` | 现代内核符号与钩子位置变化；无异常不等于无 rootkit |
| TTY 钩子 | `linux_check_tty` | `linux.tty_check` | 只覆盖相关结构；结合 `linux.check_creds`、`linux.check_idt` |
| 挂载/打开文件 | `linux_mount` / `linux_lsof` | `linux.mountinfo` / `linux.lsof` | 需要对应内核符号；容器命名空间要单独核对 |

**5. Windows 安全事件 ID（Security 日志，除注明外）**

| Event ID | 含义 | 关键字段 / 判据 | 常见盲点 |
|---|---|---|---|
| 4624 | 成功登录 | `TargetUserName`、`LogonType`、`IpAddress`、`WorkstationName`、`LogonProcessName`、`AuthenticationPackageName`、`TargetLogonId`；类型 2=交互、3=网络、4=批处理、5=服务、7=解锁、8=网络明文、9=NewCredentials、10=远程交互(RDP)、11=缓存交互 | 类型 3 服务账号/共享访问量极大；需与 4688、4672、来源 IP 关联；`SYSTEM`/机器账号是正常噪声 |
| 4625 | 登录失败 | `TargetUserName`、`Status`/`SubStatus`、`LogonType`、`IpAddress`；例如 `0xC0000064`=用户不存在、`0xC000006A`=密码错误、`0xC000006D`=登录失败、`0xC0000234`=账户锁定、`0xC0000072`=账户禁用 | 可能被审计策略关闭；爆破与误输密码要看时间窗/源 IP/用户名分布，不能凭单条定性 |
| 4688 | 新进程创建 | `NewProcessName`、`ParentProcessName`、`CommandLine`、`SubjectUserName`、`TokenElevationType`、`MandatoryLabel` | **必须启用进程创建审核且勾选命令行记录**；否则 `CommandLine` 为空；Windows 旧版/Sysmon 1 是补充 |
| 4720 | 用户账户创建 | `TargetUserName`、`TargetSid`、`SubjectUserName`、`TargetDomainName` | 不等于提权或后门；与 4722(启用)、4738(修改)、4728/4732/4756(加组) 串起来看 |
| 4732 | 成员加入本地安全组 | `TargetUserName`（组）、`MemberName`/`MemberSid`、`SubjectUserName`；本地组专用 | 域全局组是 4728、通用组是 4756；加入 Administrators 才是高价值 |
| 7045 | 新服务安装 | **System 日志**；`ServiceName`、`ImagePath`、`ServiceType`、`StartType`、`AccountName` | 不是 Security 日志；Security 日志中的 4697 需开启“审核安全系统扩展”；服务文件名/路径可伪装 |
| 1102 | 安全审计日志被清除 | `SubjectUserName`、`SubjectDomainName`、`SubjectLogonId`、`SubjectUserSid` | 单独表示日志被清空，不表示谁入侵；与 System 日志 104、1100 及早期活动对齐；可被合法运维触发 |

**6. 持久化位置与核对命令**

| 平台 | 位置/机制 | 只读核对 |
|---|---|---|
| Windows | `HKCU/HKLM\Software\Microsoft\Windows\CurrentVersion\Run`、`RunOnce`（含 `WOW6432Node`） | `reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run"`；`Get-ItemProperty` 看值名与数据 |
| Windows | 服务：`HKLM\SYSTEM\CurrentControlSet\Services\<name>` 的 `ImagePath`/`ServiceDll` | `sc query`；`reg query`；关联 7045/4697 与文件时间 |
| Windows | 计划任务：`%SystemRoot%\System32\Tasks`、`TaskCache\Tree` | `schtasks /query /fo LIST /v`；关注 SYSTEM 权限、非常规目录脚本 |
| Windows | 启动目录：用户 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`；机器 `%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp` | `Get-ChildItem` 列快捷方式/脚本，解析 `.lnk` 目标 |
| Windows | Winlogon `Shell`/`Userinit`/`Notify`、`AppInit_DLLs`、IFEO `Debugger` | `reg query "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"`；对照基线 |
| Windows | WMI 永久事件订阅 `root\subscription`、BITS 任务、GPO 登录/启动脚本 | `Get-WmiObject -Namespace root\subscription -Class __EventFilter`；`bitsadmin /list /allusers`；检查 GPO Scripts 目录 |
| Windows | IIS/Web 应用：`applicationHost.config` 的 modules/handlers、站点目录 webshell | 核对最近改动、异常 `.aspx/.ashx`、模块 DLL 路径与签名 |
| Linux | Cron：`/etc/crontab`、`/etc/cron.d/*`、`/etc/cron.{hourly,daily,weekly,monthly}`、`/var/spool/cron/*` | `crontab -l`；`ls -l /etc/cron.*`；关注 `curl\|sh`、base64、非常规用户 |
| Linux | systemd 系统/用户单元与 timer：`/etc/systemd/system`、`/lib/systemd/system`、`~/.config/systemd/user`、`*.d/*.conf` | `systemctl list-unit-files --state=enabled`；`systemctl list-timers --all`；查 `ExecStart`/`ExecStartPre` |
| Linux | Shell 启动文件：`/etc/profile`、`/etc/profile.d/*`、`/etc/bash.bashrc`、`~/.bashrc`、`~/.profile` | 关注导出变量、后台命令、`LD_PRELOAD`、`curl`/`wget` 管道 |
| Linux | SSH：`~/.ssh/authorized_keys`、`/root/.ssh/authorized_keys`、`/etc/ssh/sshd_config`、`AuthorizedKeysCommand` | `find / -name authorized_keys`；核对 key 注释、强制命令、端口转发配置 |
| Linux | 动态链接/内核模块：`/etc/ld.so.preload`、`/etc/ld.so.conf.d/*`、`/etc/modules-load.d/*`、`/etc/modules` | `cat /etc/ld.so.preload`；`lsmod`；`modinfo`；无文件/时间戳异常的 `.so` 重点看 |
| Linux | 账户/权限持久化：`/etc/passwd` UID 0、`/etc/sudoers*`、SUID/SGID、capabilities | `awk -F: '$3==0{print}' /etc/passwd`；`find / -perm -4000 -type f -xdev 2>/dev/null`；`getcap -r / 2>/dev/null` |
| Linux | 初始化/Web 持久化：`/etc/rc.local`、`/etc/init.d/*`、`/etc/rc*.d/*`、Web 根目录与应用用户任务 | `systemctl status`；查看 `ps` 父进程；检查 webshell、上传目录、应用用户 crontab |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **TLS 解密是前提工程，不是分析后的补丁。** `SSLKEYLOGFILE` 必须在客户端建立会话前设置，且日志必须和抓包中的 ClientHello 会话匹配；抓包缺失完整握手、使用会话恢复或客户端不支持导出，都会让解密失败。TLS 1.3 和 ECDHE/DHE 的 ServerHello 之后密钥不可由服务器私钥推出；RSA 私钥路线只对静态 RSA 密钥交换有效，且需要完整证书对应私钥。抓到的是密文时，只能确认 SNI、证书、JA3、流量形状，不能确认 HTTP 内容。
- **JA3 是轮廓特征，不是设备身份。** 不同客户端/代理/中间盒可出现相同 JA3，客户端版本升级或随机扩展顺序会改变指纹；加密 ClientHello/ECH 会削弱 SNI/JA3 可见性。应把 JA3 与 SNI、目的 IP、时间、User-Agent（解密后）联合使用，不凭一个哈希判定恶意软件。
- **DNS 隧道检测需要“基线与载荷”双证据。** 长查询名、高熵标签、TXT/AAAA 偏多、唯一子域数高、NXDOMAIN 比例高、固定间隔和单主机集中度只是线索；CDN/遥测/广告也可满足若干指标。要按父域和主机分组做时间序列，并检查响应是否携带可逆编码载荷；DoH/DoT/DoQ 不会以明文 DNS 出现在抓包里。
- **Volatility 的版本匹配决定输出可信度。** Vol3 不再用 Vol2 的 profile；Windows 需要匹配构建号的符号表，Linux 需要匹配内核的 ISF 符号表。符号不匹配、插件异常、页面换出/缺失会让插件输出为空或不完整，此时结论是 `open_proof_gap`，不是“进程不存在”。`pslist` 与 `psscan` 差异、`malfind` 的 RWX、`ldrmodules` 的未链接项都只是线索，必须与文件/VAD/网络/时间线互证。
- **事件日志有审计策略前置。** 4688 的命令行必须开启对应审核项；4624/4625 受登录审核策略控制；7045 在 System 日志，不等同于 Security 的 4697；1102 是日志被清空的记录，既可能是攻击者反取证，也可能是合法轮转。事件时间统一为 UTC，关联 `TargetLogonId`、PID、账户 SID 与源 IP，避免把服务账号噪声当成攻击。
- **持久化位置不是清单打完就结束。** 攻击者可利用服务 DLL、WMI 订阅、计划任务、SSH key、系统级 systemd timer、`LD_PRELOAD`、SUID/capabilities 等多种机制；文件时间戳可被改写，内存中的服务/网络可能比磁盘更早暴露。要保存修改前基线，逐项区分“存在但正常”“异常修改”“有加载/执行链”；Web 目录 webshell 与数据库计划任务也属于持久化面。
- **三态判定：** `confirmed`＝解密后的 HTTP 对象可复现、事件 XML 的账户/时间/进程链闭合且与独立日志一致、内存插件产物与磁盘/网络证据交叉吻合；`ruled_out`＝已知审计/抓包/符号覆盖完整且目标证据在该范围内不存在；`open_proof_gap`＝密钥缺失、握手截断、日志轮转/清除、符号不匹配、插件报错或只拿到元数据。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```bash
# 流量：先概览，再导出与检索；不要对生产网络做主动探测
CAP=capture.pcapng; OUT=./forensics_out; mkdir -p "$OUT/http"
capinfos "$CAP"; tshark -r "$CAP" -q -z io,phs; tshark -r "$CAP" -q -z conv,tcp; tshark -r "$CAP" -q -z endpoints,ip
tshark -r "$CAP" --export-objects http,"$OUT/http"
tshark -r "$CAP" -Y 'http.request' -T fields -E header=y -E separator=, -e frame.number -e http.host -e http.request.method -e http.request.uri > "$OUT/http_requests.csv"
tshark -r "$CAP" -Y 'http.request.method=="POST"' -T fields -e frame.number -e http.host -e http.request.uri -e http.file_data > "$OUT/http_posts.tsv"
```

```bash
# TLS：有密钥日志时先解 TLS，再按 HTTP/2 或跟随流复核；无日志则只做元数据关联
tshark -r "$CAP" -Y 'tls.handshake.type==1' -T fields -E header=y -E separator=, -e frame.number -e ip.src -e tcp.dstport -e tls.handshake.extensions_server_name -e tls.handshake.ja3 -e tls.handshake.ja3_full > "$OUT/ja3.csv"
tshark -r "$CAP" -o tls.keylog_file:keys.log -Y 'http.request' -T fields -e frame.number -e http.host -e http.request.uri > "$OUT/decrypted_http.tsv"
tshark -r "$CAP" -o tls.keylog_file:keys.log -q -z follow,tls,ascii,0
# RSA 私钥仅适用于静态 RSA 密钥交换；GUI 的 TLS → RSA keys list 等价于 tls.keys_list UAT（先用 tshark -G defaultprefs 核对本机语法）
# tshark -r "$CAP" -o tls.keys_list:"SERVER_IP,443,http,server.key" -Y 'http.request' -T fields -e http.host -e http.request.uri
```

```bash
# DNS 隧道初筛：输出按主机/父域聚合，再人工看时间间隔与响应内容
tshark -r "$CAP" -Y 'dns.flags.response==0' -T fields -e frame.time_epoch -e ip.src -e dns.qry.name -e dns.qry.type > "$OUT/dns_queries.tsv"
tshark -r "$CAP" -Y 'dns.qry.type==16' -T fields -e frame.time_epoch -e ip.src -e dns.qry.name -e dns.txt > "$OUT/dns_txt.tsv"
tshark -r "$CAP" -q -z dns,tree
awk -F '\t' '{n=split($3,a,"."); p=a[n-1]"."a[n]; c[p]++} END{for(k in c) print c[k],k}' "$OUT/dns_queries.tsv" | sort -nr | head -30
tshark -r "$CAP" -Y 'dns.qry.name.len > 50 || dns.qry.type==16' -T fields -e frame.time_epoch -e ip.src -e dns.qry.name -e dns.qry.type
```

```bash
# Volatility 3：Windows 与 Linux 最小排查链；输出到独立目录，先不要覆盖镜像
for p in windows.info windows.pslist windows.psscan windows.pstree windows.cmdline windows.netscan windows.malfind; do vol -f mem.raw "$p"; done
vol -f mem.raw windows.filescan | grep -Ei 'suspicious|flag|secret|\.exe$'
vol -f mem.raw windows.dumpfiles --virtaddr 0xADDR; vol -f mem.raw windows.memmap --dump --pid PID
vol -f mem.raw windows.hashdump; vol -f mem.raw windows.registry.printkey --key "Software\Microsoft\Windows\CurrentVersion\Run"; vol -f mem.raw timeliner.Timeliner
for p in linux.pslist linux.pstree linux.bash linux.sockstat linux.elfs linux.malfind; do vol -f mem.lime "$p"; done
vol -f mem.lime linux.check_syscall; vol -f mem.lime linux.check_afinfo; vol -f mem.lime linux.tty_check
```

```powershell
# Windows 时间线：Security 与 System 分开查；7045 不在 Security 日志
$since = (Get-Date).AddDays(-2)
Get-WinEvent -FilterHashtable @{LogName='Security'; Id=@(4624,4625,4688,4720,4732,1102); StartTime=$since} |
  Select-Object TimeCreated, Id, ProviderName, @{n='Xml';e={$_.ToXml()}} |
  Export-Clixml .\security_events.xml
Get-WinEvent -FilterHashtable @{LogName='System'; Id=7045; StartTime=$since} |
  Select-Object TimeCreated, Id, ProviderName, Message |
  Export-Clixml .\system_7045.xml
```

```bash
# Linux 时间线：journal 与登录/文件时间并排；auditd 可用 ausearch 补充
journalctl --since '2026-01-01 00:00:00' --until '2026-01-02 00:00:00' -o short-iso --no-pager
last -Fai | head -50
stat -c '%y %n' /etc/cron.d/* /etc/systemd/system/*.service 2>/dev/null
# ausearch -i -ts 01/01/2026 00:00:00 -te 01/02/2026 00:00:00
```

- **复核记录模板：** 每条结论写 `时间(UTC) + 证据来源(文件/包号/事件RecordId/插件输出行) + 原始值 + 解释 + 三态`。若 `tshark` 导出为空，先加 `-Y 'tls.handshake.type==1'` 看握手是否缺失，再用 `capinfos` 核对时间/snaplen；若 Volatility 报符号错误，先换匹配的 ISF/符号表，不要把空表当 `ruled_out`。
