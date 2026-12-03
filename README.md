# DSH UI Toolbox · 工具箱

[![npm](https://img.shields.io/npm/v/dsh-ui-toolbox.svg)](https://www.npmjs.com/package/dsh-ui-toolbox)

A resident UI toolbox for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Its icon row lives in the sidebar footer, above the account/Settings row: the host footer wraps and packs entries to the right, so the toolbox shares its line with other normally-flowed plugin icons (for example the mobile phone icon) and never covers another button; tools beyond four collapse into a **More** menu. Two tools ship today: the **Element Picker**, which captures any element of the live Web UI — React component, CSS selector, box, text, attributes and key computed styles — and inserts it into the current composer as a compact `@label` reference chip (the conversation shows only that chip; the full context still reaches the model); and **Restart DSH**, which restarts the DSH process and reloads the page automatically once the new process answers.

DSH Web 界面侧边栏底部的**常驻工具行**，位于 Cordis 面板下方、账号（设置）行上方：宿主的 footer 行会换行并把条目靠右排，因此工具图标可以和其它同样按普通流排布的插件图标（如手机图标）同排，不会覆盖任何宿主按钮；超过 4 个工具时，前 3 个常驻、其余收进「更多」菜单。每个工具一个图标按钮，鼠标悬浮显示一句短提示，功能细节写在插件说明（`locale/*.json` 的 `meta.description`）里。工具行跟随侧边栏布局参与排版，不会浮在会话列表或设置窗口之上；侧边栏收起为窄条时按钮竖向排列，同样可用。当前有**选取元素**与**重启 DSH** 两个工具。

## 安装 · Install

```sh
dsh plugin --profile <your-profile> add dsh-ui-toolbox
```

Or open **Plugins → Add plugin** in DSH and enter `dsh-ui-toolbox`, then restart DSH.

Tested on DSH `0.2.1-rc.2`. The bundle declares `engines.dsh: ">=0.2.1-rc.2 <0.3.0"`.

## 用起来

1. 点侧边栏底部工具行里的十字准星图标，进入选取模式；鼠标扫过界面元素会实时高亮。
2. `↑` / `↓` 在父级 / 子级之间切换候选元素；单击采集，`Esc` 或再点一次图标退出。
3. 采集后，当前会话输入框里会插入一个紧凑的 `@标签` 引用 chip，可以连续采集多个元素：
   - 对话里只显示小 chip，不会把整段元素上下文铺在消息里；
   - 完整上下文仍随消息交给模型，直接接着写要求即可，例如「把这两个元素合并」「把按钮换成次要样式」；
   - 在非会话页面（设置、插件页、欢迎页等）采集时，引用会先暂存；回到任意会话时自动插入为 chip，不需要粘贴。

### 重启 DSH

1. 点工具行里的重启图标 → 确认弹层显示当前版本、启动方式与运行时长；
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
| `client.js` | 全部浏览器侧实现：侧边栏底部的工具按钮、元素选取器、提示/高亮/toast、输入框桥接、`@` 引用 chip 的输入触发器与对话渲染规则；瞬态提示 UI 通过 body portal 浮在宿主模态之上 |
| `index.js` | Host 半部：`/dsh-ui-toolbox/api` 同源接口（`/state` 报告进程身份，`/restart` 执行重启），含策略解析、同源校验、限流与审计 |
| `cordis.patch.yml` | 插入 `toolbox` 插件行 |
| `locale/*.json` | 插件管理页的标题与详细说明（中/英） |
| `icon.svg` | 插件图标（托盘里的工具图标画在 `client.js` 中） |

挂载的槽位与注册：

- `sidebar.footer.action`（id `toolbox`）：唯一的常驻 UI。侧边栏底部的工具行：展开时独占一行（宿主 footer 行动态换行）、右对齐；超过 4 个工具时最后一个变成「更多」菜单；收起为窄条时是纵向排列的居中图标。因为参与侧边栏布局，它不会盖住会话列表，也会被设置等宿主模态正常盖住。
- `shell.overlay`：瞬态 UI 宿主。它把一个 body portal 挂到 `document.body`，portal 里包含悬浮提示、高亮框、选取提示条与 toast；这些元素 z-index 在宿主模态（设置窗口 `z-index: 1000`）之上，采集时的反馈不会被模态盖住；portal 里的元素各自 `pointer-events` 自理，不会挡住应用。
- `conversation.composer.dock`：零高度桥接组件，拿到当前会话的 `inputActions` 与 `sessionId`，供托盘把 chip 插进输入框。
- `conversation.user.text.node`（key `elementRef`）：用户消息里的元素引用渲染成小 chip。
- `ctx.inputTriggers.registerSource`：注册 `@` 下的 `element` 引用源；提交时由它的 `codec.serialize` 把 chip 展开成完整上下文。
- `ctx.uiConversation.userText.register`：注册 `elementRef` 文本规则，把 `[[el:…]] … </selected-element>` 折叠回 chip。
- Host `webServer` 路由 `/dsh-ui-toolbox/api`：浏览器侧不持有任何进程权限，重启请求只走这一个同源接口。

## 其它插件如何加入这一行

`sidebar.footer.action` 是宿主提供的公共贡献槽，任何插件都可以往里加图标。为了让不同插件的图标排成整齐的一行，约定如下：

- 注册一个**普通流**按钮（28×28、透明背景、18px 图标），写清 `aria-label` 与 `title`；
- **不要**绝对定位、零高度行、负 margin，也不要修改宿主 `settingsArea` 的宽度——这些做法会随宿主或其它插件变化而错位（本仓库的 mobile-remote、team-im、toolbox 都已从旧做法迁走）；
- 工具箱安装后会全局启用一条窄作用域样式：`footerActions` 换行并靠右排（`flex-wrap: wrap` + `justify-content: flex-end`），按普通流注册的图标会自动同排；
- 侧边栏收起为窄条时，工具箱会给 `footerActions` 加纵向排列标记；图标组件可以按 `props.wide === false` 选择隐藏或自然堆叠；
- 想与工具箱按钮的悬停效果一致，可复用全局类 `.dsh-toolbox-tool`；但按钮应自带基础样式，工具箱缺席时也能正常显示。

```js
function MyToolIcon(props) {
  if (props.wide === false) return null
  return h('button', {
    type: 'button',
    'aria-label': '我的工具',
    title: '我的工具',
    onClick: run,
    style: { width: 28, height: 28, flex: '0 0 auto', margin: '0 2px', border: 0, background: 'transparent' }
  }, h(MyIcon, { size: 18 }))
}

ctx.slots.inject('sidebar.footer.action', function injectTool() {
  return ctx.slots.register({ name: 'sidebar.footer.action', id: 'my-tool', order: 40 }, MyToolIcon)
})
```

## 后续加工具

工具按钮是数据驱动的：在 `client.js` 的 `ToolboxFooter` 里给 `tools` 数组追加一项（`label` / `icon` / `run`）就多一个图标按钮，悬浮提示和布局会自动复用它。需要更多瞬态 UI 时继续往 `ToolboxHost` 里挂即可。

## 位置与层级

工具行挂在侧边栏自己的 `sidebar.footer.action` 槽位里，并让宿主 footer 的 actions 行换行、靠右排（`flex-wrap: wrap` + `justify-content: flex-end`），因此它和同样按普通流排布的插件图标（如 `dsh-mobile-remote` 的手机图标）自然同排，位于 Cordis 面板下方、账号行上方，属于正常排版：不会浮在会话列表之上，也不会覆盖 Cordis / 账号 / 设置按钮，打开设置窗口时仍会被模态层正常盖住。插件在 `<html>` 上挂 `data-dsh-toolbox` 标记，收起为窄条时解除并改为纵向排列；卸载时标记和样式一起失效。

采集过程中的高亮框、悬浮提示、提示条与 toast 仍走 body portal（z-index 1100–1105），确保这些反馈浮在设置模态之上；portal 随组件卸载自动移除，不残留 DOM。

## 重启配置（可选）

```yaml
- insert:
    - id: toolbox
      name: dsh-ui-toolbox
      config:
        restart:
          enabled: true          # false = 隐藏重启按钮
          command: ''            # 自定义重启命令（sh -c）；空 = 自动检测
          delayMs: 400           # 响应后延迟执行
          allowRemote: false     # 允许非回环来源触发
          timeoutMs: 60000       # 前端等待上限
```

自动检测顺序：自定义命令 → macOS launchd（用本进程 PID 在 `launchctl list` 里反查 label）→
Linux systemd user unit → pm2（退出交给 pm2 重拉）→ PID 1 容器（退出交给编排器）→
其它情况用分离式 respawn：助手先等旧进程退出，再用同一 argv 拉起并带上 `DSH_TOOLBOX_RESPAWN=1` 标记，
所以后续代际仍然走 respawn，不会误判成「有守护进程」而退出不回来。

安全边界：只接受同源浏览器请求（`Origin` / `Sec-Fetch-Site` + 自定义请求头）、默认只允许回环来源、
15 秒限流、并发锁；请求体不携带任何命令，Host 只执行内置策略或配置里写死的命令；每次重启写一行审计到
`~/.dsh/logs/toolbox-restart.log`。

## 约束

- 浏览器侧只用 `react` 和 `react-dom`（`createPortal`），不 import 任何 Harness Client 包；输入触发器、会话输入框与对话渲染都走公开的 `ctx.inputTriggers` / `ctx.sessions` / `ctx.uiConversation` 服务；
- Host 侧只用 `node:` 内置模块，通过 `webServer.register` 挂同源路由，不引入第三方依赖；
- 颜色/圆角/阴影全部取自 `--dsw-*` 主题 token（暗色、亮色自动适配）；
- 所有文字走 `toolbox` locale 命名空间（中/英）；
- 文档级监听器、定时器、样式都随 `ctx.effect` / React 卸载清理；采集期间临时挂在 `<html>` 上的 `data-dsh-toolbox-picking`（全屏十字光标）与展开态的 `data-dsh-toolbox` 都会在退出/卸载时移除；
- 布局只给宿主 footer 的 actions 行加一条 `flex-wrap`（`[class*="footerActions"]`），不改动宿主组件的任何逻辑，也不再修改设置区的宽度。

## License

MIT © 2026 miniluckybull
