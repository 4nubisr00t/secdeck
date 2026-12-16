# SecDeck CSS Class Contract (v3 · Obsidian Glass / Alabaster Porcelain)

> 面向 Wave 1~3 并行开发组与下一波 `dsh` 的样式调用契约。
> 全部样式由 `client/src/styles.css` 按 `tokens → base → layout → chat → canvas → settings` 顺序 `@import`。
> v3 保留全部既有类名向后兼容，同时升级为 **DeepSeek Harness Desktop × Linear × Raycast × Zed** 商业旗舰质感。

---

## 0. 设计令牌（`tokens.css`）

| 类别 | 核心变量 |
| --- | --- |
| 表面 | `--bg-canvas` `--bg` `--bg-surface` `--bg-elevated` `--bg-inset` `--bg-subtle` `--bg-hover` `--bg-active` `--sidebar-bg` `--topbar-bg` |
| 边界 | `--border` `--border-subtle` `--border-strong` `--border-focus` |
| 文字 | `--text` `--text-secondary` `--text-muted` `--text-muted-rgb` `--text-inverse` |
| 语义 | `--accent` `--accent-hover` `--accent-rgb` `--accent-light` `--accent-soft` `--accent-glow` `--cyan` `--green` `--green-rgb` `--amber` `--amber-rgb` `--danger` `--danger-rgb` `--violet` `--violet-rgb` `--blue` `--blue-rgb` |
| 间距 | `--space-1`(4px) `--space-2`(8) `--space-3`(12) `--space-4`(16) `--space-5`(20) `--space-6`(24) `--space-8`(32) `--space-10`(40) `--space-12`(48) `--space-16`(64) |
| 圆角 | `--radius-xs`(5) `--radius-sm`(7) `--radius-md`(10) `--radius-lg`(14) `--radius-xl`(18) `--radius-pill` |
| 阴影 | `--shadow-sm` `--shadow-md` `--shadow-lg` `--shadow-popover` `--shadow-color` `--shadow-glow` |
| 玻璃微光（v3） | `--surface-highlight` `--surface-highlight-strong` `--glass-bg` `--glass-border` `--glass-highlight` `--glass-blur` |
| 排版（v3） | `--fs-body`(14px) `--lh-body`(1.68) `--fs-code`(13px) `--lh-code`(1.6) `--leading-relaxed` `--leading-code`；兼容 `--fs-title/ui/caption/hint/micro` |
| 代码/终端（v3） | `--code-bg` `--code-inline-bg` `--terminal-bg` `--terminal-text` `--terminal-muted` |
| 布局尺寸 | `--titlebar-h`(44px) `--sidebar-width`/`--sidebar-width-expanded`(260px) `--sidebar-width-collapsed`/`--sidebar-rail-width`(52px) `--ops-panel-width` `--chat-column-max`(820px) `--node-subwin-width` `--node-subwin-width-wide` `--utility-drawer-width` |
| 动效 | `--duration-instant` `--duration-fast` `--duration-slow` `--duration-slower` `--ease-out` `--ease-standard` `--ease-spring` |
| 层级 | `--z-titlebar` `--z-hud` `--z-drawer` `--z-popover` `--z-toast` `--z-modal` `--z-cmdk` |
| 兼容别名 | `--bg-card` `--sidebar-bg` `--text-light` `--warn` `--success` `--overlay-1/2/3` `--overlay-subtle/light/medium/strong` `--accent-light` `--user-bg` `--tool-bg` `--font-ui` `--fs-ui/body/title/caption/hint/micro` `--radius-input/card/chat-surface` |

### 0.1 双主题

- **Obsidian Glass 暗色**：`:root` / `[data-theme="dark"]` / `[data-theme="midnight"]`
  - 表面阶梯：`--bg-canvas #07080c` → `--bg #0b0d13` → `--bg-surface #11141e` → `--bg-elevated #171b28`；侧栏 `#090b10`。
  - 光影：`--surface-highlight: inset 0 1px 0 rgba(255,255,255,0.055)`；`--glass-bg: rgba(17,20,30,0.82)`；`--glass-blur: blur(18px) saturate(145%)`。
  - 主色：`--accent #6366f1`、`--accent-glow rgba(99,102,241,0.16)`、`--cyan #38bdf8`、`--green #10b981`、`--amber #f59e0b`、`--danger #f43f5e`。
- **Alabaster Porcelain 浅色**：`[data-theme="light"]`
  - 表面：`--bg-canvas #f4f6fa`、`--bg #ffffff`、`--bg-surface #f8f9fc`、`--bg-elevated #ffffff`、`--sidebar-bg #f3f5f9`。
  - 边界：`--border rgba(15,23,42,0.08)`、`--border-strong rgba(15,23,42,0.15)`。
  - 光影：`--surface-highlight: inset 0 1px 0 rgba(255,255,255,0.9)`、`--glass-bg: rgba(255,255,255,0.85)`。
  - 文字：`--text #0f172a`、`--text-secondary #475569`、`--text-muted #64748b`。

主题切换：`document.documentElement.dataset.theme = "midnight" | "dark" | "light"`。
**禁止在组件内硬编码颜色**，一律使用变量。

### 0.2 语法高亮令牌（v3）

