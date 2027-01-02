---
id: framework-security-defaults-matrix
title: "九大 Web 框架安全默认值与危险覆写速查：Django/Flask/FastAPI/Express/Next.js/Spring Boot/Go/Laravel/Rails"
category: 01-Web
subcategory: framework-defaults
granularity: matrix
summary: "Django、Flask、FastAPI、Express/Koa、Next.js、Spring Boot/Spring Security、Go net/http 与 Gin、Laravel、Rails 在 CSRF、CORS、Cookie/Session、ORM 原始查询、模板自动转义、文件上传与重定向上的默认行为与危险显式覆写对照表。"
prerequisites:
  - "已获授权目标与源码/配置访问（白盒）或可观察的响应头/Cookie/错误页（黑盒）"
  - "先确认框架与版本（lockfile、build 配置、错误页、X-Powered-By、运行时版本），默认值随大版本变化"
  - "对照的是配置层默认值，不是某漏洞的利用链；命中危险配置后仍需证明可达与影响"
reliability: high
tags: [framework-defaults, django, flask, fastapi, express, koa, nextjs, spring-boot, spring-security, golang, net-http, gin, laravel, rails, csrf, cors, cookie, session, orm, sqli, template-escape, file-upload, open-redirect]
sources:
  - "cloudflare-security-audit/skills/security-audit/FRAMEWORK-DEFAULTS.md"
  - "cloudflare-security-audit/skills/security-audit/WEB-PROTOCOL-AND-AUTH.md"
  - "cloudflare-security-audit/skills/security-audit/ATTACK-CLASSES.md"
  - "strix/strix/skills/vulnerabilities/csrf.md"
  - "strix/strix/skills/vulnerabilities/open_redirect.md"
  - "strix/strix/skills/vulnerabilities/mass_assignment.md"
  - "hack-skills/skills/cors-cross-origin-misconfiguration/SKILL.md"
  - "hack-skills/skills/csrf-cross-site-request-forgery/SKILL.md"
  - "PayloadsAllTheThings/Open Redirect/README.md"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

### 1. 默认行为总表（默认安全 / 默认缺失）

