---
id: exposed-panels-and-default-endpoints-index
title: "企业 SRC 暴露面板、运行时端点与默认配置暴露索引（exposed-panels / misconfiguration / technologies 模板核验版）"
category: 01-Web
subcategory: exposed-panels
granularity: matrix
summary: "Spring Actuator、Swagger/OpenAPI、Druid、Nacos、XXL-JOB、JeecgBoot、RuoYi、MinIO、Prometheus、Grafana、Kibana、Elasticsearch、Jenkins、GitLab、ArgoCD、Harbor、phpMyAdmin、Consul、RocketMQ、Kafka UI 等暴露面板的精确路径、状态/Header/Body 指纹、未授权判定与只读确认命令。"
prerequisites:
  - "已获得目标授权；仅做只读 GET/HEAD 与基线对照，不调用会改配置/建账号/删数据的端点"
  - "路径、状态码、body 关键字与模板文件名均来自本地 nuclei-templates/http/{exposed-panels,misconfiguration,technologies} 的真实 YAML"
  - "先核对管理端口（如 8081/9090/3000/5601/9200）与实际 base-path，再按本表逐项确认"
reliability: medium
tags: [exposed-panels, default-endpoints, actuator, swagger, openapi, druid, nacos, xxl-job, jeecgboot, ruoyi, minio, prometheus, grafana, kibana, elasticsearch, jenkins, gitlab, argocd, harbor, phpmyadmin, consul, rocketmq, kafka-ui, docker-api, kubernetes-dashboard, unauth, fingerprint, nuclei-templates]
sources:
  - "nuclei-templates/http/misconfiguration/springboot-env.yaml"
  - "nuclei-templates/http/misconfiguration/springboot-heapdump.yaml"
  - "nuclei-templates/http/misconfiguration/springboot-gateway.yaml"
  - "nuclei-templates/http/exposed-panels/druid-panel.yaml"
  - "nuclei-templates/http/misconfiguration/druid-monitor.yaml"
  - "nuclei-templates/http/exposed-panels/xxljob-panel.yaml"
  - "nuclei-templates/http/exposed-panels/minio-console.yaml"
  - "nuclei-templates/http/exposed-panels/prometheus-exposed-panel.yaml"
  - "nuclei-templates/http/exposed-panels/grafana-detect.yaml"
  - "nuclei-templates/http/exposed-panels/kibana-panel.yaml"
  - "nuclei-templates/http/exposed-panels/gitlab-detect.yaml"
  - "nuclei-templates/http/exposed-panels/argocd-login.yaml"
  - "nuclei-templates/http/exposed-panels/harbor-panel.yaml"
  - "nuclei-templates/http/exposed-panels/phpmyadmin-panel.yaml"
  - "nuclei-templates/http/exposed-panels/hashicorp-consul-webgui.yaml"
  - "nuclei-templates/http/exposed-panels/rocketmq-console-exposure.yaml"
  - "nuclei-templates/http/exposed-panels/kafka-topics-ui.yaml"
  - "nuclei-templates/http/technologies/springboot-actuator.yaml"
---

## 精确特征 / 触发判据（版本差异矩阵、结构体偏移表、常量魔数、识别特征或前提条件）

> 表 1 的"面板指纹"多数来自 `exposed-panels/` 或 `technologies/`，只证明组件/登录页存在；"未授权确认"必须看表 2 对应的 `misconfiguration/` 模板或业务数据是否真的返回。所有路径相对 `BaseURL`，`{{BaseURL}}` 已省略。

### 表 1：管理面板与运行时端点路径 / 指纹索引