暗色为 Tokyo Night / One Dark Pro 系，浅色为 GitHub Light 高对比系：
`--syntax-text/-keyword/-built-in/-type/-literal/-number/-string/-regexp/-title/-title-class/-params/-comment/-doctag/-meta/-attr/-attribute/-variable/-symbol/-operator/-punctuation/-addition/-addition-bg/-deletion/-deletion-bg`。

---

## 1. Base 通用控件（`base.css`）

- 按钮族：`.btn-primary` `.btn-secondary` `.btn-ghost` `.btn-danger` `.btn-icon` `.btn-xs` `.btn-sm`（`.btn-xs.active` 表示选中态）
  - v3：统一叠加 `--surface-highlight` 玻璃微光；hover 微亮 / 柔光投影；active 带 `scale(0.985)` 按压反馈。
- 开关：`.ui-switch`（`aria-checked="true"` / `.on` / `.is-on` / 内嵌 `input:checked`）
- 标签：`.badge`（`.ok` `.warn` `.danger` `.info`）、`.ui-pill`（`.is-accent/ok/warn/danger`）、`.ui-tag`（`.is-*`）
- 输入：`.input-control` `.select-control` `.textarea-control` `.code-editor` `.topbar-select` `.form-field`
- 卡片/排版：`.card` `.surface-card` `.inspector-card` `.section-header` `.mono-sm` `.truncate`
  - v3：卡片默认 `box-shadow: var(--surface-highlight)`，hover 上浮 `-1px` 并叠加 `--shadow-sm`。
- 浮层：`.ui-popover` `.modal-backdrop` `.modal-card` `.modal-header` `.modal-title` `.guide-modal` `.guide-modal-body` `.guide-grid` `.guide-concept-card` `.guide-shortcut-list` `.guide-shortcut-item` `.toast-bar`
  - v3：统一叠加 `--surface-highlight` 顶部微光描边。
- 命令面板：
  - `.cmdk-backdrop` 全屏遮罩
  - `.cmdk-modal` 居中弹层
  - `.cmdk-input-wrap` / `.cmdk-input` / `.cmdk-input-icon`
  - `.cmdk-list` / `.cmdk-group` / `.cmdk-group-label`
  - `.cmdk-item`（`.active` / `[aria-selected="true"]`）/ `.cmdk-item-icon` / `.cmdk-item-body` / `.cmdk-item-title` / `.cmdk-item-desc` / `.cmdk-item-meta`
  - `.cmdk-kbd` / `.cmdk-kbd-group` / `.cmdk-empty` / `.cmdk-footer`
- 错误边界：`.region-error-card`

### 1.1 highlight.js 双主题语法高亮（v3）

将 `.hljs` 加在 `<code>` 上即可，样式随 `data-theme` 自动切换：

```tsx
<pre><code className="hljs language-typescript">{highlightedHtml}</code></pre>
```

- 根元素：`.hljs`
- 关键字/类型：`.hljs-keyword` `.hljs-built_in` `.hljs-type` `.hljs-literal` `.hljs-number` `.hljs-string` `.hljs-regexp`
- 标题/函数：`.hljs-title` `.hljs-title.function_` `.hljs-title.class_` `.hljs-params`
- 注释/文档：`.hljs-comment` `.hljs-doctag`
- 元信息/属性：`.hljs-meta` `.hljs-attr` `.hljs-attribute` `.hljs-variable` `.hljs-symbol` `.hljs-operator` `.hljs-punctuation`
- Diff/强调：`.hljs-addition` `.hljs-deletion` `.hljs-emphasis` `.hljs-strong`
- 兼容补充：`.hljs-selector-tag` `.hljs-selector-class` `.hljs-selector-attr` `.hljs-selector-pseudo` `.hljs-selector-id` `.hljs-quote` `.hljs-code` `.hljs-link` `.hljs-property` `.hljs-name` `.hljs-bullet` `.hljs-builtin-name` `.hljs-boolean`

---

## 2. Shell 三态壳层（`layout.css`）

根结构约定：

```tsx
<div className={`app-shell${dragActive ? " resizing" : ""}`} data-theme="...">
  <header className="titlebar"> ... </header>
  <div className="app-stage" data-mode="chat | split | canvas">
    <aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`}>
      <div className="sidebar-rail"> ...仅收起态显示... </div>
      <div className="sidebar-inner"> ...展开态内容... </div>
    </aside>
    <main className="main-content"> ... </main>          {/* 或 .chat-stage */}
    <div className="split-resizer" />                     {/* split 模式 */}
    <section className="ops-panel"> ... </section>
  </div>