| 框架 | CSRF | CORS | Cookie / Session | ORM 原始查询 | 模板自动转义 | 文件上传 | 重定向 |
|---|---|---|---|---|---|---|---|
| Django | `CsrfViewMiddleware` 在 `MIDDLEWARE` 中默认启用；`@csrf_exempt`/`CSRF_TRUSTED_ORIGINS` 放宽；`CSRF_COOKIE_SECURE` 默认关 | 需 `django-cors-headers`；`CORS_ALLOW_ALL_ORIGINS` 或宽 `CORS_ALLOWED_ORIGIN_REGEXES` + `CORS_ALLOW_CREDENTIALS` 才危险 | `SESSION_COOKIE_SECURE` 默认关、`SESSION_COOKIE_SAMESITE` 默认 `Lax`；`DEBUG=True`、`ALLOWED_HOSTS=['*']`、`SECRET_KEY` 泄露可伪造签名 Cookie（`PickleSerializer` 可 RCE） | `.raw()` / `.extra()` / `RawSQL` 不自动参数化；ORM `filter()` 默认参数绑定 | 默认开启；`TEMPLATES['OPTIONS']['autoescape']=False` 全局关闭 | `FILE_UPLOAD_HANDLERS`；`MEDIA_ROOT` 由应用/反代直接对外时绕过鉴权；`FieldFile` 校验依赖 form | `HttpResponseRedirect(user_input)` 开放重定向；`LOGIN_REDIRECT_URL` 常为固定值 |
| Flask | 无内置 CSRF，需 Flask-WTF `CSRFProtect`；`@csrf.exempt` 豁免 | `flask-cors` 的 `CORS(app)` 默认允许所有来源；`supports_credentials=True` 时任意站点可读登录态响应 | Session 是客户端 Cookie，仅签名不加密，`SECRET_KEY` 泄露可伪造；`SESSION_COOKIE_SECURE` 关、`SESSION_COOKIE_SAMESITE` 默认 `None` | Flask-SQLAlchemy `filter()` 参数绑定；`db.session.execute(text(...))` 字符串拼接不安全 | Jinja2 仅对 `.html/.htm/.xml/.xhtml`（2.2.3 起含 `.svg`）与 `render_template_string` 自动转义；`\|safe`/`Markup` 绕过 | 默认无限制（`MAX_CONTENT_LENGTH` 未设）；`send_from_directory` 路径需 `secure_filename`；MIME 不校验 | `redirect(request.args['next'])`、`url_for(..., next=...)` 开放重定向 |
| FastAPI | 无内置 CSRF；Cookie 鉴权接口需 `fastapi-csrf-protect` 或 SameSite 防护 | `CORSMiddleware` 需显式添加；`allow_origins=['*']` 且 `allow_credentials=True` 为危险配置（浏览器/Starlette 行为按版本核实） | 无内置 Session；Starlette `SessionMiddleware` 仅签名，`secret_key` 泄露可伪造；`set_cookie` 的 `secure` 默认 `False`，`httponly` 默认 `False`（需显式传） | SQLAlchemy `text()`/`execute()` 拼接不安全；ORM `filter()` 参数化；依赖注入里拼接 `order_by` 同样有风险 | Jinja2Templates 默认对 `.html` 自动转义；`\|safe` 绕过 | `UploadFile` 流式写入 `SpooledTemporaryFile`，默认无业务大小/类型校验（仅 `python-multipart` 解析） | `RedirectResponse(user_url)` 不校验目标；`/docs`、`/openapi.json` 默认开启（可作为接口发现面） |
| Express / Koa | 无内置 CSRF（`csurf` 已弃用）；Cookie 鉴权需 token/`Origin` 校验/SameSite | `cors()` 默认 `origin: '*'`；`origin: true` 反射任意来源，配 `credentials: true` 危险 | `express-session`：`cookie.secure` 默认关、`sameSite` 未设、默认 `MemoryStore` 不适合生产；`secret` 硬编码可伪造；Koa `koa-session` 签名 Cookie，`sameSite` 未设 | Sequelize `where` 对象/占位符安全，`literal()`/`query()` 拼接危险；Prisma `$queryRawUnsafe` 危险、`$queryRaw` 标签模板安全；Mongoose `$where`/操作符注入危险 | 无内置；EJS `<%= %>` 转义、`<%- %>` 原始；Pug `#{}` 转义、`!{}` 原始；Handlebars `{{}}` 转义、`{{{}}}` 原始；Nunjucks 默认 `autoescape: false` | `multer` 默认不限类型/大小；`express.static` 指向源码/密钥目录会直接暴露；`express.json` 默认 100kb | `res.redirect(req.query.next)` 开放重定向；Koa `ctx.redirect(userInput)` 同理 |
| Next.js | API Route / Route Handler 无内置 CSRF；Server Actions 有 Origin/Host 校验（按 Next 版本核实）；自定义 middleware 可被绕过 | 不在 API Route 自动加 CORS 头；`next.config.js` 手写 `Access-Control-Allow-Origin: *` 且带凭据才危险 | `cookies().set` 不自动加 `HttpOnly`/`Secure`（需显式传），`SameSite` 默认 `lax`（按版本核实）；NextAuth/Auth.js 生产默认 `HttpOnly`+`Secure`+`SameSite=Lax` | Prisma 同上；`$queryRawUnsafe`/`sql.raw` 危险 | React JSX 默认转义；`dangerouslySetInnerHTML` 原始 | Route Handler `request.formData()` 无业务校验；Server Actions `bodySizeLimit` 默认 1MB；`next/image` 的 `remotePatterns`/`domains` 配置不当可 SSRF | `NextResponse.redirect(userUrl)` 开放重定向；middleware `NextResponse.rewrite` 需防止路径绕过 |
| Spring Boot / Spring Security | Spring Security 对浏览器会话默认启用 CSRF；`csrf().disable()` / `csrf(c->c.disable())` / `ignoringRequestMatchers` 显式关闭 | 默认不开启 CORS；`@CrossOrigin` 默认 `allowedOrigins="*"`、`allowCredentials=false`；`http.cors()` 配合 `allowedOriginPatterns("*")` + `allowCredentials(true)` 危险 | `server.servlet.session.cookie.secure`/`same-site` 默认未设；Servlet 容器 `HttpOnly` 默认 true；`JSESSIONID` 在 HTTP 下明文 | Spring Data JPA 派生查询参数绑定；`@Query(nativeQuery=true)` 拼接、`JdbcTemplate` 拼接、MyBatis `${}`（vs `#{}`）危险 | Thymeleaf `th:text` 默认 HTML 转义，`th:utext` 原始；FreeMarker 自动转义取决于配置 | `MultipartFile` 默认 `max-file-size=1MB`、`max-request-size=10MB`（可覆盖）；不校验内容类型；`spring.h2.console.enabled=true` 可执行 SQL | `redirect:userInput`、`sendRedirect(userInput)` 开放重定向；`server.forward-headers-strategy` 信任 `X-Forwarded-*` 需代理剥离 |
| Go net/http / Gin | 无内置 CSRF；需 `gorilla/csrf`/`gin-contrib/csrf` 或 SameSite=Cookie 校验 | net/http 默认无 CORS 头；Gin 需 `gin-contrib/cors`；`cors.Default()` 使用 `AllowAllOrigins: true`（AllowCredentials 默认 false） | net/http 无 Session；`gorilla/sessions` 用 `secret` 签名/加密，弱密钥可伪造；`http.SetCookie` 默认 `Secure=false`、`HttpOnly` 需自行设置、`SameSite=0`（浏览器按 Lax 处理） | `database/sql` 占位符 `?` 参数化安全；`fmt.Sprintf` 拼接 `Query/Exec` 危险；GORM `Where(fmt.Sprintf(...))`/`Raw`/`Exec` 拼接危险，结构体条件参数化 | `html/template` 上下文自动转义；`text/template` 不转义；`template.HTML` 视为可信原始 | `r.ParseMultipartForm(maxMemory)` 后 `FormFile`，默认无类型/大小限制（需 `http.MaxBytesReader`/`MaxBytesReader`） | `http.Redirect(w,r,userURL,302)` 开放重定向；`Gin c.Redirect` 同理 |
| Laravel | Web 中间件组默认 `VerifyCsrfToken`（`@csrf`/`X-CSRF-TOKEN`）；`api` 组默认不含 CSRF；`$except` 豁免 | 默认 `config/cors.php`：`paths=['api/*','sanctum/csrf-cookie']`、`allowed_origins=['*']`、`supports_credentials=false`；改为 true 且反射 Origin 危险 | `config/session.php`：`http_only` 默认 true、`secure` 默认 null→false、`same_site` 默认 `lax`、`encrypt` 默认 false | Eloquent 参数绑定；`DB::raw`/`whereRaw`/`orderByRaw`/`selectRaw` 拼接用户输入危险 | Blade `{{ }}` 经 `e()` 转义；`{!! !!}` 原始输出 | `UploadedFile::store()` 按客户端扩展名/内容类型存盘；`validate('image\|max:2048')` 需显式加；`Storage::disk('public')` 公开可读 | `redirect()->intended($request->input('redirect'))`、`url()->previous()` 开放重定向 |
| Rails | `ActionController::Base` 自 Rails 5.2 默认 `protect_from_forgery`；`ActionController::API` 无；`skip_forgery_protection`/`null_session` 放宽 | `rack-cors` 非默认；`origins '*'` + `credentials: true` 危险 | Session Cookie 默认 `HttpOnly`，Rails 6.1+ 默认 `SameSite=Lax`；`secure` 仅在 `config.force_ssl` 时生效；`cookies_serializer` 在 `load_defaults < 7.0` 时为 `:marshal`，泄露 `secret_key_base` 可 RCE | ActiveRecord `where("name = ?", x)` 参数化；字符串插值 `where("name='#{params[:name]}'")`、`order(params[:sort])` 危险 | ERB `<%= %>` 默认转义；`raw`/`html_safe`/`<%==` 原始 | ActiveStorage 依赖客户端 `content_type` 声明（可伪造）；`send_file` 路径校验需自做 | `redirect_to params[:return_to]` 开放重定向；`force_ssl` 默认关 |

