---
id: file-upload-and-path-traversal-matrix
title: "文件上传与路径遍历矩阵：Nginx/Apache/IIS/Tomcat/PHP-FPM 解析差异、ZipSlip、编码变体与 SVG/PDF/ImageMagick 解析面"
category: 01-Web
subcategory: file-upload
granularity: matrix
summary: "Nginx/Apache/IIS/Tomcat/PHP-FPM 上传扩展名与解析差异、Content-Type/魔数/二次渲染边界、ZipSlip 与符号链接归档解压校验、Linux/Windows 路径遍历编码变体、SVG/PDF/ImageMagick 解析面安全检查矩阵与无害验证命令。"
prerequisites:
  - "已获授权目标与可上传/可回读的测试位置；只上传无害测试文件（标记文本/纯色图/空归档），测试后清理"
  - "先确认 Web 服务器、PHP/Java/Node 运行时与上传目录是否可被静态解析；上传目录应视为不可信存储"
  - "不要上传真实 webshell 或破坏性载荷到非隔离目标；需要证明执行链时只在自建靶场完成"
reliability: medium
tags: [file-upload, path-traversal, nginx, apache, iis, tomcat, php-fpm, extension-parsing, magic-bytes, content-type, polyglot, zipslip, symlink, tar, archive, svg, pdf, imagemagick, exif, encoding, traversal]
sources:
  - "PayloadsAllTheThings/Upload Insecure Files/README.md"
  - "PayloadsAllTheThings/Upload Insecure Files/Extension PHP/README.md"
  - "PayloadsAllTheThings/Directory Traversal/README.md"
  - "PayloadsAllTheThings/Zip Slip/README.md"
  - "PayloadsAllTheThings/File Inclusion/README.md"
  - "strix/strix/skills/vulnerabilities/insecure_file_uploads.md"
  - "strix/strix/skills/vulnerabilities/path_traversal_lfi_rfi.md"
  - "hack-skills/skills/upload-insecure-files/SKILL.md"
  - "hack-skills/skills/path-traversal-lfi/SKILL.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 上传扩展名 / 解析差异矩阵

