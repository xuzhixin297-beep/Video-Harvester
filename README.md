# Video Harvester · 视频抓取器

把浏览器里正在播放的视频，以**原始最高分辨率**（1080p / 1440p / 2160p，支持到 8K）保存成 MP4 到本地。

它由一个本地引擎 + 三个客户端组成：

| 部分 | 作用 |
| --- | --- |
| **本地引擎 + 面板**（核心） | 监听 `127.0.0.1:9527`：探测清晰度、选轨、加入下载队列、看进度、打开文件。底层用 `yt-dlp + ffmpeg` 组合音视频并合并成 MP4。 |
| **浏览器扩展**（Chrome / Edge） | 抓当前标签页的视频地址、带上你的 Cookie 和 Referer，一键交给本地服务；也能列出页面里出现的所有 HLS/MP4 流。 |
| **油猴脚本**（任何浏览器） | Tampermonkey / Violentmonkey 安装，Firefox / Safari / Chrome 系通用。同样把地址 + Cookie 交给本地引擎；直连被拦时回退到 Web 面板。详见 [`userscript/README.md`](userscript/README.md)。 |

> 只处理**没有 DRM 加密**的视频（绝大多数流媒体站的免费内容、同人/补帧站、私人收藏页）。Netflix / Disney+ / U-NEXT 这类 Widevine 加密站点会明确报错"视频受 DRM 保护"，不会假装能下载。

---

## 现在能做什么

- **真 1080p**：同一条 HLS 流里通常有 1080p / 720p / 480p 多档，面板会列出每一档并预选最高档，下载的是源文件画质，不是播放器降级后的画面。
- **声音不会丢**：1080p 以上 HLS 常把音视频拆成两条轨。你选"纯视频"档时，面板自动追配最佳音轨（`+bestaudio/best`）再合并，不会下出一个没声音的 MP4。
- **高到 8K**：探测到 4320p 会显示「8K 4320p」（2160p 显示 4K，1440p 显示 2K）。「最佳画质」交给 yt-dlp 自己挑。
- **播放页也能吃**：yt-dlp 不认的站（JS 播放器 / iframe 套壳），0.3.3 起会抓播放页、跟进 iframe 与播放器脚本，把里面的 m3u8/mp4 找出来再下载；找不到时会明确告诉你去 F12 抓直链，而不是含糊地报「不支持」。
- **文件名不打架**：优先用播放页自己的视频名（`og:title` → `<h1>` → `<title>`），拿不到就用「站点域名-日期」兜底；同一播放页里各集常共用标题，所以名字后拼一段媒体地址短指纹 `[h-1080-ab12cd34]`，不同集数绝不撞名、同一集重复下载不改名。
- **一页多集能选**：播放页里若扫出多个媒体地址（上一集/下一集/不同线路），探测结果会列出候选，面板让你先挑再下；默认选第一个能读的。
- **批量与队列**：多行地址一次入队；并发数、暂停/继续、单任务重试、取消、打开文件；失败原因翻译成人话（403 / 需要登录 / 地区限制 / 受 DRM 保护 …）。
- **换机器能跑**：仓库自带 `start.cmd`，首次启动自动补齐 yt-dlp 与 ffmpeg。

---

## 快速开始

### 0. 前置

- Windows 10/11（macOS / Linux 也能跑，脚本按 Node 跨平台写，个别路径提示是 Windows 写法）
- **Node.js ≥ 22**（推荐 24；`npm start` 与 `npm test` 都用它）
- 磁盘留够空间：一部 24 分钟 1080p 动画约 400–900 MB

### 1. 准备引擎（装依赖是可选的）

```powershell
npm run setup      # 自动把 yt-dlp 和 ffmpeg 下载到 vendor/
```

服务和扩展**都不依赖 npm 包**，所以只要引擎就位就能抓视频；`npm install` 只在你要**重建** Web 面板或跑测试时才需要（仓库里已经带好构建好的面板）。首次 `npm start` 发现引擎缺失也会自动下载，`npm run setup` 只是把这一步提前、看得更清楚。

