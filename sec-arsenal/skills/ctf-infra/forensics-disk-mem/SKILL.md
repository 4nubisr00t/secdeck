---
name: forensics-disk-mem
description: 流量、内存、磁盘与日志取证：PCAP/HTTP/TLS 提取、进程与文件对象、时间线重建、隐蔽持久化痕迹排查
---

# 流量、内存与磁盘取证

## 适用边界
- 适用：应急响应与 CTF 取证——PCAP 流量提取、内存镜像进程与命令行分析、磁盘镜像与日志时间线重建、隐蔽持久化痕迹排查；输入是镜像、抓包或日志文件。
- 不适用：纯恶意样本静态逆向（另立专项）；只有口述没有镜像或日志时只给采集清单，不下结论。
- 前置：记录每个证据文件的 `sha256sum`，分析在副本上进行，原件只读。

## 核心原理
- 取证顺序：保全（哈希）→ 提取 → 关联 → 时间线 → 可复现结论；每条结论都要带来源（文件、偏移、时间戳、进程 ID）。
- 三类证据互相印证：流量说明「发生了什么通信」，内存说明「当时运行了什么」，磁盘/日志说明「留下了什么、何时留下」。
- 时间线统一时区，注意镜像时钟漂移与文件系统时间戳精度差异；异常项存在不等于恶意，需行为证据。

## 判据表：流量取证（PCAP）

| 面 | 命令 | 产出 / 判据 |
| --- | --- | --- |
| 概览 | `capinfos capture.pcap`；`tshark -r capture.pcap -q -z io,phs` | 时间范围、协议分层、包数 |
| 会话 | `tshark -r capture.pcap -q -z conv,tcp`；`-z endpoints,ip` | 内外网通信对、流量大户 |
| HTTP 请求 | `tshark -r c.pcap -Y "http.request" -T fields -e http.host -e http.request.uri -e http.user_agent` | 可疑 URL、下载行为 |
| HTTP 对象 | `tshark -r c.pcap --export-objects http,outdir` | 还原的文件，算哈希比对 |
| 流跟踪 | `tshark -r c.pcap -q -z follow,tcp,ascii,0` | 明文凭据、命令交互 |
| DNS | `tshark -r c.pcap -Y dns -T fields -e dns.qry.name -e dns.a` | 长随机域名、TXT 高频、异常子域 |
| TLS 元数据 | `tshark -r c.pcap -Y "tls.handshake.type==1" -T fields -e tls.handshake.extensions_server_name` | SNI、证书主体、JA3 指纹 |
| 端口扫描 | `tshark -r c.pcap -Y "tcp.flags.syn==1 and tcp.flags.ack==0" -T fields -e ip.dst -e tcp.dstport \| sort \| uniq -c` | 单源多端口或单端口多源 |
| 异常协议 | 非标端口承载 HTTP、`tcp.port==4444`、ICMP 大载荷 | 隧道/后门通信特征 |
| 文件还原 | `foremost -i capture.pcap -o out`；`binwalk -e capture.pcap` | 提取嵌入文件 |

TLS 解密：客户端有 `SSLKEYLOGFILE` 时用 `tshark -o tls.keylog_file:keys.log`；RSA 套件且有服务器私钥时用 `-o tls.keys_list:"<ip>,<port>,http,server.key"`。只有加密流量且无密钥 → 记 `open_proof_gap`，不要猜内容。

## 判据表：内存镜像取证

| 面 | 命令（Volatility 3） | 判据 |
| --- | --- | --- |
| 镜像信息 | `vol -f mem.raw windows.info` 或 `linux.pslist` 前先 `banners` | 系统版本、符号是否可用 |
| 进程列表 | `windows.pslist`、`windows.psscan` | psscan 出现 pslist 没有的进程 = 隐藏/已退出候选 |
| 进程树 | `windows.pstree`、`linux.pstree` | 父进程异常（如 `services.exe` 拉起 `powershell`） |
| 命令行 | `windows.cmdline`、`linux.bash` | 明文口令、下载命令、脚本参数 |
| 网络连接 | `windows.netscan`、`linux.sockstat` | 外联 IP、监听端口与进程对应 |
| 文件对象 | `windows.filescan`；`windows.dumpfiles --virtaddr <addr>` | 内存中的可执行文件、配置 |
| 恶意注入 | `windows.malfind` | 可疑内存区段（RWX、无模块映射） |
| 服务与驱动 | `windows.svcscan`；`linux.lsmod` | 异常服务、未签名驱动 |
| 环境变量 | `windows.envars`、`linux.envars` | 进程环境中的凭据 |
| 注册表 | `windows.registry.printkey --key "Software\Microsoft\Windows\CurrentVersion\Run"` | 自启动项 |
| 哈希转储 | `windows.hashdump`、`windows.lsadump` | 本地账号哈希（需符号） |
| 关键词 | `strings -el mem.raw \| grep -iE 'password\|token\|flag'` | 仅作线索，需上下文佐证 |

Linux 内存补充：`linux.pslist`、`linux.bash`、`linux.lsof`、`linux.mountinfo`、`linux.check_syscall`、`linux.elfs`；`bulk_extractor -o out mem.raw` 做批量特征提取。

## 判据表：磁盘与日志时间线