</div>
```

- 顶栏：`.titlebar`（44px 毛玻璃吸顶感，`--topbar-bg` + `--glass-blur` + `--surface-highlight`）`.tb-left-group` `.tb-center-group` `.tb-right-group`
  - `.tb-toggle`（`.active`）`.tb-brand` `.tb-ws-chip` `.tb-pill`（`.active`）`.tb-session-title`
  - 三态分段器：`.mode-segmented` + `.mode-seg-btn`（`.active` 滑块高光）
- 三态约束（挂在 `.app-stage` 或兼容 `.app` 上的 `data-mode`）：
  - `data-mode="chat"`：`.sidebar` 260px（`.collapsed` 收为 52px 图标轨），`.main-content`/`.chat-stage` `flex:1; min-width:0`，`.ops-panel` 隐藏。
  - `data-mode="split"`：对话区 `flex:0 0 46%; min-width:420px` + `.split-resizer` + 画布 `flex:1; min-width:440px`；`≤1360px` 时侧栏浮层覆叠不挤压。
  - `data-mode="canvas"`：`.main-content` 隐藏，`.ops-panel` `flex:1` 占满主区。
- 拖拽线：`.split-resizer`（`.active` 拖拽态）、旧版 `.resize-handle.resize-handle-left/right`
- 侧栏：`.sidebar` `.sidebar-inner` `.sidebar-header` `.sidebar-title` `.sidebar-header-actions` `.sidebar-action-btn`
  - **v3 展开**：`.sidebar-expanded`（260px）、默认 `.sidebar` 跟随 `--sidebar-width-expanded` 平滑展开。
  - **v3 收起图标轨**：`.sidebar.collapsed` 固定 `width: 52px; min-width: 52px; border-right: 1px solid var(--border); background: var(--sidebar-bg)`，不消失、不塌成 0；`.sidebar-inner` 淡出并禁用指针，`.sidebar-rail` 淡入。
  - 图标轨：`.sidebar-rail`（绝对定位铺满 52px 宽侧栏，纵向居中图标列）
    - `.rail-icon-btn`（34×34 圆角图标按钮；hover 柔光圆角底）
    - `.rail-icon-btn.active`（Indigo 柔光底 + 左侧 2px 指示短竖条 `::before`）
    - `.rail-sep`（22px 分隔线）`.rail-spacer`（弹性留白）`.rail-badge`（右上角小圆点）
  - 新版：`.ws-switcher-btn` `.ws-switcher-icon` `.ws-switcher-name` `.ws-switcher-path` `.ws-switcher-caret`
  - 搜索：`.sidebar-search` `.sidebar-search-icon` `.sidebar-search-input` `.sidebar-search-kbd`
  - 列表：`.session-list` `.session-list-label` `.session-item`（`.active`）`.session-item-title` `.session-item-actions` `.session-status-dot`（`.is-running/.is-done/.is-error`）/`.status-dot`（`.ok/.warn/.danger`）`.session-rename-input` `.session-menu-btn` `.session-del-btn` `.session-dropdown` `.session-menu-option`
  - 底部：`.sidebar-footer` `.sidebar-footer-btn` `.sidebar-footer-spacer`
  - 兼容旧行：`.sidebar-activity-list` `.sidebar-activity-bar` `.sidebar-activity-left` `.sidebar-activity-btn`
- 二级伴随抽屉：`.utility-drawer`（`.open` / `.is-open` / `[data-open="true"]`）
  - `.utility-drawer-backdrop` `.utility-drawer-header` `.utility-drawer-title` `.utility-drawer-close` `.utility-drawer-tabs` `.utility-drawer-tab`（`.active`）`.utility-drawer-body`
- 兼容旧面板：`.main-content` `.chat-stage` `.preview-panel` `.preview-panel-inner` `.preview-header` `.preview-mode-tabs` `.preview-mode-btn` `.preview-body` `.jian-sidebar` `.jian-sidebar-inner` `.universal-card` `.rw-*` `.jian-drawer*` `.floating-panel*`
- 在 `data-mode` 页面中，旧 `.preview-panel` / `.jian-sidebar` 默认以右侧浮层出现（不挤压主区）；新代码优先使用 `.utility-drawer`。

---

## 3. Chat 对话（`chat.css`）

- 容器：`.chat-stage` / `.main-content` → `.chat-scroll` / `.chat-area` → `.chat-column`（820px 居中，`padding: 24px 24px 160px`）
- 空态：`.empty-stage` `.empty-stage-mark` `.empty-stage-title` `.empty-stage-sub` `.setup-banner`（`.is-error/.is-ok`）`.setup-banner-icon` `.setup-banner-link` `.starter-list` `.starter-chip` `.starter-chip-arrow`
  - **v3 空舞台**：`.empty-stage` 顶部径向 `accent` 氛围微光、品牌级 32px 标题；旧的 `.starter-list/.starter-chip` 继续可用。
  - **v3 快捷入口网格**：
    - `.starter-grid`（2 列 `minmax(0, 1fr)`，最大 660px，`≤640px` 降为单列）
    - `.starter-card`（柔和卡片按钮，hover 上浮 + 柔光；可选 `.is-cyan/.is-amber/.is-green` 图标色调）
      - `.starter-card-icon` `.starter-card-body` `.starter-card-title` `.starter-card-desc` `.starter-card-arrow`
- 回合：`.turn-card`（兼容 `.user`/`.assistant`）`.turn-user`（右对齐柔和高亮气泡）`.turn-assistant`（无边框阅读区）`.turn-role` `.turn-actions` `.turn-image-strip` `.turn-attached-image` `.find-match`
- Markdown：`.markdown-body`；代码块头部 `.code-block` `.code-block-header` `.code-block-lang` `.code-block-copy` / `.code-block-copy-btn`（`[data-copied="true"]`）
  - v3 正文 `14px / 1.68`，代码块 `13px / 1.6`；`.markdown-body` 内 `<code class="hljs">` 自动套用双主题高亮。
- 思考过程：`.thinking-accordion`（`.open` / `[open]` / `[data-open="true"]`）`.thinking-accordion-header` `.thinking-dots` `.thinking-dot` `.thinking-label` `.thinking-duration` `.thinking-chevron` `.thinking-accordion-body`
- 工具时间轴（既有）：`.tool-timeline`（`.open`）`.tool-timeline-header` `.tool-timeline-title` `.tool-timeline-meta` `.tool-timeline-status`（`.ok/.warn/.danger/.running`）`.tool-timeline-chevron` `.tool-timeline-body`
  - 步骤：`.tool-step-row`（`[data-status="ok|error|running"]` / `.open`）`.tool-step-dot` `.tool-step-name` `.tool-step-summary`/`.tool-step-args` `.tool-step-duration` `.tool-step-chevron`
  - 详情：`.tool-step-detail` `.tool-step-detail-grid` `.tool-step-detail-section` `.tool-step-detail-label` `.tool-step-detail-code`

### 3.1 DSH 原子工具卡片（`chat.css` v3）

```tsx
<section
  className={`tool-card tool-card-file${open ? " is-open" : ""}`}
  data-open={open ? "true" : "false"}
