---
name: binary-re-static
description: 逆向分诊路由：按格式/壳/反调试/语言指纹分派到 12 个 re-* 深挖技能，含 KB 查表与验收
---

# 二进制逆向：分诊与路由 (`binary-re-static`)

> 一句话：**先判型（语言、壳、保护、是否 VM），再选主战技能；判型错一格，后面读到的每一行都是幻觉。**

## 适用边界
- 适用：拿到 PE/ELF/Mach-O/APK/固件/WASM/脚本打包产物，需要判断"这是什么、该怎么逆、加载哪个 re-* 技能"。
- 不适用：已知漏洞原语要写利用 → `pwn-*` 技能（本技能只负责把原语交接给 `re-to-pwn-handoff`）；纯编码/隐写 → `misc-encoding-archive`。
- 本技能做分诊与路由，不替代子技能里的具体手法；路由命中后必须 `load_skill` 再动手。

## 核心原理
- **判型先于读码**：语言运行时（Go/Rust/.NET/IL2CPP/Python/WASM）决定了符号恢复、字符串表示与入口形态，先钉运行时再谈业务逻辑。
- **观测优先级**：文件结构 > 静态反汇编 > 动态行为；静态卡在间接调用/运行时解密时，以"回答一个具体问题"为目标切动态。
- **动静互哺**：动态抓到的地址、解密后代码、真实参数必须回填静态与画布，否则下一次还得重来。

## 检查矩阵：30 秒画像
| 命令 | 取什么 | 判读要点 |
| --- | --- | --- |
| `file <sample>` | 格式、架构、静态/动态 | `.NET`/`Mono`/`ELF` 直接分叉 |
| `diec -e <sample>` 或 Detect It Easy | 壳、编译器、语言 | 高熵 + 壳段名 → 脱壳路线 |
| `readelf -h -S -l` / `objdump -p` | 段表、入口、导入 | 入口不在 `.text` 常见于壳 |
| `strings -n 6 <sample>`、`strings -el` | 明文字符串、报错、URL | Go 的 `runtime.`、Rust 的 `panicked at` 是语言指纹 |
| `rabin2 -I -zz <sample>` | 信息、字符串、符号 | 批量导出喂给后续脚本 |
| `upx -t <sample>`、`binwalk <sample>` | 已知壳、内嵌文件 | UPX 直接 `upx -d`，魔改壳转手动 |
| `capa <sample>` | 行为/能力标注 | 快速定位加密、反调试、网络行为 |
| `floss <sample>` | 混淆字符串 | 栈串/解密串补 `strings` 的盲区 |
| `exiftool` / `aapt2 dump badging` | 元数据、包信息 | APK/文档类样本先看清单 |

## 路由表：可观测信号 → 深挖技能
| 可观测信号（证据） | load_skill | 下一步 |
| --- | --- | --- |
| 普通 ELF/PE，要定位 main 与关键调用链，静态卡在间接调用 | `re-triage-static-dynamic` | 建调用图 → 按门限切 gdb/x64dbg |
| UPX/魔改壳、高熵、SMC 自解密、入口在壳段 | `re-unpack-antidebug` | 找解密循环 → Unicorn 自解或动态抓 OEP → dump 回灌 |
| 反调试：`ptrace(PTRACE_TRACEME)`、`IsDebuggerPresent`、PEB `BeingDebugged`、时序检测 | `re-unpack-antidebug` | 过检测或静态 patch 检测点 |
| 常量表特征：AES S-box、CRC 表、SM4 常量、Delta/FK 魔改 | `re-crypto-algo-recovery` | 常量指纹判族 → 动态抓轮密钥 → 逆推回灌验真 |
| OLLVM 平坦化 switch、不透明谓词、花指令、MBA 恒等式 | `re-obfuscation-mba` | 还原块序、剪边、Z3/Unicorn 验语义 |
| 分发器 + 字节码数组 + 虚拟寄存器/栈 | `re-vm-bytecode` | 定位 dispatcher → 提 handler 表 → 写反汇编器 |
| `go buildinfo`/`pclntab`、`rustc` panic 串、WASM `\0asm` | `re-go-rust-wasm` | 恢复符号/业务子图；WASM 解段表 |
| PyInstaller cookie、`MEI\x0c\x0b\x0a\x0b\x0e`、pyc 魔数、Nuitka 启动特征 | `re-python-pyc-packer` | 剥 TOC/PYZ → 修 pyc 头 → marshal+dis |
| CLR 头 `BSJB`、Unity `Assembly-CSharp.dll`、IL2CPP `GameAssembly.dll`/`global-metadata.dat` | `re-dotnet-unity-game` | dnSpy/Il2CppDumper → 回灌 → 定位逻辑 |
| APK zip、`classes.dex`、`lib/*/lib*.so`、JNI 导出 | `re-android-apk-jni` | jadx → JNI 边界 → Frida 双侧对照 |
| 固件/裸二进制、无硬件、需要仿真执行或指令计数侧信道 | `re-emulation-sidechannel` | qemu-user/Unicorn → hook → 侧信道求输入 |
| 只差过校验/改返回值、要 Hook 或把内部函数当预言机 | `re-patch-hook-bypass` | 文件 patch/内存 patch/Frida → 行为差分 |
| 发现栈溢出、堆 UAF、格式化串等内存原语 | `re-to-pwn-handoff` | 产出原语地址、cyclic 偏移、保护面、最小输入四件套 |