### 2. 危险显式覆写速判表（看到即高分候选）

| 覆写 / 配置 | 涉及框架 | 直接后果 |
|---|---|---|
| `csrf().disable()` / `csrf(c -> c.disable())` / `ignoringRequestMatchers` | Spring Security | 浏览器会话 Cookie 自动携带时跨站写操作成功 |
| `@csrf_exempt`、`CSRF_TRUSTED_ORIGINS` 过宽、`MIDDLEWARE` 去掉 CSRF | Django | 同上 |
| `CSRFProtect` 缺失或 `@csrf.exempt` | Flask | 表单/ Cookie 接口可被跨站提交 |
| `app.set('trust proxy', true)`、`ProxyFix(x_for=2)` 超真实代理层数 | Express/Koa、Flask | 客户端伪造 `X-Forwarded-For`/`X-Forwarded-Host` 绕过 IP 白名单/限流/密码重置投毒 |
| `ALLOWED_HOSTS=['*']`、`USE_X_FORWARDED_HOST=True`、`SECURE_PROXY_SSL_HEADER` 配置不当 | Django | Host 头注入、密码重置链接投毒 |
| `allow_origins=['*']` + `allow_credentials=True` / `CORS(app, supports_credentials=True)` / `cors({origin:true,credentials:true})` | FastAPI/Flask/Express | 任意站点带 Cookie 读取响应（浏览器对 `*`+credentials 有限制，但反射 Origin 实现会放行） |
| `sameSite=None` 且无 `Secure`、或 `SameSite=Lax` 下仍用 GET 执行状态变更 | 全框架 | CSRF/跨站点击触发写操作 |
| `debug=True`/`DEBUG=True`/`NODE_ENV!=production`/`stacktrace=always` | Flask/Django/Express/Spring | 堆栈、配置、环境变量泄露；Werkzeug 调试器可执行代码 |
| `secret_key_base`/`SECRET_KEY`/JWT secret 进仓库或前端 | Rails/Django/Flask/NextAuth | 伪造会话/签名 Cookie；Rails `:marshal` 可 RCE |
| 原始 SQL 拼接：`RawSQL`、`text()`、`$queryRawUnsafe`、`DB::raw`、`${}`（MyBatis）、`fmt.Sprintf`、`orderByRaw`、`order(params)` | 全框架 | SQL 注入；ORM 不会保护字符串拼接 |
| 模板原始输出：`\|safe`、`Markup`、`{!! !!}`、`dangerouslySetInnerHTML`、`th:utext`、`html_safe`/`raw`、`<%-`/`{{{`、`template.HTML` | 全框架 | XSS |
| 上传目录与静态服务同域且按客户端扩展名保存（`uploads/`、`public/`、`Storage::disk('public')`） | Laravel/Django/Express/Next.js | 上传可执行脚本/HTML/SVG → RCE/存储型 XSS |
| `remotePatterns: [{hostname:'*'}]`、`images.domains` 过宽 | Next.js | 图片优化 SSRF（参见 CVE-2024-34351） |
| `redirect(userInput)`、`next`/`return_to`/`redirect_uri` 不校验 | 全框架 | 开放重定向 + OAuth token 泄露链 |
| `multipart` 不设大小限制、`express.json()`/`UploadFile` 不校验 MIME/内容 | Express/FastAPI/Flask/Go | 磁盘/内存耗尽、恶意文件落盘 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **默认值随版本走**：先读 lockfile / `package.json` / `requirements.txt` / `pom.xml` / `Gemfile.lock` / `go.mod` 确认大版本。例：Spring Boot 2.5+ 默认只暴露 `health`（更早还含 `info`）；Rails `load_defaults < 7.0` 的 `cookies_serializer=:marshal`；Django 的 `SameSite=Lax` 默认自 2.1 起；Next.js Server Actions 的 Origin/Host 校验随版本变化。不要用记忆里的旧默认值下结论。
- **CSRF 只在"浏览器自动带凭据"时成立**：Bearer Token/自定义头（非 Cookie）鉴权的 API 不需要 CSRF token，因为没有自动附带；纯 `SameSite=None` Cookie 或无 SameSite（旧浏览器）才可跨站。评估时先确认会话凭据在 Cookie 还是 Authorization 头，再看状态变更是否用 GET/表单可触发。
- **CORS 不是认证**：`Access-Control-Allow-Origin: *` 只允许浏览器跨域读取匿名响应（不带 Cookie）；带 `Access-Control-Allow-Credentials: true` 且反射 `Origin` 时，任意站点可读已登录响应。看到 `*` 不要直接报高危，要看是否同时 `credentials: true`/反射 Origin 且接口返回敏感数据。
- **自动转义只覆盖"按框架约定走的模板"**：Flask 只对特定扩展名和 `render_template_string` 自动转义；Nunjucks 默认不转义；FastAPI 用 `Jinja2Templates` 才转义；Spring 的 Thymeleaf `th:text` 安全但 `th:utext` 不安全。模板拼接、`|safe`、`Markup`、`html_safe` 是绕过的第一入口。
- **ORM 安全边界是"参数绑定"，不是"用了 ORM"**：`filter(name=x)`/`where("name = ?", x)` 安全；把用户输入拼进 SQL 字符串（哪怕是 `order by`、`LIMIT`、表名/列名）仍注入。MyBatis 的 `${}` vs `#{}`、Sequelize 的 `literal()`、Prisma 的 `$queryRawUnsafe`、GORM 的 `Raw` 都是常见翻车点。
- **文件上传的危险是"存储+解析+访问"三件事**：框架默认只负责收字节；能不能执行取决于存储目录是否被 Web 服务器当脚本解析（Nginx/Apache 的扩展名映射）、文件是否可被公开访问、下游是否二次渲染（图片/PDF/Office）。框架的 MIME 校验常信任客户端 `Content-Type`，必须看真实魔数与服务端白名单。
- **重定向漏洞的判定**：`Location` 指向用户可控的外部域名且浏览器会跟随；只跳转到同站路径/固定白名单不算。`redirect_uri`/`next`/`return_to`/`Referer` 是高频参数；注意 `//evil.com`、`https://evil.com`、`/\evil.com`、`%2f%2f` 等解析差异（WHATWG vs RFC 3986，见 `cross-component-semantic-confusion`）。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### F1. 黑盒响应头 / Cookie 属性快速采集

