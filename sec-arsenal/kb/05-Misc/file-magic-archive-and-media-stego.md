---
id: file-magic-archive-and-media-stego
title: "文件魔数、归档伪加密与媒体隐写：magic bytes, ZIP bkcrack, charset and stego"
category: 05-Misc
subcategory: file-format-forensics
granularity: matrix
summary: "文件头尾魔数偏移表、ZIP 伪加密标志位与 bkcrack 已知明文条件、Base 编码字符集指纹与图像音频文档隐写工具速查"
prerequisites:
  - "拿到原始字节流或可只读复制的样本，先记录 SHA-256，避免原地改写或直接打开不可信宏文档"
  - "已用 file/xxd 得到初步类型，仍需按固定偏移、容器结构和尾标记确认格式与叠加数据"
  - "编码或隐写复核需准备候选工具：binwalk、pngcheck、exiftool、zsteg、bkcrack 或对应解码库"
reliability: high
tags: [magic-bytes, png, jpeg, gif, zip, zip-slip, bkcrack, base64, base32, base58, base85, url-encoding, morse, zero-width, stego, exif, binwalk, polyglot]
sources:
  - "hack-skills/skills/steganography-techniques/SKILL.md"
  - "hack-skills/skills/steganography-techniques/STEGO_TOOLS_GUIDE.md"
  - "hack-skills/skills/classical-cipher-analysis/SKILL.md"
  - "PayloadsAllTheThings/Encoding Transformations/README.md"
  - "PayloadsAllTheThings/Upload Insecure Files/CVE ZIP Symbolic Link/generate.sh"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

`file magic` 只是入口证据：先固定偏移核对常量，再验证长度/偏移/校验和，最后才判断是否隐写或伪加密。仅命中一串特征字节不等于目标格式成立。

**1. 文件头/尾魔数偏移表（偏移均从文件起始 0 计，十六进制字节按磁盘顺序）**

