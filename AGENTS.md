# Read Aloud 维护指南

本文件记录当前实现的模块边界、朗读状态、配置存储和验证入口。下载、安装与操作步骤见 [README](README.md)。

## 应用概况

Read Aloud 是面向桌面 Chromium 浏览器的 Manifest V3 扩展，使用 TypeScript、HTML 和 CSS。点击工具栏图标后，扩展从当前网页提取可见文本，在独立小窗中按段朗读。设置页管理语音引擎、文本连接、匹配规则、分段和网络偏好。

默认引擎使用浏览器的系统语音。内置 OpenAI 兼容 TTS 和高级语音引擎共用声明式 Provider 执行器。文本 API 只用于测试文本连接、生成和修复 Provider。朗读时直接调用选用的语音引擎。

## 架构

[扩展清单](src/extension/manifest.json) 声明最低 Chrome 版本、后台 Service Worker、设置页和权限。`scripts/files.mjs` 登记后台、设置页和朗读小窗三个构建入口。后台负责启动小窗和处理 WebSocket 握手头；小窗管理网页文本、播放进度、合成请求和音频。后台休眠不影响正在播放的段落。

```mermaid
flowchart LR
    Action["工具栏图标"] --> Worker["后台 Service Worker"]
    Worker -->|"启动票据"| Reader["朗读小窗"]
    Reader -->|"包含和排除选择器、网址"| Page["当前页隔离环境"]
    Page -->|"可见段落、标题和语言"| Reader
    Reader --> Playback["分段与播放调度"]
    Playback --> System["系统语音"]
    Playback --> Provider["Provider 执行器"]
    Provider <--> TTS["语音 API"]
    Options["设置页"] -->|"试听"| Provider
    Options <-->|"测试与生成"| Model["文本 API"]
    Options --> Storage["扩展存储"]
    Storage --> Reader
```

## 网页界面

### 路由、布局和控件

设置页和朗读小窗分别位于 `src/extension/options/` 和 `src/extension/reader/`。右键扩展图标选择「选项」或点击小窗的设置按钮，都能打开同一设置页。

`options/index.ts` 的 `menu` 定义设置分类和渲染入口。`state.go` 通过 `history.replaceState` 更新地址片段，刷新标题和当前引擎名称，并用 `aria-current` 标出选中的分类。地址片段缺失或无法识别时进入语音引擎页。

| 设置分类 | 路由 | 渲染入口 |
| --- | --- | --- |
| 语音引擎 | `#engines` | `engines.ts` 的 `renderEngines` |
| 高级语音引擎 | `#advanced` | `advanced.ts` 的 `renderAdvanced` |
| 文本 API | `#text` | `text.ts` 的 `renderText` |
| 匹配规则 | `#rules` | `preferences.ts` 的 `renderRules` |
| 分段合并 | `#segmentation` | `preferences.ts` 的 `renderSegmentation` |
| 网络 | `#network` | `preferences.ts` 的 `renderNetwork` |

`options/options.css` 定义明暗主题、卡片、按钮和表单样式。宽窗口下分类固定在左侧，宽度不超过 790 像素时移到内容上方。`options/ui.ts` 的 `section`、`field`、`btn` 和 `toolbar` 组装面板，`enter` 取消上一视图的操作。异步返回后先核对视图是否仍有效，再更新表单。

`options/picker.ts` 的 `stylePicker` 在不支持 `base-select` 时用 Popover 显示选项，取值和提交仍使用原生 `select`。设置页和小窗共用 `options/icons.ts` 与 `tooltip.ts`。单行名称超出宽度时用 `.truncate` 截断，悬停或键盘聚焦时显示全文。

### 朗读小窗

`reader/index.html` 先加载 `options.css`，再用 `reader.css` 设置小窗布局。网页标题、引擎、状态和进度显示在上方，`#paragraphs` 内的正文独立滚动。底部依次为上一段、暂停或继续、下一段和终止。

