---
name: misc-encoding-archive
description: CTF misc 分诊：嵌套归档剥离、多层编码压缩识别、图像/音频/视频隐写与元数据取证、脚本化复现
---

# CTF Misc：编码、归档与媒体隐写分诊 (`misc-encoding-archive`)

> 一句话：**先把"这是什么"钉死，再谈"藏了什么"；每一层剥离都留下输入/命令/输出 sha256，最终明文必须由脚本从原始样本一次跑出。**

## 适用边界
- 适用：CTF misc 附件——未知文件、嵌套压缩包、多层编码串、图片/音频/视频隐写、文档与归档元数据异常（已并入原音频/媒体隐写内容）。
- 不适用：已知密码学原语的还原（AES/SM4 魔改、轮密钥逆推）走 `re-crypto-algo-recovery`；pcap 协议取证与内存镜像走 `forensics-disk-mem`；可执行文件壳与反调试走 `re-unpack-antidebug`。
- 判题入口是"flag/明文"，不是"工具跑出过一堆字"；所有输出都要过误报过滤。

## 核心原理
- **容器套容器**：zip 里套 png、png 尾部追加 zip、gzip 多成员、tar 内套 tar 是常态；`file` 只认第一层，必须逐层剥离。
- **编码 ≠ 加密**：编码有字母表与填充指纹（Base64 的 `=`、Base32 的 A–Z2–7、hex 的 0-9a-f），压缩有魔数，加密是均匀高熵且无结构。先判编码/压缩，再判加密。
- **隐写 = 载体的冗余比特**：像素最低位、调色板、文件尾追加数据、音频采样 LSB、频谱图、容器私有 chunk、元数据字段。
- **可复现**：每层输出落 `artifacts/`，记 `sha256`、命令、参数；人工在 GUI 里点出来的步骤必须回写成脚本。

## 判据表：魔数与编码指纹
| 首字节 / 特征 | 格式 | 首选工具 |
| --- | --- | --- |
| `50 4B 03 04` | zip / docx / xlsx / jar / apk | `7z l`、`zipinfo -v` |
| `1F 8B` | gzip（可多成员） | `gzip -dc`、`zcat` |
| `42 5A 68` / `FD 37 7A 58 5A 00` | bzip2 / xz | `bunzip2`、`xz -d` |
| `37 7A BC AF 27 1C` / `52 61 72 21` | 7z / rar | `7z x`、`unrar x` |
| `28 B5 2F FD` / `04 22 4D 18` | zstd / lz4 | `zstd -d`、`lz4 -d` |
| `89 50 4E 47` / `FF D8 FF` | PNG / JPEG | `pngcheck -v`、`exiftool` |
| `47 49 46 38` / `52 49 46 46` | GIF / RIFF(WAV/WEBP/AVI) | `file`、`ffprobe` |
| `1A 45 DF A3` / `4F 67 67 53` | Matroska/WebM / Ogg | `mkvinfo`、`ffprobe` |
| `75 73 74 61 72` @257 | tar | `tar -tvf` |
| 仅 `A-Za-z0-9+/=`、长度 4 倍数 | Base64（或其变体） | `base64 -d`、CyberChef |
| 仅 `A-Z2-7=` | Base32 | `base32 -d` |
| 无 `0OIl` 的 58 字符集 | Base58 | Python 自写解码 |
| `%XX` 密集 / `\xNN` 密集 | URL 编码 / 十六进制转义 | `urllib.parse.unquote` |
| `.-` 与空格分隔 | 摩斯 | 自写映射表 |

## 分诊流程（先看后拆）
1. 静态画像：`file -k <sample>`、`xxd <sample> | head -n 8`、`binwalk <sample>`、`7z l <sample>`、`exiftool -a -u -g1 <sample>`、`strings -n 6 <sample> | head`。
2. 看尾部：`xxd <sample> | tail`，对照文件头判断是否追加数据（PNG 应在 `IEND` 结束，JPEG 在 `FFD9` 结束）。
3. 解一层：`7z x`、`unzip -o`、`tar -xvf`、`binwalk -eM <sample>`；输出重命名后回第 1 步。
4. 写循环脚本直到 `file` 不再变化，记录层数与每层 sha256。