| 格式 | 偏移 | 头魔数 / 结构 | 尾标记或结构判据 |
|---|---|---|---|
| PNG | 0x00 | `89 50 4E 47 0D 0A 1A 0A`；随后首块为 `IHDR` | 正常结束于 `IEND`（完整块 `00 00 00 00 49 45 4E 44 AE 42 60 82`）；之后还有字节要查追加数据 |
| JPEG | 0x00 | `FF D8 FF`（SOI 后接标记前缀）；常见 `FF E0` JFIF、`FF E1` Exif、`FF DB` | 逻辑尾 `FF D9`（EOI）；`FF DA`（SOS）后的熵编码段可能含伪装字节，应解析 marker 而非只 grep |
| GIF | 0x00 | `47 49 46 38 37 61` = `GIF87a`；`47 49 46 38 39 61` = `GIF89a` | 逻辑尾 `3B`；可有多帧与扩展块，`3B` 后仍可能追加数据 |
| ZIP | 可变 | 本地文件头 `50 4B 03 04`；中央目录 `50 4B 01 02`；EOCD `50 4B 05 06`（空包也以 EOCD 开头） | EOCD 最小 22 字节：+12 CD 大小、+16 CD 偏移、+20 comment 长度；自解压 ZIP 可在 PK 前带 stub |
| 7z | 0x00 | `37 7A BC AF 27 1C`；签名头共 32 字节 | +0x06/+0x07 主/次版本；+0x0C NextHeaderOffset（8 字节 LE）；+0x14 NextHeaderSize（8 字节 LE）；尾部无固定魔数 |
| RAR | 0x00 | RAR4：`52 61 72 21 1A 07 00`；RAR5：`52 61 72 21 1A 07 01 00` | 先看第 7 字节区分 `00`/`01`；RAR5 用 8 字节签名；版本后结构由头部 CRC/类型决定 |
| GZIP | 0x00 | `1F 8B 08`（`1F 8B` 为 magic，`08` 为 deflate） | +3 flags、+4..+7 mtime（LE）；末尾 8 字节为 CRC32（LE）+ ISIZE（LE）；多 member 可拼接 |
| XZ | 0x00 | `FD 37 7A 58 5A 00`；stream header 12 字节 | 文件末尾 12 字节为 stream footer，末 2 字节 `59 5A`（YZ）；footer 还含 backward size 与 flags |
| ZSTD | 0x00 | `28 B5 2F FD`（帧魔数，LE 视角 0xFD2FB528） | 可串接多个 frame；skippable frame 为 `50 2A 4D 18`～`5F 2A 4D 18`（LE）；按帧头长度逐帧验证 |
| TAR | 0x101 | `75 73 74 61 72 00` = `ustar\0`；GNU 变体常见 `75 73 74 61 72 20` | 无起始魔数；查看 offset 148..155 的 8 字节 checksum；正常包尾部为至少两个 512 字节零块；旧 V7 tar 可无 ustar |
| PDF | 0x00 | `25 50 44 46 2D` = `%PDF-`；版本在 +5 起（如 `1.7`） | 尾部找 `startxref` 与 `%%EOF`；增量更新会有多段；规范容错允许头部前有少量垃圾字节 |
| WAV | 0x00 / 0x08 | 0x00 `52 49 46 46` = `RIFF`；0x08 `57 41 56 45` = `WAVE` | RIFF size 在 +4（LE）；常见 `fmt `（+12）与 `data` 块，`data` 后还可有 `LIST` 等块；RF64 用 `RF64`+`ds64` |
| MP4 / ISOBMFF | 0x04 | `66 74 79 70` = `ftyp`；0x00..0x03 为 box size（BE），+8 起 major brand | 顶层 box 常见 `moov`/`mdat`/`moof`；按 box size 递进，声明范围外或末尾残余需复核 |
| ELF | 0x00 | `7F 45 4C 46`；EI_CLASS(+4)=`01`(32)/`02`(64)，EI_DATA(+5)=`01`(LE)/`02`(BE) | e_type(+0x10)、e_machine(+0x12)；无固定尾魔数，按 program/section header 验证 |
| PE | 0x00 | `4D 5A` = `MZ`；`e_lfanew` 为 0x3C 处 4 字节 LE | 到 `e_lfanew` 处应见 `50 45 00 00`；可选头 magic 在 `e_lfanew+24`：`0x10B`=PE32、`0x20B`=PE32+；纯 DOS 只有 MZ |
| WASM | 0x00 | `00 61 73 6D` = `\0asm`；版本 `01 00 00 00` 在 +4 | 后续为 section id + ULEB128 长度；无固定尾标记，按 section 边界解析 |
| SQLite | 0x00 | `53 51 4C 69 74 65 20 66 6F 72 6D 61 74 20 33 00` = `SQLite format 3\0`（16 字节） | +16 起 2 字节 BE page size（`00 01` 表示 65536，通常为 512..32768 的 2 的幂）；+18/+19 写/读格式版本 |

**2. ZIP 伪加密与 Zip Slip 精确偏移（多字节整数均为 little-endian）**

| 结构 | 字段 | 偏移 | 判据 |
|---|---|---|---|
| 本地文件头 LFH | 签名 / flag / 压缩方法 | +0 / +6 / +8 | 签名 `50 4B 03 04`；flag bit0=`0x0001` 表示加密；method `0x0063`(99) 常见 WinZip AES |
| 本地文件头 | CRC32 / 压缩大小 / 原始大小 | +14 / +18 / +22 | 未加密时应与数据一致；流式写入时 bit3=`0x0008` 允许这些字段为 0，用 data descriptor |
| 本地文件头 | 文件名长度 / extra 长度 | +26 / +28 | 文件名在 +30；extra 紧随其后；不要用扩展名替代 flag 判定 |
| 中央目录 CDH | 签名 / flag / 压缩方法 | +0 / +8 / +10 | 签名 `50 4B 01 02`；同一 entry 在 LFH+6 与 CDH+8 的 bit0 应一致 |
| 中央目录 | 文件名长度 / extra / comment / 本地头偏移 | +28 / +30 / +32 / +42 | 用于定位真实 LFH；名称不一致、重复偏移或重叠区间是解析歧义信号 |
| EOCD | 总条目数 / CD 大小 / CD 偏移 / 注释长 | +10 / +12 / +16 / +20 | 从尾部搜索最后的 `50 4B 05 06`，校验 CD 偏移+大小落在文件内；ZIP64 另有 EOCD64/定位器 |
| GP flag 其他位 | bit3 / bit6 / bit11 | `0x0008` / `0x0040` / `0x0800` | bit3=data descriptor；bit6=strong encryption；bit11=UTF-8 文件名（EFS）；这些位本身不是伪加密 |