| 栈 / 组件 | 解析规则（关键默认） | 常见绕过扩展名 / 文件名 | 触发条件 | 失败/误报边界 |
|---|---|---|---|---|
| Nginx + PHP-FPM | `location ~ \.php$` 正则匹配 URI 尾；`fastcgi_split_path_info` 未配置时 `/a.jpg/foo.php` 可能整体交给 PHP；`try_files $uri =404` 决定文件必须存在 | `a.jpg/foo.php`、`a.php.jpg`（取决于正则锚定）、`a.php%00.jpg`（旧版） | `cgi.fix_pathinfo=1`（PHP 默认常见）且上传目录存在可解析文件、Nginx 把 PATH_INFO 传给 FPM | 现代 PHP-FPM 对不存在脚本返回 "Access denied"/"Primary script unknown"；`try_files` 配了则不走 fallback；看响应体而不是猜 |
| Apache + mod_php/FPM | `AddHandler application/x-httpd-php .php` 对任意扩展名命中；`AddType`/`AddHandler` 合并；`MultiViews` 开启时 `/a` 可匹配 `a.php`；`.htaccess` 可覆盖（`AllowOverride`） | `a.php.jpg`、`a.jpg.php`、`a.phar`、`a.phtml`、`a.pht`、`a.php5`、`.htaccess`、`a.php.`（Windows 尾点） | 上传目录允许 `.htaccess` 或被 `AddHandler` 覆盖；`Options +ExecCGI` | 只允许 `FileMatch`/`Files` 匹配特定后缀时不一定生效；`mod_security` 可拦；`AllowOverride None` 时 `.htaccess` 无效 |
| IIS / ASP.NET | 按 `web.config` `<handlers>`/`<mimeMap>` 与请求过滤匹配；尾随 `.`/空格/`::$DATA` 在 NTFS 上等价；经典 ASP 扩展 `asp`/`asa`/`cer`/`cdx` | `a.asp;.jpg`（旧版）、`a.asp%00.jpg`（旧版）、`a.aspx.`、`a.asp::$DATA`、`a.cer`、`a.cdx` | 允许上传到可执行目录且 handler 映射宽松；IIS 请求过滤未拒绝 | IIS 10 默认拒绝 `%00`、尾点被规范化；`web.config` 通常不可上传；看 404.7/404.3 错误码 |
| Tomcat | JSP servlet 映射 `*.jsp`/`*.jspx`；`/a.jsp/` 可能按路径参数映射到 JSP；`;` 分号参数被剥离；`WEB-INF` 受保护 | `a.jsp`、`a.jsp/`、`a.jsp%3f`、`a.jsp;.jpg`、`a.jsw`（若映射）、`a.jspx` | JSP 文件可写且可被容器访问；DefaultServlet `readonly=false`（PUT）；见 CVE-2025-24813 路径等价条件 | 只读 DefaultServlet / 禁止 PUT 时不成立；`WEB-INF` 下文件不应可直接访问；看容器 404/400 |
| PHP-FPM 其他 | `cgi.fix_pathinfo`、`security.limit_extensions`（默认 `.php` 等）、`open_basedir`、`disable_functions` | `a.php/`、`a.php/.jpg`、`a.phar`（`phar://` 触发）、`.user.ini`、`.htaccess` | PATH_INFO 交给 PHP 且 `limit_extensions` 放行；上传 `.user.ini` 设 `auto_prepend_file` | PHP 8.x 对 `phar://` 默认延迟（见反序列化文档）；`security.limit_extensions` 限制非 `.php` 时 jpg 不执行 |
| Node/Express (multer/静态) | `express.static` 直接按路径提供文件；`multer` 不校验类型；按 `path.extname` 决定存储名 | 任意扩展名落盘到 `public/uploads`，`.html`/`.svg`/`.js` 被浏览器执行 | 存储目录由静态中间件暴露；无独立下载路由强制 `Content-Disposition: attachment` | 仅返回 JSON 元数据、不提供静态访问时无法直接执行；需看响应头 `Content-Type`/`X-Content-Type-Options` |
| 通用二次渲染/校验 | `getimagesize()` 只看头部；`finfo` 看魔数；图片库重新编码会丢弃尾部附加数据 | GIF89a 头 + PHP 代码、JPEG 注释段、PNG `tEXt`、多韵文件（polyglot） | 校验只看 `Content-Type`/头几个字节/可被 `imagecreatefrom*` 重新编码 | 严格重编码（拆像素再写新图）会清除附加载荷；`getimagesize` 通过不代表可执行；需看服务端实际落盘内容 |

### 2. Content-Type / 魔数 / 二次渲染边界

| 校验方式 | 可信度 | 绕过/边界 |
|---|---|---|
| 客户端 `Content-Type` | 不可信（可任意设置） | 改成 `image/png` 即过；只能当提示 |
| 扩展名黑名单 | 低（黑名单易漏） | `.phtml`/`.phar`/`.php5`/大小写/尾点/分号/双扩展名；应改白名单+服务端重命名 |
| 魔数/`getimagesize` | 中（只看开头） | GIF89a/JPEG/PNG 头部后追加任意内容；需配合不落可执行目录 |
| 二次渲染（GD/ImageMagick 转码） | 高（若真重编码） | 注意 ImageMagick 自身解析漏洞、SVG/PDF delegate、EXIF 元数据保留；gif 多帧可能保留附加块 |
| 内容分发头 | 防浏览器执行 | `Content-Disposition: attachment; filename*=UTF-8''...` + `X-Content-Type-Options: nosniff` + 独立域名；不要在上传目录开启脚本解析 |
| 存储位置 | 决定性 | 上传目录禁止脚本执行（Nginx `location ^~ /uploads { ... }` 无 PHP handler；Apache `php_flag engine off`；Tomcat 独立存储不放 webapps） |

### 3. 归档解压（ZipSlip / Symlink / Zip Bomb）检查矩阵