| 组件 / 面板 | 精确路径 | 模板来源 | HTTP 状态 / Header / Body 指纹 | 未授权 vs 受保护判定 |
|---|---|---|---|---|
| Spring Boot Actuator 根 | `/actuator`、`/actuator%72`、`/actuator/favicon.ico` | `technologies/springboot-actuator.yaml` | body 含 `"_links":`、`"self":`、`"health"` | 只证明 actuator 根可达；是否敏感看具体端点，见下方各行 |
| Spring Boot env | `/env`、`/actuator/env`、`/actuator;/env;`、`/message-api/actuator/env` | `misconfiguration/springboot-env.yaml` | body 含 `applicationConfig`/`activeProfiles` 且含 `server.port`/`local.server.port`；JSON content-type | 返回属性源即敏感暴露（常含 DB 口令）；401/403/登录页不算 |
| Spring Boot beans / configprops / mappings | `/beans`、`/actuator/beans`；`/configprops`、`/actuator/configprops`；`/mappings`、`/actuator/mappings` | `misconfiguration/springboot-{beans,configprops,mappings}.yaml` | beans：`"type"`/`"beans"`/`"dependencies"`；configprops：`org.springframework.boot.actuate`；mappings：`mappings`/`method`/`produces` | 需 200 + JSON + 关键字；仅 `/actuator` 200 不代表这些端点开放 |
| Spring Boot heapdump | `/actuator/heapdump`（模板按路径提取后 `GET /{{path}}`） | `misconfiguration/springboot-heapdump.yaml` | 模板以路径/响应判定；实际响应为二进制 `.hprof`（体积大） | 只下载头部做魔数 `JAVA PROFILE 1.0.2` 核对即可，不整包拉取；含会话/密钥属高敏 |
| Spring Boot gateway routes | `/gateway/routes`、`/actuator/gateway/routes` | `misconfiguration/springboot-gateway.yaml` | 200 + JSON 含 `predicate`/`route_id` | 只读可看路由；写路由/refresh 属改配置，禁止顺手调用 |
| Spring Boot Jolokia / logfile / metrics / trace | `/jolokia`、`/actuator/jolokia`；`/logfile`、`/actuator/logfile`；`/metrics`、`/actuator/metrics`；`/trace` | `misconfiguration/springboot-{jolokia,logfile,metrics,trace}.yaml` | jolokia：`"config":{`/`"agentId":"`；logfile：text/plain 且含 `INFO`/异常类名；metrics：`{"mem":`/`{"heap":`；trace：`"timestamp"`/`"method"` | 均需 200 + 对应 content-type/关键字；Jolokia 可执行 MBean 操作，只读阶段只看 `version` |
| Spring Boot health / sbom / scheduledtasks | `/health`、`/actuator/health`；`/sbom`、`/actuator/sbom`、`/actuator/sbom/application`；`/scheduledtasks`、`/actuator/scheduledtasks` | `misconfiguration/springboot-{health,sbom,scheduledtasks}.yaml` | health：`"components"`/`"diskSpace"`/`"mongo"`；sbom：JSON + actuator content-type；scheduledtasks：`cron`/`fixedDelay` | health 仅低敏；SBOM 可拿精确依赖版本（用于 CVE 核对）；scheduledtasks 泄露任务类名 |
| Spring Boot httpexchanges / auditevents | `/httpexchanges`、`/actuator/httpexchanges`；`/auditevents`、`/actuator/auditevents` | `misconfiguration/springboot-{httpexchanges,auditevents}.yaml` | httpexchanges：`"exchanges"`/`"request"`/`"response"`；auditevents：`{"events":` | 200 + JSON + 关键字；可能含请求体/Token，读取后注意脱敏 |
| Swagger / OpenAPI（FastAPI） | `/docs`、`/redoc`、`/openapi.json` | `exposed-panels/fastapi-docs.yaml` | body 含 `FastAPI - Swagger UI`、`FastAPI - ReDoc` 或 `{"title":"FastAPI` | 文档页公开≠接口未授权；以 `/openapi.json` 拿接口清单后逐接口做权限验证 |
| Swagger UI（Strapi） | `/documentation`、`/documentation/login` | `exposed-panels/strapi-documentation.yaml` | 响应头 `x-strapi-config` 或 body 含 `strapi.io/documentation`，或 `<title>Swagger UI</title>` | 登录页 200 属受保护；只有文档正文可读且无鉴权才算暴露 |
| Alibaba Druid 面板 | `/druid/login.html`、`/druid/index.html`、`/druid.js`、`/druid.css` | `exposed-panels/druid-panel.yaml`、`druid-console-exposure.yaml`、`misconfiguration/druid-monitor.yaml` | login：200 + `<title>druid monitor</title>`；index：200 + `Druid Stat Index</title>`；静态引用 `src="/druid.js"` | `/druid/index.html` 直接出监控页才是未授权；只出 login.html 属受保护 |
| Apache Druid 控制台 | `/unified-console.html` | `misconfiguration/apache-druid-unauth.yaml` | 200 + `<title>Apache Druid</title>` | 控制台可读≠可执行 SQL；需按页面权限与后端鉴权判断 |
| XXL-JOB 管理台 | `/xxl-job-admin/toLogin`、`/toLogin` | `exposed-panels/xxljob-panel.yaml` | 200 + `<a><b>XXL</b>JOB</a>` | 登录页仅为指纹；默认口令需授权下单独测试，调度器执行属写操作 |
| JeecgBoot | `/`、`/jeecg-boot/` | `technologies/jeecg-boot-detect.yaml` | body 含 `Jeecg-Boot` | 仅技术指纹；接口未授权/弱口令另查 |
| RuoYi（若依） | `/login` | `technologies/ruoyi-detect.yaml` | 200 + `若依管理系统` 或 `/static/ruoyi` | 登录页指纹；后台接口鉴权另测 |
| Nacos 版本端点 | `/v1/console/server/state?accessToken=&username=`、`/nacos/v1/console/server/state?accessToken=&username=` | `technologies/nacos-version.yaml` | 200 + `application/json` + 正则 `"version":"(\d+\.\d+\.\d+)"` | 版本泄露低敏；2.x 未授权鉴权看 `misconfiguration/nacos-authentication-bypass.yaml`（`/nacos/v1/auth/users?pageNo=1&pageSize=10` 返回 `"username":`/`"password":`） |
| MinIO Console | `/login`（或 `/minio/login`） | `exposed-panels/minio-console.yaml`、`minio-browser.yaml` | 200 + `<title>MinIO Console</title>`（`minio-console`）；`/minio/login` 200（`minio-browser`） | 登录页指纹；匿名 bucket/对象权限另测，不把 200 当越权 |
| Prometheus 面板 | `/graph`、`/prometheus/graph` | `exposed-panels/prometheus-exposed-panel.yaml` | body 含 `<title>Prometheus Time Series Collection and Processing Server</title>` | 图形页可达；未授权看 `/config`、`/api/v1/status/config` 是否返回 `scrape_configs:`（`misconfiguration/prometheus-unauth.yaml`） |
| Prometheus 配置/目标 API | `/config`、`/api/v1/status/config`；`/api/v1/targets`；`/api/v1/status/flags` | `misconfiguration/prometheus-{unauth,config,targets,flags}.yaml` | unauth：200 + `global:`/`scrape_configs:`/`scrape_interval`；targets：JSON `"status": "success"`/`"data"`/`"labels"`；flags：`"config.file"` | 配置/目标 API 未鉴权可泄露内网地址与凭证；按内容判敏感，不要只数状态码 |
| Grafana 登录页 | `/login`、`/graph/login` | `exposed-panels/grafana-detect.yaml` | body 含 `<title>Grafana</title>` | 登录页指纹；未授权访问看 `/api/search?type=dash-db`、`/api/dashboards/home`、`/api/org`（`misconfiguration/grafana-unauth-access.yaml`） |
| Grafana 未授权 API | `/api/search?type=dash-db`、`/api/dashboards/home`、`/dashboard`、`/api/org`、`/api/users` | `misconfiguration/grafana-unauth-access.yaml` | 模板按未授权访问判定；实际响应含仪表盘/组织/用户 JSON 即敏感 | 匿名可读仪表盘/用户列表=未授权；仅 `/login` 200 不算 |
| Kibana 面板 | `/`、`/login`、`/app/kibana` | `exposed-panels/kibana-panel.yaml` | body 含 `<title>Kibana</title>`/`<title>Elastic</title>`/`<title>Kibana Login</title>` 或响应头 `Kbn-Name` | 登录页/重定向不算；`misconfiguration/exposed-kibana.yaml` 用 `kibanaWelcomeView`/`kibanaWelcomeLogo`/`kibanaWelcomeTitle` 判匿名欢迎页 |
| Elasticsearch | `/?pretty`、`/_cat/indices?v`、`/_all/_search`、`/_cluster/health?pretty` | `misconfiguration/elasticsearch.yaml` | 200 + JSON/text，body 含 `"took":`/`"number_of_nodes"` 等 | 未鉴权能读索引/集群健康=暴露；仅根路径 200 可能是代理欢迎页，必须看返回结构 |
| Jenkins | `/login`、`/api/xml`、`/whoAmI/`、`/signup`、`/asynchPeople/api/json` | `exposed-panels/jenkins-login.yaml`、`jenkins-api-panel.yaml`、`technologies/jenkins-detect.yaml`、`misconfiguration/jenkins-openuser-register.yaml` | login：200 + `j_spring_security_check`/`j_acegi_security_check`；api/xml：`hudson.model.Hudson`；detect：响应头 `x-jenkins:`；signup：`Create an account! [Jenkins]` | 登录页指纹；开放注册/匿名 API 才是配置缺陷；`/script` 等执行端点只读不碰 |
| GitLab | `/users/sign_in`、`/explore`、`/api/v4/projects`、`/api/v4/users/{{uid}}` | `exposed-panels/gitlab-detect.yaml`、`gitlab-explore.yaml`、`misconfiguration/gitlab-public-*.yaml`、`gitlab-user-enum.yaml` | detect：200 + `GitLab`/`about.gitlab.com`；public repos：Set-Cookie `_gitlab_session=` + `name_with_namespace`；user-enum：`/users/{{user}}/exists` 返回 `exists":true` | 公开注册/公开项目/用户枚举是配置暴露；登录页本身不算 |
| ArgoCD | `/`、`/swagger.json`、`/api/v1/settings`、`/api/version` | `exposed-panels/argocd-login.yaml` | `<title>Argo CD</title>`、`argocd control plane`、`argocd.argoproj.io` 或 `/api/version` 返回 `grpc-metadata-content-type` 头 + JSON | 登录页/版本 JSON 可达≠集群可操作；`/api/v1/applications` 未授权需另证 |
| Harbor | `/api/v2.0/systeminfo`、`/api/systeminfo`、`/account/sign-in`、`/harbor/sign-in` | `exposed-panels/harbor-panel.yaml`、`technologies/harbor-detect.yaml` | 200 + `<title>harbor</title>`/`<harbor-app>`/`harbor_version`；systeminfo JSON 含 `"harbor_version"` | 版本 JSON 可能匿名可读（低敏）；私有项目列表/镜像拉取需权限验证 |
| phpMyAdmin | `/phpmyadmin/`、`/phpMyAdmin/`、`/phpmyadmin/index.php`、`/phpma/`、`/admin/phpmyadmin/` 等 | `exposed-panels/phpmyadmin-panel.yaml` | body 含 `alt="phpMyAdmin`、`name="pma_username` 或 `/pmahomme/` | 登录页指纹；`misconfiguration/phpmyadmin-setup.yaml` 的 setup 页可读才是暴露 |
| HashiCorp Consul | `/ui/`、`/v1/agent/self`、`/v1/health/service/consul` | `exposed-panels/hashicorp-consul-{webgui,agent}.yaml`、`misconfiguration/hashicorp-consul-unauth.yaml` | webgui：200 + `<title>Consul by HashiCorp</title>`；agent：JSON 含 `"Datacenter":`/`"Revision":`/`"PrimaryDatacenter"`；unauth：200 + `Node`/`Service`/`consul-network-segment` | 匿名可读 agent/health = 未授权；UI 登录页不算 |
| RocketMQ Console | `/` | `exposed-panels/rocketmq-console-exposure.yaml` | body 含 `<title>RocketMq-console-ng</title>` | 控制台首页指纹；集群/主题/消息 API 权限另测 |
| Kafka UI / Kafka Topics UI | `/`、`/info`、`/ui/clusters/kafka-ui/brokers` | `exposed-panels/kafka-topics-ui.yaml`、`misconfiguration/unauth-apache-kafka-ui.yaml` | body 含 `<title>UI for Apache Kafka</title>`/`<title>Kafka Topics UI - Browse Kafka Data</title>`/`github.com/provectus/kafka-ui` | 未授权 UI 看 `unauth-apache-kafka-ui.yaml`（200 + 标题）；只读看 brokers 列表，不删 topic |
| Docker Daemon API | `/version`、`/v1.24/version`、`/v{{version}}/containers/json` | `misconfiguration/exposed-docker-api.yaml`、`docker-daemon-exposed.yaml` | 200 + `application/json` + `KernelVersion`/`BuildTime` | `/version` 匿名可读即高风险；`/containers/json` 可列容器；只读阶段不创建/启动容器 |
| Kubernetes Dashboard | `/` | `exposed-panels/kubernetes-dashboard.yaml` | body 含 `Kubernetes Dashboard</title>` | 面板可达；若跳过登录直接出集群资源才算未授权，登录页不算 |
| Jupyter Notebook / Lab | `/jupyter/login`、`/jupyter/lab`、`/hub/login`；`/ipython/tree` | `exposed-panels/jupyter-notebook.yaml`、`misconfiguration/jupyter-ipython-unauth.yaml` | notebook：200 + `/jupyter/static/base/images/logo.png`/`JupyterHub` 等；ipython-unauth：200 + `ipython/static/components`/`ipython/kernelspecs` | 登录页指纹与未授权树视图分开；能列/读 notebook 才是暴露 |
| Apache Solr Admin | `/solr/` | `exposed-panels/solr-panel-exposure.yaml` | body 含 `<title>Solr Admin</title>` | 管理页指纹；未授权查询看 `misconfiguration/solr-query-dashboard.yaml`（只读核对，不改配置） |
| RabbitMQ Management | `/`、`/api/version` | `exposed-panels/rabbitmq-dashboard.yaml` | body 含 `RabbitMQ Management`；`/api/version` 200 + `application/json` + 版本号正则 | 管理页指纹；匿名可读 `/api/overview` 才是未授权 |
| CouchDB | `/_all_dbs`、`/_config`、`/` | `exposed-panels/couchdb-exposure.yaml`、`misconfiguration/apache-couchdb-unauth.yaml` | exposure：200 + `CouchDB/`/`Erlang OTP/`；unauth：`/_config` 可读 | 匿名 `/_all_dbs` 或 `/_config` 返回数据=未授权；只读查看配置键名后停止 |
| Nexus Repository | `/` | `exposed-panels/nexus-panel.yaml` | 200 且 body 含 `<title>Sonatype Nexus Repository`/`nexus-coreui-bundle`，响应头含 `_v=` 版本 | 登录页指纹；匿名仓库访问看 `misconfiguration/nexus-repository-anonymous-access.yaml` |
| Zabbix | `/` | `exposed-panels/zabbix-server-login.yaml` | 200 + `<title>zabbix-server: Zabbix</title>` | 登录页指纹；默认口令/未授权 API 另测 |
| GitLab 未初始化实例 | `/users/sign_in` | `misconfiguration/gitlab-uninitialized-password.yaml` | 200 + body 含 `Change your password`/`New password`/`Confirm new password` 且 `gitlab_session` | 未初始化实例可被首个访问者设置管理员口令，属高危暴露；只读看到页面即停止 |