- **伪加密（fake encryption）**：只把 LFH+6 或 CDH+8 的 bit0 置 1，数据其实仍是未加密的 deflate/store 流；常见于 CTF 与畸形 APK。只在一边置位时，不同解析器可能一个报密码、一个正常读取。修复时在副本中清除 **两处** 的 bit0，并保留 `0x0008`/`0x0800` 等其它位。
- **真实 ZipCrypto**：每个 entry 的压缩数据前有 12 字节加密头，后面是 XOR 流加密数据；`zipinfo -v`/`bkcrack -L` 通常显示 ZipCrypto。**WinZip AES**：method=99（`0x0063`）且 extra 中出现 `0x9901`，与 ZipCrypto 不是同一攻击面。
- **Zip Slip/符号链接**：检查中央目录名称与 LFH 名称中的 `../`、`..\\`、绝对路径 `/`、盘符 `C:`、UNC 前缀；Unix 符号链接看 CDH+38 的 4 字节 external attrs 高 16 位，`mode & 0xF000 == 0xA000`。同名 `X` 与 `X/`、多个 EOCD 或重复本地头偏移也需另存为隔离样本分析。

**3. 常见编码字符集指纹（先剥空白/换行/引号，再判断长度与填充）**

| 编码 | 字符集 / 结构指纹 | 长度与填充 | 复核要点 |
|---|---|---|---|
| Base16（Hex） | `[0-9A-Fa-f]`，可带空格/冒号/换行或 `0x` 前缀 | 有效数字个数为偶数；无 `=` 填充 | `xxd -r -p` 或 `bytes.fromhex`；解码后优先看魔数是否合理 |
| Base32 | 标准字母 `A-Z2-7`，可带 `=`；另有 base32hex `0-9A-V`、Crockford `0-9A-HJKMNP-TV-Z` | 标准带填充时长度常为 8 的倍数；无填充变体只能按解码是否余数合法判断 | `base32 -d`/`base64.b32decode`；全大写且仅 2-7 是强提示，但短串可能误判 |
| Base58 | Bitcoin 字母表 `123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`，不含 `0 O I l + / =` | 无填充、无固定长度；前导 `1` 代表前导零字节 | 常见于地址/WIF/短 ID；必须用对应字母表解码并检查版本前缀/校验和；Base58Check 末 4 字节为 double-SHA256 校验 |
| Base64 | 标准 `[A-Za-z0-9+/]`，末尾 `=`～`==`；URL-safe 用 `-` `_` | 带填充时长度多为 4 的倍数；无填充时可补 `=` 后尝试 | 常见明文前缀：PNG=`iVBORw0KGgo`、JPEG=`/9j/`、GIF=`R0lGOD`、ZIP=`UEsD`、PDF=`JVBERi`、GZIP=`H4sI`、Java 序列化=`rO0` |
| Base85 | ASCII85 使用 `!`～`u`，可用 `z` 压缩全零组，常见 `<~ ... ~>` 包装；Z85 与 RFC1924 字母表不同 | ASCII85 每 4 字节变 5 字符，可带 `~>`；Z85 通常长度为 5 的倍数 | 标点密集、长度约原数据 1.25 倍；必须按 ASCII85/Z85/RFC1924/Python `b85` 分别试，不能把它们混成一个“Base85” |
| URL 编码 | `%` 后跟两位十六进制；表单编码中 `+` 表示空格 | 无固定长度；可出现 `%25` 二次编码 | 逐层解码直到稳定，同时保留原始串；UTF-8 多字节如 `%E4%B8%AD`；注意不要把明文 `+` 无条件当空格 |
| Morse | 仅 `.` `-`、空格与 `/` 分隔；字母间 1 个空格、词间 3 个空格或 `/`、句间 7 个单位 | 无填充；数字为 5 个符号；大小写需从上下文恢复 | 先做分隔标准化；连写 prosign 与噪声需要人工判断；`SOS`=`... --- ...` |
| 零宽字符 | `U+200B` (UTF-8 `E2 80 8B`)、`U+200C` (`E2 80 8C`)、`U+200D` (`E2 80 8D`)、`U+FEFF` (`EF BB BF`)、`U+2060` (`E2 81 A0`) | 无固定长度；需要至少两种符号或约定分隔才能编码二进制 | 合法 emoji 的 ZWJ 序列会带来误报；常见映射是 `200B=0`、`200C=1`，但没有统一标准，应结合工具/源码确认后再判定 |