```bash
TARGET="https://target.example.com"
# 响应头（CORS/HSTS/Server/框架头）
curl -sS -m 10 -D - -o /dev/null "$TARGET/" | grep -iE '^(server|x-powered-by|access-control-|set-cookie|strict-transport|x-frame|content-security):'
# 跨域预检：看是否反射任意 Origin 且带 credentials
curl -sS -m 10 -D - -o /dev/null -X OPTIONS "$TARGET/api/me" \
  -H 'Origin: https://attacker.example' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization' | grep -iE '^(HTTP/|access-control-)'
# 实际跨域 GET（带/不带 Cookie 各一次，看 ACAO 与 ACAC）
curl -sS -m 10 -D - -o /dev/null "$TARGET/api/me" -H 'Origin: https://attacker.example' -H 'Cookie: session=ROLE_A_SESSION' | grep -iE '^(HTTP/|access-control-|set-cookie)'
```

### F2. 框架指纹与配置线索

```bash
TARGET="https://target.example.com"
curl -sS -m 10 -o /dev/null -w 'status=%{http_code}\n' "$TARGET/actuator/health"      # Spring Boot
curl -sS -m 10 "$TARGET/" | grep -oiE '__NEXT_DATA__|/_next/static|__vitePreload|webpackChunk' | sort -u   # Next.js / Vite / Webpack
curl -sS -m 10 -D - -o /dev/null "$TARGET/" | grep -iE 'x-powered-by|x-generator|x-drupal|x-aspnet|x-rails|x-request-id'
curl -sS -m 10 -o /dev/null -w 'laravel-clock=%{http_code}\n' "$TARGET/_ignition/health-check" 2>/dev/null || true
# 触发错误页观察调试开关（只请求不存在路径，不注入）
curl -sS -m 10 "$TARGET/__no_such_$(date +%s)__" | grep -oiE 'Werkzeug Debugger|Traceback|Whoops|Exception in thread|Spring Boot|Whitelabel Error|stack trace' | head -5
```