>
  <button className="tool-card-header" aria-expanded={open} onClick={toggle}>
    <span className="tool-card-icon">…</span>
    <span className="tool-card-head-main">
      <span className="tool-card-title">读取文件</span>
      <span className="tool-card-summary">src/app.ts</span>
    </span>
    <span className="tool-card-status ok">完成</span>
    <span className="tool-card-meta">120ms</span>
    <span className="tool-card-chevron">⌄</span>
  </button>
  <div className="tool-card-body">…</div>
</section>
```

- 通用：`.tool-card`（圆角 10px、顶部微光、hover 抬升阴影）`.tool-card-header` `.tool-card-body`
  - 折叠状态约定：默认收起；以下任一状态展开：`.open` / `.is-open` / `[open]` / `[data-open="true"]` / `.tool-card-header[aria-expanded="true"]`。`div.tool-card-body[hidden]` 始终强制隐藏。也兼容 `<details class="tool-card">` 的原生 `[open]`。
  - 子元素：`.tool-card-icon` `.tool-card-head-main` `.tool-card-title`/`.tool-card-name` `.tool-card-summary`/`.tool-card-subtitle` `.tool-card-meta` `.tool-card-status`（`.ok/.is-ok/.warn/.is-warn/.danger/.is-error/.running/.is-running`）`.tool-card-chevron` `.tool-card-action`（卡片内小按钮，hover 柔光 + active 缩放）
- **文件视图 `.tool-card-file`**：
  - `.tool-file-head` / `.tool-file-meta-row` `.tool-file-pill`（文件路径胶囊）`.tool-line-no` / `.tool-file-line` / `.tool-file-line-no`（行号标签）
  - `.tool-diff`（diff 容器）`.tool-diff-line` `.tool-diff-ln` `.tool-diff-code` `.tool-diff-hunk` `.tool-diff-add`（新增行，绿色）`.tool-diff-del`（删除行，红色）`.tool-file-preview`
- **终端视图 `.tool-card-shell`**：
  - `.tool-shell-head` `.tool-shell-pre`（深黑沉浸终端区）`.tool-shell-prompt` / `.tool-shell-ps1` `.tool-shell-output`
  - `.tool-exit-ok`（退出码 OK 徽章）`.tool-exit-err`（失败退出码徽章）
- **画布节点视图 `.tool-card-canvas`**：
  - `.tool-canvas-node` `.tool-canvas-dot` / `.tool-node-dot`（色标；`.is-scope/.is-asset/.is-intent/.is-step/.is-finding/.is-report` 或 `data-node-type="…"`）
  - `.tool-canvas-name` / `.tool-canvas-title` `.tool-canvas-meta`
  - 「定位画布节点 ↗」按钮：`.tool-canvas-locate` / `.tool-canvas-locate-btn` / `.tool-locate-btn`，或直接使用 `.tool-card-action`
- **子代理视图 `.tool-card-subagent`**：
  - 左侧彩色竖条随 `.is-verifier` / `.is-exploit` / `.is-recon` 或 `data-role="verifier|pwn-exploit|recon"` 变色。
  - 角色胶囊：`.tool-role-pill` / `.tool-role-badge` / `.tool-subagent-role`
  - 实时脉冲进度：`.tool-subagent-progress` / `.tool-progress`（轨道）+ `.tool-subagent-progress-fill` / `.tool-progress-fill`（填充，通过 `--progress: 42%` 控制宽度）+ `.tool-progress-pulse` / `.tool-live-pulse`（脉冲光点）
  - 直达节点窗口按钮：`.tool-subagent-open` / `.tool-subagent-open-btn` 或 `.tool-card-action`
  - 元信息：`.tool-subagent-meta`
- **MCP 视图 `.tool-card-mcp`**：
  - `.tool-mcp-badge` / `.tool-mcp-service`（MCP 服务徽章）`.tool-mcp-tool` / `.tool-mcp-name`
  - 结构化结果：`.tool-mcp-result` `.tool-mcp-result-grid` `.tool-mcp-row` `.tool-mcp-key` `.tool-mcp-value` `.tool-mcp-json`

- 审批：`.approval-card` `.approval-card-title` `.approval-command` `.approval-actions`
- 流式/上下文：`.stream-status-bar`（`.is-reconnecting/.warn/.error`）`.stream-status-dot` `.stream-status-spinner` `.stream-status-text` `.stream-status-retry`；`.ctx-meter`（`.warn/.danger`）`.ctx-meter-head` `.ctx-meter-track` `.ctx-meter-fill` `.ctx-meter-label`
- 输入台：`.composer-dock`（或旧 `.input-area`）→ `.composer-box`（或旧 `.composer-surface`）
  - **v3 悬浮微光 Composer**：`--surface-highlight` + `--shadow-lg` 多层阴影；`:focus-within` 柔和 Indigo 呼吸边框（`@keyframes composer-focus-breathe`）。
  - `.composer-input` `.composer-toolbar` `.composer-toolbar-left`/`.composer-left-controls` `.composer-toolbar-right`/`.composer-right-controls`
  - 触发器：`.model-trigger-btn`（`.model-trigger-name` `.model-trigger-provider` `.model-trigger-caret`）
  - **v3 模型/推理强度联动胶囊**：
    - `.effort-segmented`（内嵌胶囊组）
    - `.effort-label` `.effort-sep` `.effort-level-dot`
    - `.effort-seg-btn` 或 `.effort-segmented > button`（`.active` / `[aria-pressed="true"]` / `[aria-checked="true"]` / `[data-active="true"]` 为选中态）
    - 整组禁用：`.effort-segmented.is-disabled` 或 `[aria-disabled="true"]`
  - 胶囊：`.role-pill` / `.role-pill-btn`、`.thinking-pill` / `.thinking-toggle`、`.env-badge`（`.ok/.warn`）、`.composer-chip`
  - 动作：`.composer-attach-btn` `.composer-icon-btn` `.ctx-ring` / `.context-ring-btn`（`.ok/.warn/.danger` + `.ring-bg/.ring-fg`，或 `.ctx-ring-progress`）`.composer-send-btn` `.composer-stop-btn`
  - 附件：`.composer-attachments` `.composer-att-chip`
- 补全浮层：`.autocomplete-popover` `.autocomplete-group-label` `.autocomplete-item`（`.active`）`.autocomplete-item-icon` `.autocomplete-item-title` `.autocomplete-item-desc` `.autocomplete-empty`；兼容 `.composer-popover-menu` `.composer-popover-item`
- 兼容旧对话块：`.thinking-box` `.tool-box` `.box-summary` `.box-body` `.todo-status-bar*` `.chat-find-bar` `.browser-floating-*` `.onboarding-*` `.mission-card*` `.empty-chat`

---

## 4. Model Picker 模型选择器（`chat.css`）

```tsx
<div className="model-popover">
  <div className="model-popover-search"><Icon /><input className="model-popover-input" /></div>
  <div className="model-popover-list">
    <div className="model-popover-group">
      <div className="model-popover-group-label">供应商</div>
      <button className="model-popover-item active is-selected">
        <span className="model-popover-star is-starred" />
        <span className="model-popover-item-main">
          <span className="model-popover-item-name" />
          <span className="model-popover-item-provider" />
        </span>
        <span className="model-popover-item-badges">
          <span className="model-cap-badge is-reasoning">推理</span>
          <span className="model-cap-badge is-vision">视觉</span>
          <span className="model-cap-badge is-context">128k</span>
        </span>
      </button>
    </div>
  </div>
  <div className="model-popover-footer">
    <span>...模型计数...</span>
    <button className="model-popover-manage">管理供应商 →</button>
  </div>