`reader/index.ts` 的 `display` 按播放状态更新 `data-phase`、进度和按钮。每个片段对应一个 `.paragraph` 按钮，当前段用 `aria-current` 标记，文字和底色同时变化。切段时将当前段滚到视口中央，过长的段落对齐顶部。滚轮或触摸滚动后暂停自动跟随 3 秒，点击段落或切段按钮会立即恢复跟随。[朗读小窗示例](docs/images/reading.png)

### 多语言

`src/infra/language.ts` 登记英语、简体中文、德语、日语和法语。首次使用时按浏览器语言的主语言代码选择，未命中时使用英语。主题按跟随系统、浅色、深色轮换。

`src/extension/messages.ts` 以简体中文为键，译文依次为英语、德语、日语和法语。`locale.ts` 的 `translator` 处理固定文案、参数和诊断。`options/i18n.ts` 的 `onLanguage` 将更新函数绑定到节点，切换语言时原地更新，保留表单输入。网页原文、自定义名称和协议字段保持原值。

## 扩展启动和配置

`src/extension/background.ts` 监听 `chrome.action.onClicked`，通过 `read-aloud-launch` 锁串行处理点击。`launch` 生成一次性票据，记录来源标签页 ID 和网址，新建 448 × 660 的独立窗口或复用已有朗读窗口。窗口地址只含 `reader.html` 和票据。这里使用 `chrome.windows.create` 的 `popup` 窗口，不设置失焦即关闭的 `action.default_popup`。

`reader/index.ts` 的 `source` 核对并移除票据，接受 HTTP、HTTPS 和文件网址。`start` 读取本次配置，提取文本、分段并从第一段开始播放。再次点击图标会重新加载小窗，旧页面在 `pagehide` 时终止播放。小窗通过 `chrome.storage.onChanged` 同步主题和界面语言，其余配置在下次启动朗读时生效。

### 配置和持久化

| 位置 | 内容 |
| --- | --- |
| `chrome.storage.local` 的 `settings` | 主题、语言、系统语音、引擎和文本连接、当前选择、高级模式、Provider 草稿、匹配规则、分段和网络设置 |
| `chrome.storage.session` 的 `launch`、`dispatch` | 一次性启动票据与来源信息、控制请求间隔所用的时间戳 |
| `voice:<id>:<revision>`、`text:<id>:<revision>` | 凭据与绑定信息，默认写入会话存储，勾选记住后写入本地存储 |
| 朗读小窗内存 | 当前文档的片段、播放位置、请求和预取音频，关闭后不保留 |

`src/infra/storage.ts` 的 `load` 用 `initial` 补齐缺失的顶层配置，再逐条调用 `loadRule`。旧规则已有 `selectors` 时保留原值，更早版本的 `title` 和 `body` 则合并到 `selectors`。两种旧格式都补上 `excludeSelectors: []`，已有排除项的规则原样返回。

分段与网络面板的「恢复默认值」分别读取 `segmentationDefaults` 和 `networkDefaults`，点击「保存设置」后写入本机。

`change` 在 `read-aloud-settings` 锁内重新读取设置。`patch` 只替换指定的顶层字段。保存或删除引擎和文本连接前，`position` 核对修订号。保存时先写新修订的凭据，再更新设置；写入设置失败时移除新凭据，成功后清理不再引用的旧凭据。删除当前语音引擎后回到系统语音；删除当前文本连接后改选其他已验证连接，没有可用连接时清空选择。

## 语音引擎和 Provider

### API 特性与朗读参数

`src/extension/options/engines.ts` 用 `chrome.tts.getVoices` 列出系统音色。`src/reading/player.ts` 的 `systemPlayer` 每次向 `chrome.tts.speak` 提交一段，传入语速、音调和音量。指定音色时使用 `voiceName`；自动选择时，若网页的 `lang` 格式有效，则用它指定朗读语言。

