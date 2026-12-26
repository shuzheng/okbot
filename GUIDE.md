# OkBot 产品与开发指南

> 本文档描述 **当前已实现** 的产品能力与 UI 细节，供开发与联调对照。  
---

## 1. 产品定位

OkBot 是 **本机个人桌面 AI 助手**（Electron）：

- 左侧：助手 / 小队会话列表  
- 右侧：对话区（气泡、工具卡、输入框）  
- 数据纯文件落在网关主机 `~/.okbot`，无云端账号体系  
- 客户端壳层偏好（主题/语言/关窗/窗口位置/网关列表等）在 `~/.okbot/client.json`（`window` / `gateways` 嵌套字段）；切换网关不带走网关侧设置  
- **单实例**：主进程 `requestSingleInstanceLock()`；再启动会聚焦已有窗口（含后台隐藏时），不会开第二个进程。`okbot serve` 是另一个进程：同一 `~/.okbot` 只允许一个服务听端口，Electron 若发现已经在听，窗口只作界面连上去。  

技术栈：Electron + React + TypeScript + Vite（electron-vite）；pnpm monorepo（`apps/desktop`、`apps/gateway`、`packages/agent`、`packages/shared`）；对话走 `@openai/agents`（Chat Completions / Responses）+ 兼容网关（如 DeepSeek）。

---

## 2. 仓库结构（关键路径）

```text
okbot/
  apps/desktop/                 # Electron 壳 + React UI
    bin/okbot.mjs               # 兼容 shim → apps/gateway/bin/okbot.mjs
    electron/                   # main / preload / 桌面 IPC 壳 / updater
      ipc/                      # registerAllIpc 壳（聊天/实体 handler 在 gateway）
      attachPreload.ts          # 附着客户端 preload（令牌走请求头）
      updater.ts                # electron-updater + GitHub Releases
    src/
      App.tsx                   # 状态编排、会话切换、发消息、未读、更新条
      features/
        sidebar/                # SessionSidebar、宽度持久化、FLIP
        chat/                   # ChatTranscript、ChatComposer、Markdown、ToolCard
        voice/                  # MediaRecorder + on-device Whisper STT
        bots/                   # 新建助手弹窗、编辑抽屉、头像选择
        squads/                 # 创建小队向导
        settings/               # SettingsModal、UsagePanel、AAR、模型编辑
        search/                 # 全局搜索（会话 / 设置 / 消息）
        about/                  # 关于对话框
      components/ui/            # FlatAvatar、SquadAvatar、Toast、icons
      styles/app.css            # 全局样式（气泡、侧栏、设置…）
      i18n.ts                   # zh / en
  apps/gateway/                 # 网关 HTTP + okbot serve CLI + server.json 存储
    src/gatewayHttpApi.ts       # 网关 HTTP（Electron 与 okbot serve 共用）
    src/cli.ts                  # `okbot serve` 入口
    src/entityOps.ts / modelProbe.ts
    src/ipc/                    # registerChat / registerEntity / orchestrateBotTurn
    src/storage/                # FileStorage 门面 + 域 Store（非 desktop）
  packages/shared/              # 类型、默认设置、IPC channel 常量
  packages/agent/               # 跑对话、工具、小队、压缩、用量、转写
  apps/sandbox-agent/           # 云电脑进程（HTTP shell/fs API + Dockerfile）
```

开发入口：`pnpm dev`（先 build shared/agent，再 desktop）。类型检查：`pnpm --filter @okbot/desktop typecheck`。开发服务器绑 `127.0.0.1`（避免部分 Mac `/etc/hosts` 缺 `localhost` 导致 `ENOTFOUND localhost`）；若其它工具仍解析失败，把 `127.0.0.1 localhost` 与 `::1 localhost` 写回 `/etc/hosts`。

---

## 3. 主界面布局

窗口：
- **macOS**：`titleBarStyle: 'hiddenInset'` + 系统红绿灯（`trafficLightPosition`），不显示自定义窗口按钮。
- **Windows**：`titleBarStyle: 'hidden'`（无系统标题栏），主顶栏操作区在「关于」右侧放自定义最小化 / 最大化(还原) / 关闭（`WindowControls`，仅 `platform === 'win32'`）。无会话时按钮浮在主区右上角。IPC：`windowMinimize` / `windowMaximizeToggle` / `windowClose` / `windowIsMaximized`（及 `windowMaximizedChanged` 推送）。
- **Linux**：保持改动前行为（既有 `titleBarStyle` + `autoHideMenuBar` / 隐藏应用菜单）；不加 Windows 式自定义窗口控件。
- **Windows / Linux** 均设 `autoHideMenuBar: true` 隐藏系统原生 File/Edit/View 菜单栏。 Windows 用最小 **Edit** 子菜单（undo/redo/cut/copy/paste/selectAll；**不要** `null`——会破坏 IME；空 `[]` 在部分 Electron 上仍缺 Edit role）； Linux 仍 `Menu.setApplicationMenu(null)`。
- **关闭窗口（托盘）**：首次点击窗口关闭（Windows 自定义关闭 / macOS 红绿灯关闭 / Linux 原生关闭）弹出「退出」或「最小化到托盘」（macOS 文案为「隐藏到菜单栏」）；可勾选「记住我的选择」。偏好写入 `settings.closeAction`：`ask`（默认）/ `tray` / `quit`。设置 → 通用 →「关闭窗口」可随时改。托盘（macOS 为菜单栏图标，优先 `trayTemplate` 模板图；启动即显示）提供 **打开窗口**、**主题**子菜单（跟随系统 / 浅色 / 深色，勾选当前 `settings.theme`）、紧挨主题的 **半透明** 勾选（`settings.translucent`，与设置 → 通用同一开关）、带 **置顶** 小标题的置顶成员、**最近会话**（最多 10 条）、**设置** / **退出**（成员行左侧为该助手或小队的头像图标：立体头像用静止的立体造型，emoji 头像用自身 emoji，与侧栏一致；无自定义时用应用内同一套默认造型。彩色头像不以模板图方式绘制，避免在 macOS 上被染成单色）；主窗口激活时 **⌘/Win+1…9** 按侧栏从上到下（置顶 → 分组/未分组 → 已隐藏）切换会话，长按修饰键约 **0.5s** 显示快捷键提示（亮/暗主题，不挤动会话名）；隐藏到托盘时 macOS 会一并隐藏 Dock 图标，再次打开时恢复。**Cmd+Q** / 托盘「退出」会请求退出；若仍有任务或待审批在跑，`before-quit` 会先转入后台并在再次退出时确认。实现：`electron/appTray.ts`、`main.ts` 的 `close` 拦截。
- **BotFormModal / SquadWizardModal**：右侧抽屉（`.drawer-backdrop` + `.form-drawer` / `.modal.form-drawer`），与左侧边栏同为**通高**：贴齐视口上/下/右缘、无浮动短面板边距与圆角；打开时**快速滑入**、关闭时**滑出后卸载**（约 0.2s，`prefers-reduced-motion` 时跳过动画直接关）；标题栏粘性固定（**无**底部分割线），关闭钮为 **»** 形双 chevron（`ChevronsRightIcon`，指向右=收起抽屉），正文滚动。顶区为居中头像（`.avatar-preview-stack`）→ 可编辑名称 → **纯文本**描述（非 textarea，无「对话后自动演进…」提示）；小队顶区为 `SquadAvatar`。autoApply：名称在 IME `composition` 期间不 `onApply`，结束后/失焦再持久化，并 350ms 防抖；Windows 聚焦名称不 `select()`。backdrop / drawer / 表单控件显式 `-webkit-app-region: no-drag`。抽屉本体为毛玻璃半透明底（`backdrop-filter: blur(28px)` + `color-mix(--panel 10%, transparent)`），左侧 `box-shadow`（浅色 `-6px 0 18px rgba(0,0,0,0.14)`；深色加强为 `-8px 0 28px rgba(0,0,0,0.55)`）；**无**页面遮罩/变暗（`.drawer-backdrop` 全透明，已去掉 `::before` dim），以便毛玻璃直接取样底层 UI；深色主题左侧描边更浅。头像色板为圆形色点；选中为白缝 + 墨线圈（`.color-swatch.active` 的 border + box-shadow，非 outline 椭圆）。名称输入无底色（`background: none`）。
- **删除确认**：助手/小队/供应商/模型/定时任务删除使用应用内 `ConfirmHost` + `requestConfirm`（`components/ui/ConfirmModal`），不用系统 `window.confirm`；主进程 `dialog.showMessageBox` 仅用于自动更新/退出等 OS 流程。

### 3.1 侧栏（`features/sidebar`）

- **展开态**：搜索、会话列表（助手 + 小队）、底部圆形边框图标（设置 / 市场 / 更新；无可用更新时隐藏更新）。半透明开时，顶栏搜索/`+`（`.search-btn` / `.new-btn`）与底部手风琴 pill（`.footer-pill-expand`，蓝色更新钮除外）各自独立毛玻璃（浅色 `#fff` ~42%/56%、暗色 `#fff` white-alpha ~10%/10%（顶底统一）+ `blur(10px)`，浅偏白、暗偏灰；不把 `backdrop-filter` 挂在顶栏/底栏父级以免 Backdrop Root）；半透明关时回退为浅色 `#fff` ~72%/88%、暗色 `#fff` ~10%/10% 实色洗。折叠态 FAB：汉堡钮仍无底，弹出菜单仍有底。**始终恰好一个**为展开 pill（默认市场；悬停切换到该控件，指针离开后保持最后悬停的那个展开，不回弹）。展开内容：设置→设置+官网（https://okbot-ai.com）+关于；市场→市场+助手 Tab+连接器 Tab；更新→更新图标+「更新」文案。空间足够时理论总宽固定：其余保持圆点，`圆 + 圆 + 展开pill`（或无更新时 `圆 + 展开pill`）宽度之和不变。**宽度响应**（`footerPillFit` + 底栏 `ResizeObserver`）：不够显示全部时，**先**收起当前展开组内的子按钮（extras 2→1→0，主图标保留；设置/市场/更新均最多 2 个 extras），**再**从右到左隐藏整颗按钮（更新 → 市场 → 设置）；变宽时按相反优先级恢复。窄轨 FAB 模式不变。触控同样靠 `is-expanded` 保持默认/上次展开，点主图标即可。会话行副标题默认是最后回复摘要（`lastReplyPreview`）；**非当前会话**若 composer 仍有未发送草稿，副标题改为 `草稿：` + 折叠空白后的草稿原文（CSS ellipsis 截断；当前会话仍显示最后回复，草稿只留在输入框）。会话行名称右上角显示**上次更新时间**（`formatSessionUpdatedAt`，用 `SessionItem.updatedAt`）：当天 `HH:mm`；昨天 `昨天 HH:mm`（EN: `Yesterday HH:mm`）；一周内为星期（`星期x` / EN 本地化短星期）；一月内为 `MM/DD`；更早为 `YYYY/MM/DD`。次要 muted 文案，不挤占标题/未读。  
- **折叠态**：窄轨头像列表；会话行悬停仍有 `--accent-soft` 底色；悬停约 **500ms** 后显示 dock tip（指针离开头像即隐藏，不保留 tip 卡片悬停；触控 / 手机不展示，点选会话时强制关闭）；底部紧凑 FAB。Mac Dock 式头像放大动效默认**开启**（`settings.sidebarDockMagnify`，设置 → 通用 →「缩放特效」）；关闭后不再缩放。macOS 顶栏仍保留红绿灯占位（`--traffic-pad`）；Windows / Linux 折叠时去掉该空顶距。左侧 `.sidebar` 为毛玻璃：macOS 上 `BrowserWindow` `transparent` + `vibrancy: 'sidebar'`（html/body/#root/.app 透明，`.main` 仍用不透明 `--chat-bg`），侧栏浅色 panel 洗；透明窗用 `.app::after` 实色 0.5px 描边（`--window-rim-color`，圆角 `--window-radius` 对齐系统窗角）；其它平台用半透明 panel + CSS `backdrop-filter`。布局为栅格 `sidebar | splitter | main`（不再 overlay；先前 overlay 只采样到平坦 `--chat-bg`）。深色主题 splitter 描边更淡。  
- **宽度**：可拖拽，上限约 **400px**；点击 splitter 可折叠/展开；宽度持久化（`sidebarPersistence`）。  
- **创建菜单**：创建助手 / 创建小队 / **导入助手**（各有独立图标；顶栏 `+` 或展开底栏设置 pill 内的 `+`）。侧栏底部也可直接打开**市场**（展开时为 sticky 展开 pill，见上；收起轨用溢出菜单，设置/市场无 tooltip）。  
- **会话项**：头像 + 名称 + 最近回复预览。助手右键分四组（组间分隔线；整组缺失时折叠分隔线，不出现相邻/首尾空分隔）：**置顶**（或 **取消置顶**）/ **移至** / **标为已读**（或 **标为未读**）｜**重命名** / **设为主助手**（或 **取消主助手**）｜（高级开启时）**请求地址** / **导出助手**｜**隐藏**（或 **显示**）/ **删除**。小队右键同样四组：**置顶** / **移至** / **标为已读未读**｜**重命名**｜（高级开启时）**请求地址**｜**隐藏** / **删除**（无主助手、无导出）。修改助手/小队仅从对话顶栏左侧身份入口进入，不在右键菜单。**已隐藏**列表里的成员右键省略置顶、移至、设为主助手，仅保留：**标为已读未读**｜**重命名**｜（高级开启时）**请求地址** /（仅助手）**导出助手**｜**显示** / **删除**。删除确认文案为「删除助手「…」」/「删除小队「…」」。分组标题右键：**重命名**｜**上移** / **下移**｜**删除**（「未分组」无重命名与删除，分隔线随之折叠）。菜单贴窗口边缘时会翻转到窗口内。默认可多选置顶（`settings.pinnedOwnerIds` 有序数组）；展开侧栏顶部为居中大头像+名称条（可并排换行；名称颜色与下方列表会话名相同，宽度以完整显示 6 个汉字为准），折叠轨仅显示与会话行同尺寸头像；置顶区与列表间有与会话行同宽的内缩分隔线。置顶项仍可选中，并从下方时间序列表中抽出。主助手头像右下角有圆形描边星标（侧栏 / 顶栏 / 折叠 tip；与置顶独立，置顶时星标仍显示）。删除助手/小队时会从置顶列表移除。  
- **两边列表与对话同步**：桌面窗口与局域网网关页面共用同一份 `~/.okbot`。新消息、改名、新建、删除会发 `sessions_changed`（桌面走 IPC，网关走 `GET /v1/events` 长连接）。`GET /v1/events` 同时转发回合 RuntimeEvent（user_message / delta / done 等），附着客户端与网关 WebUI 与 owner Electron 的 IPC 扇出一致。收到 `sessions_changed` 后约 **120ms** 内重新拉助手与小队列表；当前会话若已被删掉则清空选中。 若 `reason === 'message'` 且正打开该会话，附着端约 **160ms** 内再拉一页消息并按 id 去重追加（owner→attach 兜底，避免只靠回合 SSE）。  
- **未读回复**：非当前会话、且该会话 `hasUnreadReply` 且不在「工作中」时，头像外壳加 **unread 脉冲光晕**（`session-avatar-shell.unread`，文案 `unreadReply`）。切回会话会清未读（IPC `setChatUnread`）。窗口不在前台时，当前会话的回复完成或工具等待批准也会标未读；窗口重新获得焦点时清掉当前会话的未读。桌面端把带未读的会话数汇总到 **Dock / 任务栏角标**（IPC `setBadgeCount` → Electron `app.setBadgeCount`；为 0 时清除）。聊天区未贴底时若有新助手回复，滚到底按钮显示「x条未读消息」（EN: `{count} unread messages`，文案键 `unreadBelowFold`）；回到底部后清除计数。  
- **系统通知**（设置 → 通用 → 系统 →「系统通知」，`settings.notifications`，默认开）：窗口不在前台时，回复完成、工具等待批准各发一条系统通知（同一会话同类通知用 `tag` 合并）。回复完成时 body 为末条可见正式回复（`send_message` 气泡，或本轮未调用 `send_message` 时的最终 `output_text`）的纯文本摘要，过长截断；若本轮没有可用正文则只显示会话名称，不使用「回复已完成」这类固定文案。批准等待仍用固定文案。点通知会把窗口拉到前台（IPC `windowFocus`）并打开对应助手或小队。实现：`src/utils/systemNotify.ts`（Web Notification API，网关页同样可用，需浏览器授权）。同一设备开了多个窗口时只弹一条：先在同源窗口间用 localStorage 按 `tag` 抢占，再向主进程申请（桌面 IPC `claimNotification`，网关页 `POST /v1/notify-claim`，`electron/notifyClaim.ts`）。主进程把桌面窗口、本机回环地址、以及本机网卡上的局域网地址都算作同一设备（网关页用局域网 IP 打开时不会和桌面窗口各弹一条）；其它网关客户端按来源地址区分。`tag` 含会话、种类和事件 id（消息 id / 批准 requestId），所以 5 秒内同一种类的两条不同事件都会弹。未读：回复完成和出错都适用；在前台正看着这个聊天的窗口会在约 400 ms 后再写一次「已读」，盖过别的窗口为同一事件写的「未读」。  
- **小队头像**：`SquadAvatar` 田字格拼接成员头像；成员为立体头像时用对应 `bot-avatar` 造型（静态），否则用 emoji/颜色。