- 命中即 `load_skill("<name>")`；一次只加载一个主战技能，避免两套偏移口径混用。
- 多条信号并存（如 Go 二进制 + 壳）：先脱壳（`re-unpack-antidebug`）再回本表重新判型，不要在壳上直接逆业务。

## 判型细节：语言与运行时指纹
| 运行时 | 指纹 | 工具/动作 |
| --- | --- | --- |
| Go | `go1.xx` 版本串、`runtime.` 符号、`pclntab` | `go version -m <sample>`、`rabin2 -s` |
| Rust | `panicked at`、`rustc` 版本串、`core::panicking` | 字符串定位 panic，顺调用链反推业务 |
| .NET | CLR 头 `BSJB`、`mscoree.dll` 导入 | dnSpy / ILSpy 直接反编译 |
| Unity Mono | `Assembly-CSharp.dll`、`MonoBleedingEdge` | dnSpy 打开程序集 |
| Unity IL2CPP | `GameAssembly.dll` + `global-metadata.dat` | Il2CppDumper 出 `script.json` 回灌 IDA |
| Python 打包 | PyInstaller cookie、`MEI`、`python3x.dll` | `pyinstxtractor` 解包 |
| Android | `AndroidManifest.xml`、`classes*.dex`、`lib/` | jadx + apktool |
| WASM | 魔数 `00 61 73 6D` | `wasm2wat`、`wasm-decompile` |

## 动静切换门限（静态何时停手）
| 静态卡点 | 说明 | 动态动作 |
| --- | --- | --- |
| 间接调用 `call rax`、vtable、函数指针表 | 静态看不出目标 | 断点 + 单步，记录寄存器与目标地址 |
| 运行时解密字符串/代码（SMC） | 磁盘字节不是明文 | 在写入点或执行点断下，dump 解密后内存 |
| 大量 switch / VM 分发 | 人工读表易错 | 用 trace 采 opcode 序列再建表 |
| 密钥/常量来自运行时计算 | 静态看不到轮密钥 | 在加密函数入口/出口下断取参数 |
| 反调试导致样本跑不起来 | 先过检测才能观察 | 改返回值、patch 跳转或 hook 检测函数 |
| 需要确认真实输入输出 | 静态推演不确定 | 用已知输入跑，记录输出与内存 |
| 多线程/并发/时序逻辑 | 静态难判顺序 | 日志或断点观察真实执行顺序 |

## 壳与保护识别补充表
| 现象 | 可能是 | 处置 |
| --- | --- | --- |
| 入口不在 `.text`、段名 `UPX0/UPX1` | UPX 壳 | `upx -d`；失败再手工找 OEP |
| 高熵 + 入口小 stub + `VirtualProtect`/`mprotect` | 运行时解密壳 | 找 OEP、抓解密后内存 dump |
| `.text` 可写可执行、代码前后跳转、垃圾字节 | 花指令/自修改代码 | 先修反汇编，再谈读码 |
| 大量 `cpuid`/`rdtsc`/`QueryPerformanceCounter` | 时序反调试 | patch 或 hook 检测点 |
| `IsDebuggerPresent`/`CheckRemoteDebuggerPresent`/`NtQueryInformationProcess` | Windows 反调试 | 改 PEB、改返回值或 hook |
| `ptrace(PTRACE_TRACEME)`、读 `/proc/self/status` 的 `TracerPid` | Linux 反调试 | patch 调用或拦截系统调用 |
| `int 3`/SEH/`EXCEPTION_BREAKPOINT` 驱动控制流 | 异常反调试 | 设置异常处理或 patch 异常路径 |
| 导入表极少、动态 `GetProcAddress`/`dlsym` | 运行时解析 API | 在解析点断下记录函数名与地址 |
| IAT 为空或只指向壳代码 | 加壳/重定向 | 到 OEP 后 dump 并重建 IAT |

## 判型产出（交接契约）
- 产出 `re_triage.json`：`sha256`、`format`、`arch`、`language`、`packer`、`protections[]`、`anti_debug[]`、`route_skill`、`evidence[]`。
- 每个字段附证据（命令 + 输出片段或地址），`packer`/`anti_debug` 没证据就写 `unknown`，不写猜测。
- 画布上落 `capability` 节点：已恢复的符号/算法/原语 + 仍缺的观测手段。