</div>
```

- 容器：`.model-popover` `.model-popover-search` `.model-popover-search-icon` `.model-popover-list` `.model-popover-group` `.model-popover-group-label`
- 选项：`.model-popover-item`（`.active` / `.is-selected`）`.model-popover-star`（`.is-starred`）`.model-popover-item-main` `.model-popover-item-name` `.model-popover-item-provider` `.model-popover-item-badges`
- 能力徽章：`.model-cap-badge`（`.is-reasoning` `.is-vision` `.is-context` `.is-ok`）
- 底部：`.model-popover-footer` `.model-popover-manage` `.model-popover-empty`

---

## 5. Canvas HUD 与节点（`canvas.css`）

- 面板：`.ops-panel` `.ops-panel-inner` `.ops-body` `.ops-canvas-wrap` `.ops-manage-scroll` `.ops-manage-grid` `.ops-scope-fields` `.ops-ledger-list` `.ops-ledger-row`
- 兼容旧头部：`.ops-header` `.ops-header-left` `.ops-title` `.ops-kpi-row` `.ops-header-actions` `.ops-view-tabs` `.ops-drawer` `.ops-drawer-header/meta/content/actions`

### 5.1 推挤式研究工作台（v3 · 零遮挡）

```tsx
<div className="ops-workspace-split">
  <div className="ops-canvas-stage">
    <div className="canvas-hud">…</div>
    <div className="ops-canvas-wrap">…React Flow…</div>
  </div>

  <aside className={`node-subwin-panel${sideBySide ? " is-side-by-side" : ""}`}>
    <header className="node-subwin-panel-header">
      <div className="node-subwin-panel-title">…</div>
      <div className="node-subwin-panel-actions">…</div>
    </header>
    <div className="node-subwin-panel-body">
      {/* 单个 .node-subwin，或并排两个 .node-subwin */}
    </div>
  </aside>
