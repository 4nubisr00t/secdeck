# SecDeck CSS Class Contract (Wave 0 Design System)

> 面向 Wave 1~3 并行开发组的样式调用契约。全部样式由 `client/src/styles.css`
> 按 `tokens → base → layout → chat → canvas → settings` 顺序 `@import`。

---

## 0. 设计令牌（`tokens.css`）

| 类别 | 核心变量 |
| --- | --- |
| 表面 | `--bg-canvas` `--bg` `--bg-surface` `--bg-elevated` `--bg-inset` `--bg-hover` `--bg-active` |
| 边界 | `--border` `--border-strong` `--border-focus` |
| 文字 | `--text` `--text-secondary` `--text-muted` `--text-inverse` |
| 语义 | `--accent` `--accent-hover` `--accent-rgb` `--accent-light` `--accent-soft` `--cyan` `--green` `--green-rgb` `--amber` `--amber-rgb` `--danger` `--danger-rgb` `--violet` `--violet-rgb` |
| 间距 | `--space-1`(4px) `--space-2`(8) `--space-3`(12) `--space-4`(16) `--space-5`(20) `--space-6`(24) `--space-8`(32) `--space-10`(40) `--space-12`(48) `--space-16`(64) |
| 圆角 | `--radius-xs`(5) `--radius-sm`(7) `--radius-md`(10) `--radius-lg`(14) `--radius-xl`(18) `--radius-pill` |
| 阴影 | `--shadow-sm` `--shadow-md` `--shadow-lg` `--shadow-popover` `--shadow-color` |
| 字体 | `--font-sans` `--font-mono` `--fs-2xs` `--fs-xs` `--fs-sm` `--fs-md` `--fs-lg` `--fs-xl` `--fs-2xl` `--fs-3xl` |
| 动效 | `--duration-instant` `--duration-fast` `--duration-slow` `--ease-out` `--ease-standard` `--ease-spring` |
| 层级 | `--z-titlebar` `--z-hud` `--z-drawer` `--z-popover` `--z-toast` `--z-modal` `--z-cmdk` |
| 兼容别名 | `--bg-card` `--sidebar-bg` `--text-light` `--warn` `--overlay-1/2/3` `--overlay-subtle/light/medium/strong` `--accent-light` `--user-bg` `--tool-bg` `--font-ui` `--fs-ui/body/title/caption/hint/micro` `--radius-input/card/chat-surface` |

主题切换：`document.documentElement.dataset.theme = "midnight" | "dark" | "light"`。
暗色为默认（`:root` / `[data-theme="dark"]` / `[data-theme="midnight"]`），浅色完整覆盖 `[data-theme="light"]`。
**禁止在组件内硬编码颜色**，一律使用变量。

---

## 1. Base 通用控件（`base.css`）

- 按钮族：`.btn-primary` `.btn-secondary` `.btn-ghost` `.btn-danger` `.btn-icon` `.btn-xs` `.btn-sm`（`.btn-xs.active` 表示选中态）
- 开关：`.ui-switch`（`aria-checked="true"` / `.on` / `.is-on` / 内嵌 `input:checked`）
- 标签：`.badge`（`.ok` `.warn` `.danger` `.info`）、`.ui-pill`（`.is-accent/ok/warn/danger`）、`.ui-tag`（`.is-*`）
- 输入：`.input-control` `.select-control` `.textarea-control` `.code-editor` `.topbar-select` `.form-field`
- 卡片/排版：`.card` `.surface-card` `.inspector-card` `.section-header` `.mono-sm` `.truncate`
- 浮层：`.ui-popover` `.modal-backdrop` `.modal-card` `.modal-header` `.modal-title` `.guide-modal` `.guide-modal-body` `.guide-grid` `.guide-concept-card` `.guide-shortcut-list` `.guide-shortcut-item` `.toast-bar`
- 命令面板：
  - `.cmdk-backdrop` 全屏遮罩
  - `.cmdk-modal` 居中弹层
  - `.cmdk-input-wrap` / `.cmdk-input` / `.cmdk-input-icon`
  - `.cmdk-list` / `.cmdk-group` / `.cmdk-group-label`
  - `.cmdk-item`（`.active` / `[aria-selected="true"]`）/ `.cmdk-item-icon` / `.cmdk-item-body` / `.cmdk-item-title` / `.cmdk-item-desc` / `.cmdk-item-meta`
  - `.cmdk-kbd` / `.cmdk-kbd-group` / `.cmdk-empty` / `.cmdk-footer`

---

## 2. Shell 三态壳层（`layout.css`）

根结构约定：