**4. 图像/音频/视频/文档载体工具速查**

| 载体 | 优先检查 | 可用命令/工具 | 误报与边界 |
|---|---|---|---|
| PNG/BMP | `tEXt`/`zTXt`/`iTXt`、自定义 chunk、IEND 后追加、LSB 位平面、调色板/APNG、IHDR-CRC 不符 | `pngcheck -v x.png`；`zsteg -a x.png`；`exiftool -a -u -g1 x.png`；`binwalk x.png` | LSB 随机比特会产生假阳性；必须先确认文件完整、CRC 正确、图像可解码 |
| JPEG | EXIF（Comment/UserComment/缩略图）、DCT 系数隐写、EOI 后追加 | `exiftool -a -u -g1 x.jpg`；`steghide info x.jpg`；`stegseek x.jpg WORDLIST`；`jsteg reveal x.jpg` | JPEG 重压缩会破坏脆弱水印；`steghide` 需口令时不能把“未提取到”当作无隐写 |
| GIF | 多帧、调色板顺序、注释扩展、尾后追加 | `gifsicle -I x.gif`；`gifsicle --color-info x.gif`；`convert -coalesce x.gif frame_%04d.png` | 动画帧与调色板抖动是正常现象；看 `3B` 后的数据更直接 |
| WAV/MP3/FLAC | 数据块后追加、频谱图文字、DTMF/Morse、LSB（主要无损 WAV） | `sox audio.wav -n spectrogram -o spectro.png`；`multimon-ng -t wav -a DTMF audio.wav`；`ffprobe audio.mp3` | 有损压缩后的 LSB 分析基本不可靠；频谱图需确认不是正常音乐结构 |
| MP4/视频 | `ftyp`/`moov`/`mdat` 尾部、metadata、抽帧和音轨、字幕/附件轨 | `ffprobe -v error -show_format -show_streams x.mp4`；`ffmpeg -i x.mp4 -vf fps=1 frame_%04d.png`；`ffmpeg -i x.mp4 -vn audio.wav`；`exiftool x.mp4` | 视频压缩噪声会造成抽帧假阳性；先确认 `mdat` 长度与实际文件尾是否吻合 |
| PDF | 元数据、附件、增量更新、JavaScript、隐藏文本层/极小字号、xref stream | `exiftool x.pdf`；`pdfdetach -list x.pdf`；`pdfimages -list x.pdf`；`qpdf --qdf --object-streams=disable x.pdf x.qdf` | 不执行 PDF JavaScript；PDF 可带多版本对象，只解析最后一版会漏附件 |
| DOCX/XLSX/PPTX | ZIP 容器、批注、修订、隐藏工作表、外部关系、嵌入媒体、`customXml` | `unzip -l x.docx`；`exiftool x.docx`；`olevba x.docm`；解包后查 `word/document.xml`、`xl/workbook.xml`、`word/_rels/` | OOXML 是 ZIP，不能只看文本；`.docm`/`.xlsm` 的 `vbaProject.bin` 需单独分析宏 |
| 文本/HTML | 空白/制表符隐写、零宽字符、HTML 注释、同形字、CSS 隐藏元素 | `cat -A note.txt`；`python -c "import sys; s=open(sys.argv[1],encoding='utf-8').read(); print([(i,hex(ord(c))) for i,c in enumerate(s) if ord(c) in (0x200b,0x200c,0x200d,0xfeff,0x2060)])" note.txt`；`strings -n 8 file`；`binwalk -e file` | 同形字/零宽字符可能来自复制粘贴；零宽解码前不要擅自 NFKC 归一化 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **按偏移验证，不按扩展名验证。** 扩展名、MIME、`file` 的第一行都是弱证据；例如 PE 只看 `MZ` 不够，必须到 `e_lfanew` 看 `PE\0\0`；MP4 的 `ftyp` 在 4 而不是 0；TAR 的 `ustar` 在 257。多个魔数同时出现时，按容器声明长度从外到内解析，避免把压缩数据里的偶然字节误判成内嵌文件。
- **尾标记不是“最后一个匹配即结束”。** JPEG 的 `FF D9` 可能在 EXIF 缩略图/嵌入 JPEG 中出现；PNG 的 IEND 后追加是常见隐写；ZIP 可能带多 EOCD/前置 stub/数据描述符。用解析器给出的逻辑边界，并记录“声明的结构边界—实际文件尾”差值。
- **ZIP 伪加密判定必须看两份 flag 与真实数据流。** 只在 LFH 或只在 CDH 设置 bit0、清除后压缩流可正常展开，才是伪加密；真实 ZipCrypto 有 12 字节加密头且数据 XOR 后不能直接 inflate；AES 看 method 99 + `0x9901` extra。伪加密修补只清 bit0，不要清零整个 flag，也不要误删 data descriptor 标志。
- **bkcrack 的硬门槛：** 针对传统 ZipCrypto 的已知明文攻击；上游文档要求 **至少 12 字节已知明文，其中至少 7 字节连续**；明文是“加密前的压缩流”，不是解压后的文件。`Store` 条目可直接用已知文件字节；`Deflate` 条目必须复现相同压缩器/参数下的压缩字节，难度高，常见捷径是找到同压缩方式的另一份已知文件或利用可预测头部。从归档加载密文时工具还会自动补 1 字节校验字节。AES/WinZip AES 与 7z/RAR 加密不适用。
- **恢复内部密钥 ≠ 恢复原密码，也不需要原密码。** 三枚 32 位内部密钥可解密同一口令加密的所有条目；`-D` 生成无密码副本，`-U` 换新密码，`-d` 只解一个条目。若每个条目口令不同，内部密钥不能跨条目复用，需逐条找明文或回到字典攻击。
- **编码嵌套要限层且保留现场。** Base64→gzip→自定义 XOR、URL→Base64→UTF-8 都常见；逐层记录“输入字节数/输出字节数/解码器”，最多设 5～8 层防止解压炸弹与循环。Base64 的 `=` 必需性取决于实现；URL 的 `+` 与 `%20` 语义取决于表单上下文；Morse 的分隔约定不统一；零宽字符的 0/1 映射也不统一，缺一不可作为确认结论。
- **隐写是容量与审查成本的博弈。** LSB、DCT、回声、时域/频域、文件追加、文档修订都可能无口令；无密码可提取只能证明“存在可读载荷”，有口令的 `steghide`/ZipCrypto 需要字典或已知明文。不要在一张图上只跑一个工具就下“无隐写”结论；无损载体优先，先查尾部和结构，再做位平面/频谱，避免重编码破坏证据。
- **三态判定：** `confirmed`＝魔数+结构校验通过+可复现提取/解码出有语义载荷（或 flag 位与数据流共同验证伪加密）；`ruled_out`＝格式/偏移/长度/校验链均不成立且已覆盖该载体的常规隐藏面；`open_proof_gap`＝仅字符集命中、需口令/缺密钥、flag 单边不一致但未尝试 inflate、或 LSB 统计异常但无可提取载荷。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