`src/voice/provider.ts` 的 `compatible` 将内置兼容引擎转换为版本 1 的 HTTP 工作流。地址末尾已有 `/audio/speech` 时直接使用，否则在原路径后追加。JSON 请求包含模型、正文和音色，按配置加入语速、朗读指令和音频格式。填写密钥时使用 Bearer，免鉴权服务使用 `none`。

高级引擎的可调参数由 `Provider.options` 声明，`options/parameters.ts` 的 `configuration` 渲染表单。`parameters` 校验类型、必填项、范围、候选值和条件。已启用的自定义引擎可从语音引擎页重新载入草稿，只有保存并启用后才替换原配置。

### 文本连接

`src/text-api/presets.ts` 的 `presets` 登记 25 个预设。地址预览和实际请求共用 `profile.ts` 的 `textURL`，支持路径前缀和完整端点。Vertex AI 的默认路径使用项目、区域和模型，认证使用 OAuth 访问令牌。

| 服务 | 预设协议 |
| --- | --- |
| 自定义 | OpenAI 兼容 Chat Completions |
| OpenAI、Azure OpenAI、xAI Grok、月之暗面 Kimi、DeepSeek、火山方舟 | Chat Completions、Responses |
| Anthropic Claude | Messages |
| Google Gemini、Google Vertex AI | generateContent |
| 阿里云百炼 Qwen | DashScope 文本生成、DashScope 多模态生成 |
| 智谱 Z.AI、百度千帆、腾讯云 TokenHub、Mistral AI、GroqCloud | Chat Completions |
| MiniMax | ChatCompletion V2 |
| Cohere | Compatibility API |

`client.ts` 的 `textRequest` 组装请求和认证头，`response.ts` 的 `readOutput` 解析普通响应和流式事件。`probeText` 要求模型只返回 `{"ok":true}`。表单刚通过测试且未修改时，保存会复用测试结果。测试失败的连接可保存为待验证状态，生成器只列出 `verified` 为真的连接。

新增预设时使用稳定的 ID，核对根地址、带前缀地址、完整端点、认证头和模型位置。新增协议时同步修改 `prepareText`、`textRequest`、`readOutput` 和测试，覆盖正常结束、错误事件和提前断流。

### 生成、试听和启用

1. `options/advanced.ts` 的 `renderAdvanced` 在高级模式关闭时用 `inert` 禁用生成器和草稿面板。打开后可直接粘贴 Provider JSON 并在本地校验。只有自动生成需要文本连接。
2. `src/text-api/generate.ts` 的 `generate` 对厂商资料和需求中的常见密钥格式做遮蔽，将处理后的材料及协议说明发给选用的文本模型。协议说明从 [Provider 类型](src/voice/types.ts) 在构建时作为纯文本引入。返回状态为 `ready`、`needs_more_information` 或 `unsupported`。解析或校验失败时最多补发一次修复请求。
3. `parseProvider` 核对版本、请求、认证、模板引用、输入上限和结果声明。手动导入和模型生成共用这一步。修改工作流 JSON 后须重新校验并保存草稿，才能回到配置表单。草稿保存在 `settings.draft`，不自动启用。
4. `options/preview.ts` 的 `preview` 使用试听文本调用 `synthesize`。高级引擎收到浏览器音频元素的 `canplay` 事件后才允许「保存并启用」。修改参数或 JSON 会取消旧试听并使验证结果失效。启用时 `save` 写入新修订，选中该引擎并清除对应草稿。

### 工作流执行和音频响应

`src/voice/execute.ts` 的 `synthesize` 为每段创建独立的请求 ID、捕获值和取消信号。`render.ts` 展开 `$input`、`$option`、`$capture`、`$task` 和 `$encode`，支持路径、查询参数、请求头、JSON、文本、SSML、表单和 multipart。`auth.ts` 负责认证和签名。准备阶段可从响应头或 JSON 指针捕获后续请求需要的值。