## 归档剥离与嵌套解包
- **zip 伪加密**：`zipinfo -v` 看加密位；改 `flag` 位或直接 `7z x` 试解；`zipdetails` 逐字段看本地头与中央目录是否一致。
- **ZipCrypto 弱口令**：`fcrackzip -u -D -p rockyou.txt <zip>`；已知明文用 `bkcrack -C <zip> -p <plain> -c <member>` 恢复 key 再改密。
- **tar.gz 的多层**：`gzip -l` 看未压缩大小，`tar -tzf` 列目录；`.tar.gz` 后再套 `.tar` 很常见，`file` 会误报，以 `tar -tvf` 为准。
- **截断与拼接**：`binwalk -eM` 提取内嵌文件；`foremost -i <sample> -o out/`、`scalpel` 按魔数切；`dd if=<sample> bs=1 skip=<offset> of=part.bin` 精确切。
- **损坏压缩包**：`7z t` 报哪一段 CRC 错就只取那一段之前的数据；`zip -FF broken.zip --out fixed.zip` 修复中央目录。
- **脚本化循环骨架**（Python）：

```python
import subprocess, hashlib, pathlib
src = pathlib.Path("sample.bin"); work = pathlib.Path("artifacts"); work.mkdir(exist_ok=True)
cur = src.read_bytes(); layer = 0
while True:
    name = work / f"L{layer:02d}.bin"; name.write_bytes(cur)
    print(layer, len(cur), hashlib.sha256(cur).hexdigest()[:16], subprocess.run(["file","-b",str(name)],capture_output=True,text=True).stdout.strip())
    nxt = try_unpack(cur)  # 返回 None 表示这一层解不开
    if not nxt: break
    cur, layer = nxt, layer + 1
```

## 多层编码识别
- 顺序判据：字符串层（Base64/32/85、hex、URL、摩斯、0/1）→ 解出字节流后看魔数 → 是压缩就解压 → 回到字符串层。
- Base64 变体：URL-safe（`-_`）、无填充、自定义字母表；先试标准解码，失败再换表。
- 不要 `decode('utf-8')` 一把梭：先保留 `bytes`，只在确认是文本时再转；二进制误当文本会破坏后续解压。
- 递归解码用 `try/except` 收敛，限制最大层数（如 32）防止死循环；每层打印长度与首 16 字节。
- GUI 辅助：CyberChef 的 Magic / From Base64 / Gunzip / Detect File Type 串联；命令行等价物写成 Python 函数并落盘。
- 常见"看起来像 Base64"的误判：短串、无填充、解码后是高熵随机字节 → 记 `ruled_out`，别反复换表。

## 媒体隐写：图像 / 音频 / 视频
| 载体 | 必查项 | 命令 / 工具 |
| --- | --- | --- |
| PNG | 私有 chunk、`tEXt/zTXt/iTXt`、LSB 各平面、调色板、宽高与 CRC 不符、APNG 帧 | `zsteg -a img.png`、`pngcheck -v`、`stegsolve` |
| JPEG | EXIF/缩略图、尾部追加、DCT 系数、注释段 | `exiftool -a -u -g1`、`exiftool -b -ThumbnailImage -o thumb.jpg`、`steghide extract -sf`、`jsteg` |
| BMP/GIF | 位平面、帧差、透明通道 | `zsteg -a`、`gifsicle --explode`、PIL 逐帧比对 |
| WAV/MP3/FLAC | 频谱图、LSB、头部冗余字段、DTMF/SSTV/摩斯 | `sox in.wav -n spectrogram -o spec.png`、`multimon-ng -a DTMF -t wav`、`qsstv`、`steghide` |
| MP4/MKV | 字幕流、附加流、每帧差异、尾部追加 | `ffprobe -show_streams`、`ffmpeg -i in.mp4 -vf fps=1 f%04d.png`、`mkvinfo` |
| 通用 | 尾部追加、内嵌文件、元数据时间戳异常 | `binwalk`、`foremost`、`exiftool -a -u -g1`、`strings -n 6` |

- 频谱图先看 0–22kHz 全带，再放大看低频段；摩斯/SSTV/DTMF 在图上呈规则图案，先存 `spec.png` 再人眼判读。
- 解出二进制立即 `file` 与 `xxd`，命中 `PK`/`PNG`/`7z` 就回"归档剥离"一节。