```bash
# 只读前置检查：不执行样本、不原地修改；副本放入隔离目录
sha256sum sample.bin
file sample.bin
xxd -l 64 sample.bin
xxd -s -64 sample.bin
strings -n 8 sample.bin | head -50
binwalk sample.bin
binwalk -e sample.bin -C extracted/        # 仅在隔离目录解包；先核对输出不覆盖原件
```

```bash
# ZIP：先看元数据，再手工解析 flag；bkcrack 仅用于真实 ZipCrypto
zipinfo -v enc.zip | grep -E 'file security status|compression method|extended local header|encrypted'
zipdetails -v enc.zip | grep -A4 'General Purpose Flag'
bkcrack -L enc.zip
printf '%s' 'KNOWN-PLAINTEXT-12B' > known.bin
bkcrack -C enc.zip -c secret.txt -p known.bin
bkcrack -C enc.zip -k KEY1 KEY2 KEY3 -D decrypted.zip
bkcrack -C enc.zip -k KEY1 KEY2 KEY3 -U unlocked.zip NEWPASS
```

```python
# 副本检查：列出 LFH/CDH 的 flag 与偏移；仅当确认是伪加密时才清 bit0 到新文件
import struct, sys
src, dst = sys.argv[1], sys.argv[2]
b = bytearray(open(src, "rb").read())
for sig, off in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
    i = 0
    while (i := b.find(sig, i)) != -1:
        flags = struct.unpack_from("<H", b, i + off)[0]
        print(sig.hex(), hex(i), hex(flags), "encrypted" if flags & 1 else "plain")
        if flags & 1:                       # 仅在已判定伪加密时执行
            struct.pack_into("<H", b, i + off, flags & ~1)
        i += 4
open(dst, "wb").write(b)
```