`setup` 会从 GitHub / gyan.dev 下载两个二进制（约 150 MB）。已经装过 ffmpeg 也可以手动放进 `vendor/`：

```
vendor/yt-dlp.exe
vendor/ffmpeg/ffmpeg.exe
vendor/ffmpeg/ffprobe.exe
```

国内网络如果 GitHub 很慢，可以走代理：

```powershell
npm run setup -- --proxy http://127.0.0.1:7890
```

### 2. 启动本地服务

Windows 上直接**双击仓库根目录的 `start.cmd`** 最省事；命令行等价写法：

```powershell
npm start                                  # 默认 http://127.0.0.1:9527/
npm start -- --port 9600                   # 端口被占用时换一个
npm start -- --proxy http://127.0.0.1:7890 # 全局走代理下载
```

看到 `✓ 面板已就绪：http://127.0.0.1:9527/` 就成功了，浏览器打开这个地址就是面板。窗口别关，关了服务就停。

### 3. 装扩展（Chrome / Edge 都行）

扩展是标准 MV3，Chrome、Microsoft Edge、以及任何 Chromium 内核浏览器都能直接用，不用改任何代码。

**Microsoft Edge**：

1. 地址栏输入 `edge://extensions` 回车；
2. 左下角打开「开发人员模式」；
3. 点「加载解压缩的扩展」（Load unpacked）；
4. 选本仓库的 `extension/` 目录。

**Chrome**：`chrome://extensions` → 右上角打开「开发者模式」→「加载已解压的扩展程序」→ 选 `extension/` 目录。

装好后浏览器右上角会出现 🎬 图标（可以在拼图菜单里把它钉到工具栏）。

### 4. 用起来

**方式 A（推荐）：扩展一键抓**

1. 在"神秘动画站"打开某集，让播放器**开始播放几秒**（HLS 站要先加载分片才会暴露真实清晰度）。
2. 点扩展图标 → 它自动探测当前页 → 选「1080p」→ 下载。
3. 面板里看进度，完成后点「打开」。

**方式 B：面板粘贴地址**

把视频页地址（不是播放器地址也行）粘到面板输入框，回车探测 → 选清晰度 → 下载。

**方式 C：多集连下**

面板输入框里一次粘贴多行地址，回车会进入批量模式，全部用默认清晰度加入队列。

**方式 D：任何浏览器（油猴脚本）**