### 3.2 对话区顶栏

- 当前会话名；主题循环按钮（`system` / `light` / `dark`）。 `system` 会解析成具体的 `data-theme="light|dark"`（`matchMedia` + 主进程 `nativeTheme.updated` IPC），避免仅依赖移除属性时部分样式无 `@media (prefers-color-scheme)` 双生而混色。  
- **关于**：主题按钮右侧打开 `AboutModal`（应用信息、构建日期、复制信息）。  
- **窗口控件（仅 Windows）**：关于按钮右侧为最小化 / 最大化(还原) / 关闭；macOS 仍用系统红绿灯，Linux 不加这组控件。关闭行为见上文「关闭窗口（托盘）」。  
- **下载更新**：有可用/下载中/已下载更新时，侧栏底部「市场」右侧出现蓝色更新圆钮（展开态悬停变宽显示「更新」文案；见 §10）；无更新时隐藏。
- **沉浸式对话**：控制不在顶栏，而在消息/转录区域（`.messages-shell`）**右下角**悬停浮层按钮（Maximize2 / Minimize2 图标）。鼠标进入消息/转录区域时淡入，离开时淡出（`opacity` 过渡；不可见时 `pointer-events: none` 不挡点击；触控设备上该按钮保持可见）。点击后侧栏与 splitter 以约 0.3s 宽度过渡收起（与侧栏点击折叠同一条 `--sidebar-w` 缓动），聊天区随之铺满；并隐藏对话顶栏右侧图标组（`.header-actions` 里的主题、关于）；Windows 最小化 / 最大化 / 关闭仍留在顶栏右侧。再点同一按钮按进入前的宽度/折叠轨态展开还原。`prefers-reduced-motion: reduce` 时跳过动画，立即收起或还原。沉浸开启后（动画结束后）侧栏 chrome 全部不出现且不可点，包括窄窗/手机断点（约 ≤520px）下的贴边半圆按钮与会话抽屉；把窗口缩到最小也不会再露出。该断点下若抽屉已打开，进入沉浸会先沿既有 0.24s 侧滑收起，半圆按钮同步缩入左缘；退出沉浸时半圆按钮再展开/淡入。开启/关闭沉浸按钮在最小窗口与该断点下都保持可点（未开沉浸时半圆按钮仍在左侧中部，与右下角浮层不重叠）。偏好持久化 `localStorage` 键 `okbot.immersiveChat`。文案：`开启沉浸式对话` / `关闭沉浸式对话`（EN: Enable / Exit immersive chat）。半透明开时按钮为毛玻璃（与对话顶栏成员 pill / 网关钮相同：`--panel` ~10% + `blur(10px)`，悬停略加密），关闭时回退实色 `--panel`；开/关沉浸仍靠 Maximize2 / Minimize2 图标区分。
- **macOS 沉浸式顶栏 inset**：沉浸且侧栏隐藏时，对话顶栏在 darwin 上增加左侧安全区（`--traffic-lights-inset: 76px`），避免助手头像/名称与系统红绿灯重叠；Windows / Linux 不加该左 padding。
- **顶栏成员卡片**（`.chat-header-cluster` 内网关圆钮旁的 `.chat-member-pill`）：当前会话的助手或小队身份入口（头像 + 名称；忙碌时下方展开阶段文案：思考中 / 正在回复 / 工具与命令 / **正在进化**）。当该成员回复完毕并触发跑后自进化，且进化完成时，若顶栏仍显示这张卡片，则在其上播放一次 `DistortionWave`（`type="center"`，波浪从卡片正中心展开）；未触发进化、中止的回复、或当前未在查看该成员时不播放。

### 3.3 消息列表（`ChatTranscript`）

- 分页上滑加载更早消息（`MESSAGE_PAGE_SIZE = 50`；游标为 `beforeMessageId` / `nextBeforeMessageId`，避免 jsonl 整文件重写后字节 offset 失效）。  
- **消息时间（左滑 / 左滚动）**：用户与助手行均可露出 `createdAt` 的本地 `HH:MM`（尾部 gutter，`BubbleSwipeRow`）。**跟手**：进入距离 = 滑动距离 / 2（指移 2px → 时间进 1px），无二元阈值死区。触屏保持左滑；鼠标**不**按住拖（避免与划选冲突），悬停气泡后**水平向左滚动**（触控板侧滑 / 鼠标横向滚轮 `deltaX`；无横向轴时可用 Shift+滚轮）露出时间，停滚后弹回。  
- **用户气泡**（右对齐）：  
  - 可选引用条（`bubble-quote`）在上；  
  - `bubble-body-row`：左侧悬停操作 + 右侧气泡。  
  - 悬停操作（左→右）：**复制**、查看本轮 Prompt 上下文、引用。  
  - 操作按钮用 `margin-top: 6px` 与气泡 **第一行文字** 光学垂直居中；长消息时 `.bubble-actions` 与成员头像同款纯 CSS sticky（`position: sticky; top: 0`），滚动该条时贴住视口顶，不随气泡底滚走。  
  - **头像色洗涤**：1:1 助手会话若 `bot.color` 为 `#RRGGBB`，该会话用户发送气泡背景为该色相对 `--chat-bg` 的浅色洗涤（`.messages.has-user-bubble-tint` / `--user-bubble-accent`），文字用 `--text`；未设色则默认 `--bubble-user` / `--bubble-user-text`（浅色主题为**黑底白字**：bg=`var(--text)`、text 为原浅色洗涤混色；深色主题仍为相对 `--chat-bg` 的中性亮度差，略亮于助手 `#212121`）。助手回复气泡不变。小队无小队级 `color` 字段，小队会话不染色，但仍受益于默认 `--bubble-user` / `--bubble-bot` 区分。  
- **表情回应**：助手气泡「更多」内可点表情（见 §8.1.1）；徽章贴在气泡角上（用户气泡右下 / 助手气泡左下）。
- **助手气泡**（左对齐）：布局是用户侧的 **镜像**——`bubble-body-row-assistant` 内先气泡、后操作（token 用量 / 引用 / **复制**），同一套 `margin-top: 6px`，**不要**再用 absolute 叠在气泡角上。  
- 小队助手气泡：成员用对应 bot 的 `FlatAvatar`（`.bubble-speaker-avatar` 在 `.messages` 内 `position: sticky; top: 0`，长消息滚动时头像贴住视口顶，直到该条 `bubble-row` 滚出）；**队长气泡不渲染头像**（无 `has-speaker` 间距，气泡左对齐）。侧栏/列表 `SquadAvatar` 不变。  
- Markdown 渲染、代码块复制；工具调用以 `ToolCardView` 插入在对应消息附近。  
- 助手回复气泡「链路追踪」：查看**本条消息**的本轮链路（顶部为模型 / 工具聚合时间轴，下方为紧凑单行步骤列表：类型 + 名称 + 成功/失败 + 相对时间轴条 + 耗时，可展开看摘要；数据写在消息 `trace` 字段，随会话持久化）。  
- 发送时可**自动换题压缩**（见 §8.4；设置可关）。  
- **助手回复显示**：主进程不再向 UI 推送 token `delta`；可见助手气泡只由模型调用 `send_message`（`assistant_message`）产生，不做逐字流式。每条用户消息先 `send_message` 一句要做什么（忙时插入则同时说正在做的和要做的），再 `set_status` 开始第一步；某步有进展就立刻发一条，然后再 `set_status` 下一步（如有）；一件事做完发短结果，同轮还有其他未完成事项则自然带进度。一步一条，不按字数或句号切碎。程序不代写、不复制已发出的回复，也不把 SDK 运行记录或残留最终 `output_text`（含「已发送。」这类收尾）落成正式气泡；不改写已用 `send_message` 发出的正文，加载会话时也不去重或改写已落盘的正式回复。`send_message` 与最终回复是二选一的出口：本轮已用 `send_message` 发过内容，则不再把最终 `output_text` 封成气泡。本轮未调用 `send_message` 时，结束时仍可将最终 `output_text` 落成一条可见回复，以免空回合。本轮已用 `send_message` 发出可见气泡时，回合结束的合计 `usage` 与 `trace` 写在本轮最后一条 `send_message` 气泡上（`done` 事件的 `messageId` 与之对齐；不另插空泡，不改已发出的 id / 时间 / 正文）；同一回合更早的 `send_message` 气泡不挂用量，避免重复计量。未调用 `send_message`、以最终 `output_text` 落成气泡的，用量与链路仍写在该条上。用户发出消息后，主机立刻在下一条回复占位上显示「正在处理」（`assistant_status`，不落盘、不是正式消息），不必等模型调用 `set_status`；模型随后的 `set_status` 更新同一处占位。开始干活或写回复前模型仍须先调用 `set_status`（即使只回一条）；占位显示为加载动画图标加带光影扫过的步骤文字，无气泡、无边框特效；真实 `send_message` / 最终 `output_text` 到达后在同一位置替换该占位；本轮正常结束或手动停止且没有后续正式回复时清除。软接管中止会保留已有占位，替换回合的 `set_status` 可继续更新；旧回合迟到的结束事件不会清掉新回合的占位。UI 不展示空白或仅 `<think>`（含未闭合）的气泡。侧栏预览仍可在收齐后更新。`MarkdownContent` / `CodeBlock` / `ChatTranscript` / `SessionSidebar` 用 `memo`。  
- 忙碌时 transcript **末行** ThinkingOrb + 阶段文案（思考中 / 正在回复 / 工具与命令 / **正在进化**——`done` 后、`chatStart` IPC 返回前的 persist 与 SOUL/skills/memory 刷新），排在最新用户/助手气泡下方，不遮挡；可「跳到底部」。自进化实际跑完后（非跳过、非中止），当前顶栏成员卡片播放一次 `DistortionWave type="center"`（见 §3.2）。
- **贴底滚动**：用户未主动上滑时，新气泡 / 工具卡片 / 阶段切换 / Markdown 布局增高会通过 `ResizeObserver`（含子节点与 `.messages` 视口）+ `MutationObserver` + 双 `rAF` 继续钉在底部，并在约 220ms 后再钉一次以覆盖 bubble-enter / 晚到布局；程序化滚动用 `pinningScrollRef` 忽略，避免误判「已离开底部」。距底 ≤16px 视为真正触底（贴底 + 隐藏「回到底部」+ 清除未读计数），距底 >24px 才显示「回到底部」（紧滞回，消化亚像素抖动；不以末条消息进入视口为准）。半透明开时该按钮为毛玻璃（与对话顶栏成员 pill / 网关钮相同：`--panel` ~10% + `blur(10px)`，悬停略加密），关闭时回退实色 `--panel`。发送（含并行加任务）会强制重新贴底；用户上滑后不抢滚动。
- **进行中的任务**（`OpenTasksPanel`）：仅展示 `status === 'in_progress'` 的任务及其步骤（pending/backlog/done 不进该卡）。composer 上方折叠卡，默认收起；展开时任务/步骤列表**向上**以 absolute 浮层叠在消息区上（不挤占消息高度），列表区毛玻璃同右侧抽屉（`--panel` ~10% + `blur(28px)`）；展开 chevron 逆时针旋至朝上（`rotate(-180deg)`），收起顺时针回位。编辑助手 **任务** tab 分三栏：未做（backlog，可手动删除）/ 进行中（pending+in_progress）/ 结束（done）。

### 3.4 输入区（`ChatComposer`）

- 多行输入：随行数**自动增高**，最多 **5** 行后内部滚动。单行保持左右紧凑（左 `+`、中文本、右麦克风 / 发送）；超过 1 行时文本区改为**顶部全宽**，动作按钮落到**底下一行**（左 `+`，右麦克风 / 发送或停止）。空闲时描边强调。桌面默认 `font-size: 13.5px` / `line-height: 18px`；**窄屏或触摸**（`max-width: 768px` 或 `(hover: none) and (pointer: coarse)`）升到 **≥16px** / `22px`，避免 iOS Safari 聚焦输入框后页面放大且缩不回去（不靠 `maximum-scale=1`，保留双指缩放）。自动增高从 computed `line-height` 读取，与 CSS 同步。设置内 input / textarea / select、会话重命名同规则。网关登录页令牌输入已是 16px。  
- **Composer `@` 提及**：输入 `@` 弹出分组候选（助手/小队、自动化、技能），↑↓ 选择、Enter/Tab 插入、Esc 关闭。选中项写入可往返的结构化 token `@[kind:id|label]`（kind=`bot|squad|schedule|skill`），气泡与 markdown 渲染为同款 chip（kind emoji + 名称；无单字 kind 徽章）；发送正文原样携带 token，便于模型/主机识别实体。自动化 / 技能目录只取**当前会话 owner**（助手=该助手本地技能与其名下定时任务；小队=该小队名下定时任务 + 成员本地技能并集），**不跨成员**、不混入全局技能。选中后按**光标位置**写入 `@[kind:id|label]`（与前后明文按插入顺序混排；发送正文仍带 token）。输入区为 contenteditable：与气泡 MentionsText **同款** EntityMentionChip 作为原子节点夹在文本之间（Grok/Slack 式），**不是**输入框前的 chip 条。可点 chip 或在 chip 后 Backspace 整颗删除；不走附件条或消息「引用」条样式。
- **会话草稿**：composer 正文按 `chatOwnerId` 分桶（`draftsByOwnerRef`），切换助手/小队会话时恢复该会话未发送草稿，并把光标放到文末；发送或清空后移除。引用草稿切换会话时丢弃。侧栏副标题对**非当前**会话读取同一份草稿映射（`draftPreviewsByOwner`）：有非空草稿时显示 `草稿：xxx`（i18n `draftPrefix`），切回该会话或清空/发送后恢复最后回复摘要。
- **引用草稿**：上方 quote 条（可关闭）；发送时写入 `quoteMessageId` + `quotePreview`（**不**把 `>` 拼进正文）。
- **滚动条**：composer textarea 与聊天区 `.scroll-fade` 同为 5px 半透明 thumb（含 light 主题）。
- **输入性能**：已达 5 行上限且内容仍溢出时跳过 `height:0` 测量；`ChatComposer` 经 `memo`。  
- **麦克风**：点击开始录音，再点停止；语音输入期间左侧附件位的 Searching 光球改为 `VoiceRing`（`state="listening"`），结束后恢复 `+` 附件按钮；麦克风按钮空闲为麦克风图标、录音中为停止图标；`MediaRecorder` 采集音频 → 渲染进程 **本地 Whisper**（`@xenova/transformers` + 内置 `whisper-tiny`）转写写入 Composer；输入框外包 `VoiceBeam` 可视化。**不**走 Google Web Speech，也**不**走 provider `/audio/transcriptions`。需系统麦克风权限；识别可离线。失败时有模型加载 / 识别错误的中英提示。  
- **附件**：图片 / 文件 / 文件夹，**单次最多 10 个**（超出 toast 提示）。左侧 `+` 打开扇形菜单（图片 / 文件 / 文件夹项保留悬停 tip；**`+` / 关闭本身不显示**「添加附件」「关闭附件菜单」悬停 tip）。**粘贴**：在输入框粘贴剪贴板中的图片 / 文件（含截图）会写入网关主机 `~/.okbot/data/<ownerId>/uploads/`，不依赖客户端本地 `file://`。亦可把文件 / 图片 / 文件夹**拖进聊天区**（含输入区）；图片 / 文件同样上传到网关 `uploads/`；文件夹仍作为单个 `folder` 路径附件（不展开、不上传）。拖入时聊天区有放下提示。Composer 内附件行在文本上方：非图片为 pill（图标 + 文件名 + 大小），图片为圆角方缩略图（右上角 X 移除）。正文前可带 `[Attached]` 块（网关绝对路径给工具）；图片另走视觉通道（`input_image` data URL），且必须通过与 `read_file` 相同的路径防护、魔数校验，并有张数与总量上限。引用前缀下的 `[Attached]` 同样会去掉图片路径。聊天气泡：文件仅图标 + 名称；图片经网关 `GET /v1/media/<ownerId>/uploads/…`（`?token=` / cookie / Bearer）展示。上传上限单文件 25MB。
- **发送 / 停止（并行任务）**：忙碌时输入框仍可编辑；有草稿时可继续发送（composer 忙碌一律软改向当前在途回合），Enter 同样可发送（尊重 IME）。**停止**保持独立：忙碌且草稿为空只显示停止；忙碌且有草稿时 **停止 + 发送** 同时显示。发送不会仅因忙碌而灰掉。Composer 输入框外包的 BorderBeam（`size="pulse-outside"`）在该助手/小队**任一**回合仍在跑时保持点亮，全部结束后熄灭；停止按钮忙碌时显示、idle 时卸掉，没有外边框发光。本机 HTTP API 发起的回合同样会点亮忙碌 / 停止（收到 `user_message`）。
- **发送失败重试**：乐观用户气泡带渲染期 `sendStatus`（`pending` | `sent` | `failed`，不落盘）。**pending** 时正文（含气泡内 @提及与链接）颜色比已发送更淡，向气泡底色 `color-mix` 68%；发送成功后恢复 `--bubble-user-text`。`chatStart` / `chatStartSquad` 拒绝或抛错时，气泡保留并在**右下角**显示红色重试按钮（i18n `retrySend`）；点击以原文 + 引用（若有）重发。失败时不再用 `getMessagesPage` 整页替换把本地气泡冲掉。