```tsx
<div className={`app-shell${dragActive ? " resizing" : ""}`} data-theme="...">
  <header className="titlebar"> ... </header>
  <div className="app-stage" data-mode="chat | split | canvas">
    <aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`}> ... </aside>
    <main className="main-content"> ... </main>          {/* 或 .chat-stage */}
    <div className="split-resizer" />                     {/* split 模式 */}
    <section className="ops-panel"> ... </section>
  </div>
</div>
```

- 顶栏：`.titlebar`（固定 44px，grid 三区）`.tb-left-group` `.tb-center-group` `.tb-right-group`
  - `.tb-toggle`（`.active`）`.tb-brand` `.tb-ws-chip` `.tb-pill`（`.active`）`.tb-session-title`
  - 三态分段器：`.mode-segmented` + `.mode-seg-btn`（`.active` 滑块高光）
- 三态约束（挂在 `.app-stage` 或兼容 `.app` 上的 `data-mode`）：
  - `data-mode="chat"`：`.sidebar` 240px（`.collapsed` 收起），`.main-content`/`.chat-stage` `flex:1; min-width:0`，`.ops-panel` 隐藏。
  - `data-mode="split"`：对话区 `flex:0 0 46%; min-width:420px` + `.split-resizer` + 画布 `flex:1; min-width:440px`；`≤1360px` 时侧栏浮层覆叠不挤压。
  - `data-mode="canvas"`：`.main-content` 隐藏，`.ops-panel` `flex:1` 占满主区。
- 拖拽线：`.split-resizer`（`.active` 拖拽态）、旧版 `.resize-handle.resize-handle-left/right`
- 侧栏：`.sidebar` `.sidebar-inner` `.sidebar-header` `.sidebar-title` `.sidebar-header-actions` `.sidebar-action-btn`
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
- 回合：`.turn-card`（兼容 `.user`/`.assistant`）`.turn-user`（右对齐柔和高亮气泡）`.turn-assistant`（无边框阅读区）`.turn-role` `.turn-actions` `.turn-image-strip` `.turn-attached-image` `.find-match`
- Markdown：`.markdown-body`；代码块头部 `.code-block` `.code-block-header` `.code-block-lang` `.code-block-copy` / `.code-block-copy-btn`（`[data-copied="true"]`）
- 思考过程：`.thinking-accordion`（`.open` / `[open]` / `[data-open="true"]`）`.thinking-accordion-header` `.thinking-dots` `.thinking-dot` `.thinking-label` `.thinking-duration` `.thinking-chevron` `.thinking-accordion-body`
- 工具时间轴：`.tool-timeline`（`.open`）`.tool-timeline-header` `.tool-timeline-title` `.tool-timeline-meta` `.tool-timeline-status`（`.ok/.warn/.danger/.running`）`.tool-timeline-chevron` `.tool-timeline-body`
  - 步骤：`.tool-step-row`（`[data-status="ok|error|running"]` / `.open`）`.tool-step-dot` `.tool-step-name` `.tool-step-summary`/`.tool-step-args` `.tool-step-duration` `.tool-step-chevron`
  - 详情：`.tool-step-detail` `.tool-step-detail-grid` `.tool-step-detail-section` `.tool-step-detail-label` `.tool-step-detail-code`
- 审批：`.approval-card` `.approval-card-title` `.approval-command` `.approval-actions`
- 流式/上下文：`.stream-status-bar`（`.is-reconnecting/.warn/.error`）`.stream-status-dot` `.stream-status-spinner` `.stream-status-text` `.stream-status-retry`；`.ctx-meter`（`.warn/.danger`）`.ctx-meter-head` `.ctx-meter-track` `.ctx-meter-fill` `.ctx-meter-label`
- 输入台：`.composer-dock`（或旧 `.input-area`）→ `.composer-box`（或旧 `.composer-surface`）
  - `.composer-input` `.composer-toolbar` `.composer-toolbar-left`/`.composer-left-controls` `.composer-toolbar-right`/`.composer-right-controls`
  - 触发器：`.model-trigger-btn`（`.model-trigger-name` `.model-trigger-provider` `.model-trigger-caret`）
  - 胶囊：`.role-pill` / `.role-pill-btn`、`.thinking-pill` / `.thinking-toggle`、`.env-badge`（`.ok/.warn`）、`.composer-chip`
  - 动作：`.composer-attach-btn` `.composer-icon-btn` `.ctx-ring` / `.context-ring-btn`（`.ok/.warn/.danger` + `.ring-bg/.ring-fg`，或 `.ctx-ring-progress`）`.composer-attach-btn` `.composer-send-btn` `.composer-stop-btn`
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
- 悬浮 HUD：
  - `.canvas-hud`（顶部居中 42px 毛玻璃胶囊）
  - `.canvas-hud-title` `.canvas-hud-icon` `.canvas-hud-select` `.canvas-hud-count` `.canvas-hud-divider` `.canvas-hud-spacer` `.canvas-hud-badge`
  - `.canvas-hud-btn`（`.active` / `[aria-pressed="true"]`）
  - 溢出菜单：`.canvas-overflow-menu` `.canvas-overflow-item`（`.danger`）`.canvas-overflow-sep` `.canvas-overflow-label`
- 节点卡片：`.ops-node-card`（`type-scope/asset/intent/step/finding/report/group/analysis`，`.selected`）
  - 状态：`.ops-node-live`、`.ops-node-verdict-confirmed` `.ops-node-verdict-refuted` `.ops-node-verdict-waived`
  - 分组：`.ops-node-group` + `.ops-group-count`
  - 结构：`.ops-node-top` `.ops-node-kind` `.ops-node-title` `.ops-node-summary` `.ops-node-handle`
  - 徽章行：`.ops-node-badges` + `.ops-badge-live` `.ops-badge-verdict`（`.is-confirmed/.is-refuted/.is-waived` 或 `[data-verdict]`）`.ops-badge-hint` `.ops-badge-re-addr` `.ops-badge-branch`
  - 双名：`.ops-node-dualname`（`.semantic-name` / `.original-name`）
  - 悬停操作：`.ops-node-quick-actions` + `.ops-node-quick-btn`

---

## 6. SubWindow / Ledger（`canvas.css`）

- 子窗口停靠：`.node-subwin-dock`（`.is-stacked` / `.is-side-by-side`）> `.node-subwin`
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
- 供应商双栏：`.pv-layout`（左 `240px` + 右自适应）
  - 左栏：`.pv-rail` `.pv-rail-head` `.pv-rail-title` `.pv-rail-scroll` `.pv-rail-group` `.pv-group-label` `.pv-item`（`.active` / `.unconfigured`）`.pv-item-left` `.pv-item-name` `.pv-status-dot`（`.configured/.ready/.error`）
  - 右栏：`.pv-detail` → `.pv-card`（3 步卡片）`.pv-card-head` `.pv-card-index` `.pv-card-title` `.pv-card-desc` `.pv-card-body`
  - 诊断横幅：`.pv-probe-banner`（`.ok` / `.error` / `.warn`）`.pv-probe-banner-icon` `.pv-probe-banner-text` `.pv-probe-banner-meta`
  - 模型行：`.pv-model-row`（`.is-enabled`）`.pv-model-row-main` `.pv-model-row-name` `.pv-model-row-meta` `.pv-model-row-badges` `.pv-model-row-actions`；开关使用 `.ui-switch`
  - 高级折叠：`.pv-advanced-accordion`（`[open]` 或 `.is-open`）`.pv-advanced-toggle` `.pv-advanced-chevron` `.pv-advanced-body`
  - 表单辅助：`.pv-key-row` `.pv-filter-row` `.pv-model-wrap` `.pv-model-editor` `.pv-test-result`（`.ok/.err`）
- 扩展市场：`.pack-grid` `.pack-card`（`.is-enabled`）`.pack-card-head` `.pack-card-icon` `.pack-card-title` `.pack-card-id` `.pack-card-desc` `.pack-card-meta` `.pack-card-footer`
- MCP / 知识库：`.mcp-row` `.mcp-row-main` `.mcp-row-head` `.mcp-row-name` `.mcp-row-desc` `.mcp-row-path` `.mcp-row-meta` `.mcp-row-actions` `.mcp-row-status`；`.kb-row` 同上（`-main/-head/-name/-desc/-path/-meta/-actions/-status`）
- 兼容旧供应商面板：`.providers-split` `.pv-list` `.pv-rail-scroll` `.bundle-card` `.bundle-header` `.bundle-expand-btn` `.bundle-chevron` `.bundle-title` `.bundle-skills-list` `.bundle-skill-row` `.bundle-skill-meta` `.kb-hit-card` `.kb-preview-pre` `.toggle-pill`（`.on`）

---

## 8. Wave 1~3 迁移提示

1. 新页面优先使用契约中的新类名；旧的 `.app` / `.app-stage`、`.main-content` / `.chat-stage`、`.composer-surface` / `.composer-box`、`.settings-overlay` / `.settings-backdrop` 等别名已做样式等价兼容。
2. 三态壳层只需在 `.app-stage` 上切换 `data-mode="chat" | "split" | "canvas"`，无需改组件内联宽度。
3. 抽屉类组件（`.utility-drawer` / `.ledger-drawer` / `.node-subwin-dock` / `.preview-panel` / `.jian-sidebar`）默认隐藏或可收起，展开时不得挤压主对话列。
4. 所有新增组件请复用 `tokens.css` 变量与 `base.css` 的按钮、开关、徽章、输入框、浮层类，避免再次引入散落样式。
