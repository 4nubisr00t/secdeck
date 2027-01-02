---
name: butian-report-submit
description: 补天漏洞标准化报告制作、只读复现取证、原始终端截图与图像层脱敏、UEditor 内联截图、表单回填与浏览器提交全流程（含扩展冲突/UEditor/极验排障）
whenToUse: 在补天(butian.net)整理并提交 Loo 漏洞报告、把复现证据写成报告/打码截图、刷新后恢复被清空的表单、正文需内联截图、或点“提交漏洞”无反应/校验报错时
role: reporting
enabled: true
---

# 补天标准化报告与自动化提交

目标：把“证据整理 → 报告定稿 → 富文本内联截图 → 表单回填 → 提交确认”做成可重复流程。核心不是硬点按钮，而是**先确认页面真实状态，再按页面自己的控件与编辑器写值，最后以详情页 ID 为准验收**。

## 0. 交付与红线

- 只操作用户授权的已登录 Chrome；凭据不复制到脚本/报告，`PHPSESSID`、Cookie、token 一律脱敏。**原始终端截图是唯一例外**：它可短暂包含实时敏感值，但只留在本地临时目录，打码后立刻删除，交付件只用打码图。
- 原漏洞 PoC 里只留下复现最少证据和清理情况，不把可重复拿 shell 的临时入口留在目标上。
- **用户手工删减/改写过的报告正文就是有效版本**。和旧稿 diff 发现缺段时，先问清或按用户最新说明，不要擅自用旧长稿覆盖。
- **先复现，再写报告；用户限定只读就只做只读**。用户说“别做任何破坏性行为，只要够证据的截图”时，禁止重做写入/删除/改配置，报告结论同步降级到只读可证范围，不能把旧稿里的写删结果当成这次已复核。
- 不虚报成功。出现 `QTVA-…` 详情页、页面显示报告/图片/分类，才说提交成功。
- 极验只做正常点击/等待；出现滑块或点选时请用户在浏览器完成，不伪造验证码 token、不重放 token。

## 1. 先保存，再刷新

刷新会清空标题、URL、选项、图片编辑器与附件；厂商/域名可能因浏览器回填还在，不能据此判断其他字段也在。

在任何刷新、换 DevTools 停靠、关闭 DevTools 之前，先抓完整现场：

```js
// DevTools Console（同步表达式可直接 copy）
copy(JSON.stringify({
  url: location.href,
  controls: Array.from(document.querySelectorAll('input,textarea,select')).map(e => ({
    tag: e.tagName, type: e.type || '', name: e.name || '', id: e.id || '',
    value: e.value ?? '', checked: !!e.checked,
    selectedText: e.tagName === 'SELECT' && e.selectedOptions[0] ? e.selectedOptions[0].textContent : '',
    visible: !!e.offsetParent
  })),
  ue: (() => { try { const u = UE.getEditor('detail'); return { content: u.getContent(), len: u.getContent().length }; } catch (e) { return { error: String(e) }; } })()
}))
```

立即把系统剪贴板写到工作区的 `form-state-<日期>.json`。同时把“当前原样值”和“准备好但未提交的正文”分文件保存。`detail` 若含内联图片，`getContent()` 是 HTML，不能只存 `innerText`。

## 2. 报告定稿（制作层）

### 2.1 标准结构

使用 [templates/report-template.md](templates/report-template.md)：