---

## 4. 助手（Bot）

### 4.1 生命周期

- 花名册：`~/.okbot/data/bots.json`；详情：`~/.okbot/data/<botId>/bot.json`。  
- **主助手**（`settings.defaultAssistantId`）：用户从已有助手中任选一名（可清空）；侧栏头像右下角星标 + 右键设/取消（通用设置页不再提供下拉）。删除该助手时自动清空。与 **置顶**（`settings.pinnedOwnerIds`）独立。1:1 系统提示会加一句「统一入口、优先求助花名册伙伴」的轻提示（无额外工具特权）。  
- **新建**：侧栏 **+** → **新建助手** 打开居中弹窗（`NewBotDialog`）：必填名称（空名 toast 提示）+ 复用的头像选择（`AvatarPicker`，与编辑抽屉同一组件）；点「确认」才创建，取消 / Esc / 点遮罩什么都不建。开毛玻璃时弹窗磨砂、关闭时纯色；明暗两套；手机宽度无横向滚动。创建后直接进入该助手的对话并开始**模型驱动的引导**（`startBotOnboarding`）。  
- **引导**（`onboardingComplete === false` 期间）：系统提示附加引导说明，并注册两个工具——`ask_choice`（选项卡片）与 `save_assistant_profile`（简介 + SOUL.md + 是否结束）。首轮由一条对 UI 隐藏的种子消息（`origin: onboarding`，与 auto-continue 同机制）触发：助手以自己的名字打招呼，按名字推荐 4 个场景 + 「先聊一聊」。之后依次聊 **角色职责 → 做事风格 / 灵魂 → 随便聊聊**，每步约 4 个由模型生成的选项；用户可随时自由输入、跳过或结束。所有可见文字都由模型生成，宿主不写模板话术。模型每有新信息就调用 `save_assistant_profile` 写入简介（≤200 字）与完整 `SOUL.md`；结束时带 `done=true`。  
- **引导期每步进化**：引导未完成时，每次用户回复 / 点选后都异步触发一次跑后维护（同「正在进化」那套 `runThrottledPostTurnMaintenance`，SOUL / 简介不受 `soulEveryTurns` 节流），不阻塞界面与下一轮回复；同一助手同时最多一次，进行中的新步骤合并为一次补跑；不改会话排序。每步进化完成后，当前顶栏成员卡片同样播放一次 `DistortionWave type="center"`。模型标记结束后，等最后一次进化跑完再 `finishBotOnboarding`（兜底：可见用户消息满 12 条也会结束）；之后恢复常规节流。  
- **选项卡片**（`QuickChoiceCard`）：白色圆角卡片，粗体问题 + 右上 ×，竖排选项带 A/B/C/D 灰色圆角方块角标，卡片下灰字「或直接在下方输入回答」。点选项即发送该文字；× 只收起卡片。载荷存于该条助手消息的 `choice`（会话 jsonl `meta.choice`），刷新后仍在；只在最后一条可见回复下显示，有新消息即消失。任何回合模型调用 `ask_choice` 都可复用。
- 编辑资料：名称、描述、头像、颜色、可选 **模型覆盖**（`providerId` + `modelId`，皆空则用全局默认；同模型 id 可跨供应商）。**助手显示名不可与其他助手重名**（创建 / 改名直接拒绝；导入见 §4.3 自动加 `-N`）。  
- 编辑抽屉分区（`OwnerFormTabs`）：**详情** / **任务** / **自动化** / **记忆** / **技能** / **资料库**（小队无记忆/技能）。**任务**与**资料库**列表新→旧，每次加载 10 条（「加载更多」）。**资料库**为每助手轻量附件柜（`resources.jsonl`；**HTML 笔记**（`type=note`，`manage_note` 创建/维护；聊天气泡一帧预览卡片）/ **URL**（`type=url`，助手回复中的 http(s) 链接落盘时自动收入并按规范化 URL 去重；列表显示站点 favicon，失败则网络图标；点开用系统/浏览器打开）/ 文件夹与文件引用 / 收入副本；可预览项（md / 笔记 / 代码文本 / 图片）点开为整屏预览（图片保留缩放；其它仅下载；无缩略图落盘）；预览 md/代码复用聊天气泡栈，笔记为 iframe 可编辑预览（srcdoc + allow-same-origin 注入 base about:srcdoc；预览时在笔记文档 `<html>` 上同步客户端 `data-theme="light|dark"` 以便页面跟应用主题切换；大纲/锚点在预览内 scroll，不整页白屏；勿 allow-scripts）；不整库注入模型上下文；升级不迁移旧目录散落文件）。记忆 / 技能为限高列表（仅本助手；全局记忆在设置 → 记忆）；全局技能总开关（默认关）+ 按 slug 选用 `~/.agents/skills`（`bot.json`：`useGlobalSkills` / `enabledGlobalSkills`）。**高级**里另有一个 **专注模式** 开关（`bot.json`：`focusMode`；新建助手默认开，存量配置缺字段按关读取，拨动即写盘）；说明行写「开启后每轮注入专注式输出要求：先给下一步动作、结尾只留一个动作。」。详情 → Advanced 标签为「灵魂」（`SOUL.md` 正文，无下一行提示；人格文本只留一行指向专注模式开关，规则正文由系统注入）。  
- 系统提示：`SOUL.md`（引导写入 + 高级可编 + 跑后静默维护）；Skills：**渐进披露**——目录（名称 / slug / 何时使用）进系统提示，完整正文经 `read_skill` 按需加载（本助手 `skills/<slug>/SKILL.md` + 可选全局）；记忆：全局 `memory.md`（设置 → 记忆）+ 每助手 `memory.md`（JSONL）。  
- **技能热更新**：主进程对每个助手的 `skills/` 以及（若启用）`~/.agents/skills` 做 `fs.watch`（约 120ms 去抖），变更发 `skills_changed`。不改当前转录；**下一轮**开跑和 `read_skill` 都从磁盘重读，改完文件不用重启应用。

### 4.2 双轨头像（`avatarKind`）

| 模式 | 含义 | UI |
|------|------|-----|
| `bot-avatar`（**默认**，切换条左侧） | libraries.dev **bot-avatars** 立体造型 | 18 种 shape（clover/flower/…/puddle），可选颜色覆盖（含纯白）；工作态可用 `state="working"` |
| `emoji`（可选，切换条右侧） | Emoji + 可选背景色 | `FlatAvatar`；「默认」= 无色块（透明） |

编辑为**右侧抽屉**（粘性标题栏 + 可滚动正文；新建见上文弹窗，头像选择同一组件）：立体头像默认；悬停头像预览显示 **»** 形双 chevron（收起态向下 / 展开态向上，无文字）；emoji 预设网格与立体造型同为 3×6（末格「更多」打开全量选择器）、颜色板（一行，**「默认」打头** + 预设色含 `#FFFFFF`；选色时 emoji 格与预览背景同步）；`avatarKind` 切换与 `botAvatarType` 选择。两边的「默认」均存空字符串 `color === ''`（立体头像→库默认色；emoji→无背景）。从立体头像「默认」切到 emoji **不**再 hash 出随机色。缺省 / 未知 `avatarKind` 读时归一为 `bot-avatar`（无双格式 shim）。新建助手时立体头像随机一种形状，颜色用库默认（不预选色板）。

立体头像：`.flat-avatar-bot` **不**裁剪库的 1.5× overscan（跳动/翻转要画到布局盒外）。侧栏 `session-list` 加大上下 padding，会话行 `overflow: visible` + 提高 z-index，避免被列表/`sidebar` 的 overflow 或邻行背景切掉（误看起来像头像框裁切）。展开置顶条加大顶 padding + `--pin-item-pad`，避免工作态跳动被 `.session-pane` 的 `overflow: hidden` 从上方裁切。忙碌时行外包的 `BorderBeam`（`size="sm"`）默认 `overflow: hidden`，侧栏用 `.session-beam { overflow: visible !important }` 放开，否则工作态跳动/翻转会被行高裁切。`bot-avatars`（npm **0.2.2**，与 libraries.dev 同线）经 pnpm patch：IntersectionObserver 观察布局宿主（canvas 的 parent）并带 `rootMargin: 64px`，避免侧栏 overflow 对 1.5× overscan canvas 误判「不可见」而停动画；**去掉**库的 canvas `opacity` 淡入（加载闪一下）；**不再**节流闲置帧（旧 patch 的 80ms 抽帧是顿挫主因）。搜索/气泡 speaker / 小队拼接头像保持静态。

侧栏会话列表立体头像动效（`resolveSessionAvatarMotion`）：**当前会话**播闲动画；该会话（或其它）正在执行任务时播忙动画；曾打开过且 1 分钟内有交互的其它会话播闲动画；超过 1 分钟无交互（或从未打开）为**静止**——正面朝前的 rest pose（`pose` 强制 `restPose`），不是把动画帧冻住。交互时间在打开会话 / 发送消息时刷新。

### 4.3 助手包（导出 / 导入）

把一个助手的对外形象带走，不带走密钥和聊天记录。

- **内容**：`bot.json`（名称、描述、完整头像字段：`avatarKind` / `emoji` / `color` / 可选 `botAvatarType`）+ 可选 `SOUL.md` + `skills/<slug>/SKILL.md`。  
- **导出**：修改助手抽屉右上角 **导出助手**。默认文件名是助手名称（去掉不能做文件名的字符），扩展名 `.okbot`。`.okbot` 是**未加密** zip（系统 `zip`，无密码）。导出前剥掉密钥类字段（apiKey、token、password 等），**不含**会话、记忆、供应商配置、定时任务。保存路径若没写 `.okbot` 会自动补上。  
- **导入**：侧栏 **+** → **导入助手**，可选 `.okbot` 或含 `bot.json` 的文件夹。始终**新建**一名助手（头像 / 名称 / 人设 / 技能），并标成已完成引导；不改本机模型密钥。成功后刷新会话列表。若包内名称与现有助手重名，自动改为 `原名-2`、`原名-3`…（从 2 起找第一个空闲后缀），不询问覆盖。

### 4.4 市场（助手 + 连接器）

- **入口**：侧栏底部 **市场**（展开时在设置右侧；收起时在溢出菜单第 3 项），或侧栏 **+** → **市场**，或首次使用引导第 2 步。点击后主区换成**整页市场**（占满聊天区，不是弹层），并**清空当前会话选中**（侧栏无高亮、聊天区不再绑定原会话）；Esc 或关闭返回（仍无选中，除非再点会话或从市场安装助手）。
- **顶栏 Tab**：**助手** / **连接器**（`galleryTabAssistants` / `galleryTabConnectors`）。
- **助手 · 内置画廊**：点卡片即新建一名可直接聊天的助手，随后选中它并聚焦输入框。没有模型时卡片不可点，并提示先去「模型接入」添加模型。已有同名助手的卡片显示「已添加」，不能再点。
- 内置默认（顺序）：**编程助手**、写作助手、学习伙伴、计划助手、翻译助手、电脑小帮手。每个含人设（`SOUL.md`）和 0–2 个技能（**slug、frontmatter `name`、目录名均以 `okbot-` 开头**；落盘 `skills/<slug>/`：`SKILL.md` 必需，可选 `scripts/` / `references/` / `assets/` / `README.md`；`description` 描述何时使用；正文按「何时使用此技能 / 工作原理 / 示例 / 注意事项」），中英两套文案按界面语言安装。人设与技能用 ASD-STE100 风格的短句。编程助手面向入门、可用中文提问。
- **远程 GitHub 来源**（助手 Tab）：在市场页粘贴公开仓库 URL、目录（`tree`）、`raw` 文件、release 资源或 `.okbot` 直链。解析后下载并走与本地导入同一套助手包管线（`bot.json` + 可选 `SOUL.md` + `skills/`；重名同样自动 `原名-2`…）。仓库根会尝试常见路径（`/`、`assistant`、`assistant-package` 等）或根目录 `.okbot`。仅公开源，不读环境变量令牌；失败时有明确错误与加载态。成功导入的 URL 写入 `settings.assistantMarketplace.savedSources`（最多 20，可一键再导入或移除）。
- **连接器 Tab**：推荐 MCP 服务器预设（Memory / Sequential Thinking / Fetch）；一点即写入 `settings.mcp.servers`（**默认未启用**，需到「设置 → MCP扩展」打开并测试）。可跳转 MCP 设置。预设见 `features/bots/marketplaceConnectors.ts`。
- 数据：内置包在 `packages/agent/gallery/<id>/{zh,en}/`（`bot.json` + `SOUL.md` + `skills/`；顺序见 `order.json`）；加载在 `packages/agent/src/assistantGallery.ts`（离线读盘；打包进 desktop `Resources/assistant-gallery`）；URL 解析在 `packages/agent/src/githubAssistantSource.ts`；拉取在 `apps/gateway/src/storage/fetchGithubAssistant.ts`。安装经 `FileStorage.installAssistantPackage`。IPC / 网关 RPC：`listAssistantGallery`、`installGalleryAssistant`、`importAssistantFromUrl`。UI：`features/bots/AssistantMarketplacePage.tsx`。

### 4.5 首次使用引导

没有任何助手和小队、且未选中会话时，全窗口覆盖层显示「三步开始使用 OkBot」（`features/onboarding/QuickStartPanel`，盖住侧栏与聊天区；装好助手或创建后恢复正常布局）：

1. **接入一个模型**：还没有带模型的供应商时，按钮打开设置 → 模型接入。完成后显示勾。
2. **选一个助手**：内嵌市场卡片，一点即用；或「自己创建」走原有新建助手流程。没有模型前这一步看起来不可操作。
3. **发出第一条消息**。

部分调试入口默认隐藏（见 §6「开发者模式」），新手只看到常用项。