## 工具与 KB 查表时机
- 判型阶段：`kb_search("壳 识别 UPX OEP")`、`kb_show("unpacking-upx-and-manual-oep")`；反调试 `kb_search("antidebug PEB ptrace")` → `kb_show("antidebug-windows-peb-ntquery")`、`kb_show("antidebug-linux-ptrace-proc-timing")`。
- 加密还原前：`kb_show("crypto-constants-magic-table")`、`kb_show("crypto-custom-cipher-identification")`，对照 03-Reverse 常量表再下算法族结论。
- 混淆/VM：`kb_show("obfuscation-ollvm-cff-bcf-sub")`、`kb_show("obfuscation-mba-and-opaque-predicates")`、`kb_show("vm-bytecode-dispatcher-patterns")`。
- 语言运行时：`kb_show("golang-reverse-symbols-and-strings")`、`kb_show("rust-reverse-panic-and-enums")`、`kb_show("wasm-reverse-wat-and-decompile")`、`kb_show("python-pyc-pyinstaller-nuitka")`、`kb_show("dotnet-unity-il2cpp-reverse")`。
- 交接 pwn 前：`kb_show("re-to-pwn-primitive-audit")` 核对四件套是否齐。
- 不记得条目 id 时统一先 `kb_search("<关键词>")` 再 `kb_show(<id>)`，不凭记忆写偏移。

## 领域自然分裂点
- **新独立样本**：同一题面下出现多个互不相关的可执行文件（如 `chall.exe` + `update.dll` + `launcher.apk`）→ `subagent_spawn(board_scope="new", label="re-<sample>", skills=["re-triage-static-dynamic"])`，子房内再按路由表加载深挖技能。
- **同一样本多条假设**：同一 ELF 既可能是 Go 也可能是 Rust；同一校验函数既可能是标准 AES 也可能是魔改；既可能 OLLVM 平坦化也可能是自研 VM → `subagent_fork` 同房分叉，每叉绑一个子技能（如 `skills=["re-crypto-algo-recovery"]` 与 `skills=["re-obfuscation-mba"]`），以可复算证据决胜。
- **跨域交接**：定位到内存破坏原语 → `subagent_fork` 绑 `re-to-pwn-handoff` 产出交接包，父节点再转 pwn 路由；Android 样本单独 `subagent_spawn(board_scope="new", skills=["re-android-apk-jni"])`。
- 分叉时把样本 sha256、判型结论、已排除路线写进任务描述，子节点不重复做 30 秒画像。

## 三态验收标准
- `confirmed`：判型结论有可复核证据——入口/段表/符号/常量表/运行时字符串至少两项互证，且反编译或动态执行复现了关键逻辑（如校验函数对已知输入返回预期结果）。
- `ruled_out`：指出具体阻断点——如 `upx -t` 显示不是 UPX 且入口在 `.text`（非壳）、`.dynsym` 无 `ptrace`/`IsDebuggerPresent` 引用、常量表与标准 AES 不符且动态抓到的轮密钥无法回灌。
- `open_proof_gap`：缺工具（无 IDA/Ghidra 授权、无真机）、壳解不开、样本需要特定硬件 → 保留复现步骤与缺口说明，不写成"已排除"。

## 常见误报排除
- `strings` 里的 `Go build` 片段可能来自被静态链接的第三方库：以 `go version -m`/`pclntab` 为准。
- 高熵不等于加壳：压缩资源、加密数据段、PNG 内嵌都会高熵；看入口是否在正常段、是否有壳段名。
- `Detect It Easy` 对混淆样本常给出多个壳候选：以入口字节与段权限复核。
- 反调试代码存在 ≠ 当前路径会触发：看交叉引用是否在 `main` 之前执行，动态断点验证。
- `.NET` 样本里出现 `Mono` 字样不代表是 Unity Mono：看 `mono-2.0-bdwgc.dll` 与 `Assembly-CSharp.dll` 是否同目录。
- 反编译出现"乱码函数"多半是数据被当代码：核对 xref 与段属性，不要硬读。

## 验收清单
- [ ] 30 秒画像输出（`file`/`diec`/`strings`/`readelf`）已落 `artifacts/`。
- [ ] 判型结论（语言/壳/保护）有 ≥2 条互证证据。
- [ ] 路由表命中项与 `load_skill` 记录在案。
- [ ] 用到的 KB 条目 id 已记入工作笔记。
- [ ] 关键函数有伪代码或反汇编片段 + 动态验证记录。
- [ ] 结论按三态归档，`open_proof_gap` 写明缺什么。
- [ ] 若交接 pwn，四件套（原语地址、实测偏移、保护面、最小输入）齐全。