1. 标题：`单位名称 + 资产/官网 + 漏洞类型`（简洁、可搜索）。
2. 一句话简述：入口 → 前置 → 核心原语 → 最终影响，不贴大段代码。
3. 归属证明：只写有证据的归属。官网品牌、页脚备案号、TLS 证书 O 字段、官方 ICP 查询结果要分别标明来源；没拿到官方 ICP 查询截图时，不要把“ICP 备案主体=证书 O”写成已核实，也不要把品牌名和法人主体混写。截图尽量保留地址栏或官方查询信息。
4. 概述与影响边界：说明是链条就不要写成多个独立漏洞；只读复核就只写只读可证内容，不夸大。
5. 复现步骤：按“匿名/低权前置 → 原语1 → 原语2 → 影响验证”编号。每步注明请求、关键参数、响应特征、对应图号。
6. 完整数据包：最少必要的 raw HTTP/命令，不能只有请求行+Host。至少写清：请求/响应状态与关键头、响应体结构（密文可截断）、前端 JS 完整 URL 与关键代码片段、解密算法/模式/填充/编码、签名算法与参数、可复现的最小命令；`Cookie`、临时凭据、签名在文本版用占位符。公开前端 JS 中写死的对称参数是漏洞证据，不属于用户凭据，应保留。
7. 验证结果与危害：只列有响应/截图支撑的结论，并区分“实测”与“配置风险”。实测只对自建对象写入/删除，就不能写“可覆盖/删除既有业务文件”；`GetBucketAcl` 返回 `public-read-write` 只证明桶 ACL 配置风险，不等于已实测匿名写入；`public-read` 也不等于匿名 `ListObjects` 一定 200；桶名只能说明命名暗示的业务类别，不能写成已验证桶内容；没做频率/配额测试就不写“无限次”。
8. 证据截图清单：每图有文件名、编号、真实截图说明。
9. 修复建议：逐缺陷给出具体改法（验签、输入来源白名单、模板/路径/函数执行限制等），不用“加强安全”空话。
10. 测试说明：时间（带时区）、无危害命令、清理/恢复情况。

### 2.2 证据图规则

- **铁律：先截原样，再图像层打码。** 真实终端/浏览器里运行真实命令并原样输出完整响应头、响应体或 JSON；**不得**在打印阶段用 `<redacted>`、`***`、自定义掩码或摘要输出冒充原始输出截图（实测被用户明确否决）。脚本只负责真实请求和原样打印，截图拿到未脱敏原图后，再用图像处理（PIL 实心矩形覆盖/强马赛克）打码，并用多模态视图检查。
- 打码边界：临时 `accessKeyId/accessKeySecret/securityToken`、Cookie/会话值、签名、可用密文（若公开密钥可解密则等同凭据）必须遮；公开前端 JS 写死的 `aesKey/iv` 是漏洞证据而非用户凭据，应保留以保持可复现。遮罩要盖住完整敏感值及换行续行、结尾引号/逗号、`Set-Cookie` 值等；标签名、状态码、响应头名、解密模式、字段名、桶/区域/域名等非敏感结构保持可读。打码后检查无原值残留。
- 原始未脱敏截图只留 `raw_private/` 等临时目录，绝不放进交付目录；打码图另存干净目录，交付后立即删除原始截图和临时服务。只裁剪空白边距可以，不能重绘/合成终端画面。
- 用真实 conhost/Windows Terminal/Chrome 窗口截图；终端图保留命令、完整响应、UTC 时间戳。`requests` 自动解压 gzip 时若响应头仍有 `Content-Encoding: gzip` 而打印明文，图注/正文要说明是客户端解压后的明文。
- 按授权范围取证：只读模式下 `ListObjects` 用 `max-keys=1`、不下载对象内容、不写不删不改配置、不压测；旧稿中的写删截图不能冒充本次复核，只能明确标注“历史记录，本次未复验”或不用。
- 图片按正文引用顺序 `图1…图N` 命名；如 `图3-伪造微信回调-响应下发users_id=1.png`。补天详情编辑器现版本支持正文直接传图，**截图应内联到详细细节**。右侧“附件”只接受压缩后的组件/固件/视频（页面提示 `zip/rar`、≤50M）；不要把图片 zip 当唯一证据，正文会看不到。
- UEditor 本地上传约束（页面实测）：`serverUrl=/Home/Ueditor/index`、`imageActionName=uploadimage`、字段 `upfile`、单图 ≤2,048,000 字节、类型 png/jpg/jpeg/gif/bmp。改用内联图后同步改正文措辞，不再写“已作为附件上传”。图注可保留原始文件名作追溯。
- 若某图 > 2MB：无损压/缩放或截成可读的多张；禁止用 `data:` base64 直接塞正文（体积爆炸且后端可能拒收）。

## 3. 先修页面环境，再填表

### 3.1 按钮没反应的第一诊断

点“提交漏洞”无跳转、无提示，不一定账号/权限问题。打开 DevTools Console 看点击时的异常：