---

## 5. 小队（Squad）

- 星型拓扑：**内置虚拟队长**（非花名册 bot，`SQUAD_CAPTAIN_SPEAKER_ID = '__captain__'`）通过 Agents-as-Tools（`ask_*`）咨询成员；队长为唯一中枢，队员互不通话。无依赖时可在同一轮并行调用多名队员（SDK 对同轮多个 function tool 并发执行 `execute`）。  
- 队员工具名经 `allocateAskToolNames` 去重（`ask_base`、`ask_base_2`…）；队长 prompt 的 `toolHint` 与真实工具名一致（含后缀）。  
- 数据：`~/.okbot/data/squads.json` + `~/.okbot/data/<squadId>/session*.`。  
- **创建向导**（`SquadWizardModal` 右侧抽屉）：名称、成员（多选助手）、可选小队模型；「开发者模式」开启时另有只读描述与 **高级**（定时任务，同助手折叠块）。  
- **设置 → 系统指令**：子 Tab 助手 / 小队 / SOUL.md / 记忆 / 技能（角色句、小队人设、SOUL/skills/记忆静默刷新的 system 与窗口条数）。  
  - 默认队长人设强调编排与把关（目标约束、角色边界、中立务实、效率可控、结果负责）；空字符串会回落到 `DEFAULT_SQUAD_CAPTAIN_PERSONA`。已写入 `server.json` 的自定义文案不会被新默认覆盖。  
  - 默认 Playbook 覆盖准备→澄清→拆解→路由→校验→冲突→汇总→异常→边界→跨队员传递；空字符串回落 `DEFAULT_SQUAD_PLAYBOOK`，已存自定义同样不覆盖。  
- 会话 UI：成员呼叫/回复气泡带 speaker 头像；队长终泡无头像。列表仍用 `SquadAvatar`。队长分段封印后若终泡为空，聚合 usage 挂到最后一段已封印队长气泡；用量统计只记在小队 owner（不向成员 byOwner 分摊）。  
- 全局搜索包括小队聊天消息，与私聊一致。  
- **编排器与忙碌发送**：`chatStart` 先进入主进程编排。**空闲**时开一轮主回合（用户可见回复由该回合发出）。**忙碌 + composer**（以及看似空闲但可能刚踢出 auto-continue 时）软改向：取消待续跑、中止该 owner **全部**在途回合（含 auto_continue），再带上新用户消息重开同一活跃上下文（模型自行判断补充 vs 额外事项；桌面不再做意图分类或并行 composer 分叉）。**忙碌 + schedule/api** 不软改向，可走并行门闩（每 owner 默认最多 **3** 路，超出 FIFO 排队；任务条在未完成回合 > 1 时显示）。**任务进度 auto-continue**：回合干净结束后若该 owner 仍有可推进的 pending/in_progress（`canAutoContinueTasks`），主机自动发起静默续跑（合成用户提示写入会话供模型看，**不**显示用户气泡）；步骤 `blocked` 或任务仍在 `backlog` 时**暂停**续跑。不限次数，直到无可续跑项、用户 **停止** / abort / 中途 composer 软改向、硬错误，或续跑后进度指纹不变时加严提示（指纹逻辑见实现）。显式 **停止**（`chatAbort`）中止该 owner **全部**在途回合并取消排队与待续跑；被停止的回合以 `done.aborted` 结束（**不**把 AbortError 抛回 `ipcRenderer.invoke`）。会话 jsonl 按 owner 串行；并行回合用 `runId` 隔离模型上下文。**小队**暂仍为忙碌即并行。

### 定时任务

用户可以说「每天九点提醒我…」：模型通过内置工具 `manage_schedule`（create / list / pause / resume / delete）把任务写到当前助手或小队目录下的 `schedules.jsonl`（一行一个任务；新任务 id 为 ULID；从旧 `schedules.json` 加载时自动迁移并保留原 id）。

**审批**：默认**自动允许** list / pause / resume（`manage_schedule` 在 `DEFAULT_TOOL_PREFERENCES` 中为 `allow`）。**create / delete 无论工具审批设置或 AAR 如何都要用户确认一次**；`list` 只读、永不弹审批卡；pause / resume 在工具设为「询问」时可走 HITL/AAR。各助手/小队的定时任务在**编辑助手 / 编辑小队**中查看与管理（`SchedulesList`：暂停/恢复、删除走应用内 `requestConfirm`；设置 → 工具不列任务列表）。

**日程**：`daily HH:MM`、`hourly`（可带分钟）、`every N m`（N 须整除 60，如 1/2/3/4/5/6/10/12/15/20/30）、以及 5 段 cron；可选 IANA `timezone`（省略则用 `settings.timezone`，再否则用运行 OkBot / `okbot serve` 的机器本地时区）；`once` 为真时只触发一次后自动停用。每个助手/小队最多 **50** 个任务。

**触发**：到点后，拥有网关的进程内 `scheduleTicker`（约每 20s）发起一轮普通对话（用户气泡带「【定时】」前缀；走与手动发送相同的并行上限、停止与任务条；工具审批与预算与交互轮次相同）。**应用或 `okbot serve` 没在跑时不会触发**；再次启动后若某任务的下次时间已过，会补跑一次并推进下次。同一任务若上一轮还在跑，不会叠跑。不是工作流引擎，也不做任务看板。


实现：`packages/agent/src/squad.ts`（`runSquadChat` + 导出 `buildCaptainSquadInstructions` / `allocateAskToolNames` + `onSquadExchange`）；压缩共用 `apps/gateway/src/storage/sessionCompression.ts`。

---


## 5.1 私聊助手互聊（Mesh）

与小队不同：仅在 **1:1 私聊** 中，当前助手可看到其他助手的名称+描述花名册，并通过工具 `ask_assistant` 向另一名助手求助。

- **小队不变**：队长仍用 `ask_*` 星型编排；小队 prompt / 工具集不注入 mesh 花名册或 `ask_assistant`。
- **花名册**：系统提示中列出其他助手的名称与描述（不含 SOUL / 技能 / 记忆正文）。无其他助手时提示「没有可求助的助手」。
- **工具 `ask_assistant`**：参数 `assistant`（精确名称或 id）+ `task`。按精确名称解析，重名则要求用 id；找不到则返回明确错误。
- **嵌套深度 / 每轮次数**：无上限；被求助方仍可继续向第三人求助。不再提供设置项。
- **防循环**：调用链上已出现的助手不可再被求助（A→B→A / A→B→B 均拒绝）。
- **嵌套回合**：被求助助手的子运行最大回合与 1:1 相同，硬编码 `DEFAULT_RUNNER_MAX_TURNS`（100）；旧 `settings.squad.memberMaxTurns` 已忽略。
- **会话 UI（终态）**：主聊天区不展示求助/回复气泡（含旧版「向 @助手 求助：…」气泡，渲染时隐藏）。每次求助只在**该跳求助方自己的会话**插入居中状态行「已发消息给」+ 可点击头像名称胶囊（`ChatMessage.meshExchange`，`direction: sent`）；对方回复落地后再插入「消息来自」行（`direction: received`）。嵌套互聊（A→B→C）时，B→C 的状态行只出现在 B 的会话，不会冒泡到 A（用户↔A）的会话；祖先会话只看到自己直接求助的那一跳。**被求助助手自己的会话**在收到求助时也写入「消息来自」（来源=求助方）。相邻多条来自同一助手的「消息来自」在界面合并为「x条消息来自」（与普通气泡时间分隔同一规则：间隔严格大于 5 分钟则不跨段合并，中间仍显示时间标签）。**仅胶囊**可点，打开只读往来面板（面板内气泡间距与主会话 `.messages-content` 同为 12px）。被求助助手返回后，当前助手用一条正常回答气泡把结果告诉用户。模型被要求对用户说话时不提及工具名或互聊机制。小队 `ask_*` 气泡编排不变。
- **落盘**：往来元数据写在各方 `~/.okbot/data/<botId>/session.jsonl` 状态行的 `meta.meshExchange`（含 `direction` / `ask` / `reply` 等）；**没有**单独的 peer 会话文件。
- 实现：`packages/agent/src/mesh.ts`；1:1 接线 `startBotTurn` / `coldRestoreBot` + `createMeshExchangeHandler`；UI `MeshExchangeModal` / `meshStatusDisplay`；`settings.mesh` 为空对象（兼容旧配置）。


## 6. 设置（`SettingsModal`）

左侧导航 Tab：

左侧导航分 **客户端** / **网关端** 两组（可折叠；客户端默认展开、网关端默认收起）。展开/收起与**上次选中的 Tab**写入本机 `client.json`（`settingsClientGroupExpanded` / `settingsGatewayGroupExpanded` / `settingsNavTab`），关闭再打开会恢复；深链 `initialTab` 仍优先生效。侧栏高亮仅 **active** 底色（无 hover 底、无滑动 pill）。**响应式（仅设置弹层）**：视口 **>768px** 为带文案的 200px 侧栏；**≤768px** 收成与桌面侧栏 min（`SIDEBAR_MIN`=80px）同宽的仅图标轨（组名隐藏，chevron 仍可折叠，展开态照旧记忆）；**≤640px** 隐藏轨，顶栏用与侧栏缩起底部相同的 bars↔X 图标打开带组名的完整导航抽屉（transform ~200ms），点选 Tab 后关闭；窄屏设置内无横向滚动、纵向 overscroll 不透出弹层。手机 WebUI 需服务端 `pnpm --filter @okbot/desktop build` 后重启 OkBot / 网关才会吃到这些 CSS。**开发者模式**（`settings.developerMode`，默认关；不在设置页提供开关）**仅**收起：**系统指令** Tab、助手资料抽屉 **高级 / SOUL.md**、会话右键 **请求地址**、气泡更多菜单里的 **查看上下文 / 消耗统计 / 链路追踪**。安全 / 网关服务 / MCP扩展 与模型页 **上下文压缩** 始终可见（搜索亦然）。功能本身不变，只是收起上述调试入口。新装默认关。

| Tab（侧栏文案） | 内容 |
|-----|------|
| **通用设置** | 主题（系统/浅/深）、语言（系统/中/英）、**时区**（`settings.timezone`：可搜索 IANA 下拉；默认「自动检测」并显示当前主机时区与当地时间；显式选定后供定时任务等在 job 未写 timezone 时回退）、**半透明**（`settings.translucent`，默认关；缺省或未写该键为关，已保存的 true/false 保留；开则侧栏毛玻璃/vibrancy/透明窗）、缩放特效（默认开；? 说明仿 MacOS Dock 动效）、麦克风、**硬件加速**（改后需重启）、**系统通知**（默认开，见 §3.1）、**关闭窗口**（`closeAction`：每次询问 / 最小化到托盘 / 退出，见 §3）。**不含**更新控件、网关服务、电脑连接与数据备份。**主助手**仍可由侧栏右键设/取消（`settings.defaultAssistantId`），通用页不再展示该下拉 |
| **模型接入** | **自定义供应商**（可多条；行右端统一展开/收起箭头，展开后在行内级联嵌套「请求接口」与「模型列表」，样式同前略收窄：名称 / BaseURL / API Format / API Key / 每供应商模型目录）；模型行**连通测试**（按该供应商 baseURL/apiKey/apiFormat 对模型 id 发最小探针，IPC `testModelConnection`）；全局**默认模型**（下方下拉，供应商→模型；列表行不再用星标设默认）；模型列表按显示名 A–Z 稳定排序（无显示名则用 id；启停不打乱相对序；供应商顺序不变）；助手/小队覆盖同为 `providerId`+`modelId`；上下文压缩（自动换题、比例、保留上下限、摘要字数；新装默认更早压缩、多留原文） |
| **工具授权** | 内置工具启用 + 审批策略（自动允许 / 询问；含 `read_skill`、`manage_schedule`、`web_fetch`、`web_search`）；**网页**小节（`settings.web`：搜索服务商 Tavily/Brave/Serper/自定义、API Key；自定义时另填接口协议与 base URL；内置三家始终走官方端点；`web_fetch` 是否允许内网）；**自动审批规则（AAR）** 列表（允许/先询问、关键词、失焦自动保存草稿；空规则丢弃；重名校验；列表限高滚动） |
| **安全防护** | 总开关、拦截模式（reject / tripwire）、限制在家目录、允许/拒绝路径前缀、可编辑的危险 shell 正则列表（缺省用内置，可恢复默认）；与审批关系说明 |
| **网关服务** | 页内小节：**本机网关 / HTTP API**（常开；端口、**网关令牌列表**（任意多个；名称 / 用户|超管 / 密钥 / 消息与 Token 限额；可查看每令牌对各助手/小队用量）、局域网网关、提供 Web UI；见 §6.1；Web UI 开时左侧有「打开 Web UI」链接）、**电脑连接**（嵌在本页，见 §6.2）、**数据**（当前网关主机 `~/.okbot` 路径、备份时不含密钥、导出/恢复网关数据；见 §12.1；不含 `client.json` 等本机客户端偏好；本机拥有网关的桌面 App，或附着超管经 HTTP 备份路由，可操作） |
| **MCP扩展** | MCP 服务器（默认关，见 §7.1）。**超管令牌**可在远程/网页端改；用户令牌客户端只读或隐藏网关端 |
| **电脑连接** | 列表表头「电脑名称 / 添加电脑」。本机在列表中但没有连通测试、编辑、删除、开关。远程行有这四项；关闭后不能当默认、也不参与路由。下拉只含本机和已启用的远程电脑。见 §6.2 |
| **系统指令** | 仅开发者模式打开时出现在侧栏。子 Tab 顺序：助手 / 小队 / SOUL.md / 记忆 / 技能。「助手」：1:1 角色句模板（`settings.instructions.assistantRoleTemplate`，`{name}` 占位，空则恢复默认）；「小队」：队长人设、Playbook（`settings.squad`，与 1:1 无关；队长/队员 maxTurns 设置已移除）；「SOUL.md」：静默维护完整 system 模版（`soulMdRefreshSystemPrompt`）；「记忆」：范围判定说明（`settings.memory.scopeInstruction`）；「技能」：生成/更新 skill 判定指令（`skillsCreateUpdateInstruction`，仅替换 system 中那一行）。分析最近消息窗口与维护节流对齐：SOUL/花名册=`maintenance.soulEveryTurns`（默认 5）、记忆=`memoryEveryTurns`（默认 2）、技能=`skillsEveryTurns`（默认 5）；旧 JSON 的独立 `*RecentMessageLimit` 键读盘忽略、UI 不再暴露。空字符串恢复默认；缺字段读盘时由 normalize 填回，下次保存写回。侧栏图标为文档形（与小队区分）。 |
| **全局记忆** | **全局记忆**列表（`~/.okbot/data/memory.md`，增删改，限高滚动；每条可见置顶、已固化/候选、分数、命中与相对时间）。scope 判定说明已迁至 **系统指令 → 记忆**。助手资料抽屉 **高级 → 记忆** 仍只管理本助手记忆 |
| **用量分析** | 见 §9；按助手/小队列表有内边距 |
| **自动更新** | `autoUpdate` 开关与手动检查/下载/安装（从通用迁出；route id 仍为 `updates`） |

默认工具策略（`DEFAULT_TOOL_PREFERENCES`）：内置工具默认全开；**多数默认 `approval: allow`（自动允许）**，含危险面工具 `run_shell` / `write_file` / `edit_file`，以及 `read_file` / `read_skill` / `generate_image` / `search_history` / `manage_schedule` / `manage_task_progress` / `manage_note` / `manage_memory` / `send_message` / `set_status` / `web_fetch` / `web_search`。`set_status` 与 `send_message` 一样永不 HITL（仅 1:1）。HITL 审批卡只在工具设为 `ask`、或命中强制确认动作、或启用 MCP 时出现：**`manage_schedule` create / delete** 与 **`manage_memory` forget** 始终要确认一次（与工具审批设置、AAR 均无关）；`list` 永不审批；pause / resume（及 memory 非 forget 动作）跟随该工具的审批策略并可走 AAR。写/执行在设为询问时仍可走 AAR，未命中再 HITL。MCP 工具每次调用都要审批（AAR 不可旁路）。`web_search` 未配置搜索（缺 API Key，或自定义缺接口地址）时仍暴露工具，调用会返回明确错误提示去设置配置。