执行器支持 HTTP、SSE、JSON Lines、连续 JSON、异步轮询和 WebSocket。异步工作流从提交结果捕获任务 ID，轮询完成后可直接读取结果，也可通过 `prepare_result` 和 `result_request` 取件。`socket.ts` 处理 WebSocket 会话，`response.ts` 的 `Track` 收集音频片段和汇总结果。配置了 `complete` 时，未收到完成标志就断流会报错。播放器等待当前段的音频收集完成后再播放。

服务返回音频地址时，`execute.ts` 的 `download` 单独取件。`audio.ts` 处理二进制、Base64、十六进制和 ZIP 内的音轨，按声明的采样率、声道和位深将裸 PCM 封装为 WAV。扩展响应格式时，从 `AudioSpec`、`Track.finish` 和 `audioBlob` 核对取件及解码路径，同步更新声明校验和测试。

## 网页提取、分段和朗读

### 匹配规则和正文提取

`src/reading/rules.ts` 的 `matches` 接受域名、域名加路径和含协议的完整网址。留空适用于所有网页，只有 `*` 是网址通配符。`*.example.com` 同时匹配主域名及子域名，路径匹配包含查询参数和片段。

| [规则编辑器](docs/images/rules.png) | 输入框 | 存储字段（`string[]`） | 传给 `extract` 的字段（`string`） |
| --- | --- | --- | --- |
| 包含标签（Include Tags，必填） | `#rule-selectors` | `Rule.selectors` | `include` |
| 排除标签（Exclude Tags，选填） | `#rule-exclude-selectors` | `Rule.excludeSelectors` | `exclude` |

`options/preferences.ts` 的 `readSelectors` 分别校验两个输入框。两者都接受英文逗号或换行分隔的 CSS 选择器。数组中的每一项都可能是选择器列表，交给浏览器解析，避免拆开 `:is(h1, h2)` 或 `[data-label="a,b"]`。保存时若校验失败，编辑器聚焦对应输入框并标记 `aria-invalid`。

`reader/index.ts` 按配置顺序筛选已启用且网址匹配的规则。每条规则的两个数组分别用 `join(', ')` 连接成字符串，排除列表为空时传入空字符串。

`chrome.scripting.executeScript` 会序列化 `src/reading/extract.ts` 的 `extract`，函数需要自包含。注入后先核对当前网址，再分别在主文档和开放的 Shadow DOM 中匹配元素。按网页顺序遍历可见文本，处理插槽、块级元素和换行，跳过隐藏区域、脚本、表单输入值和内嵌框架。父子元素同时命中时只收集一次，不按文字内容去重。

`collect` 遇到排除项时跳过整棵子树，即使其中的元素也命中了包含项。当前规则未提取到可见文本时，下一条规则独立匹配，不继承之前的排除项。只要有规则提取到可见文本，`extract` 就立即返回结果。若没有候选规则或都未提取到文本，则从 `document.body` 提取，并用 `fallbackExcluded` 跳过所有候选规则排除的元素。

`document.title` 和网页语言作为独立字段返回；标题只用于小窗显示，不会额外插入朗读列表。

### 分段与网络设置

`src/reading/segments.ts` 的 `segmentationDefaults` 默认启用分段长度限制和短分段合并，每段最多 300 个字符，短段阈值为 100 个字符。超长段落优先在句末切分，其次选择逗号等停顿、空格和 Unicode 码点边界。去除首尾空白后，只有连续低于阈值的片段才会合并。合并时保留段间换行，换行计入总长度。

`segments` 同时检查本地上限与引擎容量。关闭本地长度限制后仍检查引擎上限。`src/voice/render.ts` 的 `capacity` 按原文或渲染后的请求体计量，`max_exclusive` 不包含边界。Provider 未声明 `input_limit` 时按最多 500 个字符计算。小窗显示、段落跳转、进度和合成都使用分段后的同一组索引。

`src/infra/network.ts` 的 `networkDefaults` 默认预请求下一段，并发数为 1。关闭并发时串行请求；启用时取全局设置和 Provider 并发上限中较小的值。预请求数设为 0 时只合成当前段。系统语音始终逐段提交，不预请求。

