# DSH UI Toolbox · 工具箱

[![npm](https://img.shields.io/npm/v/dsh-ui-toolbox.svg)](https://www.npmjs.com/package/dsh-ui-toolbox)

A resident UI toolbox for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Its tools are **data-only entries in the shared Dock** (a separate plugin): the toolbox never renders a footer button itself. Dock owns the row, ordering, overflow and styling, so the picker and restart sit beside every other plugin's entry without overlaps. Two tools ship today: the **Element Picker**, which captures any element of the live Web UI — React component, CSS selector, box, text, attributes and key computed styles — and inserts it into the current composer as a compact `@label` reference chip (the conversation shows only that chip; the full context still reaches the model); and **Restart DSH**, which restarts the DSH process and reloads the page automatically once the new process answers.

工具箱的两个工具（**选取元素**、**重启 DSH**）以数据条目的形式注册到共享的 **Dock**（独立插件）：工具箱本身不再渲染 footer 按钮。Dock 统一负责入口行、排序、溢出、样式与持久化，因此工具图标与其它插件（手机、速记、面板等）排在一起也不会重叠；功能细节写在插件说明（`locale/*.json` 的 `meta.description`）里。当前有**选取元素**与**重启 DSH** 两个工具。

## 安装 · Install

```sh
dsh plugin --profile <your-profile> add dsh-ui-toolbox
```

Or open **Plugins → Add plugin** in DSH and enter `dsh-ui-toolbox`, then restart DSH.

Tested on DSH `0.2.1-rc.2`. The bundle declares `engines.dsh: ">=0.2.1-rc.2 <0.3.0"`.

## 用起来

1. 点 Dock 入口行里的十字准星图标，进入选取模式；鼠标扫过界面元素会实时高亮。
2. `↑` / `↓` 在父级 / 子级之间切换候选元素；单击采集，`Esc` 或再点一次图标退出。
3. 采集后，当前会话输入框里会插入一个紧凑的 `@标签` 引用 chip，可以连续采集多个元素：
   - 对话里只显示小 chip，不会把整段元素上下文铺在消息里；
   - 完整上下文仍随消息交给模型，直接接着写要求即可，例如「把这两个元素合并」「把按钮换成次要样式」；
   - 在非会话页面（设置、插件页、欢迎页等）采集时，引用会先暂存；回到任意会话时自动插入为 chip，不需要粘贴。

### 重启 DSH

1. 点 Dock 里的重启图标 → 确认弹层显示当前版本、启动方式与运行时长；
2. 有会话正在运行时，弹层会提示「重启会中断它们」，主按钮变为「中断并重启」；
3. 确认后页面进入「正在重启」遮罩，Host 按环境执行重启（launchd / systemd / 前台进程自动识别），
   浏览器轮询 Host 的 boot id，**确认换了一个进程**后自动刷新页面；
4. 60 秒仍未恢复时显示失败提示，并给出当前环境对应的手动命令（可一键复制）。

## 采集的上下文

chip 在提交时展开成下面这段交给模型（对话界面里仍然折叠成 chip）：

```text
[[el:el-abc|设置]]
（以下内容由 DSH 工具箱的元素选取器采集，来自当前 Web 界面）
<selected-element>
元素: <button class="…" aria-label="设置">
组件: SidebarSettingsTrigger ← SidebarRoot
选择器: div.hHd-Xa_footArea > div.hHd-Xa_settingsArea > button
位置: 200 × 36 @ (12, 680)
文本: 设置
属性: type="button"; aria-label="设置"
关键样式: display: flex; padding: 7px 8px; background-color: …; border-radius: 8px; …
结构: <button class="…" aria-label="设置">…</button>
祖先链: div.hHd-Xa_footArea > div.hHd-Xa_settingsArea
</selected-element>
```

第一行的 `[[el:<id>|<label>]]` 是 chip 的定位标记，`</selected-element>` 收尾；对话渲染层把这两者之间的内容折叠成 chip，模型侧则拿到完整文本。在非会话页面采集时不会复制这段长文本，而是先暂存引用，等会话输入框出现时自动插入。采集结果按 id 缓存在浏览器 `localStorage`（`dsh-ui-toolbox.elements.v1`，上限 100 条、保留 7 天），因此同一次会话里可以连续引用多个元素。

## 插件结构 · Structure

| 文件 | 作用 |
| --- | --- |
| `client.js` | 全部浏览器侧实现：注册两个 Dock 条目、元素选取器、提示/高亮/toast、输入框桥接、`@` 引用 chip 的输入触发器与对话渲染规则；瞬态提示 UI 通过 body portal 浮在宿主模态之上 |
| `index.js` | Host 半部：`/dsh-ui-toolbox/api` 同源接口（`/state` 报告进程身份，`/restart` 执行重启），含策略解析、同源校验、限流与审计 |
| `cordis.patch.yml` | 插入 `toolbox` 插件行 |
| `locale/*.json` | 插件管理页的标题与详细说明（中/英） |
| `icon.svg` | 插件图标（托盘里的工具图标画在 `client.js` 中） |

挂载的槽位与注册：

- `ctx.dock.register`：两个工具条目（`element-picker`、`restart`，`section: 'tool'`）。Dock 负责渲染入口行、排序与溢出；工具箱只提供图标、标签、激活态/可见性 Hook 与点击动作。
- `shell.overlay`：瞬态 UI 宿主。它把一个 body portal 挂到 `document.body`，portal 里包含悬浮提示、高亮框、选取提示条与 toast；这些元素 z-index 在宿主模态（设置窗口 `z-index: 1000`）之上，采集时的反馈不会被模态盖住；portal 里的元素各自 `pointer-events` 自理，不会挡住应用。
- `conversation.composer.dock`：零高度桥接组件，拿到当前会话的 `inputActions` 与 `sessionId`，供托盘把 chip 插进输入框。
- `conversation.user.text.node`（key `elementRef`）：用户消息里的元素引用渲染成小 chip。
- `ctx.inputTriggers.registerSource`：注册 `@` 下的 `element` 引用源；提交时由它的 `codec.serialize` 把 chip 展开成完整上下文。
- `ctx.uiConversation.userText.register`：注册 `elementRef` 文本规则，把 `[[el:…]] … </selected-element>` 折叠回 chip。
- Host `webServer` 路由 `/dsh-ui-toolbox/api`：浏览器侧不持有任何进程权限，重启请求只走这一个同源接口。

## 其它插件如何加入入口行（Dock）

入口行由独立的 **Dock** 插件统一渲染。任何插件都通过 `ctx.dock.register({...})` 贡献数据，不再直接注册宿主槽位：

```js
ctx.inject(['dock'], (dockCtx) => dockCtx.dock.register({
  id: 'my-tool',              // 稳定 id（排序持久化键），发布后不要改
  label: () => t('entry'),    // 本地化标签
  icon: MyIcon,               // 24×24 viewBox，stroke=currentColor
  section: 'tool',            // 'space' | 'tool' | 'system'
  order: 40,
  useActive: () => /* hook */ false,
  useBadge: () => /* hook */ null,
  run: ({ anchor }) => { /* 打开面板/弹层 */ },
}))
```

- 图标、按钮尺寸、悬停/激活、徽标、tooltip、排序、溢出、暗色适配全部由 Dock 负责；
- **不要**再直接注册 `sidebar.footer.action` / `sidebar.panellist`，不要绝对定位或修改宿主宽度；
- 完整契约与迁移方法见 [dsh-dock · docs/entry-contract.md](../dock/docs/entry-contract.md)（或 Dock 仓库）。

## 后续加工具

工具是数据驱动的：在 `apply` 里通过 `ctx.inject(['dock'], ...)` 注册新的 Dock 条目（`id` / `label` / `icon` / `run`）就多一个入口，排序、溢出与样式自动复用。需要更多瞬态 UI 时继续往 `ToolboxHost` 里挂即可。

## 位置与层级

工具入口由 Dock 统一渲染，工具箱不再直接注册 `sidebar.footer.action`。Dock 的入口行位于 Cordis 面板下方、账号行上方，与其它普通流入口同排、右对齐；窄条时纵向排列。采集过程中的高亮框、悬浮提示、提示条与 toast 仍走 body portal（z-index 1100–1105），确保反馈浮在设置模态之上；portal 随组件卸载自动移除，不残留 DOM。

## 约束

- 浏览器侧只用 `react` 和 `react-dom`（`createPortal`），不 import 任何 Harness Client 包；输入触发器、会话输入框与对话渲染都走公开的 `ctx.inputTriggers` / `ctx.sessions` / `ctx.uiConversation` 服务；
- Host 侧只用 `node:` 内置模块，通过 `webServer.register` 挂同源路由，不引入第三方依赖；
- 颜色/圆角/阴影全部取自 `--dsw-*` 主题 token（暗色、亮色自动适配）；
- 所有文字走 `toolbox` locale 命名空间（中/英）；
- 文档级监听器、定时器、样式都随 `ctx.effect` / React 卸载清理；采集期间临时挂在 `<html>` 上的 `data-dsh-toolbox-picking`（全屏十字光标）会在退出/卸载时移除。

## License

MIT © 2026 miniluckybull