设置内可深链 `focusSection` / `data-settings-id`（全局搜索跳转）。`SettingsHelpTip` 经 portal 挂到 `document.body`（高 z-index），避免被 settings shell / body / card 的 overflow 裁切。

**多供应商**：`settings.model` 为 `{ providers: ModelProvider[], defaultProviderId, defaultModelId }`。旧版扁平 `{ baseURL, apiKey, apiFormat, models, defaultModelId }`（及更早的 `{ model, contextWindow }`）在 `normalizeModelSettings` / 读盘时**就地改写**为一个名为「默认」的供应商，不再双读。同一供应商内模型 `id` 与 `name`（trim 后、区分大小写）均不可重复。`apiFormat` 仅 `chat_completions` | `responses`（OpenAIProvider `useResponses`）；UI 选项展示路径：`Chat Completions (/chat/completions)`、`Responses API (/responses)`。**不**支持 Anthropic `/v1/messages`。

**最大输出窗口**（模型编辑对话框「最大输出窗口」）：每模型 `maxTokens: number | null`。**不填 / `null` = 跟随服务商默认**（请求不带 `max_tokens` / `max_output_tokens`）；填了正整数才经 `resolveModelConfig` → `Agent({ modelSettings: { maxTokens } })` 发出（Chat Completions → `max_tokens`，Responses → `max_output_tokens`）。缺字段或非法值解析为 `null`，不补数字默认；已保存的数字（含旧默认 `128000`）原样保留。仍受网关/模型硬上限约束。与工具输出截断（`MAX_TOOL_OUTPUT`）无关。

**显示思考过程**（模型编辑对话框「显示思考过程」/ `showThinking`，缺省 **true**）：部分模型回复中的 `<think>…</think>` 默认在助手气泡内以可折叠「思考过程」块展示（纯 CSS `<details>`，默认收起）；关闭后从展示路径剥离，并在落盘助手正文前剥离，历史更干净。1:1 与小队均按当前解析模型生效。

**运行最大回合**（无设置项）：硬编码 `DEFAULT_RUNNER_MAX_TURNS`（100），经 `buildRunOpts` → `runner.run({ maxTurns })` 作用于 1:1 `runAgentChat` / HITL 恢复、小队队长/队员子运行、以及 mesh `ask_assistant` 嵌套运行；避免落入 SDK `DEFAULT_MAX_TURNS=10`。旧配置里的根级 `settings.maxTurns` 与 `settings.squad.captainMaxTurns` / `memberMaxTurns` 已忽略。


**消息链路**（瀑布时间轴）：同一轮录音在内存里建成 `MessageTrace`（`turnId` / `spans[]`：`model` / `tool:*` / `wait_approval:*` / `system` 如 `compress`），回合结束时写入本轮承载用量的那条助手气泡的 `trace`（session.jsonl `meta.trace`：已用 `send_message` 时为最后一条 `send_message` 气泡，否则为最终 `output_text` 气泡）。气泡「链路追踪」→ 模型/工具聚合时间轴 + 紧凑步骤列表（可展开看输入/输出摘要；可选 JSON）。


### 6.1 本地 HTTP API（loopback）