## 核心原理与关键约束（只写决定成败的硬约束与绕过条件）

- **"面板命中"与"未授权"是两件事**：`exposed-panels/*` 绝大多数只匹配登录页/首页标题（200 + `<title>...</title>`），证明的是组件存在；只有响应中真的返回业务数据（属性源、索引、容器列表、用户列表、仪表盘 JSON）才可写成未授权访问。报告里把二者混写是 SRC 最常见的降权原因。
- **base-path 与端口漂移**：Actuator 常见于独立管理端口（如 8081/9090）或 `/manage`、`/message-api` 前缀；Spring Cloud Gateway 的 `/actuator/gateway/routes` 与普通 `/gateway/routes` 并存；Nacos 有 `/nacos/` 前缀与无前缀两种部署；MinIO Console 另有 `/minio/login`。一个路径 404 不代表组件不存在，先看根路径重定向与前端 JS 里的 baseURL。
- **状态码之外必须看 content-type 与关键字**：Actuator 的 JSON 既可能是 `application/json`，也可能是 `application/vnd.spring-boot.actuator.v1+json`/`v3+json`；Prometheus 未授权模板要求 body 含 `scrape_configs:` 或 `global:`；Elasticsearch 必须看 `"took":`/`"number_of_nodes"` 结构；只凭 200/大小无法区分软 404 与 WAF 自定义页。
- **模板 `matchers-condition` 常为 and**：例如 `springboot-env` 要同时满足属性源关键字 + `server.port`/`local.server.port` + JSON/actuator content-type；`hashicorp-consul-unauth` 要同时有 `Node`/`Service`/`consul-network-segment` 与 200。只满足一半时只能记 `open_proof_gap`。
- **敏感端点的只读边界**：`/actuator/heapdump` 可能数百 MB 且含会话密钥，只取前 64 字节核对 `JAVA PROFILE` 魔数；`/actuator/env`、`/actuator/configprops`、`/actuator/httpexchanges` 读到敏感值后立即停止并脱敏；`/actuator/gateway/routes` 的 POST/refresh、Druid 的 SQL 执行、XXL-JOB 的触发、Nacos 的建用户（`misconfiguration/nacos-create-user.yaml`）、CouchDB `/_config` 的 PUT、Docker 容器创建均为写操作，未获明确授权不发送。
- **默认凭据 / 建号类模板不是只读**：`nacos-create-user.yaml`、`nacos-v3-auth-scope-bypass.yaml`、`gitlab-uninitialized-password.yaml` 会创建账号或抢占管理员；发现未初始化页面/未授权接口后应停在"已确认暴露"并上报，不继续完成接管。
- **版本信息优先级**：SBOM（`/actuator/sbom`）、`/api/version`、`X-Jenkins`、`_v=`、`harbor_version`、Nacos `"version"` 可作为 CVE 矩阵的输入，但版本头可能被反代改写；以页面 JS/依赖清单/构建信息交叉核对。