| 症状 | 根因/处理 |
|---|---|
| `Uncaught Error: not import language file`，资源路径出现 `…/Loo/chrome-extension://<id>/…/lang/zh-cn/zh-cn.js` | 扩展在页面注入脚本污染 UEditor 资源路径。点名常见罪魁：**WebRTC Control**（本机 id `fjkmabmdepjfammlpliljpnbhleegehm`，manifest 在 `*://*/*`、`document_start`、all_frames 注入）。先禁用该扩展/停止本站注入，再刷新重登录态页面。 |
| `TypeError: Cannot read properties of undefined (reading 'nodeType')` at `isEmptyBlock` → `hasContents` → `getContent` → `tijiaoVerify` | UEditor 半初始化，表单前置校验调用 `getContent()` 崩掉，异常在验证码/提交请求之前。修扩展或加载环境后再提交。 |
| 同一按钮开始弹“请选择漏洞类型/字段不能为空”等业务提示 | 说明前置校验已恢复，转入正常填表流程。 |
| 禁用扩展刷新后仍有缓存错误 | 清本站缓存/硬刷新；仍不行再换无扩展的已登录页面，不要 Console 伪造请求跳过业务校验。 |

确认编辑器真的可用，不是只看页面外观：

```js
typeof UE === 'object'
Object.keys(UE.instants)               // 应含引用 detail 的实例；本例 key 为 detail
UE.getEditor('detail').getContent().length
```

### 3.2 字段自动化写入的硬规则

- 页面是 jQuery/Vue 混合老表单。写值要触发 `input`、`change`；下拉依赖/复选框列表是异步渲染的，**写完等 DOM 真出现再点选**，不要立即读。
- `select[name=...]` 尽量按 option 的 value 或 label 选，不凭坐标；值以页面实测为准。
- checkbox 看 `.checked` 而非 `.value`：`anonymous` 的 value 可以是 `"0"`，但 checked=true 才表示匿名。
- 多个同名控件：`select[name=mission_id]` 外还有 hidden 镜像；选完下拉后把 hidden 同步为同值，避免序列化取错。
- **已有预填值先核对再保留**：厂商名称、host、匿名勾选、协议勾选常已由项目或用户填好，值正确就不要为了“我来填”而乱改；用变更前快照区分预填与空值。用户只让“填表”没说改归属时，保留有效预填字段。
- `+添加URL` 必须通过真实链接点击扩充，直到 `input[name="url[]"]` 数量够，再逐条写；URL 要相关（漏洞接口、入口页面、前端 JS 等），不要凑无关条数。点击锚点可能把 hash 变成 `#@` 并滚动，填完可用 `history.replaceState(null,'',location.pathname+location.search)` 清掉 hash，不必刷新。
- 下拉值以当页真实 option 为准，别抄旧案例编码。页面选项会随版本变化：`type` 可能没有“未授权访问”等语义，应选最接近的页面选项并在交付摘要中说明；`level` 默认往往是低危，需按实际影响显式选择；行业大类会异步生成数字 name 的行业分类复选框，选完要等 DOM 真正出现再勾选；地区是省→市→区级联，`city` 的 value 可能不是直观的“某市”文本。行业/地区按目标实际业务与证据选择；区县线索可从页脚备案编号的地区码推断，不确定就不要硬编联系方式。
- 用 [scripts/butian_console.js](scripts/butian_console.js) 的 `ButianAuto` 做基础写入/快照，不要每次手抄一堆 DOM 代码。

### 3.3 详细细节必须走 UEditor API

**“详细细节”的写作口径（用户实测要求）**：真实提交时只写“具体复现过程”——漏洞概述一两句、编号步骤（请求/参数/响应特征/关键代码/结果）、影响与验证边界即可；不要把整份报告 PDF、模板附录、测试流水账、完整修复方案全灌进去。修复方案放 `repair_suggest`，简要描述短且不放具体 URL。平台要求内联两类截图：厂商归属证明 + 完整复现过程；正文图号与上传图一致。

刷新且扩展正常后，原始 `textarea[name="detail"]` 只保存占位 HTML 或不可见；`textarea.value` 不是用户正文。直接给它赋值/写 `.value` 会报 `undefined`/根本不提交。