| 归档类型 | 危险条目 | 易受影响 API / 库 | 正确校验 |
|---|---|---|---|
| ZIP | 条目名含 `../`、绝对路径 `/etc/...`、Windows 盘符 `C:\`、`..\\` | Java `ZipInputStream`/`ZipEntry.getName()`、Apache Commons Compress、Node `adm-zip`/`unzipper`、Go `archive/zip` 直接拼接、旧版 Python 手工解压 | 规范化后确认目标路径仍在目标目录内（`resolve()` + `startsWith(root + sep)`），拒绝绝对路径与盘符；不信任 `getName()` |
| ZIP 符号链接 | Unix mode 里 `S_IFLNK` 条目指向 `/etc/passwd` 或 `../../` | 解压后保留 symlink，后续 `readFile`/打包跟随 | 解压时拒绝 symlink/硬链接条目，或解压后 `lstat` 检查并删除 |
| TAR/TAR.GZ | `../`、绝对路径、symlink/hardlink 条目、`PAX` 扩展头 | Python `tarfile.extractall`（旧默认不安全；3.12 需显式 `filter='data'`）、Go `archive/tar` 手工拼接、Node `tar` 包旧版 | 使用库的 `filter='data'`/安全模式，或手工逐条校验路径与类型；限制解压总量/条目数 |
| 归档炸弹 | 高压缩比（几 KB 解出 GB）、嵌套归档、重复文件 | 任何递归解压 | 限制解压后总大小、文件数、压缩比与递归深度；在独立配额目录/磁盘配额中解压 |
| 文件名编码 | NFD/NFC、NUL 截断、超长名、Unicode 双向控制符 | 文件系统/对象存储/下载响应头 | 生成服务端随机文件名，保留原文件名仅作展示（转义/截断），不使用原始名拼路径 |

### 4. 路径遍历编码变体矩阵

| 目标 OS / 场景 | 变体 | 说明 |
|---|---|---|
| Linux | `../`、`..%2f`、`%2e%2e/`、`%2e%2e%2f`、`%252e%252e%252f`、`..%5c`、`....//`、`..;/`、`%c0%ae`（旧解码器 overlong） | 取决于入口解码次数与规范化时机；`--path-as-is` 保留 `..` |
| Windows | `..\`、`..%5c`、`%2e%2e%5c`、`..%255c`、`/..\`、`C:\Windows\win.ini`、`\\?\`、`::$DATA`、尾随点/空格 | 反斜杠与斜杠等价；IIS/ASP.NET 可能先规范化；`::$DATA` 为 NTFS 默认流 |
| 空字节 | `%00`、`\x00` | 旧 PHP/Java/Node 绑定可能截断后缀；现代运行时多已修复，但可作为版本线索 |
| 绝对路径 | `/etc/passwd`、`file:///etc/passwd`、`/proc/self/environ` | 参数直接拼 `base + userInput` 时绝对路径可能覆盖 base（Python `os.path.join(base, "/etc/passwd")` 返回 `/etc/passwd`） |
| 伪协议 | `php://filter/convert.base64-encode/resource=index.php`、`phar://`、`zip://`、`file://` | 文件包含/流包装器场景；需要 `allow_url_include`/流支持；`php://filter` 可读源码 |

### 5. SVG / PDF / ImageMagick 解析面安全检查