`pace` 用 `read-aloud-dispatch` 锁和会话时间戳控制相邻请求的发起间隔，默认 300 毫秒，设为 0 时不限速。合成、试听、文本 API、令牌交换、轮询、音频下载、重试和 WebSocket 握手共用该间隔。等待响应时不占用发起锁。

单次请求超时默认 120 秒，Provider 工作流还可设置总时限。自动重试默认关闭，开启后默认最多额外尝试 3 次，初始退避 0.5 秒，随后翻倍。`send` 比较退避时间和 `Retry-After`，采用较长的等待时间。异步提交未声明幂等头且方法不是 PUT 时，仅对 HTTP 429 允许自动重试。

### 朗读状态和预请求

`src/reading/playback.ts` 的 `Playback` 用 `cursor` 记录当前片段，用 `slots` 按索引保存请求、结果或错误。`pump` 只调度当前段至后续 `prefetch` 段，含两端。例如正在朗读第 4 段且预请求数为 1 时，第 5 段即使提前合成完毕，也要等光标移到第 5 段才会请求第 6 段。

| 状态 | 进入条件和后续操作 |
| --- | --- |
| `loading` | 首次启动、跳段或继续播放，等待当前段可用及播放器启动 |
| `playing` | 播放器已启动，当前段结束后移到下一段 |
| `paused` | 暂停播放器，不再派发新请求；在途请求可以完成，继续时复用结果 |
| `stopped` | 终止后取消请求、释放播放器、清空缓存并将位置归零，保留段落列表 |
| `ended` | 最后一段自然结束，保留完成进度，再次播放从头开始 |
| `error` | 当前段请求或播放失败，释放资源并保留失败位置，可重试或跳段 |

`seek` 释放旧播放器，保留新范围内的请求和结果，取消范围外的请求。预请求错误在对应片段成为当前段时才显示。播放器回调核对当前实例和播放次数，避免旧请求或延迟事件恢复已终止的朗读。`audioPlayer.dispose` 解除音频事件并撤销 Blob URL，`systemPlayer.dispose` 停止当前系统语音。

## 构建、验证与发布

[package.json](package.json) 声明 Node.js 最低版本为 22.12，GitHub Actions 使用 Node.js 24。依赖版本由 `package-lock.json` 固定，格式配置见 `.prettierrc.json`。构建不读取 `Reference-project/`。

```sh
npm ci
npm run check
npx playwright-core install --with-deps --no-shell chromium
npm run test:e2e
npm run package
npm run test:release
```

`npm run check` 依次检查源码和测试的 TypeScript 类型、运行 Vitest 并构建扩展。`scripts/build.mjs` 核对 `package.json`、锁文件和扩展清单中的版本号，用 esbuild 打包三个入口，复制 HTML、CSS、清单和许可证文件，生成不同尺寸的图标。`dist/` 可直接作为已解压的扩展加载。

| 验证入口 | 覆盖范围 |
| --- | --- |
| `tests/unit/reading.test.ts` | 规则迁移、网址匹配、分段边界、预请求、跳段与取消 |
| `tests/unit/voice.test.ts` | Provider 声明、模板、凭据绑定、音频响应、文本预设和生成器 |
| `tests/unit/services.test.ts` | 重试与取消、异步取件、系统语音事件 |
| `tests/e2e/run.mjs` | 工具栏启动、可见文本、包含与排除选择器校验和保存、子树排除、规则切换与全页回退、设置和小窗、合成播放、请求范围、试听与启用 |

`tests/e2e/harness.mjs` 用 Playwright 启动独立的 Chrome for Testing，通过 CDP 触发扩展图标。可用 `CHROME_PATH` 指定支持扩展调试的浏览器。第一轮加载未经修改的扩展，第二轮只在独立测试副本中预授本地服务权限。`tests/e2e/server.mjs` 提供网页、可播放的 WAV 样本和本地 HTTP、SSE、WebSocket 服务。实际系统音色、厂商音频格式和首次站点授权需要在目标环境单独验证。