```js
const ed = UE.getEditor('detail')
ed.setContent(finalHtml)              // HTML 段落，不要塞纯文本
ed.getContent().length                 // 实际存储 HTML 长度
Array.from(ed.document.querySelectorAll('img')).map(i => ({
  ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth, h: i.naturalHeight, src: i.src
}))
```

注意：`getText()` 在某些精简 UEditor 构建里不存在，会报 `...getText is not a function`；只用 `getContent()` / `ed.document.body.innerText`。异步脚本里 `copy()` 往往不是可用的 DevTools command-line API，结果先挂 `window.__result`，完成后再在 Console 输入 `copy(JSON.stringify(window.__result))`。实测 8 张图 `getContent().length=5869`、`innerText` 3214 字、8/8 `img.complete && naturalWidth>0`，末段“验证边界”完整即正常；不仅看编辑器界面是否显示。

### 3.4 接管用户已登录 Chrome 的实测方法

用户说“控制我的谷歌浏览器”时不要另起无登录态调试 profile。Chromium 系列可能已带调试端口运行：读取其用户数据目录下 `DevToolsActivePort`（第一行端口、第二行 `/devtools/browser/<uuid>`），用 websocket 连 `ws://127.0.0.1:<端口>/devtools/browser/<uuid>`；`Target.getTargets` 只筛 `type==='page'` 且 URL 含 `/Loo/submit` 的标签，`Target.attachToTarget({targetId,flatten:true})` 后用带 `sessionId` 的 `Runtime.evaluate`（`awaitPromise:true,returnByValue:true,userGesture:true`）执行 `ButianAuto` 与页面值回读。实测该端口 `/json/version` 可能返回 404，但读取 `DevToolsActivePort` 的原始 ws 仍可控制；不能因 HTTP 404 就断言没有调试口。只操作目标提交标签，不读其他无关标签的 cookie/内容，不关闭用户窗口。

## 4. 截图内联上传（自动化路径）

### 4.1 起本地临时 CORS 文件服务

把“仅当前工作区截图目录”短期暴露到回环地址；用后立即杀进程：

```powershell
python "<BaseDir>/scripts/cors_image_server.py" --root "<work_dir>/screenshots" --port 8765
```

服务需带 `Access-Control-Allow-Origin: *`、`Access-Control-Allow-Private-Network: true`（处理 Chrome PNA 预检）。HTTPS 的补天页面可 `fetch('http://127.0.0.1:8765/…')` 取本地图。先测 `fetch(base+'/').then(r=>r.text()).then(t=>window.__t=t.length)`。

### 4.2 页面内走 UEditor 上传接口

把 [scripts/butian_console.js](scripts/butian_console.js) 贴进 Console 后：

```js
// 1) 实际文件名数组，顺序即图一…图九
window.__up = await ButianAuto.uploadImages([
  '图1-首页顶部-含地址栏.png',
  '图2-工信部ICP备案-官方详情.png'
  /* …补全 */
], { base: 'http://127.0.0.1:8765' })

// 2) 每个结果要么 {i,name,status:200,json:{state:'SUCCESS',url:'https://oss-…png'},bytes}
//    要么 {error}。必须逐张检查 state==='SUCCESS' 且 url 为 https。
```

底层请求（与手工上传等价）：`GET http://127.0.0.1:8765/<encodeURIComponent(原文件名)>` → Blob → `FormData` 字段 **`upfile`**，文件名用 ASCII 如 `fig3.png` → `POST /Home/Ueditor/index?action=uploadimage&encode=utf-8`，`credentials:'include'`。成功响应形如：

```json
{"state":"SUCCESS","url":"https://<oss-host>/butian-public/<hash>.png","title":"","original":"fig3.png"}
```

实测经验：9 张串行中第 9 张可能长时间挂起，重新单独上传即可拿 URL（重复上传无副作用，只多一个未引用对象）。helper 每张内置超时+重试；仍失败就单独重试并保留成功 URL 列表。不要并发轰炸。

上传后校验：