## 可直接改参的检测 / 复核命令与结构片段（可立即复用的无害检测命令、请求骨架或分析片段）

### P1. 统一基线 + 面板批量只读探测（不改配置、不建号）

```bash
TARGET="https://target.example.com"
OUT="probe-$(date +%Y%m%d%H%M%S).txt"
# 软 404 基线：随机路径的状态码/长度/类型
BASE=$(curl -sS -m 8 -o /dev/null -w '%{http_code} %{size_download} %{content_type}' "$TARGET/__no_such_$(date +%s)__")
echo "baseline=$BASE" | tee "$OUT"
probe() {  # $1=label $2=path
  local r; r=$(curl -sS -m 8 -o /tmp/body.$$ -w '%{http_code} %{size_download} %{content_type}' "$TARGET$2" 2>/dev/null || echo "ERR")
  local hit=""; grep -qiE 'Druid Stat Index|"_links"|"propertySources"|scrape_configs|kibanaWelcome|harbor_version|Kubernetes Dashboard|RocketMq-console-ng|MinIO Console|Prometheus Time Series|RabbitMQ Management|Solr Admin|Zero Touch' /tmp/body.$$ && hit=" BODY_HIT"
  echo "$1|$2|$r$hit" | tee -a "$OUT"
  rm -f /tmp/body.$$
}
# Spring 家族
for p in /actuator /actuator/health /actuator/env /actuator/beans /actuator/configprops /actuator/gateway/routes /actuator/sbom/application /env /health; do probe actuator "$p"; done
# 面板类
for p in /druid/index.html /druid/login.html /xxl-job-admin/toLogin /minio/login /graph /login /app/kibana /api/v2.0/systeminfo /users/sign_in /v1/agent/self /ui/ /solr/ /api/v1/status/config /_cat/indices?v; do probe panel "$p"; done
# 只对 hash 去重后再人工看内容；不要把 200 直接当漏洞
sort -u "$OUT"
```