Firefox / Safari 或者不方便装扩展的机器：装 [Tampermonkey](https://www.tampermonkey.net/) → 安装 [`userscript/video-harvester.user.js`](userscript/video-harvester.user.js) → 打开视频页点右下角 🎣 → 选清晰度 → 「下载本页」。它和扩展共用同一个本地引擎、同一个队列、同一个下载目录，两版可以同时装。完整说明见 [`userscript/README.md`](userscript/README.md)。

> 国内网络下 GitHub Raw 经常连不上。装不上时，先 `npm start` 启动服务，再用浏览器打开 <http://127.0.0.1:9527/video-harvester.user.js>，Tampermonkey 会自动弹出安装页，点「安装」即可（内容与仓库里的文件完全一致）。
> 装完打开 <http://127.0.0.1:9527/userscript-selftest> 自检，页面会直接告诉你脚本有没有注入、本地引擎是否在线。

---

## 换一台电脑：从 GitHub 下载开始（Windows 全流程）

学校笔记本、家里的备用机都适用。全程只需要网络 + 一个 ZIP + 双击一次。

### 1. 拿到代码

**方式 A（推荐）**：打开 <https://github.com/xuzhixin297-beep/Video-Harvester> → 绿色 **Code** → **Download ZIP** → 解压，例如 `D:\Video-Harvester`。

直链（省两步点击）：`https://github.com/xuzhixin297-beep/Video-Harvester/archive/refs/heads/main.zip`

**方式 B（github.com 打不开时）**：在已经跑通的电脑上把仓库文件夹（或这个 ZIP）用 U 盘 / 网盘拷过去，效果完全一样；`vendor/`、`node_modules/` 都可以不带，目标机首次启动会自己补。`web/dist`（面板）已经随仓库带好，不需要构建。

**方式 C**：`git clone https://github.com/xuzhixin297-beep/Video-Harvester.git`。

> 解压路径别用中文和空格以外的怪字符，也**不要**放在 `C:\Program Files` 这类需要管理员权限的目录；`D:\Video-Harvester`、`E:\Video Harvester` 都行。

### 2. 装 Node.js（只需一次）

到 <https://npmmirror.com/mirrors/node/latest-v22.x/> 下 `node-v22.x.x-x64.msi`（或官网 nodejs.org），一路下一步。

装完**关掉所有已打开的窗口**，重新打开终端敲 `node -v`，能打印 `v22.x` / `v24.x` 就算装好。

### 3. 启动（双击 `start.cmd`）

双击根目录的 `start.cmd`：

- 第一次会自动下载 yt-dlp 和 ffmpeg（合计约 150 MB），窗口里会滚动下载日志；
- 出现 `✓ 面板已就绪：http://127.0.0.1:9527/` 就成功了，**窗口别关**；
- 命令行等价：`npm start`。

如果卡在下载（GitHub / gyan.dev 被拦），先在本机开代理，然后：

```powershell
npm run setup -- --proxy http://127.0.0.1:7890
```

或者手动把 `yt-dlp.exe` 放进 `vendor\`、把 `ffmpeg.exe` + `ffprobe.exe` 放进 `vendor\ffmpeg\`，再双击 `start.cmd`。

### 4. 装扩展

见上面「[3. 装扩展](#3-装扩展chrome--edge-都行)」：`edge://extensions` → 开发人员模式 → 加载解压缩的扩展 → 选这台机器上的 `extension/` 目录。

### 5. Web 面板（已经带好了，不用构建）

`web/dist` 是随仓库发布的构建产物，`start.cmd` 启动后直接打开 <http://127.0.0.1:9527/> 就是完整面板：解析、选清晰度、队列、暂停、批量、进度、打开文件。

只有一种情况需要 Node 的构建链——你改了 `web/` 里的前端源码，想重新生成面板：

```powershell
npm install
npm run build:web
```

> `npm install` 报 `UnauthorizedAccess` / `无法加载文件 npm.ps1` 是 PowerShell 执行策略挡住脚本，不是 npm 坏了：改用 `npm.cmd install`，或者先 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。详见 [常见问题](#常见问题)。

### 6. 换机器后要注意的几件事

- **下载目录在各自机器上**：默认 `<仓库目录>\downloads`，不是共享的；想改在面板「设置」里改（必须是绝对路径，比如 `D:\Videos`）。
- **登录态不跟仓库走**：在目标站的浏览器里重新登录一次，扩展才会把 Cookie 带上。
- **端口**：两台电脑各跑各的没问题；同一台机器重复启动会提示端口占用，用 `npm start -- --port 9600` 换一个。
- **服务必须先开着**，扩展才能探测；浏览器先开、服务后开也行，点扩展的「重新探测」即可。
- **扩展更新**：替换 `extension/` 里的文件后，到扩展管理页点一下该扩展的「重新加载」。

---

## 三个客户端的能力对照

| 能力 | 扩展弹窗 | 油猴脚本 | 面板 |
| --- | --- | --- | --- |
| 适用浏览器 | Chrome / Edge | **任何浏览器**（TM / VM） | 任何浏览器 |
| 探测当前页清晰度 | ✅ | ✅ 交给引擎 | ✅（粘贴地址或 `?url=`） |
| 携带 Cookie / Referer | ✅ 自动 | ✅ 自动（尽量含 HttpOnly） | ✅ 扩展/脚本跳转时带上 |
| 列出页面内所有媒体流 | ✅ | ✅ 网络嗅探 + DOM | ❌ |
| 一键加入下载队列 | ✅ | ✅ | ✅ |
| 下载队列 / 并发 / 进度 | ❌ | ❌（跳面板看） | ✅ |
| 暂停、重试、取消、打开文件 | ❌ | ❌ | ✅ |
| 设置下载目录 / 代理 | ❌ | ❌ | ✅ |

扩展和油猴脚本都是"入口"，重活全在面板里干；三者共用同一个引擎与配置。

---

## 常见问题

**提示"视频受 DRM 保护"**

该站用了 Widevine/PlayReady 加密，本工具不解密也不打算支持。换一个没有加密的源，或按平台规则另行处理。

**提示 403 / 需要登录**

视频需要登录态。先在浏览器（Chrome / Edge）里登录，再从**同一个标签页**点扩展下载（扩展会把 Cookie 和 Referer 一起带上）。有些站还会校验 IP 或限时 token，那就得在播放器打开的那几秒内点下载。

**油猴脚本提示「本地服务不认识这个来源」/ 连不上**

本地服务只认面板与扩展来源，个别浏览器会把用户脚本的请求标成扩展来源而吃 403。处理：确认 `npm start` 已经跑起来 → 点脚本面板里的「面板」按钮，走 `127.0.0.1:9527/?url=…` 的 Web 面板路径（所有浏览器都成立）；或者换用 Chrome / Edge 扩展。

**油猴脚本支持 Firefox / Safari 吗**

支持。装 Tampermonkey（Firefox / Safari 版）或 Violentmonkey，安装同一个 `.user.js` 即可。Safari 需要先在「设置 → 扩展」里启用 Tampermonkey。详见 [`userscript/README.md`](userscript/README.md)。

**只探测到 720p**

很多站点的 HLS master 列表本身就是最高 720p（尤其手机端 UA）。可以试试：
1. 在播放器里手动切到"1080P"再探测；
2. 用桌面版页面（不是移动版 `m.` 开头）；
3. 面板里点「原画」按钮，让 yt-dlp 自己挑最高。

**m3u8 直接下载回来是一堆 ts 分片**

面板与扩展都会先问 yt-dlp；如果某站 yt-dlp 不认，会自动退回"解析 master 列表 + 拼接"模式，但仍然输出合并后的 MP4。命令行也能单独验证：

```powershell
npm run probe -- "https://example.com/anime/01"
```

**提示「这个站 yt-dlp 还不认识」/ 播放页解析失败**

0.3.3 起，探测失败会自动**抓播放页找媒体流**：读页面 HTML、跟进 iframe、扫播放器脚本里的 m3u8/mp4（含 JSON 转义、HTML 实体与 base64 编码），验证真的能读后交给 HLS 引擎下载。播放页的结果**不缓存**（同一 URL 切集后页面会变，缓存会导致一直回放上一集）；只有直链和 yt-dlp 的探测结果才缓存 15 分钟。

如果仍然提示「播放页里没有找到可下载的媒体流」，说明媒体地址是 JS 运行时加密拼出来的，或者页面要求登录/验证码。这时手动拿直链：

1. 在**能正常播放**该视频的浏览器里打开播放页，按 `F12`；
2. Chrome 与 Edge 都是切到「网络 / Network」标签，筛选框输入 `m3u8`；
3. 刷新页面并点播放，列表里会出现形如 `https://…/index.m3u8` 的请求；
4. 右键该请求 → 复制 → 复制链接地址，把地址粘进面板输入框即可下载。

DRM 加密流（Widevine/PlayReady）即使拿到 m3u8 也没有解密密钥，工具不会去破解。

**下载下来的文件名是怎么定的**

按这个顺序取名字：

1. 播放页里的视频名：`<meta property="og:title">` → `<h1>` → `<title>`（0.3.4 起）；
2. 拿不到名字（空标题、URL 当标题、`index`/`video` 这类无信息量的名字）→ 用「站点域名-日期」兜底，例如 `tuotugz.com-20251212`；
3. 无论哪种，末尾都拼一段媒体地址短指纹，例如 `[h-1080-ab12cd34]`：同一部片子名字稳定，不同集数靠指纹区分，不会像以前那样全叫成一个名字。


**下载速度慢 / 卡在某个百分比**

HLS 是分片下载，进度条对"总大小未知"的流是估算值。慢一般是站点限速或代理问题。

**下载出来的视频没有声音**

0.3.2 起，下载完成后会先 ffprobe 检查成品的音轨，**不再"静音成功"**：

1. 任务行出现 **「无音轨」** 标记 → 这个站点只提供了视频流（音频在另一个地址、由播放器另行拉取），任何下载器都拿不到那条音轨。换一个音视频打包在一起的来源，或选「最佳画质」再试。
2. 任务日志出现 **「音轨已转成 AAC」** → 原音轨是 Opus/Vorbis，Windows 自带播放器默认放不出声，工具已经自动转好，文件路径不变。
3. 如果你跑的是 **0.3.1 及更早的 ZIP**：重新从 GitHub 下最新 ZIP（或 `git pull` 后重启服务）。旧版在"只有视频轨"的来源上会悄悄产出静音文件。
4. 想自己确认某个文件：`vendor\ffmpeg\ffprobe.exe -v error -show_entries stream=codec_type,codec_name -of compact "文件名.mp4"`，输出里没有 `codec_type=audio` 就是真的没音轨。

**设置里填相对路径被拒绝**

下载目录只接受**绝对路径**（比如 `D:\Videos` 或 `E:\Video Harvester\downloads`）。填相对路径会被服务端拒绝，这是防止路径逃逸的设计，不是 bug。

**双击 `start.cmd` 窗口一闪而过**

说明启动阶段就报错了（最常见是没装 Node.js，或没装引擎又没网）。用「开始菜单 → 终端」`cd` 到目录后敲 `npm start`，错误会留在屏幕上。

**`npm install` 报 `无法加载文件 …\npm.ps1`（UnauthorizedAccess / 禁止运行脚本）**

两种原因叠加在一起，跟项目没关系：

1. PowerShell 的执行策略禁止运行 `.ps1` 脚本——`npm` 命令在 PowerShell 里其实先命中 `npm.ps1`；
2. 你的 PATH 里可能有一个已经删掉的旧 Node 副本（例如 `C:\New Folder`）排在前面，`npm` 指向了不存在的脚本。

修法二选一：

```powershell
# A. 绕过 .ps1，直接用批处理入口（不改系统设置）
npm.cmd install
npm.cmd run build:web

# B. 一次修好策略（不需要管理员）
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

若 `npm -v` 仍指向旧路径，用 `where.exe npm` 看第一行，把那条失效的目录从「环境变量 → 用户变量 Path」里删掉，或直接用 Node 的完整路径调用（如 `& "E:\Node.js\npm.cmd" install`）。

**`start.cmd` 窗口里中文变成乱码**

旧版控制台（conhost）对 UTF-8 日志不友好，换 Windows Terminal 打开即可，功能不受影响。

---

## 安全边界与防护（详细指引）

这个工具的定位是「只抓我自己有权看的视频」，所以安全设计的目标很具体：**你在正经站看动画时，别让不正经站反过来摸到你的电脑。**

先给结论：

1. 它不会让你"更容易被黑"。面板只监听 `127.0.0.1`，不开放端口给局域网/外网；网页想操控它，得同时过 Host、Origin、Content-Type 三道闸，正常网页做不到。
2. 它主动做了几层防护：CSRF / DNS rebinding / 参数注入 / 路径逃逸 / 供应链投毒，都有对应的校验或清洗；`npm test` 里有一份安全回归测试。
3. 它的边界也很清楚：它防不了"你自己把可疑链接/Cookie 交进来"、防不了浏览器本身被挂马、防不了你需要管理员权限才能装的恶意软件。它不是杀软，是"把工具本身的攻击面收窄"。

### 它防的是什么（威胁模型）

| 威胁 | 具体场景 | 本工具的应对 |
| --- | --- | --- |
| 恶意网页 CSRF | 你开着一个恶意页面，它偷偷向 `127.0.0.1:9527` 发请求，想改你的下载目录、让工具去下载它指定的文件、或读取你的任务列表 | 写接口强制 `application/json`（跨站 simple request 发不出这个头，要发就得 preflight，而 preflight 会被 Origin 白名单挡掉）；Origin 不在白名单一律 403；CORS 只对面板/扩展回显 |
| DNS rebinding | 恶意域名解析到 `127.0.0.1`，让"网页"被浏览器当成同源，从而读面板数据 | 所有请求校验 `Host` 头，只认 `127.0.0.1 / localhost / ::1`；`evil.com` 解析到本机也只会拿到 403 |
| 参数注入 | 视频地址里塞 `-o`、`--exec` 之类的内容，试图让 yt-dlp 执行额外命令或写到任意路径 | URL 只允许 `http(s)`、禁止 `-` 开头/空白/控制符/内嵌账号密码；调 yt-dlp 时参数用数组直接传（不经过 shell），并在末尾加 `--` 终止选项解析 |
| 路径逃逸 | 通过 `open` / `reveal` / 下载目录配置，让工具去打开或写系统目录、启动文件夹、网络共享 | 下载目录必须是绝对路径且不能是系统目录/启动文件夹/UNC 网络路径；`open` / `reveal` 只允许操作下载目录内的真实文件（realpath 校验，符号链接也挡） |
| Cookie 文件注入 | Cookie 值里带换行，往 Netscape cookie 文件里塞伪造条目 | Cookie 名/值里的换行与控制符直接丢弃；cookie 文件随机命名、权限 0600、启动时清理 6 小时前的临时文件 |
| 供应链投毒 | 首次启动要下载 yt-dlp / ffmpeg，如果下载通道被劫持，二进制可能被换 | yt-dlp 下载后对照官方 `SHA2-256SUMS` 校验 SHA256，不符立即删除并报错；ffmpeg 拿得到官方 `.sha256` 就校验，拿不到只在日志里警告；`VH_SKIP_CHECKSUM=1` 可显式跳过（不推荐） |
| 资源耗尽 | 大量请求 / 超大 body / 超时请求把内存或进程打满 | 写接口每 IP 120 次/分钟、探测 20 次/分钟；请求体 ≤256 KB（超限返回 413 并断开）；探测缓存 50 条、30 分钟过期；下载子进程有超时与取消信号 |
| 扩展自身 | 站点 `<title>` 或缩略图地址里藏 HTML/脚本，污染扩展弹窗 | 扩展里所有来自页面的文本（标题、上传者、类型、媒体列表）都做 HTML 转义；缩略图/favicon 只允许 `http(s)`；manifest CSP 限 `script-src 'self'`；缩略图带 `referrerPolicy="no-referrer"` |

### 为什么"网页发不出能骗过它的请求"

浏览器的同源策略决定了三件网页**改不了**的事：

- 它改不了 `Host` 头——`Host` 由浏览器按 URL 填，网页脚本无法自定义；
- 它改不了 `Origin` 头——跨站请求的 `Origin` 是浏览器写的真实来源，脚本不能伪造成 `http://127.0.0.1:9527`；
- 它发不出 `Content-Type: application/json` 的"简单请求"——带这个类型的跨站请求必须先过 CORS preflight，而 preflight 会被 Origin 白名单直接 403。

所以就算你开着恶意页面，它最多能发一个"看起来像普通表单提交"的请求，而那种请求过不了上面任意一道闸。

### 你可以自己检查（三条命令）

```powershell
npm test   # 含 tests/security.test.mjs：Host/Origin/Content-Type 三道闸、目录校验、注入清洗

# 1) 伪造 Host（模拟 DNS rebinding）→ 应 403
curl.exe -s -o NUL -w "%{http_code}`n" -H "Host: evil.example" http://127.0.0.1:9527/api/health

# 2) 伪造 Origin（模拟恶意网页跨站读）→ 应 403
curl.exe -s -o NUL -w "%{http_code}`n" -H "Origin: https://evil.example" http://127.0.0.1:9527/api/jobs

# 3) 不带 JSON Content-Type 的写请求 → 应 415
curl.exe -s -o NUL -w "%{http_code}`n" -X POST -H "Content-Type: text/plain" --data "{}" http://127.0.0.1:9527/api/config
```

三条都不是 `200`，就说明闸门在工作。再补一条边界检查：

```powershell
# 4) 试图用 .. 跳出静态目录 → 应 403
curl.exe -s -o NUL -w "%{http_code}`n" --path-as-is "http://127.0.0.1:9527/..%2f..%2fconfig.json"
```

### 它防不了的（请心里有数）

- **你自己把可疑 URL/Cookie 喂进来**：如果站点给的播放地址本身指向恶意内容，工具会照下（它只校验地址格式，不判断内容善恶）。
- **浏览器/系统被入侵**：那是杀软、浏览器沙箱、系统更新的事，超出本工具范围。
- **需要管理员权限的恶意软件**：本工具不装服务、不写注册表、不要求管理员。
- **站点用 DRM/加密**：工具会明确报错，不会去破解。

### 发现异常时怎么排查

1. 先看面板日志（启动终端窗口）里有没有你没发起过的探测/下载记录；
2. 跑一遍上面四条自检命令，确认闸门还在；
3. 检查 `config.json` 里的 `downloadDir` / `networkProxy` 有没有被改过；
4. 怀疑二进制被换过：删掉 `vendor/` 重新 `npm run setup`，哈希校验会重新跑；
5. 实在不放心：关掉服务（Ctrl+C）、删掉 `vendor/` 与 `config.local.json`、重新从 GitHub 拉一份。

另外，工具的 Cookie 只存在内存和临时 cookie 文件里（随机名、0600、6 小时清理），不会持久化到仓库；但**浏览器自己的 Cookie 是你登录态的钥匙**，这与本工具无关。

---

## 开发

```powershell
npm run dev        # 服务热重载
npm run build:web  # 重新构建面板（改 web/ 之后）
npm test           # 单元测试 + 接口测试（当前 52 条全绿，另 1 条真实探针默认跳过）
npm run bench      # 本地测试台：现场 ffmpeg 转一套 1080p/720p HLS，起一个假"动画站"
npm run package    # 构建面板 + 打扩展 zip 到 release/
```

目录结构：

```
service/            本地服务（Node 原生 http，无框架）
  cli.mjs           启动入口 / 优雅退出
  probe.mjs         命令行探测
  lib/
    config.mjs      配置合并（config.json + config.local.json）与归一
    binaries.mjs    yt-dlp / ffmpeg 解析、下载、哈希校验、版本缓存
    formats.mjs     格式解析、去重、选择器、m3u8 master 解析、探测结果整理
    ytdlp.mjs       yt-dlp 调用、Cookie 转换、进度解析、音轨追配
    queue.mjs       下载队列（并发/暂停/取消/重试 + 事件）
    security.mjs    Host/Origin/CORS/URL/头/Cookie/路径/目录校验与限流
    server.mjs      HTTP API + SSE + 静态面板
web/                React 19 + Vite 面板
extension/          MV3 扩展（Chrome / Edge，无构建步骤，直接加载）
userscript/         油猴脚本（Tampermonkey / Violentmonkey，单文件；Firefox / Safari 等）
scripts/            setup / make-icons / package
tests/              单元与接口测试、本地测试台
```

API 一览（全部 JSON；CORS 只对面板/扩展回显，带 Origin 的网页请求一律 403）：

```
GET  /api/health             版本、路径、目录可写性、引擎版本（60s 缓存）
GET  /api/hello              扩展发现服务用
POST /api/probe              探测（可带 cookie/headers；返回 formats/audio/recommended）
POST /api/download           入队（maxHeight / formatId / mergeAudio）
GET  /api/jobs               队列 + 统计
GET  /api/events             SSE：job / removed / hello
POST /api/jobs/:id/cancel|retry
GET  /api/jobs/:id/open|reveal
POST /api/queue/pause|resume
```

---

## 测试台（不碰真实网站）

`npm run bench` 会用本机 ffmpeg 生成一段 20 秒、**真 1080p + 真 720p** 双码率 HLS，并起一个假页面 `http://127.0.0.1:8099/anime/01`。把这个地址贴进面板，就能完整走一遍「探测 → 选 1080p → 下载 → 落盘 MP4」的链路，不需要访问任何外部站点。

```powershell
npm run bench                      # 终端 A
npm run probe -- http://127.0.0.1:8099/video/master.m3u8   # 终端 B，验证探测
```

---

## 版本记录

- `v0.3.4` 播放页多候选 + 文件名升级：一个播放页扫出多个媒体地址时，探测结果带 `candidates`，面板可先挑再下（默认第一个可用），播放页结果不再进探测缓存（切集不会回放上一集）；文件名优先用播放页视频名（`og:title` → `<h1>` → `<title>`），标题缺失时用「站点域名-日期」兜底，末尾统一拼媒体地址短指纹，同页多集不撞名。新增 `tests/ytdlp.test.mjs` 兜底命名用例，全套 76 条，75 过 1 跳过。
- `v0.3.3` 新增**播放页兜底提取**：yt-dlp 认不出的站会先抓页面，跟进 iframe 与播放器脚本扫出 m3u8/mp4（含 JSON 转义、HTML 实体、base64），验证后交给 HLS 引擎；探测结果缓存 15 分钟，面板 / 扩展 / 油猴入队时自动把播放页 URL 换成真实媒体地址。拆出 `service/lib/httpfetch.mjs`（统一抓取、超时与 8MB 上限）与 `service/lib/pagefind.mjs`；新增 `tests/pagefind.test.mjs`（7 条，用本地站点模拟播放页 / iframe / 失效候选），全套 67 条，66 过 1 跳过。
- `v0.3.2` 修复「下载下来没有声音」的最后一类情况：下载完成后用 ffprobe 检查成品音轨，纯视频流不再"静音成功"——任务会标「无音轨」并写明原因；Opus/Vorbis 音轨自动转 AAC（Windows 播放器不认这两种编码）；格式选择器兜底优先挑"自带声音"的完整格式。新增 `tests/media.test.mjs`（用 ffmpeg 现造静音/带 AAC/带 Opus 的素材做真实验证）。
- `v0.3.1` 面板构建产物 `web/dist` 入库：clone / 下载 ZIP 下来直接 `start.cmd` 就有完整面板，不再需要 `npm install`（改前端源码才需要重建）；同步修正「快速开始」「换机」里“面板要自己构建”的说明，新增 `tests/dist.test.mjs` 防止产物缺失或引用失效。
- `v0.3.0` 新增**油猴脚本版**（`userscript/`）：一套引擎、三个客户端。任何浏览器（Tampermonkey / Violentmonkey）都能把页面视频交给本地引擎；fetch/XHR 嗅探 + `<video>`/`<source>` 扫描、GM_cookie 读取 HttpOnly Cookie、画质下拉、快捷键与管理器菜单、服务不可直连时回退 Web 面板；引擎 API 与安全闸零改动。新增 `tests/userscript.test.mjs`（11 条离线断言，含最小 DOM 桩上的 boot 冒烟 + 1 条 `VH_LIVE=1` 真实探针），全套 52 条全绿。
- `3f3baa6` 全仓复查小修：纯视频轨自动配音频、探测结果防二次整理（修 id/音轨丢失）、配置归一、暂停/恢复改为带 JSON 的 POST、下载地址改用探测结果、请求体超限 413、静态文件 realpath 校验、引擎版本缓存、扩展输出转义；新增 `tests/config.test.mjs`，41 条测试全绿。
- `13db0b2` 安全加固：Host / Origin / Content-Type 三道闸、CORS 收口、URL/头/Cookie/路径清洗、下载目录白名单、限流、供应链 SHA256 校验、面板 CSP。
- `93ee4b1` 双击 `start.cmd` 启动、换机部署章节、`--port` 空格写法修正、`.gitattributes` 锁 CRLF。
- `17498f7` 扩展错误提示兼容 `edge://` 页面。

---

## 免责声明

本工具只用于**保存你有权访问的内容**：自己的作品、公开授权的素材、已购买/已登录的合法内容，以及法律允许的私人使用范围。请遵守目标网站的条款与当地法律。作者不对滥用负责。