```powershell
foreach ($u in $urls) { curl.exe -s -o NUL -L -w "%{http_code} %{size_download}`n" $u }
```

应对回 200 且字节数与本地图一致（OSS 对 `.png` 可能返回 `application/octet-stream`，浏览器仍可解码；最终要看页面 `naturalWidth>0`）。某些图 `naturalWidth` 要等滚动到可见处/懒加载后才变非 0，滚动编辑器到可见再复查。

### 4.3 正文 HTML 生成与写回

1. 先确定用户最终正文（保留其有意删减）；把第一段/图注说明改成“截图已直接上传在本报告/如下”，避免与内联交付矛盾。
2. `detail` 文本按行转 HTML：`& < >` 转义，每个非空行 `<p>…</p>`；代码/数据包每行也可独立段落，Q全文可读。
3. 在图一…图九的图注段后依次插入：`<p style="text-align:center;"><img src="<OSS URL>" alt="图一" title="原始文件名" style="max-width:100%;" /></p>`。
4. 用 [scripts/build_detail_html.py](scripts/build_detail_html.py) 生成并核对图片数；贴入 UEditor 后检查 `getContent().length`、`innerText` 首尾/关键特征（如版本号 `x.y.z`）与 `imgCount`。

```powershell
python "<BaseDir>/scripts/build_detail_html.py" --plain detail-final.txt --urls upload-results.json --out final-detail.html
```

## 5. 回填清单与提交

### 5.1 填完必须逐项核对快照

- 厂商/资产范围/域名（`host` 按页面要求可为主域名；具体保留值以当页提示与用户预填为准，不要硬抄旧案例域名。若用户/项目已预填且有效，保留并在交付摘要标注）。
- 标题、相关入口 URL（每条能独立定位，不凑无关条数）、漏洞类型双下拉、等级（默认低危/请选择要明确改）。所有选项编码以当页实测为准，例如：`company_name=<示例厂商>`、`host=<主域名>`（已有有效预填则保留）、`selCate=<类别 value>`、`attribute=<事件型/通用型 value>`、`type=<最接近的漏洞类型 value>`、`level=<按实际影响选择>`、`industryLoo1=<行业大类 value>`、行业子类复选框、`province/city/county` 三级级联；选项编码随页面版本变化，当页实测优先。
- 活动/任务：用户没要求就不要乱选；选了任务要确认 hidden 镜像与 visible select 值一致。
- 简要描述（短、不堆 URL/完整 payload）、详细细节富文本（只写具体复现过程，N 张内联图全部加载成功、首尾完整）、修复方案（放独立字段、长度对得上）。
- 行业、行业分类复选框、省市区（级联完成后三值有效）、联系方式（可选空）、匿名勾选、协议勾选。
- 传图上传件不是附件；若还要传 zip，确认附件控件收到 `File` 且页面显示上传成功，不把文件路径塞普通文本框。

用 `ButianAuto.snapshot()` 保存最终 JSON，至少核对：
`title.length>0`、`urls` 全部以 `http` 开头且数量齐、`descLen/repairLen` 等于定稿字符数、`detail imgs=N` 且 `naturalWidth>0`、所有必选 checked、类型/等级/行业/地区值正确。另存 `form-state-<date>-pre.json` 与 `form-state-final.json`，以及上传结果 `upload-result.json`（每张 `state==='SUCCESS'` 且 https URL）。

### 5.2 提交动作

**用户说“先别提交/只填表”时到此为止**：不点 `#tijiao`、`#btnSub` 或任何“提交漏洞”，也不触发 `tijiaoVerify`/极验；回读最终快照与页面截图，明确告知“草稿已填、未提交”，并停止本地 CORS 服务。

1. 点真实按钮：Console 可 `document.getElementById('tijiao').click()`，或 CUA 点页面同名按钮；不要绕过 `tijiaoVerify` 直接构造请求。
2. 等待 GeeTest：先出现“智能验证检测中/由极验提供技术支持”，可能自动通过；若出滑块/点选，请用户手动完成。Console 的 `[Violation] Permissions policy … unload is not allowed` 和 Canvas2D 性能警告通常不是失败。
3. 观察是否跳转到详情页；成功标志为跳转到补天详情页 URL（形如 `https://butian.net/Home/Loo/detail/QTVA-<年份>-<编号>`）且正文能看到内联图。把提交编号记录进交付摘要。
4. 没有跳转：保留 Console 错误 + Network 失败响应 + 页面提示再处理；不要连续重复点造成重复提交。
5. 成功后停止本地 CORS 服务、保存最终快照/报告/URL 映射；若用户不再需要调试再关 DevTools。