```python
# 编码指纹初筛：命中只给候选；继续用对应解码器验证魔数/语义
import re, sys
s = open(sys.argv[1], encoding="utf-8", errors="replace").read()
t = re.sub(r"\s+", "", s)
tests = {
    "base16": bool(re.fullmatch(r"(?:0x)?[0-9A-Fa-f]+", t)) and len(t.replace("0x", "")) % 2 == 0,
    "base32": bool(re.fullmatch(r"[A-Z2-7]+=*", t)),
    "base58": bool(re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]+", t)) and not re.search(r"[0OIl+/=]", t),
    "base64": bool(re.fullmatch(r"[A-Za-z0-9+/]*={0,2}", t)) or bool(re.fullmatch(r"[A-Za-z0-9_-]*={0,2}", t)),
    "url": "%" in s and bool(re.search(r"%[0-9A-Fa-f]{2}", s)),
    "morse": bool(re.fullmatch(r"[.\-/\s]+", s)) and (".-" in s or "-." in s),
    "zero_width": any(ord(c) in {0x200B, 0x200C, 0x200D, 0xFEFF, 0x2060} for c in s),
}
print({k: v for k, v in tests.items() if v})
```

```bash
# 常用载体复核：先结构、后元数据、再做位平面/频谱；结果全部写到独立目录
pngcheck -v image.png
zsteg -a image.png
exiftool -a -u -g1 image.jpg
steghide info image.jpg
steghide extract -sf image.jpg -p 'PASSWORD' -xf extracted.bin
sox audio.wav -n spectrogram -o spectro.png
multimon-ng -t wav -a DTMF audio.wav
ffprobe -v error -show_format -show_streams video.mp4
unzip -l document.docx
pdfdetach -list document.pdf
```

- **三态落地：** 若 `pngcheck -v` 显示 CRC/IEND 正常、`zsteg` 提取出带 `PK\x03\x04` 且可列出条目的载荷，判 `confirmed`；若只在 PNG 中随机 LSB 命中可打印串，判 `open_proof_gap`；若 `bkcrack -L` 显示 ZipCrypto、已知明文满足长度且攻击返回三枚 key，再用 `-D` 生成副本并成功解压目标文件，判 `confirmed`；若只有 32 位随机十六进制串而无法解码出结构，不要把它当作密钥或 flag。