`scripts/package.mjs` 按 `scripts/files.mjs` 的 `archiveFiles` 生成 `artifacts/read-aloud-<版本>.zip` 和配套的 `.zip.sha256`。`npm run test:release` 校验摘要、文件清单和每个文件的内容，再从解压目录运行浏览器测试。复现 CI 使用的固定文件名时，在构建后执行：

```sh
node scripts/package.mjs --stable-name
npm run test:release -- --stable-name
```

[GitHub Actions 工作流](.github/workflows/build.yml) 在推送 `main`、`dev`、`v*` 标签、提交 PR 和手动触发时运行。构建作业在打包前将对应提交的源码链接写入 `NOTICE`。只有发布作业获取仓库写权限，PR 不发布。

`main` 和 `dev` 共用发布队列及固定的 `Latest` 标签和 Release。分支发布更新 `read-aloud.zip`、`read-aloud.zip.sha256`、标签和发布说明，文件名与 [README 下载链接](README.md#下载) 一致。`v*` 标签独立发布固定版本。重跑时保留已发布的 ZIP，缺少校验文件时按 Release 中的实际归档重新计算。

## 请求与数据边界

点击工具栏图标后，扩展通过 `activeTab` 和 `scripting` 在当前标签页的主框架执行一次提取。传入页面隔离环境的参数只有各条候选规则的 `{ include, exclude }` 列表和待核对的网址。网页文字和外部服务返回值用 `textContent` 显示，不作为 HTML 或脚本执行。网页正文不进入 Provider 生成器。

服务地址通过 `optional_host_permissions` 按需授权。`targets` 列出各阶段地址和令牌端点。`resolved` 将子域名选项限制为固定域名前的一个 DNS 标签。继承认证的请求须与主请求同源且使用相同的子域名选项。厂商动态返回的下载地址单独检查站点权限，不转发合成凭据。缺少权限时在试听界面授权下载站点。

`keysFor` 读取凭据时核对目标地址和认证映射。`stable` 统一对象键顺序，避免扩展存储重排字段后误判。勾选「在本机记住凭据」后，凭据保存在未加密的本地存储中。工作流通过别名引用凭据，示例、日志和联调记录使用占位值。

`src/infra/http.ts` 的 `request` 禁用重定向、缓存、浏览器凭据和来源页信息。HTTP/2 和证书校验由浏览器管理。`src/extension/handshake.ts` 的 `withHandshake` 串行处理 WebSocket 握手。需要设置握手头时，后台安装仅匹配扩展发起方、完整 URL 和 WebSocket 资源类型的临时会话规则，在握手结束、端口断开或超时后清理。

## 仓库布局

| 路径 | 职责 |
| --- | --- |
| `src/extension/manifest.json`、`src/extension/background.ts`、`src/extension/handshake.ts` | 扩展入口、窗口启动和握手规则 |
| `src/extension/options/`、`src/extension/reader/` | 设置页、朗读小窗、控件和样式 |
| `src/extension/locale.ts`、`src/extension/messages.ts`、`src/extension/tooltip.ts` | 界面翻译、诊断和提示框 |
| `src/reading/` | 网址匹配、可见文本提取、分段、请求调度与播放 |
| `src/voice/` | Provider 类型、声明校验、请求渲染、认证、执行与音频处理 |
| `src/text-api/` | 文本预设、连接参数、请求与响应、Provider 生成 |
| `src/infra/` | 设置与凭据、语言、HTTP、请求间隔和重试 |
| `tests/unit/`、`tests/e2e/`、`docs/images/` | 单元测试、浏览器验收和文档截图 |
| `scripts/`、`.github/workflows/build.yml` | 构建、归档、自动验证和发布 |

## 许可证

`package.json` 的 `license` 为 `GPL-3.0-or-later`。仓库根目录和插件 ZIP 均包含许可证正文、参考项目归属及随包依赖的版权声明。[LICENSE](LICENSE) · [NOTICE](NOTICE)