### F3. 各框架最小复核骨架（占位符替换）

```bash
TARGET="https://target.example.com"
# Django/Flask：POST 写接口不带 CSRF token 是否仍成功（需有效会话 Cookie）
curl -sS -m 10 -X POST "$TARGET/api/profile" -H 'Cookie: session=ROLE_A_SESSION' -H 'Content-Type: application/json' -d '{"nick":"probe"}' -o /dev/null -w 'django/flask csrf=%{http_code}\n'
# Express/Laravel/Spring：方法与 Content-Type 变体（只读/自建对象）
curl -sS -m 10 -X POST "$TARGET/api/profile" -H 'Cookie: session=ROLE_A_SESSION' -H 'Content-Type: text/plain' -d '{"nick":"probe"}' -o /dev/null -w 'express/laravel/spring=%{http_code}\n'
# 开放重定向探针：观察 Location 是否接受外部域名（不跟随）
curl -sS -m 10 -D - -o /dev/null "$TARGET/login?next=https://attacker.example/" | grep -iE '^location:'
curl -sS -m 10 -D - -o /dev/null "$TARGET/logout?return_to=https://attacker.example/" | grep -iE '^location:'
```

### F4. 白盒 grep 清单（源码/配置目录）

```bash
# 在授权源码目录执行（示例路径替换为实际仓库）
grep -rnE 'csrf\(\)\.disable|csrf\(c\s*->\s*c\.disable|ignoringRequestMatchers' --include='*.java' . | head -20
grep -rnE '@csrf_exempt|ALLOWED_HOSTS\s*=\s*\[.*\*|autoescape.{0,20}False' --include='*.py' . | head -20
grep -rnE "trust proxy|origin:\s*true|allow_origins\s*=\s*\[['\"]\*['\"]\]|allowCredentials.*true|supports_credentials.{0,10}true" --include='*.js' --include='*.ts' --include='*.py' . | head -20
grep -rnE '\$queryRawUnsafe|DB::raw|whereRaw|orderByRaw|\$\{[^}]+\}.*(SELECT|WHERE|ORDER)' --include='*.ts' --include='*.php' --include='*.xml' . | head -20
grep -rnE 'dangerouslySetInnerHTML|\|safe|Markup\(|\{!!|html_safe|th:utext' --include='*.tsx' --include='*.html' --include='*.php' --include='*.erb' . | head -20
grep -rnE 'redirect\s*\(\s*(req\.|request\.|params|user)|\$request->(input|query)\([^)]*\).*redirect|redirect_to.*params\[' --include='*.js' --include='*.ts' --include='*.php' --include='*.rb' . | head -20
```

### T1. 三态判定

| 状态 | 判据 |
|---|---|
| `confirmed` | 明确命中危险覆写（如 `csrf().disable()`）且存在对应的浏览器凭据自动携带/可达写操作；或黑盒对照证明跨域带凭据可读、无 token 可写、可控 `Location` 跳外域 |
| `ruled_out` | 默认安全配置生效（有 CSRF 校验/无 ACAO 反射/自动转义/参数绑定）或仍返回 401/403/400 |
| `open_proof_gap` | 只看到框架/版本横幅或单条配置字符串，未验证入口可达或数据可读；或默认值随版本不确定 |