## 6. 常见坑速查

- 刷新后仅标题/选项清了，底部 industry/repair 也空：以快照为准，看不到的 hidden/placeholder 不算已填。
- **脚本打印 `<redacted>`/摘要再截图不算原始截图**：违规。正确顺序是真实终端原样跑真实请求 → 截未脱敏原图 → PIL 等图像处理遮盖敏感值 → 多模态复核后交付打码图；原始未脱敏图放临时目录并删除。
- 只读要求下不要复测 PUT/DELETE；之前报告里的写入/删除验证不能写成“本次复核确认”。只读事实（如 STS 匿名签发、ListBuckets、ListObjects max-keys=1、GetBucketAcl 返回 public-*）足以成文时就据实写，不用为了显得严重而保留未复验的破坏性断言。
- 把 ACL 配置风险与实测越权分开：`GetBucketAcl=<Grant>public-read-write</Grant>` 是配置证据，不是匿名写入测试；`public-read` 桶匿名 `ListObjects` 仍可能 403；Bucket ACL、RAM 权限、对象级 ACL 是三件事，别混写。没做对象下载就写“未读取业务对象内容/仅元数据”。
- 归属证据不足时宁可缩窄表述：官网页脚备案号、TLS 证书 O 字段、官方 ICP 查询主体各是各的；没有官方查询截图就不要写“ICP 主体已核实为某公司”。图表/报告标题不要写“可写可删”这类超出本轮实测的后果。
- 表单 `textarea[name="description"]` 可能被 `<meta name="description">` 干扰，读值必须限定 `textarea`；`type` 下拉没有“未授权访问”等目标选项时选最接近项并在交付摘要里明确告诉用户，不要默默换类型。`level` 默认低危必须显式改。
- 提交页的 +添加URL 链接可能把 hash 改成 `#@`；属正常锚点行为，填完清 hash 即可，勿因此刷新丢表单。UEditor 写完检查 `imgCount`、`naturalWidth>0`、`innerText` 首尾与总字数；全部图均须加载成功。
- 用户不要求提交时，不要好心测试 `tijiaoVerify` 或点提交按钮；GeeTest、失败重试和真正提交是单独授权动作。
- 旧截图 zip 上传成功不代表正文有图；审核要求正文可读证据，用内联图。
- `document.querySelector('[name=description]')` 等可能因编辑器/模板重名返回怪对象：尽量精确 `textarea[name=...]`、`select[name=...]`，读值前判空。
- 页面残留橙色“漏洞名称不能为空哦~”可能是旧校验 DOM，不说明当前值仍空；以 DOM 快照和重新提交时结果为准。
- DevTools 刚关闭/刷新时 CUA 截图可能短暂空白或旧帧，重取截图或让页面稳定后再判断；不要据此重刷新丢表单。
- 不要无脑照抄完整旧稿。用户特意删减的版本保持删减；只修交付方式相关措辞与图号映射。
- 任何本地临时 server / console 全局都记得收尾；最终交付写一份 `form-state-final.json`、`detail-final.html`、图片 URL 映射、提交编号即可复现。

## 领域自然分裂点

- **与 `vuln-report-evidence` 的职责边界**：事实、复现证据、原始终端/浏览器截图、图像层脱敏与通用漏洞报告写作属于阶段 3 的 `vuln-report-evidence`，由它先产出可复核的事实底稿；本技能只负责“补天平台专属”的报告结构化、UEditor 富文本内联截图、表单字段回填与页面状态核对。
- **触发条件**：仅当用户明确指定要在补天（butian.net）平台填表/整理提交稿时才与本技能协同；未指定平台时默认交付通用报告，不主动打开补天页面。
- **默认动作**：只填表、不点提交。用户没有明确要求“提交/发布”时，不触发 `tijiaoVerify`、极验或任何提交按钮，回读最终快照并告知“草稿已填、未提交”。
- **证据口径**：本技能不重新定义漏洞结论；若只读复核与旧稿结论冲突，以阶段 3 本轮取证事实为准，并同步收窄报告措辞。