</div>
```

- `.ops-workspace-split`：`display: flex; flex: 1; min-height: 0; min-width: 0; overflow: hidden; position: relative`
- `.ops-canvas-stage`：左侧画布列 `flex: 1 1 0; min-width: 320px; display: flex; flex-direction: column`
- `.node-subwin-panel`：右侧推挤式节点研究工作台（Flex 兄弟列，不浮层、不遮节点）
  - 默认 `width: clamp(400px, 38%, 540px); flex-shrink: 0; border-left: 1px solid var(--border); background: var(--bg); display: flex; flex-direction: column; min-height: 0;`
  - 并排双窗：`.node-subwin-panel.is-side-by-side` → `width: clamp(680px, 56%, 860px)`
  - 隐藏：`.node-subwin-panel.is-collapsed` / `[hidden]`
  - 子元素：`.node-subwin-panel-header` `.node-subwin-panel-title` `.node-subwin-panel-actions` `.node-subwin-panel-close` `.node-subwin-panel-body`
  - `.node-subwin-panel-body > .node-subwin` 自动均分填充；`.is-side-by-side .node-subwin-panel-body` 横向并排。
  - 直接放在面板下的 `.node-subwin` 自动全出血铺满；旧的 `.node-subwin-dock` 也可直接放进面板内转为静态流式布局（不再绝对定位遮挡画布）。
  - 当 `.ops-panel-inner` 容器宽度 `≤960px`（或视口 `≤1100px`）时自动改为上下堆叠，画布与节点工作台仍同时可见。
- 悬浮 HUD：
  - `.canvas-hud`（顶部居中 42px 毛玻璃胶囊，使用 `--glass-bg` + `--glass-blur` + `--surface-highlight`）
  - `.canvas-hud-title` `.canvas-hud-icon` `.canvas-hud-select` `.canvas-hud-count` `.canvas-hud-divider` `.canvas-hud-spacer` `.canvas-hud-badge`
  - `.canvas-hud-btn`（`.active` / `[aria-pressed="true"]`）
  - 溢出菜单：`.canvas-overflow-menu` `.canvas-overflow-item`（`.danger`）`.canvas-overflow-sep` `.canvas-overflow-label`
- 节点卡片：`.ops-node-card`（`type-scope/asset/intent/step/finding/report/group/analysis`，`.selected`）
  - v3：精致玻璃卡片，顶部 2px 语义微光渐变条（`::before`，由 `--node-accent` / `--node-accent-rgb` 驱动）+ `--surface-highlight` 内描边；hover 上浮 `-1px` + `--shadow-md`。
  - 层级/血缘聚焦（v3）：
    - `.ops-node-card.is-dimmed`（非血缘节点降噪：`opacity: 0.30; filter: saturate(0.45); transition: opacity 180ms ease, filter 180ms ease`）
    - `.ops-node-card.is-lineage-focus`（血缘聚焦：Indigo 描边 + `0 0 0 1px rgba(var(--accent-rgb), 0.25)` + `--surface-highlight` + `--shadow-md`，顶部光条增强发光）
  - 状态：`.ops-node-live`、`.ops-node-verdict-confirmed` `.ops-node-verdict-refuted` `.ops-node-verdict-waived`
  - 分组：`.ops-node-group` + `.ops-group-count`
  - 结构：`.ops-node-top` `.ops-node-kind` `.ops-node-title` `.ops-node-summary` `.ops-node-handle`
  - 徽章行：`.ops-node-badges` + `.ops-badge-live` `.ops-badge-verdict`（`.is-confirmed/.is-refuted/.is-waived` 或 `[data-verdict]`）`.ops-badge-hint` `.ops-badge-re-addr` `.ops-badge-branch`
  - 双名：`.ops-node-dualname`（`.semantic-name` / `.original-name`）
  - 悬停操作：`.ops-node-quick-actions` + `.ops-node-quick-btn`

### 5.2 发光流线边（v3）

将 `glow-edge-animated` 加在 React Flow edge 的 `className`（或直接加在 SVG path）上：

```ts
{ id, source, target, className: "glow-edge-animated", data: { tone: "ok" } }
```

- `.glow-edge-animated`：2.1px 流光虚线 + 双层 drop-shadow 发光 + `@keyframes glow-edge-dash` 持续流动。
- 语义色调：`.edge-ok` / `.is-ok` / `[data-tone="success"]`、`.edge-warn` / `.is-warn` / `[data-tone="warn"]`、`.edge-danger` / `.is-danger` / `[data-tone="finding"]`、`.edge-cyan` / `[data-tone="cyan"]`。

---

## 6. SubWindow / Ledger（`canvas.css`）

- 旧版浮层停靠（保留兼容）：`.node-subwin-dock`（`.is-stacked` / `.is-side-by-side`）> `.node-subwin`
  - 新版推挤工作台优先使用 §5.1 的 `.node-subwin-panel`；旧 `.node-subwin-dock` 也可嵌入面板内部。
  - `.node-subwin-header` `.node-subwin-title` `.node-subwin-close`
  - `.node-subwin-tabs` `.node-subwin-tab`（`.active`）
  - `.node-subwin-body` `.node-subwin-stream`
  - 消息：`.node-msg-user` `.node-msg-assistant` `.node-msg-tool` `.node-live-indicator`
  - 输入：`.node-subwin-composer` `.node-composer-row` `.node-composer-input` `.node-composer-send` `.node-composer-steer` `.node-composer-quick` `.node-quick-action`（`.active`）
  - 验收：`.node-verdict-bar` `.node-verdict-btn`（`.confirmed/.refuted/.waived/.unreviewed` + `.active` / `[aria-pressed="true"]`）
  - Hint：`.node-hint-list` `.node-hint-item` `.node-hint-item-head` `.node-hint-item-meta`
- 双轨视图：`.dual-track-grid` `.dual-track-pane` `.dual-track-pane-header` `.dual-track-pane-label` `.dual-track-pane-title` `.dual-track-code`（`.code-comment/keyword/string/number`）`.dual-track-kv-wrap` `.dual-track-kv-table` `.dual-track-kv-value` `.dual-track-kv-copy`（`[data-copied="true"]`）
- 能力账本 & 覆盖前沿：`.ledger-drawer`（`.open` / `.is-open`，`.side-left`）
  - `.ledger-drawer-header` `.ledger-drawer-title` `.ledger-drawer-body`
  - `.ledger-card`（`.pinned`）`.ledger-card-head` `.ledger-card-title` `.ledger-card-meta` `.ledger-pin-btn`
  - `.ledger-kind-tag`（`.kind-cred/.kind-secret/.kind-finding/.kind-vuln/.kind-fact/.kind-capability/.kind-note/.kind-misc`）
  - `.frontier-grid` `.frontier-row`（`.head`、`state-untested/running/verified_clean/vulnerable/out_of_scope/waived` 或 `[data-state]`）`.frontier-row-main`
  - `.frontier-state-pill`（同上状态类）

---

## 7. Settings 设置中心（`settings.css`）

- 外壳：`.settings-backdrop`（兼容 `.settings-overlay`）+ `.settings-shell`（兼容 `.settings-card`，`min(1080px, 92vw) × min(760px, 88vh)`）
  - 导航：`.settings-nav` `.settings-nav-header` `.settings-search-input` `.settings-nav-list` `.settings-nav-item`（`.active`）`.settings-nav-footer`
  - 内容：`.settings-main` `.settings-main-header` `.settings-main-title` `.settings-main-body` / `.settings-content`
- 通用卡片：`.settings-section-card` `.settings-section-head` `.settings-section-title` `.settings-section-icon` `.settings-section-desc` `.settings-section-actions` `.settings-section-body`；行：`.settings-row` `.settings-row-main` `.settings-row-title` `.settings-row-desc`
- 供应商双栏（兼容保留）：`.pv-layout`（左 `240px` + 右自适应）
  - 左栏：`.pv-rail` `.pv-rail-head` `.pv-rail-title` `.pv-rail-scroll` `.pv-rail-group` `.pv-group-label` `.pv-item`（`.active` / `.unconfigured`）`.pv-item-left` `.pv-item-name` `.pv-status-dot`（`.configured/.ready/.error`）
  - 右栏：`.pv-detail` → `.pv-card`（3 步卡片）`.pv-card-head` `.pv-card-index` `.pv-card-title` `.pv-card-desc` `.pv-card-body`
  - 诊断横幅：`.pv-probe-banner`（`.ok` / `.error` / `.warn`）`.pv-probe-banner-icon` `.pv-probe-banner-text` `.pv-probe-banner-meta`
  - 模型行：`.pv-model-row`（`.is-enabled`）`.pv-model-row-main` `.pv-model-row-name` `.pv-model-row-meta` `.pv-model-row-badges` `.pv-model-row-actions`；开关使用 `.ui-switch`
  - 高级折叠：`.pv-advanced-accordion`（`[open]` 或 `.is-open`）`.pv-advanced-toggle` `.pv-advanced-chevron` `.pv-advanced-body`
  - 表单辅助：`.pv-key-row` `.pv-filter-row` `.pv-model-wrap` `.pv-model-editor` `.pv-test-result`（`.ok/.err`）

### 7.1 DSH 供应商管理 v3（单列手风琴 + 路由条 + 8 选 1 添加网格）

```tsx
{/* 顶部 3 槽模型路由条 */}
<div className="pv-routing-strip">
  <label className="pv-routing-slot">
    <span className="pv-routing-label"><span className="pv-routing-dot" />推理模型</span>
    <select className="pv-routing-select">…</select>
  </label>
  {/* 共 3 个 .pv-routing-slot */}