## 文档与其他载体
- Office：`.docx/.xlsx` 是 zip，`7z x` 后看 `docProps/core.xml`、批注、隐藏 sheet、`vbaProject.bin`；`olevba` 看宏。
- PDF：`pdfdetach -list`、`pdfimages -list`、`qpdf --qdf --object-streams=disable` 展开对象流，`exiftool` 看元数据。
- 磁盘/镜像：`fdisk -l`、`mmls`、`fls -r` 列删除文件，`photorec` 恢复。
- 文本隐写：零宽字符、空白/制表符、大小写、同形字；先用 Python 统计码点分布再解码。

## 工具与 KB 查表时机
- 魔数/编码表拿不准、遇到陌生容器或私有 chunk：先 `kb_search("misc 魔数 文件头 编码")`，再 `kb_show(<命中 id>)` 取完整表，不要凭记忆猜字节。
- 归档加密/伪加密、媒体隐写工具参数不确定：`kb_search("zip 伪加密 bkcrack")`、`kb_search("PNG LSB zsteg")`、`kb_search("音频频谱 SSTV")`，用 `kb_show` 展开完整命令。
- 解出的载荷是密文或自定义变换：`load_skill("re-crypto-algo-recovery")`（纯数学/密码学题走 `load_skill("crypto-math-oracle")`）；载荷是 pcap/内存镜像：`load_skill("forensics-disk-mem")`。

## 领域自然分裂点
- **新独立样本 / 新题面**：附件里剥离出多个互不相关的媒体文件（如 `a.png`、`b.wav`、`c.zip` 各自带线索）→ `subagent_spawn(board_scope="new", label="misc-<载体>", skills=["misc-encoding-archive"])`，每个子房只吃一个载体，避免上下文互相污染。
- **同一样本两条独立假设**：同一 PNG 既可能是 LSB 又可能是尾部追加 zip；同一字符串既可能是 Base64 又可能是 Base32 → `subagent_fork` 同房分叉，各跑一种假设并回报证据，父节点合并。
- **跨域交接**：解出 ELF/APK → 新开子房绑 `re-triage-static-dynamic` / `re-android-apk-jni`；解出流量包/磁盘/内存镜像 → 绑 `forensics-disk-mem`。
- 分叉时每个子节点只拿自己那份 `artifacts/Lxx.bin` 与 sha256，不共享整段对话。

## 三态验收标准
- `confirmed`：最终明文/flag 由脚本从原始样本一次跑出（`python solve.py <sample>`），`artifacts/` 里保留每层输入输出与 sha256；清空缓存重跑一次结果一致。
- `ruled_out`：指出具体证据位置——如 `IEND` 之后无多余字节（`xxd` 行号）、PNG 无私有 chunk（`pngcheck` 列表）、Base64 解码后为高熵随机（熵 > 7.9 且无魔数）、CRC 校验一致且位平面为噪声。
- `open_proof_gap`：缺工具（无 `zsteg`/`bkcrack`）、载体损坏无法解码、密码未知 → 保留复现步骤与缺口说明，不静默丢弃，也不写成"无隐写"。

## 常见误报排除
- `binwalk` 对高熵数据大量误报：只认真实魔数 + 能解出有效结构的偏移。
- `zsteg` 的随机位平面常吐出可打印字符：命中需出现 flag 格式、可读英文句子或二次解码成功的结构，否则视为噪声。
- `strings` 命中短 Base64 片段多半是巧合：长度、字符集、解码后结构三项同时成立才算候选。
- JPEG 尾部追加可能只是缩略图或相机填充：先 `exiftool` 与 `xxd` 对照，再切。
- 音频频谱里的规则图案可能只是编码器伪影：换一种解码器（`ffmpeg` vs `sox`）复现后再下结论。
- zip 打不开先看是不是伪加密或分卷（`zipinfo -v` 的 `disk` 字段），别先怀疑密码。

## 复现与验收清单
- [ ] `file -k`、`xxd` 头尾、`binwalk`、`exiftool` 输出已落 `artifacts/`。
- [ ] 每一层剥离有输入、命令、输出、sha256，层数已记录。
- [ ] 编码解码保留 `bytes`，无 UTF-8 误解码。
- [ ] 媒体隐写至少覆盖元数据、尾部追加、LSB/频谱三类检查。
- [ ] 误报候选逐条给出排除依据。
- [ ] `solve.py` 在干净目录重跑通过，flag 与人工结果一致。