| 面 | 命令 | 判据 |
| --- | --- | --- |
| 镜像制作 | `dd if=/dev/sda of=disk.img bs=4M conv=noerror,sync`；`ewfacquire` | 前后哈希一致 |
| 分区 | `mmls disk.img` | 分区起始扇区与文件系统类型 |
| 文件列表 | `fls -r -o <offset> disk.img` | 删除项、时间戳、inode |
| 提取文件 | `icat -o <offset> disk.img <inode> > out` | 按 inode 还原内容 |
| 批量恢复 | `tsk_recover -o <offset> disk.img outdir` | 未分配空间文件 |
| 只读挂载 | `mount -o ro,loop,offset=$((2048*512)) disk.img /mnt/ev` | 避免写回证据 |
| 删除恢复 | `extundelete`、`photorec`、`foremost` | 按文件头恢复 |
| Windows 事件 | `EvtxECmd`、`chainsaw hunt`、`python-evtx` | 4624/4625/4688/4720/7045/1102 |
| Linux 日志 | `/var/log/auth.log`、`secure`、`wtmp`、`journalctl --file` | 登录、提权、服务启停 |
| 时间线 | `log2timeline.py timeline.plaso disk.img`；`psort.py -o l2tcsv timeline.plaso -w timeline.csv` | 多源事件按时间排序 |
| 时间线复核 | `mactime -b bodyfile -d` | 与日志时间交叉验证 |

Windows 关键事件：4624 登录成功（看登录类型 3/10）、4625 失败、4688 进程创建、4720 新建用户、7045 新服务、1102 日志被清空。时区统一为 UTC 再比对。

## 判据表：隐蔽持久化痕迹

| 平台 | 位置 | 检查命令 / 判据 |
| --- | --- | --- |
| Windows | Run/RunOnce | 注册表 `...\CurrentVersion\Run` 指向可执行文件 |
| Windows | 服务 | 7045 事件 + `sc qc` 二进制路径异常 |
| Windows | 计划任务 | `schtasks /query /fo LIST /v`、任务 XML |
| Windows | WMI 订阅 | `Get-WmiObject -Namespace root\Subscription -Class __EventFilter` |
| Windows | 启动目录/IFEO | Startup 文件夹、`Image File Execution Options` Debugger 值 |
| Windows | Winlogon/AppInit | `Shell`、`Userinit`、`AppInit_DLLs` 被改写 |
| Windows | ADS | `dir /r` 查看 `:Zone.Identifier` 之外的隐藏流 |
| Linux | systemd | `/etc/systemd/system` 新增 unit、`ExecStart` 指向 /tmp |
| Linux | cron/at | `/etc/cron*`、`/var/spool/cron`、`atq` |
| Linux | 账户与密钥 | `~/.ssh/authorized_keys` 新增、`/etc/passwd` 新增 UID 0 |
| Linux | 动态链接 | `/etc/ld.so.preload`、`~/.bashrc` 注入 |
| Linux | 内核模块 | `lsmod`、`/lib/modules` 与已知基线比对 |

## 工具与 KB 查表时机
- 开工前：`kb_search("volatility psscan hidden process")`、`kb_search("tshark export http objects")`、`kb_search("tls keylog decrypt")`。
- 命中后 `kb_show(id)` 取插件名、参数与版本差异（Vol2 与 Vol3 插件命名不同）。
- 协同与查表：内存插件/协议细节统一通过 `kb_search(query)` + `kb_show(id)` 查表；解出可疑二进制样本需要静态逆向分析 → `load_skill("binary-re-static")`；解出多层归档/隐写附件 → `load_skill("misc-encoding-archive")`。
- 镜像系统版本未知时先跑 `banners`，符号缺失则换 Vol2 或下载符号表。

## 领域自然分裂点
- `subagent_spawn(board_scope="new", ...)`：PCAP、内存、磁盘三类镜像各自独立且证据互不依赖；一个磁盘镜像含多台主机或多个分区需并行；或流量侧与主机侧需同时推进。绑定 `skills=["forensics-disk-mem"]`，按房间追加专项技能。
- `subagent_fork`：同一可疑进程「恶意」与「合法运维」两种解读；同一外联「C2」与「正常更新」；同一删除文件「可恢复」与「已被覆盖」。绑定 `skills=["forensics-disk-mem"]`。
- 分裂后父节点统一时间线，合并各房间的哈希、偏移与结论三态。

## 三态验收标准
- `confirmed`：从镜像恢复出完整可执行文件、明文凭据或外传数据，并用哈希、路径、时间戳三要素交叉验证；隐藏进程同时被 `psscan` 与 `malfind` 佐证；外联行为在流量与主机侧同时出现。
- `ruled_out`：写明具体输出——`fls` 无该项、`pslist` 与 `psscan` 一致、日志该时段无 4624、`strings` 命中仅为缓存残留。
- `open_proof_gap`：镜像不完整、加密流量无密钥、缺少符号表、时间戳被篡改 → 保留命令、输出与缺口说明，不静默丢弃。

## 常见误报排除
- `strings` 命中关键词不等于存在对应行为 → 需进程/文件/时间上下文。
- `psscan` 中的已退出进程不是隐藏进程 → 与 `pslist` 和创建时间对照。
- 时区未统一导致时间线错位 → 全部转 UTC 再排序。
- 删除文件 inode 残留不等于内容可恢复 → `icat` 验证实际内容。
- 日志被清空不等于无事件 → 查 1102 与备份/转发日志。
- 非标端口（如 4444）不等于后门 → 需协议内容与进程对应。
- 回收站、缩略图缓存中的文件是用户行为残留，不等于攻击痕迹。

## 验证与完成清单
- [ ] 证据清单：文件、sha256、采集时间、来源主机
- [ ] 流量：会话表、HTTP 对象、DNS 异常、TLS 元数据或解密结果
- [ ] 内存：进程/命令行/网络/文件对象/注入区段与隐藏进程判断
- [ ] 磁盘：分区、文件列表、删除恢复、日志关键事件
- [ ] 统一 UTC 时间线，标注来源文件与偏移
- [ ] 持久化项逐条列出，标注证据与判定
- [ ] 每条结论三态标注，证据文件归档