</div>

{/* 单列手风琴供应商列表 */}
<div className="pv-accordion-list">
  <article className={`pv-accordion-row${expanded ? " is-expanded" : ""}`} data-open={expanded ? "true" : "false"}>
    <button className="pv-accordion-head" aria-expanded={expanded} onClick={toggle}>
      <span className="pv-brand-icon">DS</span>
      <span className="pv-accordion-main">
        <span className="pv-accordion-name">DeepSeek</span>
        <span className="pv-accordion-meta">api.deepseek.com</span>
      </span>
      <span className="pv-accordion-status ready">已就绪</span>
      <span className="pv-accordion-count">4 个启用模型</span>
      <span className="pv-accordion-actions">…</span>
      <span className="pv-accordion-chevron">⌄</span>
    </button>
    <div className="pv-accordion-body">…凭据 / 模型列表 / 测试…</div>
  </article>
</div>

{/* 精选 8 选 1 供应商添加网格 */}
<div className="pv-add-grid">
  <button className="pv-add-card">
    <span className="pv-brand-icon">DS</span>
    <span className="pv-add-card-body">
      <span className="pv-add-name">DeepSeek</span>
      <span className="pv-add-desc">官方 API · 推理与通用模型</span>
    </span>
    <span className="pv-add-arrow">→</span>
  </button>