### P2. 未授权数据面二次确认（只读，命中即停）

```bash
TARGET="https://target.example.com"
# Actuator env：只看是否返回属性源键名，不打印敏感值
curl -sS -m 8 "$TARGET/actuator/env" | head -c 600 | sed -E 's/("(password|secret|key|token)[^"]*"\s*:\s*)"[^"]*"/\1"<redacted>"/Ig'
# Prometheus 配置 API：是否匿名返回 scrape_configs
curl -sS -m 8 -w '\nstatus=%{http_code} type=%{content_type}\n' "$TARGET/api/v1/status/config" | head -c 500
# Elasticsearch：只做 _cluster/health 与 1 条索引元数据
curl -sS -m 8 "$TARGET/_cluster/health?pretty" | head -c 400
curl -sS -m 8 "$TARGET/_cat/indices?v&h=index,docs.count,store.size" | head -20
# Grafana：匿名能否列仪表盘/组织
curl -sS -m 8 -w '\nstatus=%{http_code}\n' "$TARGET/api/search?type=dash-db" | head -c 400
# Docker API：只读 version 与容器名列表（不创建/不 exec）
curl -sS -m 8 "$TARGET/version" | head -c 400
```

### P3. 三态判定与记录格式

| 状态 | 判据 | 记录要点 |
|---|---|---|
| `confirmed` | 表 2 对应未授权模板的完整 matcher 命中，或直接返回敏感业务数据（属性源/配置/索引/容器/用户/仪表盘）且无鉴权 | 记录 URL、状态码、content-type、响应前 N 字节（脱敏）、与软 404 基线的差异 |
| `ruled_out` | 路径落入登录页/统一 401/403/302 到认证中心，或与软 404 基线完全一致 | 记录基线值、重定向 Location、WAF 特征 |
| `open_proof_gap` | 只命中登录页/标题指纹（exposed-panels 层），未拿到数据面；或只命中模板多条 matcher 中一半 | 明确写"仅组件指纹"，待授权后补数据面或版本证据 |

### P4. 与 CVE 矩阵联动

- 从 `/actuator/sbom/application` 或 `X-Jenkins`/`harbor_version`/Nacos `version` 拿到精确版本后，转到 `kb_search("CVE 版本矩阵")` 命中 `cve-2023-2026-web-frameworks-matrix`，按"YAML 版本 + 检测路径/Header"逐条核对；不要仅凭面板标题直接套用 CVE。