| 载体 | 风险 | 无害验证 | 边界 |
|---|---|---|---|
| SVG | 内嵌 `<script>`、`onload=`、`<foreignObject>`、外部 `<image href>`/`<use>`、XXE（旧解析器） | 上传只含 `<svg xmlns=...><text>probe</text></svg>` 的原样服务响应；看是否被当 HTML 渲染（`Content-Type: image/svg+xml` + `X-Content-Type-Options: nosniff`） | 作为 `<img>` 引用通常不执行脚本；直接打开 SVG 或内联 `<svg>` 才可能 XSS；需看解码/消毒流程 |
| PDF | 内嵌 JS、Launch Action、表单提交、外部链接、解析器漏洞 | 只读页面元数据/文本层；不改文件；检查服务端是否抽取文本/缩略图 | 浏览器 PDF 阅读器沙箱差异大；重点是解析服务端（PDFBox/poppler/ghostscript）版本 |
| ImageMagick / GraphicsMagick | `delegate` 调用（历史上的 ImageTragick）、`MVG`/`MSL` 指令、SVG 经由 delegate、Ghostscript 处理 PDF/EPS | `identify -verbose`/`convert` 仅对无害测试图；核对 `policy.xml` 禁用 coder | 现代 ImageMagick 默认 policy 限制 coder；但业务若自行放宽仍危险；看 `delegates.xml`/`policy.xml` |
| EXIF / 元数据 | GPS/设备/作者/缩略图/注释段残留；二次上传泄露 | `exiftool file.jpg` 只读 | 图片压缩/转码可能保留 EXIF；需验证二次渲染是否剥离 |
| 动态图像/视频 | 多帧 GIF 附加脚本、HLS/RTMP 外链、FFmpeg 解析漏洞 | `ffprobe` 只读探测 | 重点看转码服务版本与参数（`-vf`、`concat`、字幕）；不要上传恶意样本到非隔离环境 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **上传能否执行取决于"解析器组合"而非扩展名本身**：文件必须落在一个会被 Web 服务器/应用服务器当代码解析的路径，且扩展名/路由命中处理器（Nginx `location ~ \.php$`、Apache `AddHandler`、Tomcat `*.jsp`、IIS handler）。把上传目录放到静态无脚本解析的路径（独立域名/对象存储）是根本修复；仅靠前端校验或 `Content-Type` 检查无效。
- **双扩展名/尾缀绕过依赖服务器匹配方式**：Apache `AddHandler` 按任意扩展名匹配，故 `a.php.jpg` 可能被执行；Nginx 正则锚定 `\.php$` 时 `a.php.jpg` 不匹配，但 `/a.jpg/foo.php` 可能因 `PATH_INFO` + `cgi.fix_pathinfo` 落到已存在的 `a.jpg`；Tomcat 的分号参数与路径信息 `a.jsp/` 要让容器把请求映射到 JSP servlet。必须先确认具体服务器与配置，不能把一种绕过当成通用。
- **上传目录应视为不可信**：即使扩展名白名单严格，也有 `.user.ini`/`.htaccess` 配置注入、SVG/HTML 存储型 XSS、归档解压穿越、图片解析库漏洞、下载时的 `Content-Disposition`/`Content-Type` 问题。允许上传 `.htaccess`/`.user.ini`/`web.config` 本身就是配置接管面。
- **路径遍历的核心是"解码与拼接时机"**：入口层解码一次后校验，后续层再解码一次（`%252e`→`%2e`→`.`）；或者校验用字符串前缀判断（`/var/www/uploads` 开头），而 `os.path.join(base, userInput)` 遇到绝对路径会丢弃 base；Windows 反斜杠与 NTFS 尾点/ADS 进一步放大。校验必须在最终文件系统解析前，对规范化后的绝对路径做 `realpath` 并以目录分隔符为边界比较。
- **ZipSlip 不是"解压库漏洞"而是"条目名拼接"**：`entry.getName()`/`tarinfo.name` 由攻击者控制，直接 `new File(destDir, name)` / `path.join(destDir, name)` 即可跳出目录；符号链接条目还会让后续读写跟随到外部路径。解压前校验规范化后的目标路径位于目标目录内、拒绝绝对路径/盘符/NUL、跳过或拒绝 symlink，并限制解压总量。
- **SVG/PDF/图片处理是二次解析面**：服务端对上传文件的任何解析（缩略图、文本抽取、转码、杀毒、OCR）都引入新的攻击面；输出侧要强制下载语义（`attachment` + `nosniff` + 独立源/沙箱），输入侧用白名单与最小权限进程处理。ImageMagick 要用 `policy.xml` 禁用不必要 coder，不要用“改后缀/加 PNG 头”当安全校验。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### U1. 无害上传测试（标记文本/纯色 PNG，测试后删除）