</div>
```

- **路由条**：
  - `.pv-routing-strip`（3 等分 `repeat(3, minmax(0,1fr))`，`≤640px` 降为单列）
  - `.pv-routing-slot` / `.pv-routing-item` `.pv-routing-label` / `.pv-routing-slot-label` `.pv-routing-dot`（第 2/3 槽自动切 Cyan/Violet）
  - `.pv-routing-select` 或槽内原生 `select`
- **手风琴**：
  - `.pv-accordion-list`（单列垂直 `gap: 8px`）
  - `.pv-accordion-row`（单行折叠卡片，hover 微亮；展开态 `.is-expanded` 带 Indigo 描边与柔光）
    - 其他展开状态兼容：`.open` / `[open]` / `[data-open="true"]` / `.pv-accordion-head[aria-expanded="true"]` / `.pv-accordion-header[aria-expanded="true"]`；未展开时 `.pv-accordion-body` 自动隐藏。
  - `.pv-accordion-head` / `.pv-accordion-header`
  - `.pv-brand-icon`（品牌图标框：34×34 渐变陶瓷底 + 微光，可放文字/SVG/img；在 `.pv-add-card` 内缩为 30×30）
  - `.pv-accordion-main` `.pv-accordion-name` / `.pv-accordion-title` `.pv-accordion-meta` / `.pv-accordion-desc`
  - 状态胶囊：`.pv-accordion-status` / `.pv-status-pill`（`.ready/.is-ready/.ok/.is-ok`、`.configured/.is-configured`、`.warn/.is-warn`、`.error/.is-error`、`.unconfigured/.is-unconfigured`）
  - 启用模型数：`.pv-accordion-count` / `.pv-model-count`
  - 操作区：`.pv-accordion-actions`；折叠箭头：`.pv-accordion-chevron`（展开旋转 180°）
  - 展开区：`.pv-accordion-body`（顶部描边 + 内嵌浅底，流式高度不裁剪）
- **添加网格**：
  - `.pv-add-grid`（`repeat(auto-fill, minmax(190px, 1fr))`，`gap: 10px`）
  - `.pv-add-card`（柔和卡片按钮，hover 上浮 + Indigo 边；`.is-selected` / `.active` 为选中态；`.is-custom` 虚线边框）
    - `.pv-brand-icon` `.pv-add-card-body` `.pv-add-name` / `.pv-add-title` `.pv-add-desc` / `.pv-add-hint` `.pv-add-arrow`

### 7.2 扩展市场 / MCP / 知识库

- 扩展市场：`.pack-grid`（`repeat(auto-fill, minmax(310px, 1fr))` 宽敞布局，`gap: 14px`）`.pack-card`（`.is-enabled`）`.pack-card-head` `.pack-card-icon` `.pack-card-title` `.pack-card-id` `.pack-card-desc` `.pack-card-meta` `.pack-card-footer`
  - v3：`.pack-card` 不再裁剪（`overflow: visible`），hover 上浮 `-1px`；`.pack-card-footer` 纵向 `align-items: stretch; gap: 8px; flex-shrink: 0; overflow: visible`，直接子级 `.btn-primary/.btn-secondary/.btn-ghost` 自动占满宽度，绝不裁剪。
- MCP / 知识库：`.mcp-row` `.mcp-row-main` `.mcp-row-head` `.mcp-row-name` `.mcp-row-desc` `.mcp-row-path` `.mcp-row-meta` `.mcp-row-actions` `.mcp-row-status`；`.kb-row` 同上（`-main/-head/-name/-desc/-path/-meta/-actions/-status`）
- 兼容旧供应商面板：`.providers-split` `.pv-list` `.pv-rail-scroll` `.bundle-card` `.bundle-header` `.bundle-expand-btn` `.bundle-chevron` `.bundle-title` `.bundle-skills-list` `.bundle-skill-row` `.bundle-skill-meta` `.kb-hit-card` `.kb-preview-pre` `.toggle-pill`（`.on`）

---

## 8. v3 迁移与复用建议

1. 新页面优先使用契约中的新类名；旧的 `.app` / `.app-stage`、`.main-content` / `.chat-stage`、`.composer-surface` / `.composer-box`、`.settings-overlay` / `.settings-backdrop` 等别名已做样式等价兼容。
2. 三态壳层只需在 `.app-stage` 上切换 `data-mode="chat" | "split" | "canvas"`，无需改组件内联宽度。
3. 收起侧栏时必须同时渲染 `.sidebar-rail`（至少放 `.rail-icon-btn` 与 `.active` 态），否则 52px 轨道为空；展开内容仍使用原有 `.sidebar-inner`。
4. 抽屉类组件（`.utility-drawer` / `.ledger-drawer` / `.node-subwin-dock` / `.preview-panel` / `.jian-sidebar`）默认隐藏或可收起；新画布节点深挖一律优先使用推挤式 `.ops-workspace-split` + `.node-subwin-panel`，不要再浮窗遮挡节点。
5. 所有新增组件请复用 `tokens.css` 变量与 `base.css` 的按钮、开关、徽章、输入框、浮层类，避免再次引入散落样式；v3 新组件统一叠加 `var(--surface-highlight)` 微光描边。
6. 折叠类组件（`.tool-card` / `.pv-accordion-row`）务必在状态变化时同步 `.is-open`/`.is-expanded`、`[data-open]` 与 `aria-expanded`，三者任一都能驱动展开；推荐全部同步，便于样式与可访问性一致。