> 路由表与鉴权边界以 [`DESIGN.md`「网关 HTTP」](./DESIGN.md#网关-http) 为唯一权威；本节只写产品行为与默认值。

供**本机其他程序**通过 HTTP 向助手或小队发送消息，走与 UI 相同的 `chatStart` / `startChatTurn` 路径（持久化 + `chatEvent`，界面实时更新）。

- **HTTP API 常开**（网关原生能力；无启用/关闭开关。`okbot serve` 与 Electron 在端口空闲时听端口，见 §6.1.1）。设置 → **网关服务**：端口、**网关令牌**（可创建任意多个；每项含名称、类型用户/超管、密钥、每日/总共消息限额、每日/总共 Token 限额；**0 或留空 = 不限制**；可打开用量页查看该令牌对各助手/小队的聊天次数与 Token 消耗）、局域网网关、提供 Web UI。令牌字符集为 `[A-Za-z0-9_-]`。列表存在 `gatewayHttpApi.apiTokens`；遗留 `token`/`adminToken` 镜像各角色第一条以兼容 attach/CLI。**已有令牌就复用**，读设置、保存设置、附着到已有服务都不会另造一串。只有磁盘上还没有用户/超管令牌时，由真正拉起服务的进程生成并写入（`ensureGatewayToken`）；设置里的「重新生成」是单独动作。规范化始终视 API 为启用（忽略磁盘上旧的 `enabled: false`），也不会因为令牌为空就生成。窗口附着到已有 `okbot serve` 时，bootstrap / settings 的 JSON 里令牌密钥仍是空的；本机 IPC `getGatewayApiTokens`（或经鉴权的用量/回显接口）把设置页列表填全。`server.json` 权限为 `0600`。一键复制 curl **不**把真令牌放进剪贴板，占位为 `$OKBOT_TOKEN`。
- **仅绑定 `127.0.0.1`**，不对外网开放。未开局域网时校验 `Host` 必须是 localhost / 127.0.0.1 / ::1（减轻 DNS rebinding）。开启局域网网关后绑定 `0.0.0.0`，仍靠令牌鉴权。
- 鉴权：`Authorization: Bearer <token>` 或请求头 `X-OkBot-Token: <token>`（`GET /v1/health` 无需令牌）。
- 端点（保持精简）：
  - 健康检查、bootstrap、花名册、消息收发、SSE、工具审批、RPC、设置补丁等路径见 [`DESIGN.md`「网关 HTTP」](./DESIGN.md#网关-http)，此处不重复罗列。
    - **默认（非 SSE）** → **202** `{ ok: true, sessionId }`（`sessionId` 即 bot/squad id）。与 UI 一样走 `startChatTurn`：若该会话已有回合在跑，新 POST **并行**（或排队）开新回合，**不**中止旧回合；HTTP 响应本身不等最终回复。
    - **SSE**：请求头带 `Accept: text/event-stream` → `Content-Type: text/event-stream`。先订阅再开回合。连接以本请求的 `user_message` 为起点，流到**本回合**结束（`startChatTurn` promise 结算）为止；并行兄弟回合的 `done` 不会单独拆掉这条 SSE。`tool_request` **不是**结束；审批等待期间连接保持。客户端断开只停止写入，不中止本轮；窗口关掉时用上面的审批 / 中止接口收口。`res.write` 背压不会当成断流。网关进程停止监听时会拆掉已有 SSE 连接。
- SSE 帧：`event: <RuntimeEvent.type>`，`data:` 为完整 `RuntimeEvent` JSON（与 UI IPC 同源）。常见 `type`：`user_message` / `assistant_message` / `delta` / `tool_request` / `tool_result` / `done` / `error` / `evolution_complete`。
- 示例（SSE）：

```bash
curl -N -X POST "http://127.0.0.1:<port>/v1/bots/<botId>/messages" \
  -H "Authorization: Bearer <token>" \
  -H "Accept: text/event-stream" \
  -H "Content-Type: application/json" \
  -d '{"text":"你好"}'
```

- 实现：`apps/gateway/src/gatewayHttpApi.ts`；设置变更时重启监听。Electron 自己拉起的服务，在退出时停止；`okbot serve` 拉起的服务，退出 Electron 不会停（附着行为见 §6.1.1）。
- 开启 **局域网网关**（`bindLan`）时可绑定 `0.0.0.0`，供内网手机访问；开启 `serveUi` 时托管与桌面相同的渲染端静态资源。未登录时浏览器 `GET /`、`GET /gateway-login` 返回令牌输入页（HTML），不再是 JSON `unauthorized`。`/v1/*`（除 `GET /v1/health`）仍要 Bearer / `X-OkBot-Token`。登录后 `?token=` 或 cookie 继续打开同一套桌面 UI。桌面窄窗先自动收成图标轨（既有 MAIN_COLLAPSE_AT）；仅真正窄屏（约 ≤520px，含手机浏览器）下会话列表改为左侧贴边半圆按钮（更大触控靶，向右箭头；悬停仅从左加宽不位移）+ 左侧抽屉；不再用会话汉堡。开启/关闭沉浸按钮在最小窗口与该断点下均保持可点。沉浸式对话开启时（动画结束后）不出现该半圆按钮与会话抽屉；退出沉浸时半圆按钮平滑回到左缘，窄屏侧栏行为恢复。`.chat-pane` 默认 `min-width:0`（仅 ≥721px 恢复 400px 桌面地板），壳层始终 `overflow-x:hidden` + grid `minmax(0,…)`；手机断点用 `max-width:520` **或** `max-device-width:520`+粗指针（防止 iOS Safari 撑开 layout viewport 后 MQ 失效），网关 `gateway-boot.js` 插在 viewport meta **之后**，避免字很小且半圆按钮永不触发。触控设备上气泡操作按钮始终可见，不依赖悬停。手机 WebUI 将 `.app` 钉在 `visualViewport`（`--app-height` / `--vv-offset-top`），并在 composer focus 时 `scrollTo(0,0)`，避免 iOS 顶起重排留下底部黑缝；切换会话时手机不再自动 focus composer。设置弹层仍用 ≤768 图标轨 / ≤640 汉堡抽屉（见上文设置响应式）。

### 6.1.1 服务器命令 `okbot serve`

不打开 Electron，用 Node 跑与桌面同一套网关（`gatewayHttpApi`）。适合只开服务、窗口按需再连。

**构建**

源码入口 `apps/gateway/src/cli.ts`；`pnpm --filter @okbot/gateway build`（esbuild）打成 `apps/gateway/dist/cli.js`（带 `#!/usr/bin/env node` shebang）。桌面 `pnpm --filter @okbot/desktop build` / `pnpm dev` 会先构建 gateway。在仓库根目录：

```bash
pnpm --filter @okbot/gateway build
```

或 `pnpm --filter @okbot/desktop build`（会级联构建 shared / agent / gateway）。没有单独下载成品的安装脚本，需在本仓库构建后使用。

**用法**

构建完成后任选其一：

```bash
node apps/gateway/dist/cli.js serve
```

```bash
okbot serve
```

或 `node apps/gateway/bin/okbot.mjs serve`。包的 bin 是 `okbot`（`apps/gateway/bin/okbot.mjs`），它只负责加载已构建的 `apps/gateway/dist/cli.js`；找不到时提示先构建。

命令读 `~/.okbot` 里已保存的端口、绑定（`bindLan`）、令牌与是否提供 Web UI（`serveUi`），在前台监听（HTTP API 常开）。令牌已经存在就原样复用，不会在启动时换一串；只有还没有保存过时才生成并写入。启动成功后打印地址、绑定和正在使用的访问令牌（只在这一次启动输出里，请求处理过程不打印令牌）。端口上已有 OkBot 时直接退出，不打印令牌。`Ctrl+C`（或 `SIGTERM`）停止。浏览器打开打印出来的地址并用该令牌登录（需已打开「提供 Web UI」）。curl / 其它客户端用 `Authorization: Bearer <token>` 或 `X-OkBot-Token`（示例勿贴真实令牌，可用 `$OKBOT_TOKEN`）。

**单实例**

同一 `~/.okbot` 只允许一个服务听端口：先 `GET /v1/health`（`service` 为 `okbot-local-http-api`），再看数据目录锁 `~/.okbot/runtime.json`（含 `pid` / `port` / `owner`：`serve` 或 `electron`；遗留锁文件名 `server.json` 会迁到 `runtime.json`）。已是 OkBot 或锁里的进程还活着 → 提示已在运行并退出，不再起一份。端口被别的程序占用（`EADDRINUSE` 且健康检查不是 OkBot）→ 提示占用，也不冒充已在运行。

**与 Electron 窗口的关系**

Electron 启动时做同样检查：

- **已有服务在听**：窗口只作界面客户端（`ownsServer=false`）。加载与普通启动相同的本地渲染端（`file://` 或 dev server），**不**导航到网关源站；`attach` preload（`electron/attachPreload.ts` → `out/preload/attach.mjs`）把已保存的地址与令牌交给渲染进程，请求带 `Authorization`。附着**不**生成新令牌。关掉窗口**不**停那个进程，也**不**删其锁。设置页不读 bootstrap 里的空令牌：远程 / Web 经鉴权后请求 `GET /v1/gateway-token`（只回显当前角色那一串）；**本机 loopback 附着**另经 IPC 从 `~/.okbot/server.json` 读出**用户令牌与超管令牌**并写入网关设置（HTTP 回显在 admin 会话下会把用户令牌留空）。**本机默认连接**（loopback / `activeId=local`）附着时优先使用 `adminToken`，设置里仍显示 **网关端**；`gatewayHttpApi` 的保存优先走本机 IPC（避免保存时重启正在写响应的 HTTP 服务）；远程**超管**亦可经 `POST /v1/settings` 改监听配置，鉴权每次从磁盘核对令牌，故本机重新生成后立即生效。仅**远程**附着且用用户令牌（`user_` / access）时隐藏网关端。远程探测仍按对方配置的令牌，不因本机可读而升级。
- **端口空闲**：Electron 调同一个 `listen` 拉起服务，写入 `runtime.json`（`owner: electron`）。这次若是它拉起的，退出时停止监听并放开锁。

实现：`cli.ts`、`serverPresence.ts`、`gatewayRuntime.ts`（`ensureGatewayToken` / UI 根路径 / 技能热重载）、`main.ts` 附着分支、`src/bridge/httpOkbot.ts`（读 `__okbotAttach`）。

### 6.2 云电脑（sandbox-agent）

远程执行目标：独立进程/容器 `apps/sandbox-agent`（包名 `@okbot/sandbox-agent`）。即使在裸服务器上运行 sandbox-agent，也可在 OkBot 设置中登记为云电脑。

- 设置 → **电脑连接**：列表与模型列表同一套表头/行。表头是「电脑名称」和「添加电脑」。添加、编辑共用名称 / 主机 / 端口 / 令牌（`SANDBOX_TOKEN`）表单。**本机**始终出现在列表里（id=`local`），没有连通测试、编辑、删除、启用开关，也不写入 `computers`。远程行有这四项。`enabled: false` 的电脑不能选为默认，也不进入路由。同一页下拉选择**恰好一台**默认电脑（本机或已启用的远程电脑）。没选过时默认是本机（空的 `defaultComputerId` 即本机）。所选电脑已删除或被关闭时不会偷偷改回本机，需要重新选。默认值存在 `settings.defaultComputerId`。  
- **先探测再保存**：添加和编辑点保存时都先 `probeComputer`（约 5 秒超时）。`GET /v1/health` 必须返回 `ok: true` 且 `service` 为 `okbot-sandbox-agent`；再用该令牌 `POST /v1/shell` 空正文，期望 **400** `command_required`（只验令牌，不执行命令）。连不上、不是 sandbox-agent、令牌不对或响应异常时**不写入**，并在对话框里提示。列表上的连通测试只检查、不保存。
- 对话区没有电脑选择。用户没点名电脑时，shell 与文件工具在默认电脑上执行。点名恰好一台（名称或 id；本机可以说「本机」）时改到那台。点名多台时，每次 `run_shell` / `read_file` / `write_file` / `edit_file` 须带 `computer`（id 或名称），分别在对应电脑上执行。HTTP API 请求体里的 `computerId` 只作为这一轮的默认电脑，对话点名优先。选择规则集中在 `packages/agent` 的 `computerSelection`，并写入当轮系统提示。
- 协议：Bearer；`GET /v1/health`；`POST /v1/shell`（可选 SSE）；`POST /v1/fs/read|write|edit`。
- 技能（`read_skill`）与文生图仍在**桌面主机**执行，不随电脑切换。
- 实现：`packages/agent` 的 `ExecutionBackend`（local + remote）与 `computerSelection`；`buildTools` 按该策略解析 backend。Dockerfile：`apps/sandbox-agent/Dockerfile`。验收清单：`docs/acceptance-cloud-gateway.md`。

### 6.3 桌面网关与同一套前端

- `gatewayHttpApi.bindLan` + `serveUi`：主进程在 LAN 上提供既有 HTTP API，并托管 renderer 构建产物。
- 浏览器无 Electron preload 时，`src/bridge/httpOkbot.ts` 安装同源 HTTP/SSE 适配器，复用同一 React UI（不另建移动端 SPA）。
- 桌面与网关的会话列表经 `sessions_changed` 互相同步（见 §3.1）；网关页 / 附着客户端用 `GET /v1/events` 收花名册变更与回合事件（不依赖「当前会话由本端发起的聊天 SSE」）。  
- 附着窗口和 Web UI 能像桌面端一样新建、编辑、删除助手和小队，走完新助手引导，发现模型、测连通、立即压缩（经 `POST /v1/rpc/:op`）。网关返回的 API Key 是空的：发现模型和连通测试只带供应商 id，服务端只在 BaseURL 和已保存的一致时才用已保存的密钥。经网关测试时 BaseURL 必须是已保存的某个地址（否则 400 `probe_url_not_saved`，界面提示先保存再测试），避免借网关去请求内网任意地址。
- **令牌等同于完全控制**：拿到令牌的人能聊天、批准工具（含运行命令和改文件）、改助手人设、记忆和技能、立即压缩会话。登录页和设置里的令牌说明都写明了这一点。
- 网关只能用工具卡上的「总是允许」加规则，规则内容必须正好是一个内置工具名；也可以做只会多问的改动（加「询问」规则、删「允许」规则、关自动审批）。宽泛的关键词「允许」规则：用户令牌不能改；**超管令牌**与桌面端相同可改（见 DESIGN「网关可写的设置」）。用户令牌客户端上设置页规则列表只读。客户端壳层键（含 `notifications`、`developerMode`）写在本机 `client.json` / Web localStorage，网关写入会忽略。**超管令牌**经 `POST /v1/settings` 可改完整网关主机配置（模型密钥、工具启用与审批、安全、电脑、gatewayHttpApi、MCP、web 等）；用户令牌不能 POST settings（403 `admin_required`）。网关返回的 MCP 环境变量和请求头的值是空的。
- 网关可以用市场新建助手。网关不能按文件路径导入、导出助手包，也不能做数据备份与恢复（这一节在网关页显示为不可操作）。语音转写在网关页不可用。

---

## 7. 本机工具与安全

工具（`packages/agent/src/tools.ts`；shell/fs 经 `ExecutionBackend`，网页工具在桌面主机直接 HTTP）：

- `read_file` / `read_skill` / `write_file` / `edit_file` / `run_shell` / `generate_image` / `search_history` / `manage_schedule` / `web_fetch` / `web_search`  
- `search_history(query, limit?)`：仅检索**当前**助手或小队会话（时间索引路径），结果截断；默认自动允许；不跨会话  
- `read_skill(slug)`：加载本助手已启用技能（本地优先，其次启用的全局）的完整 SKILL.md；系统提示只含目录，属渐进披露  
- `generate_image(prompt, aspect_ratio?, model?)`：用**当前对话**供应商的 `baseURL`/`apiKey` 自动推断文生图能力——仅 OpenAI 兼容 Images API（`protocol: openai_images`）：OpenAI / Azure 主机或目录含 `dall-e*`·`gpt-image*` → `POST {baseURL}/images/generations`（`b64_json`/`url`）。不绑定任何供应商专有文生图协议；若当前供应商未提供 OpenAI Images 兼容端点，则 `generate_image` 会返回明确错误（不要改用 SVG/`data:image` 冒充）。不跨供应商回退、不自动切换私有/其它模型供应商。**prefs 开启即暴露工具**（本机工具列表 / `buildTools` / 电脑路由文案同一门槛，与 `web_search` 未配置仍暴露一致）；推断失败时工具仍注册，调用返回明确错误（并禁止模型用 SVG / `data:image` / `write_file` 手绘冒充）。图片落盘 `~/.okbot/data/<botId|squadId>/resources/`，工具结果含绝对网关路径 markdown `/v1/media/<ownerId>/resources/…`（须原样写入回复；**禁止** `data:` / `file://` / 外链 https）；落盘时把遗留 `okbot-asset:` / `file://…/.okbot/…/resources/` 归一成 `/v1/media/…`。`react-markdown` 识别 `/v1/media/…`、遗留 `okbot-asset:` / `file://…/.okbot/…/resources/`，以及旧回复里的安全 `data:image/*`；渲染时经网关 `GET /v1/media/…`（`?token=` / cookie / Bearer；CSP 允许 loopback `img-src` 与 `data:`，不含任意 https）。网关不可用时 Electron 仍可经 IPC 读成 data URL 回退  
- `manage_schedule`：见 §5「定时任务」。默认 allow；create/delete 始终各确认一次；list 不审批；每 owner 上限 50  
- `web_fetch(url)`：HTTP(S) 拉取公开网页并转成可读纯文本；超时约 20s、体积与正文截断；默认阻止 localhost / 私网 / 链路本地 / IPv4-mapped IPv6（含 `::ffff:a00:1` 等十六进制形式）；DNS `all:true` 校验后经 undici Agent **钉死连接**（防 DNS 重绑定 / 多 A），每跳重定向重新校验与钉死。可在设置 → 工具 → 网页打开「允许拉取内网地址」。工具结果正文包在不可信围栏内。无需 API Key；默认自动允许  
- `web_search(query, limit?)`：经用户配置的第三方搜索（Tavily / Brave / Serper / 自定义，`settings.web.search`：provider、apiKey；自定义另需 baseURL + compat 协议）。内置三家始终用官方端点；仅自定义使用 baseURL。未配置时工具仍可用，但返回中文错误提示去设置配置。密钥只在桌面端可改；网关响应与不含密钥备份会清空；结果正文同样包在不可信围栏内；默认自动允许  
- 输出截断、文件大小与二进制检测、shell 超时约 30s、cwd 默认家目录  
- `run_shell` 跨平台：Windows 优先 PATH 中的 PowerShell Core `pwsh`（`-NoProfile -NonInteractive -Command`），找不到时用 `ComSpec`（默认 `cmd.exe`）`/d /s /c`；其余平台用 `SHELL`，否则 darwin `/bin/zsh`、其它 `/bin/bash`，参数 `-lc`（见 `resolveShellExec`）

安全（`guardrails.ts` + `settings.security`）：

- **不是** OS 沙箱：`run_shell` 走本机 shell + 用户环境（无 seatbelt/容器隔离）；路径前缀与危险命令 denylist（`settings.security.shellPatterns`，缺省用内置正则，可在设置里增删改/恢复默认；无效正则跳过）是软护栏，不是隔离。HITL/AAR 仅在工具设为 `ask`（或强制确认 / MCP）时参与；多数工具默认 `allow`，不会因「有 HITL 能力」而默认挡下 shell/写文件。  
- 设置 → **安全防护** 顶部分 **Tool | Agent** 两个页签：Tool 为既有路径/Shell/拦截方式；Agent 为 `inputGuardrails` / `outputGuardrails`（空输入、长度、越狱启发式、注入标记、粘贴密钥/PII、最终回复密钥 tripwire）与 `defineToolOutputGuardrail`（`run_shell`/`read_file` 结果脱敏，遵循 `blockMode`）。均受 `security.enabled` 总开关约束；Agent 页新项默认关（可信个人本机、不过度激进）。  
- 适合可信个人本机；勿当多租户沙箱。

### 7.1 MCP 扩展（可选，默认开）

- 设置 → **网关端 → MCP扩展**。总开关 `settings.mcp.enabled` 默认开（已有显式 `enabled: false` 的配置保持关闭，不会被强制翻开）。服务器列表与添加/编辑对话框和电脑连接同一套样式。
- 两种连接：**本地命令（stdio）**（命令、每行一个参数、`KEY=VALUE` 环境变量）与 **HTTP（Streamable HTTP）**（地址、`Name: Value` 请求头）。每台可单独启停，可「测试连接」看到工具数。
- 运行时（`packages/agent/src/mcp/mcpHub.ts` + `apps/desktop/electron/mcpRuntime.ts`）：每次开跑前按设置同步连接，把每个 MCP 工具包成函数工具，名字为 `mcp_<服务器名前 20 字符>_<标签>_<工具名>`（标签是服务器 id 的 sha256 前 4 位十六进制；最长 64 字符，重名加后缀；按服务器 id 排序后命名，所以改名或增删别的服务器不会让已有工具改名），经 `extraTools` 交给 1:1 助手、HITL 恢复和小队队长。
- **每次调用都要审批**（`needsApproval: true`），走与 `run_shell` 相同的工具卡。自动审批规则对 MCP 工具无效（`resolveToolApproval`），工具卡不显示「总是允许」。
- 每次调用最长 120 秒，参数 JSON 最长 100,000 字符，超出时返回错误给模型。
- 本地命令的子进程只继承少量环境变量（如 `PATH`、`HOME`、`LANG`、临时目录；Windows 另有 `SystemRoot` 等），再加上配置里的环境变量，不继承 API Key 等其它变量。
- HTTP 地址：远程服务器必须用 `https`；`http` 只允许主机名正好是 `localhost`、`::1`、127.0.0.0/8 内的 IPv4，或 IPv4 映射形式（`[::ffff:127.0.0.1]` / `[::ffff:7f00:1]`；`isLoopbackHostname`，`127.evil.com` 不算本机）。地址里的用户名密码和像令牌的查询参数（名字含 token、key、secret、auth 等）在网关响应和不含密钥的备份里会被清空。不含密钥的备份和网关设置投影共用 `redactSecretArgs`（词表与 URL 查询共用；URL 查询另支持复数/子串如 `tokens`、`passphrase`，参数名仍按整词，避免误伤 `--pass-through`）：清空 `--token=…`、`--pass=…`、`--session=…`、`--sig=…`、`--api-key …`、`--bearer=…`、`-p`/`-p=`/`-phunter2`（非端口）、`API_KEY=…`、`sk-…`，以及 `--header` / `-H` 里凭证头或令牌形值；URL 形参数会走 `redactSecretUrl`。不误伤 `--monkey`、`--pass-through`、`--sort-key`、`--credentials-file` 这类名字。裸 `--key=` 仍会清空（`key` 本身是密钥词）。恢复时只在命令、地址和清空后的参数都一致时才把原参数放回。最好还是把令牌放在环境变量或请求头里。
- 工具返回 `isError: true` 时，按工具出错交给模型（`MCP 工具返回错误：…`），不当作成功结果。
- 设置 → MCP扩展的服务器列表在打开时读取连接状态（`mcpStatus`），每台已启用的服务器显示「已连接 · N 个工具」或「连接失败」（悬停看原因），不用手动测试就能看到连不上。
- 从备份恢复后 MCP 总开关一律关掉；重启后弹一条提示，让用户检查服务器后自己再打开。
- 只支持 MCP 工具；不接 resources / prompts。应用退出时关闭全部连接。

HITL UI：工具卡上「允许 / 永久允许 / 拒绝」。
- **停止 × 审批等待**：HITL 循环会清空工具前念叨后返回空 content；此时 **跳过** `upsertAssistantMessage`，且 storage 拒绝「无 id 匹配的空助手 upsert」，避免把上一轮助手回复 rebind 成空消息。
- **并行 × 审批等待**：用户在待审批时发送新消息 → **不**取消旧审批；新旧回合各有各的审批卡。明确 **停止** 才会中止该会话全部进行中的审批等待。

---

## 8. 对话增强

### 8.1 引用（quote-by-id）

- 悬停气泡 → 引用 → 输入区出现预览条。  
- 发出的用户消息带 `quoteMessageId` + `quotePreview`；气泡上方可点引用条 **跳转到原消息**（高亮）。`quotePreview` 与送给模型的引用正文会先去掉 `[Attached]` 里的图片路径。  
- Agent 侧：按消息 id 取原文，再交给本轮 `sessionInputCallback`（引用不是把 `>` 写进气泡正文）。

### 8.1.1 气泡表情回应（reactions）

- 反应写在消息记录上（`ChatMessage.reaction` / `session.jsonl` meta），**不**新增时间线气泡。详见 [`docs/design/message-reactions.md`](./docs/design/message-reactions.md)。
- 用户在助手气泡悬停「更多」：上方 2×3 表情格（5 个 MRU + `…` 打开与头像相同的 emoji-mart）；点选/更换会静默唤醒助手（`origin: 'reaction'`，引用该消息 + emoji）；再点同一表情则清除且不唤醒。用户唤醒无需额外系统提示教学。
- 助手复用 `send_message`：`{ reactToMessageId, emoji }` 在用户气泡上放/清表情（右下角）；需要说清事情时仍用 `content`。系统提示（`SEND_MESSAGE_INSTRUCTION`）教导：简单确认可用纯表情回应。用户的回应在助手气泡左下角。新设/更换时徽章有 **pop** 动画。

### 8.2 多轮上下文结构（模型每轮所见）

主路径：`runAgentChat` + 文件 Session（`OkbotFileSession` ← `session.jsonl`）。模型每轮看到两大块：

1. **instructions**（系统材料，`buildAgentInstructions`）  
2. **session items**（SDK Session 历史，含工具调用/结果）

有 Session 时 **不会** 再把 UI 气泡 transcript 塞进 instructions（`formatHistoryBlock` 仅无 Session 的旧路径）。

#### 8.2.1 每轮拼装顺序（`registerChat`）

1. 落盘用户消息：正文；引用只写 `quoteMessageId` / `quotePreview`（**不**把 `>` 拼进正文）。  
2. 从磁盘读系统材料，按当前模型 `contextWindow` 估 token；超阈值则更新 `session-summary.json`。  
3. 构造 Session 视图（只暴露「未压缩尾部」）+ 本轮 `userText` 调模型。  
4. 流式写入助手 / 工具项到 Session；UI 由文本项投影气泡。  
5. 本轮结束后按节流策略静默刷新 SOUL.md / skills / 记忆（**不是每轮都跑**；**下一轮**才进 prompt）。默认：记忆约每 2 轮或累计用户字数达阈值；SOUL/技能约每 5 轮或更大字数阈值。用户文案含「记住」/ remember /「别忘了」时立刻抽记忆。一次拉取 `Math.max(soulEveryTurns, skillsEveryTurns, memoryEveryTurns)` 条消息页，再分别 `slice(-limit)`（分析窗口与节流数字对齐，不再用独立 `*RecentMessageLimit`）。节流与窗口均见 `settings.maintenance`。

关键代码：`apps/desktop/electron/ipc/registerChat.ts`、`packages/agent/src/instructions.ts`、`promptContext.ts`、`quoteContext.ts`、`compression.ts`、`refresh.ts`。

#### 8.2.2 instructions 各块：来源与更新时机

由 `buildAgentInstructions` **每轮开跑时现拼**（有 Session 时 `history` 传空，不注入「最近对话」块）：

回复写法也在这一层现拼：一个概念一个词、一句一事、主动语态并写清对象、条件写在动作前；闲聊不必写成手册。助手开启 **专注模式** 时，回复写法之后紧跟一段固定风格段（首行给下一步动作、多步编号报进度、结尾只留一个两分钟内能做的动作、每组列表至多 5 条等，并列出破例条款）；关闭时该段不出现，输出与不开时完全一致。小队队长、小队成员与助手间互聊不注入该段。

| 块 | 来源 | 更新时机 |
|---|---|---|
| 角色句（你是「某助手」…） | `settings.instructions.assistantRoleTemplate` + 当前 bot 名（`{name}`） | 设置 → 指令 → 助手；每轮现拼 |
| **助手资料（花名册）** | `bots.json` 的 name / description（简介最多 200 字，只写职责/工作边界，不含通用工具能力或安全套话）；与 SOUL 冲突时以花名册为准 | 用户改名称/头像等立刻写盘；引导期间由模型经 `save_assistant_profile` 写入，并每步触发进化；之后由跑后静默维护按 SOUL 节流演进（`refreshOwnerDescription`）；创建/编辑弹层仅在「开发者模式」时于高级区只读可见；下一轮读到新值 |
| **SOUL.md** | `~/.okbot/data/<botId>/SOUL.md` | 引导期间模型写入（`save_assistant_profile`）+ 每步进化；资料弹层「高级」可编；改名/描述时 `syncSoulMdProfile`；用户高级写入在同次保存中优先生效；**节流后的成功回合** `refreshSoulMd`（system=`settings.instructions.soulMdRefreshSystemPrompt`，窗口=`settings.maintenance.soulEveryTurns`）可能只修补有变化的章节（不整篇覆盖，下一轮生效） |
| **记忆** | 两阶段：Phase1 `refreshMemories` 默认写入 **candidate**（脱敏；默认不注入）；Phase2 `consolidateMemoriesForBot` / 读盘 lifecycle 按 **hits/置顶** 提升为 durable，demote 长期零命中未置顶，并对 durable **Top-N(80) 软封顶**（仅降级 hits<PROMOTE_MIN 的未置顶超额，高命中可暂时超限以免 promote↔demote 空转重写）。召回：`selectMemoriesForPrompt` 只注入 **pin + 高 hits / 较新 durable**（默认 cap **16** / `promptMaxChars`；排序不含当前问题相关度，以免改选中集合打断前缀缓存）；开跑记 hits 时同时给 **关键词命中但未注入的 unpinned candidate** 记 soft hits（使 hits≥2 自动提升可达）。工具 `manage_memory`（list/pin/unpin/promote/forget）。正交于会话 handoff 摘要，不改压缩。设置 → 指令 → 记忆可编 scope；列表 UI 可编全局/本助手，并展示置顶、已固化/候选、分数、命中次数与相对时间（同会话列表的 `formatSessionUpdatedAt`；有当前用户问题时分数含相关度，否则为未计入相关度的排序分）。加载与注入算法见 [`docs/design/memory-loading.md`](./docs/design/memory-loading.md) | **开跑前**读盘并记 hits（含 candidate soft hits）；**每成功回合**抽候选 + 巩固；**压缩折叠增量**再抽；下一轮生效 |
| **更早对话摘要** | `session-summary.json` 的 `summary` | **开跑前**估 token ≥ `contextWindow × ratio` 且历史够长时增量压缩并写回，推进 `coveredThroughId`；摘要可含工具短摘要；**不删** `session.jsonl`；需要原文细节时可调用 `search_history`（仅本会话，需批准） |
| **Skills（渐进披露）** | 本助手 `skills/<slug>/SKILL.md` +（可选）`~/.agents/skills` 已启用全局 → `formatSkillsForPrompt` **仅目录**（名称 / slug / 何时使用，有条数/字数上限）；完整正文不进静态系统提示，匹配后由模型调用 `read_skill(slug)`（`resolveEnabledSkill`，本地优先）加载。**SKILL.md**：frontmatter 必填 `name` + `description`（最多 1024 字，描述何时使用；第三人称）；`author` / `version` / `tags` / `license` 仅在有值时写入。正文顺序：`# <Name> 技能` → `## 何时使用此技能` → `## 工作原理` → `## 示例` → `## 注意事项`（无独立「何时不要使用」章节）。目录可含可选 `scripts/` / `references/` / `assets/` / `README.md`。slug / name 均以 `okbot-` 开头 | **开跑前**读盘目录（含热更新后的磁盘内容，见 §4.1）；`useGlobalSkills` / `enabledGlobalSkills` 在 `bot.json`；高级列表可改本地 skill / 开关全局；节流后的回合 `refreshBotSkills` 可能 upsert（system 含 description 格式约束；写入时 `normalizeSkillDescription` 软钳制）；下一轮生效；「查看完整上下文」同样只见目录（正文仅出现在本轮 tool 结果中） |
| **专注模式** | `bot.json` 的 `focusMode`（新建助手默认开；缺字段按关） | 拨动开关即写盘；每轮开跑时读取，下一轮生效。仅 1:1（含中断续跑与冷恢复）注入；小队与互聊不注入 |
| 工具说明 / 编码偏好句 | 设置里的工具开关与审批模式（含 `search_history`） | 改设置后下一轮生效 |

instructions **拼装顺序**（前缀缓存友好）：稳定系统块在前——角色 / 主助手说明 / 花名册 / SOUL / 回复写法与专注模式 / 工具与文件网页规则 / 其他助手花名册 / 任务·笔记·发消息·状态·中途插话的固定说明 / **技能目录**；有 Session 时聊天记录由 Session 提供（不塞进 instructions）。易变材料（新建引导、看图说明、记忆、交接文档、当前任务进度、恢复说明）不进稳定系统提示，而作为**本轮临时尾部**经 `sessionInputCallback` 追加到最后一条 user（只给模型看、**不写进** `session.jsonl`；与引用 enrichment 同一持久化约定）。无 Session 的旧路径可把同一段临时尾部内联在 instructions 末尾。记忆注入按**置顶 / 命中次数 / 新旧**稳定挑选，不因当前用户问题改选中集合（candidate soft hits 仍可按关键词记分）。交接块合并结果**追加在末尾**，不再插到块列表最前。

估 token 用的静态文本大致含：SOUL + skills + memories + 花名册 + 本轮用户正文，再加上摘要，以及未压缩尾部里的正文、工具参数和工具结果。阈值始终用**当前**解析出的模型 `contextWindow`（换小窗口模型也会立刻按新窗口压）。

#### 8.2.3 session items：来源与更新时机

| 内容 | 来源 | 更新时机 |
|---|---|---|
| user / assistant / tool 项 | `~/.okbot/data/<botId>/session.jsonl`（v2 信封 `{v:2,id,createdAt,item:AgentInputItem,meta?}`） | 发送时 `appendMessage` 用户项；跑模型时 Runner/Session 写入助手与 tool 项；UI 气泡由 user/assistant 文本项投影；meta 可含 usage |
| 模型可见窗口 | `createSessionStore(..., { afterMessageId: coveredThroughId })` | 有压缩标记时，模型**只看到** `coveredThroughId` 之后的尾部；更早细节靠本轮临时尾部中的交接文档。全量 jsonl 仍保留，上滑加载 UI 不受影响 |
| **引用 / 临时尾部（本轮）** | 用户消息 quote 元数据；`sessionInputCallback` 只改**送进模型**的最后一条 user `content`（引用前缀 + 可选看图多模态 + 记忆/交接/任务进度/引导/恢复等临时尾部） | 仅本轮；盘上正文仍是纯 body，不持久化引用或临时尾部 |

默认 `sessionInputCallback` 在历史已落盘时避免重复追加同一条用户 turn；有引用时先换成「引用上下文 + 正文」，再追加本轮临时尾部（同一条 user 上原地改写，保持数组/对象 identity，避免 SDK 双写用户消息）。

#### 8.2.4 更新节奏（一句话）

- **开跑前读盘、可能压摘要** → 本轮真正喂给模型。  
- **跑中写 Session（含工具）** → 多轮正文变长。  
- **引导期间每步回复后异步进化 SOUL / 花名册简介**（不节流、不阻塞）→ 之后轮次可见。  
- **跑后静默维护 SOUL / skills / 记忆 / 花名册简介**（节流，见 `settings.maintenance`；简介与 SOUL 同节流，小队仅演进简介）→ 只影响之后轮次。

#### 8.2.5 小队

队长会话与 1:1 **同一套** Summary+Buffer：`ensureSessionCompressed` 在开跑前按小队 `contextWindow` 估 token，推进该小队的 `session-summary.json` / `coveredThroughId`，Session 视图同样只暴露未压缩尾部。静态估量含小队名/简介、队长人设与 Playbook、成员花名册（名称）、本轮用户正文。

成员被 `ask_*` 咨询时，带上**该成员自己的** SOUL（及对应 skills **目录** / 记忆等）跑嵌套回合，并挂载同一套本机工具（含该成员绑定的 `read_skill`）；队长侧只有花名册与编排工具、无成员 skill 正文；队长侧 Session 留下呼叫/回复相关项，UI 画成小队气泡。

### 8.3 Prompt 上下文弹窗（实时投影）

- 用户气泡悬停「查看上下文」：按 **8.2** 用当前 SDK Session + **此刻**系统材料重建（`formatSessionPromptContext`），结构为 `## instructions` + `## session items`。  
- IPC `getPromptContext` 的 `botId` 实为 **ownerId**（助手或小队，preload 兼容旧字段名）。  
  - **1:1**：`buildAgentInstructions`（SOUL / skills / 记忆 / 角色模板 + session summary）。  
  - **小队**：`buildCaptainSquadInstructions`（与 `runSquadChat` 一致：settings.squad 人设/playbook、成员花名册 name/role/description、`allocateAskToolNames`、summary；`history: []`；成员 SOUL/skills/memories 不进队长 instructions）。  
- **不是**发送时冻结的历史快照；之后若静默改过 SOUL / skills / 记忆（或小队设置），再点同一条消息可能与当时模型所见略有差异（弹窗文案已说明）。  
- 截断到该条用户消息 id；若有 `coveredThroughId`，session items **只投影未压缩尾部**（与模型本轮窗口一致），更早内容见 instructions 中的会话摘要——**不会**再把已摘要的旧气泡原文当 session items 铺开。  
- `hasPromptContext` 字段已废弃，仅兼容旧载荷。不再落盘 `contexts/`。

### 8.4 上下文压缩（Summary + Buffer）

- **比例触发**：估 token ≥ `contextWindow × ratio`（默认 ratio `0.3`，可调范围 0.1–0.9），存在未覆盖原文或待合并的旧摘要块。
- **默认保留最近原文**：新装 `keepRecentMin=8`、`keepRecentMax=12`（仍超出窗口时保留条数会降到 0）；更早未覆盖内容单独做**增量**压缩，不重写已有交接块，工具调用/结果以短摘要进入摘要器；结构化字段含目标 / 约定 / 路径 / 未完成 / 其他，每块字数受 `summaryMaxChars`（新装默认约 2000）约束。可在设置 → 模型 → 上下文压缩调整。
- 交接块写活线程（正在做什么、为什么、下一步）。已落盘的笔记、记忆、提交、diff、文件只写路径、ID 或 URL，不抄正文。未核实的结论写成待确认，不要写成定论。不写入 API key、密码、令牌、身份等敏感信息。这段确实用过技能时，可在「其他：」下一行列出相关技能；没有则省略。
- 交接文档由多条带稳定 ID / 时间的摘要块组成，平时只追加。触发压缩时先检查已有 active 块：达到 **10** 条，按**取回次数少优先、同次数更老优先**选 5 条合成 1 条，再追加本次增量（10 → 6 → 7）；未选中块不改写，新追加块不参与本轮合并。没有可压增量时不生成空块，但可只合并旧块。
- 取回次数是会话元数据，不写入模型可见的交接正文。`search_history` 成功返回块覆盖的原始聊天时 +1，同次调用同块多条命中只算一次；普通注入、近聊命中、失败/空检索不算。合并块重新计 0，保留来源范围和旧块归档，仍可检索旧原文。
- 块、来源、计数和 `coveredThroughId` 一起原子写入 `session-summary.json`；失败/中断不发布半份交接，并发检索计数不会被压缩覆盖。推进标记 **不** trim `session.jsonl`（界面气泡不删）。
- **助手与小队共用** `ensureSessionCompressed`（`sessionCompression.ts`）；小队同样会推进自己的 `coveredThroughId`。  
- 设置：`contextCompression.*`（设置 → 模型相关区），含 **自动换题压缩** 开关（`autoTopicCompress`，默认开）。  
- **自动换题压缩**（发送路径，1:1 与小队相同）：  
  - 发送前用会话配置的模型做一次轻量 yes/no 判定（`detectTopicChange`）：新用户句是否相对近期对话 / 会话摘要开启**新话题**。  
  - 若是 → `force: 'newTopic'`（keep=0，模型只看摘要和新消息）。同一话题仍保留最近消息。  
  - 若否 / 判定失败 / live buffer 不足以压缩（≤ `keepRecentMin`）→ 不强制压缩；比例触发仍按原逻辑。  
  - 静默进行，不弹 toast。  
- 估 token / 自动压缩一律按「摘要 + `coveredThroughId` 之后的尾部」计算；`coveredThroughId` 只前进到摘要器真正读过的最后一条，不回退。「查看完整上下文」与发送路径共用同一套投影。
- 发送前若仍超出窗口，会丢掉较早的工具结果，还放不下就中止本轮；覆盖边界不会拆散工具调用/结果或进行中的工具调用。对成功掉出窗口的对话增量再跑一轮记忆抽取。

#### 上下文压缩查看

开发者模式下，回复气泡的「更多」菜单在「消耗统计」「链路追踪」之后提供「上下文压缩」。弹框显示当前会话从开始记录后的上下文用量，支持刷新；旧会话没有记录时显示空态，不补画旧历史。

纵轴是输入上下文 token，横轴是时间（UTC+8）。实心点表示主会话 API 每次请求的输入用量（包含缓存输入、不含输出），空心点表示估算；不是累计计费消耗。每次成功压缩有红色竖虚线，并在同一时刻先画压缩前、再画压缩后用量，因此下降直接体现在折线上；失败不画成功标记，估算没有下降时也不强造下降。压缩两侧使用同一发送预算估算口径，与 API 实测点可能不完全对齐。

红色横向虚线按当时模型实际配置的窗口上限绘制，模型切换时上限阶梯变化；顶部标注记录中的最大上限。只采集一对一主模型或小队队长，含工具循环和恢复后的请求，不把队员、私聊子任务、压缩器或后台维护用量算进主会话。未返回用量或失败的请求标为本地材料估算，不能推断服务端未提供的历史状态。最多展示最近 5000 次事件，展开可读最近 100 个数据点；磁盘格式见数据格式文档 §4.6.1。

### 8.5 会话存储

- 见 **8.2.3**；文件路径见 §12。  
- 小队另有 `~/.okbot/data/<squadId>/session.jsonl` 与 `session-summary.json`。  
- **Finalize / rebind**（`upsertAssistantMessage`）：用 `mergeUiMessageOntoRecord` 只改 id / 纯文本 / meta，**保留** SDK 原始 `item`（Responses 的 array `content` 不得压成 Chat Completions 字符串）。无先验行时才 `legacyMessageToRecord` 追加。

### 8.6 全局搜索

- 入口：侧栏搜索。分区：会话、设置项、消息命中。  
- 可选中跳转会话 / 打开设置对应区块 / 跳到消息。  
- 消息命中包括助手私聊和小队聊天（`MessageSearchHit.ownerKind` 区分）；点小队命中会打开该小队并定位到消息。
- 实现：`apps/gateway/src/storage/messageSearch.ts`。用异步读取从每个聊天文件末尾往前读（`ReverseLineReader`），每次先读「读到的位置最新」的那个聊天，命中按时间从新到旧放进最多 `limit` 条的列表。已有 `limit` 条、且每个聊天读到的位置都不比最旧的那条新时就停，不再读更早的记录；所以不会读完所有文件，也不会长时间卡住主进程。一个聊天的命中多不会挤掉别的聊天的新命中。
- 聊天文件里的 `createdAt` 可能偶发回退（先写了较新的行，再补写较早的行）。每个文件有一份时间索引（约每 64 KiB 一个检查点，记下「此偏移之前的最大时间」），早期停止用检查点上界，不会因为回退行漏掉更早位置上的更新命中。索引按 inode / 头尾签名复用，文件只往后长时增量扩展。搜索过程中尚未打开的文件若被追加或重写，会按 size/mtime 刷新索引后再决定是否早停。只增长时增量扩展索引，缩小或头尾签名变了才整份重建。
- 小队里的成员回复显示成员名（`MessageSearchHit.speakerName`）；没有发言人的运行中间记录不算消息。
- 经网关调用时，搜索同时最多 2 个、每 10 秒最多 20 次，超出返回 429 `rate_limited`（`gatewayRpc.createRateLimiter`）。桌面端输入有 280 ms 去抖。

---

## 9. Token 用量

- Agent 从 SDK 抽取 input / output / **cache**（`packages/agent/src/usage.ts`）。  
- 写入助手消息 `usage`（本轮已用 `send_message` 时挂在最后一条 `send_message` 气泡上，未调用时挂在最终 `output_text` 气泡上；同一回合只计一次），并累计 `~/.okbot/data/usage.json`（lifetime、daily、byOwner）。`recordTokenUsage` 对写文件做简单串行化。  
- **小队归因**：一轮小队对话的队长+成员合计只 `recordUsage(squad.id, result.usage)` 一次；`byOwner` 下小队为**聚合**用量。成员在小队中的 token **只**挂在交换气泡的 `usage` 上，不再写入成员 `byOwner`（避免 UsagePanel「成员行 + 小队行」双计）。  
- **设置 → 用量**：总量卡片、按助手/小队分解、近 14 日 SVG 折线（input/output/cache）。  
- **助手气泡悬停**：图表图标打开该轮用量；引用；最右侧 **复制**（与用户侧「复制在最左」镜像）。

---

## 10. 打包、关于、自动更新

- **electron-builder**：`apps/desktop/electron-builder.yml`；本地产物 `apps/desktop/release/`。  
- **全平台打包上传**：`.github/workflows/release.yml`（触发后打 mac DMG/ZIP arm64+x64、win NSIS x64、linux AppImage x64，并上传到 GitHub Release）。  
- 本机 mac 脚本：`pnpm dist` / `dist:dir` / `publish:github`（仅 mac；需 `GH_TOKEN` 或已登录 `gh`）。  
- Publish 目标：GitHub `shuzheng/okbot`。  
- **electron-updater**：`autoDownload=false`；设置 `autoUpdate`（默认开）。  
- **签名现状**：Release CI 对 mac/win 关闭自动签名发现（`CSC_IDENTITY_AUTO_DISCOVERY=false`）。未签名包上自动更新可能被 OS 拦截；文档与设置文案需保持诚实，勿暗示已 notarize / 已签名。  
- **下载稳定性**：`disableDifferentialDownload=true`（跳过 Windows blockmap 差分，避免慢网回退全量导致进度条从约 90% 跳回约 1%）；UI 侧对同一次下载会话做单调进度（`Math.max(floor, percent)`），且下载中忽略后台 `checking-for-update` 对状态的覆盖。  
- UI：检查更新、下载、安装并重启；有可用更新时侧栏底部「市场」右侧蓝色更新图标（点击行为与原先顶栏一致）。
- **双语更新说明**：`apps/desktop/changelogs/<version>.json` + `index.json`（随包 `extraResources`）；发现可用更新时拉取 `https://github.com/shuzheng/okbot/releases/download/v{version}/changelog.json`（失败则仅提示更新号、软更新）。按 UI 语言显示 en/zh；升级后首次打开弹出当前 What's New；设置 → 自动更新列出历史说明。`forceUpdate: true` 时更新弹窗不可关闭（无关闭/ESC/点遮罩）。
- **macOS 自装**（`electron/macUpdateInstall.ts`）：按下载的 zip 文件名在更新清单里找 sha512（文件名不含 `?` 和 `#` 之后的部分）；安装前要求 app 所在目录可写、可用空间至少为 zip 大小的 5 倍（实测解压加暂存峰值约 4.4 倍）。退出时没能开始安装，或安装助手在退出后因 sha 不符、解压失败、替换失败、重新打开失败等停下，都会写入 `update-install-failed.json`（并记 `update-install.log`），下次启动弹提示。下次启动的自愈只把 `CFBundleIdentifier` 为 OkBot 的隐藏 `.*.app.previous` 改回原名。  
- **关于**：应用信息、构建日期等（`getAppInfo`）。

开发未打包时通常不强制网络检查更新。

---

## 11. 语音

- **录制 → 本地转写**：`MediaRecorder` 在渲染进程按所选麦克风录音；停止后用 **`@xenova/transformers` + 内置量化 `Xenova/whisper-tiny`**（ONNX / WASM）转写，文本写入 Composer。  
- **不**使用 Google Web Speech（Electron / 国内常出现假 `network` 错误）；**不**调用 provider `/audio/transcriptions` / `okbot:transcribe-audio`。  
- 模型文件在 `apps/desktop/public/models/Xenova/whisper-tiny/`（与 `resources/models` 同源），随应用打包，可离线识别；ORT WASM 在 `public/wasm/`。  
- 设置里的麦克风 `deviceId` 用于 `getUserMedia`（录音 + VoiceBeam）。UI locale `zh`→chinese、`en`→english。  
- 首次加载模型 / 识别中会显示「正在加载语音模型…」「正在识别…」。不支持 MediaRecorder、拒权、无麦、模型或识别失败有明确中英提示。

---

## 12. 数据目录一览

> **Schema 权威**：目录树与各文件字段/格式见 [`docs/design/okbot-data-schema.md`](./docs/design/okbot-data-schema.md)。改 `~/.okbot` 持久化布局或字段时，同一改动必须更新该文档；本节保留产品侧速览与备份行为。

> 模块边界与存储职责见 [`DESIGN.md`「磁盘」](./DESIGN.md#磁盘)；本节是产品侧路径一览。


- **`settings.json` 损坏**：`readJsonResult` 区分 missing / ok / invalid。解析失败时备份为 `settings.json.corrupt-*`，**不**把默认配置写回原文件（避免静默抹掉 API Key）；启动 bootstrap 会 toast 提示。合法文件的 legacy 迁移写回前先 `pre-migrate` 备份。


```text
~/.okbot/
  client.json                  # 本机客户端偏好（通常不进网关备份）
  server.json                  # 网关设置（AppSettings；0600）
  server.json.corrupt-* / .pre-migrate-*
  settings.json                # 遗留网关设置名（迁移到 server.json）
  settings.json.corrupt-*      # 解析失败备份（读失败不写回默认）
  settings.json.pre-migrate-*  # legacy 迁移写回前备份
  runtime.json                 # 网关进程锁（pid / port / owner；okbot serve 与 Electron 共用）
  data/                        # 网关持久数据（apps/gateway storage.dataRoot）
    usage.json
    api-token-usage.json
    bots.json
    squads.json
    memory.md                  # 全局记忆
    logs/
      errors-YYYY-MM-DD.jsonl  # SDK/run 失败结构化日志（保留今天+前 2 个日历日）
    <botId>/
      bot.json
      SOUL.md
      memory.md
      skills/<slug>/SKILL.md
      session.jsonl
      session-summary.json
      resources/                # generate_image 等中间媒体
    <squadId>/
      session.jsonl
      session-summary.json
      resources/                # generate_image 等中间媒体（与 bot 同布局）
```

### 12.1 备份与恢复

- 设置 → **网关端 → 网关服务 → 数据**。**导出备份**把**当前网关主机**上的网关数据打成一个 `.zip`（默认存到下载文件夹，文件名带日期），根目录有标记文件 `okbot-backup.json`。只含 `data/` 与网关设置（`server.json` / 遗留 `settings.json`）；**不**打包本机客户端文件（`client.json`、遗留 `gateways.json` / `window.json`）与进程锁（`runtime.json`）。
- **备份时不含密钥**（默认开）：网关设置里的模型 API Key、网关令牌、电脑令牌、MCP 环境变量与请求头的值被清空，`server.json.*` / `settings.json.*` 备份副本不打包。
- **从备份恢复**：先确认（危险操作），再选 `.zip`。校验标记文件和压缩包内路径（拒绝绝对路径、`..` 和链接）。有助手正在工作时拒绝。当前网关数据目录先整体移到旁边的 `<目录名>-before-restore-<时间>`，再解压；恢复时**保留**本机现有的 `client.json` 等客户端文件。若备份不含密钥，沿用当前网关设置里的密钥，但只在端点相同时（模型供应商 BaseURL、电脑地址和端口、MCP 命令或地址都相同），避免把密钥交给备份里换过的地址。恢复后 MCP 总开关关闭，重启后提示用户（`restore-notice.json`，读一次即删）。不含密钥的备份里，像密钥的 MCP 参数也被清空。解压后总大小超过 16 GiB 的备份会被拒绝；读不出总大小时也拒绝。大小检查用 `unzip -Z -t`，并固定 `LC_ALL=C` 再解析；上限看的是 zip 声明的未压缩大小，不是解压时实测。选文件前后都会检查有没有助手在工作或等待批准。完成后应用自动重启。
- 实现：`apps/gateway/src/backup.ts`；桌面 IPC `backupExport` / `backupRestore`（`apps/desktop/electron/ipc/registerExtensions.ts`）；附着超管亦可经网关 HTTP `POST /v1/backup/export` 与 `POST /v1/backup/restore`（`gatewayHttpApi.ts`；用户令牌 403）。设置页在附着超管会话下开放导出/恢复（`gatewayHostReadOnly` 仅对非超管附着只读）。

**错误日志**（`apps/gateway/src/storage/errorLog.ts`）：1:1 `chatStart`、HITL `resumeHitl`、小队 `squadChat` 在 catch 并发 `type: 'error'` 时追加一行 JSON（`ts` / `ownerId` / `messageId?` / `phase` / `error` / `stack?`）。不写 API Key、不写用户正文；仍 `console.error`。每次写入时按日历日剪枝，删除早于「今天−2 天」的 `errors-*.jsonl`。按日汇总失败，不含用户正文与 API Key。

---

## 13. IPC 与进程边界（速查）

常量：`packages/shared` → `IpcChannels`。  
注册：`apps/desktop/electron/ipc/`（chat / entity / system）。

常见通道：bootstrap、bots/squads CRUD、settings、discoverModels、messages 分页与搜索、chatStart/Abort/Event、toolRespond、setChatUnread、getPromptContext、转写、appInfo、updater*、getUsageStats、copyText、traffic light 位置等。网关 HTTP API（`gatewayHttpApi.ts`）在主进程内直接调用 `startChatTurn`，不另开 IPC 通道。

Preload 暴露 `window.okbot.*`；渲染进程不直连 Node fs。

---

## 14. UI / CSS 约定（聊天气泡）

- **窗口实时缩放性能**：`windowResizeGate`（`apps/desktop/src/utils/windowResizeGate.ts`，`main.tsx` 启动即 `installWindowResizeGate`）在拖拽窗口边缘时给 `html` 加 `is-window-resizing`（约 120ms settle）。期间 CSS 关掉毛玻璃 `backdrop-filter` / scroll-fade mask / pill 过渡，并用更实的 panel 底色顶上；`--sidebar-w` 取消 transition（`.is-sidebar-auto-animating` 除外）；`.sidebar` 加 `contain: layout`；对话区 **不用** `content-visibility` / `contain-intrinsic-size`（估算高度会让文字上下跳），并临时把 `.messages` 的 `overflow-anchor` 打开以稳住可见消息。JS 断开 stick-to-bottom / scroll-fade 的 ResizeObserver，但 stick-to-bottom 时仍每帧轻量 `scrollTop = scrollHeight`，settle 后再挂上观察者；`useVisualViewportAppHeight` 仅在 phone/coarse 挂监听。侧栏自动折叠立刻写 `--sidebar-w`（CSS）；跨 icon-rail 阈值时同帧 `setState`（`.app.narrow` / 置顶成员头像轨与宽度同步），其它像素级更新延到 settle。**侧栏分隔条拖拽**用 DOM 写 `--sidebar-w`，仅在跨 icon-rail 阈值或 mouseup 时 `setState`。**Darwin**：半透明关时 `createWindow` 不装 `transparent`+vibrancy（关后拖窗仍卡的主因是 vibrancy 层仍在）；直播 **开启** 半透明会 recreate 窗口（`transparent` 仅 constructor 可用；热 `setVibrancy` 在不透明窗上会 CALayer 烧屏），并通过 `shellNavigate` 恢复 Settings（general + translucent）；直播 **关闭** 只热清 vibrancy + 不透明底。边缘拖拽 **不** 再 park `setVibrancy(null)`（会闪毛玻璃），缩放流畅靠 CSS/React `is-window-resizing`。空闲时 frost / 窄布局保持原样。勿在 live-resize 路径上对每个气泡挂 `ResizeObserver`。

- 用户：`bubble-row.user` → `bubble-row-cluster` →（quote）→ `bubble-body-row`（**actions | bubble**）。无 accent 时：浅色 `--bubble-user`/`--bubble-user-text` 为黑底白字（与 `--bubble-bot` 浅灰回复区分）；深色仍用中性亮度差区分 `--bubble-user` 与 `--bubble-bot`。助手有 accent 色时 `.messages.has-user-bubble-tint` 覆盖 `--bubble-user` / `--bubble-user-text`（浅色洗涤 30%/36%，文字 `--text`）；小队无小队级色，用默认 token。  
- 助手：`bubble-row.assistant` → `bubble-body-row bubble-body-row-assistant`（**bubble | actions**）。  
- 共用：`.bubble-actions` 默认透明，行 hover/focus-within 显示；操作按钮默认无背景色，悬停或激活时才出现背景；`.bubble-body-row .bubble-actions { margin-top: 6px }`；长气泡 `.bubble-actions` 纯 CSS sticky（同 `.bubble-speaker-avatar`，勿在 `.messages` 祖先加会打断 sticky 的 `overflow: hidden`）。  
- **短中文气泡宽度**：CJK 在 UAX#14 下 min-content ≈ 1 字；勿让助手行 `align-self: flex-start` 做 shrink-to-fit，也勿对气泡用相对「不定宽父级」的 `% max-width` / `min-width: 0` 链条。正确做法：助手行 `align-self: stretch; width: 100%`（父级定宽），气泡 `width: fit-content; max-width: min(720px, 100%)`，`overflow-wrap: break-word` + `word-break: normal`（禁止 legacy `word-break: break-word` / `break-all`）。会话存盘无零宽字符问题；根因在布局而非 markdown/流式 delta。  
- 小队：仅成员发言行加 `has-speaker`（头像列间距）；队长行不加，避免空头像占位。成员头像纯 CSS sticky（勿在 `.messages` 祖先加会打断 sticky 的 `overflow: hidden`）。  
- 早期产品：**就地改干净结构**，避免绝对定位「贴在气泡角上」的第二套交互；不引入 Motion 等重动画库。

相关文件：

- `apps/desktop/src/features/chat/ChatTranscript.tsx`  
- `apps/desktop/src/features/chat/BubbleSwipeRow.tsx`（左滑 / 水平滚轮露 HH:MM）  
- `apps/desktop/src/styles/app.css`（`.bubble*` / `.msg*` / sidebar / settings）

---

## 15. 明确未做 / 边界

- MCP 只接工具，不接 resources / prompts；总开关默认开启（已有 `enabled: false` 保持不变）。  
- `run_shell` 非容器/seatbelt 沙箱；默认也不走 HITL（`approval: allow`）。  
- 模型目录 **仅手动 + discover**，无复杂厂商 OAuth。  
- 虚拟队长非真实 bot；小队消息搜索按 `ownerKind: 'squad'` 跳转——改相关逻辑时勿回归。  
- 本地 HTTP API **默认仅 loopback**。只有打开局域网网关才绑定 `0.0.0.0`，仍靠访问令牌；没有面向公网的入口。不打开窗口时用 `okbot serve`（见 §6.1.1）。

---

## 16. 文档维护

1. 合并功能或重要 UI 变更时：**同一 PR/提交或紧随提交** 更新本文件对应章节。  
2. 改动 `~/.okbot` 下路径、文件名、持久化字段、ID 约定或 JSON/JSONL 格式时：**同一改动**更新 [`docs/design/okbot-data-schema.md`](./docs/design/okbot-data-schema.md)（磁盘 schema 权威）。  
3. 根目录用户文档：`README.md`（中文）与 `README_en.md`（英文）保持短述 + 指向本指南；文首保留 `English | 中文` 相对链接，两边结构同步；勿在用户 README 写技术栈 / 实现细节。**须**用一两句写清：多数工具（含 shell / 写文件）默认 `approval: allow`，以及本机执行不是 OS 沙箱；细则仍留在本指南。  
4. 本指南不要写死产品号（以 Releases / `package.json` 为准）。  
5. 以代码与近期 commit 为准，避免凭记忆写「计划中」能力。

## 已知限制

应用重启后，单助手和**小队**挂起的工具审批都能从磁盘恢复。小队成员的审批恢复后，队长会拿到成员结果，接着完成这一轮；队长不会再派一次同样的子任务。每条待审批单独落盘，并行的成员审批互不覆盖。

监听端口失败目前只打主进程日志，设置页没有单独的失败状态。