```bash
TARGET="https://target.example.com"; COOKIE="session=ROLE_A_SESSION"
printf 'PROBE_ONLY_%s\n' "$(date +%s)" > /tmp/probe.txt
# 单个普通文本上传；接口名/字段名按实际替换
curl -sS -m 15 -X POST "$TARGET/api/upload" -H "Cookie: $COOKIE" -F 'file=@/tmp/probe.txt;type=image/png;filename=probe.png' -D /tmp/up.hdr -o /tmp/up.json
cat /tmp/up.json | head -c 500; echo; grep -iE '^(location|content-type|content-disposition):' /tmp/up.hdr
# 若返回下载 URL：核对响应头（不应被当 HTML/脚本解析）
URL=$(grep -oE 'https?://[^" ]+' /tmp/up.json | head -1); [ -n "$URL" ] && curl -sS -m 10 -I "$URL" | grep -iE '^(HTTP/|content-type|content-disposition|x-content-type-options|content-security-policy)'
```

### P1. 路径遍历编码探针（只读文件，用 `--path-as-is`）

```bash
TARGET="https://target.example.com"
for p in "/download?file=../../../../etc/passwd" "/download?file=..%2f..%2f..%2f..%2fetc%2fpasswd" "/download?file=%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd" "/download?file=%252e%252e%252f%252e%252e%252fetc%252fpasswd" "/static/%2e%2e/%2e%2e/etc/passwd" "/static/..%2f..%2fetc%2fpasswd" "/static/....//....//etc/passwd"; do
  curl --path-as-is -sS -m 10 -o /tmp/trav.out -w "%{http_code} %{size_download} $p\n" "$TARGET$p"
  grep -qE 'root:.*:0:0:|daemon:.*:1:1:' /tmp/trav.out && echo "  -> PASSWD_READ"
done
```

### Z1. 归档安全校验片段（Python，不落地）

```python
import io, os, tarfile, zipfile
ROOT = os.path.realpath("./extract-root")
os.makedirs(ROOT, exist_ok=True)

def safe_target(name: str) -> str:
    if "\x00" in name or name.startswith(("/", "\\")) or ":" in name.split("/")[0]:
        raise ValueError(f"absolute/drive/NUL name: {name!r}")
    target = os.path.realpath(os.path.join(ROOT, name))
    if not (target == ROOT or target.startswith(ROOT + os.sep)):
        raise ValueError(f"zip-slip blocked: {name!r}")
    return target

def check_zip(data: bytes):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            if (info.external_attr >> 16) & 0o120000 == 0o120000:   # S_IFLNK
                raise ValueError(f"symlink entry: {info.filename!r}")
            safe_target(info.filename)
            if info.file_size > 50 * 1024 * 1024:
                raise ValueError(f"too large: {info.filename!r}")

def check_tar(data: bytes):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as t:
        for m in t.getmembers():
            if m.issym() or m.islnk():
                raise ValueError(f"link entry: {m.name!r}")
            safe_target(m.name)
            if m.size > 50 * 1024 * 1024:
                raise ValueError(f"too large: {m.name!r}")
# 用法：check_zip(open("sample.zip","rb").read())；校验通过后再用 filter='data'（Py3.12+）解压
```

### S1. 三态判定

| 状态 | 判据 |
|---|---|
| `confirmed` | 上传的无害探针被服务端当脚本/HTML 解析执行（回显标记/可见脚本执行）；或只读路径遍历读到 `/etc/passwd` 等目标外文件；或归档条目可写到目标目录外 |
| `ruled_out` | 上传仅存对象存储且下载为 `attachment`+`nosniff`；路径遍历返回统一 404/403/重定向；解压拒绝穿越/symlink |
| `open_proof_gap` | 只看到扩展名白名单缺失/`getimagesize` 通过/仅上传路径可猜，但未证明解析执行或越界读；或只拿到静态文件访问 |
