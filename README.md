# Video Harvester · 视频抓取器

把浏览器里正在播放的视频，以**原始最高分辨率**（1080p / 1440p / 2160p）保存成 MP4 到本地。

它由两部分组成：

| 部分 | 作用 |
| --- | --- |
| **浏览器扩展**（Chrome / Edge） | 抓当前标签页的视频地址、带上你的 Cookie 和 Referer，一键交给本地服务；也能列出页面里出现的所有 HLS/MP4 流。 |
| **本地服务 + 面板** | `localhost:9527` 的下载面板：探测清晰度、选轨、加入下载队列、看进度、打开文件。底层用 `yt-dlp + ffmpeg` 组合音视频并合并成 MP4。 |

> 只处理**没有 DRM 加密**的视频（绝大多数流媒体站的免费内容、同人/补帧站、私人收藏页）。Netflix / Disney+ / U-NEXT 这类 Widevine 加密站点会明确报错"视频受 DRM 保护"，不会假装能下载。

---

## 效果

- 同一条 HLS 流里通常有 1080p / 720p / 480p 多档，面板会列出每一档并默认预选最高的，**下载的就是 1080p**，不是播放器降级后的画面。
- 自动合并分离的音轨和视频轨（这是 1080p 以上 HLS 的常见做法），输出 `MP4 (H.264 + AAC)`，Windows 资源管理器/播放器都能直接播。
- 支持并发队列、暂停/继续、重试、取消，失败会翻译成人话（403 / 需要登录 / 地区限制 / 受 DRM 保护 …）。

---

## 快速开始

### 0. 前置

- Windows 10/11（macOS / Linux 也能跑，脚本按 Node 跨平台写，个别路径提示是 Windows 写法）
- **Node.js ≥ 22**（推荐 24）
- 磁盘留够空间：一部 24 分钟 1080p 动画约 400–900 MB

### 1. 装依赖 + 准备引擎

```powershell
npm install
npm run setup      # 自动把 yt-dlp 和 ffmpeg 下载到 vendor/
```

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

```powershell
npm start
```

看到 `✓ 面板已就绪：http://127.0.0.1:9527/` 就成功了，浏览器打开这个地址就是面板。

### 3. 装扩展（Chrome / Edge 都行）

扩展是标准 MV3，Chrome、Microsoft Edge、以及任何 Chromium 内核浏览器都能直接用，不用改任何代码。

**Microsoft Edge**（推荐给日常追番的那台电脑）：

1. 地址栏输入 `edge://extensions` 回车；
2. 左下角打开「开发人员模式」；
3. 点「加载解压缩的扩展」（Load unpacked）；
4. 选本仓库的 `extension/` 目录。

**Chrome**：`chrome://extensions` → 右上角打开「开发者模式」→「加载已解压的扩展程序」→ 选 `extension/` 目录。

装好后浏览器右上角会出现 🎬 图标（可以在拼图菜单里把它钉到工具栏）。Edge 会在工具栏显示同一个图标，弹窗和 Cookie 抓取的行为与 Chrome 完全一致。

### 4. 用起来

**方式 A（推荐）：扩展一键抓**

1. 在"神秘动画站"打开某集，让播放器**开始播放几秒**（HLS 站要先加载分片才会暴露真实清晰度）。
2. 点扩展图标 → 它自动探测当前页 → 选「1080p」→ 下载。
3. 面板里看进度，完成后点「打开」。

**方式 B：面板粘贴地址**

把视频页地址（不是播放器地址也行）粘到面板输入框，回车探测 → 选清晰度 → 下载。

**方式 C：多集连下**

面板输入框里一次粘贴多行地址，回车会进入批量模式，全部用默认清晰度加入队列。

---

## 面板与扩展的能力对照

| 能力 | 扩展弹窗 | 面板 |
| --- | --- | --- |
| 探测当前页清晰度 | ✅ | ✅（粘贴地址或 `?url=`） |
| 携带 Cookie / Referer | ✅ 自动 | ✅ 扩展跳转时带上 |
| 列出页面内所有媒体流 | ✅ | ❌ |
| 下载队列 / 并发 / 进度 | ❌ | ✅ |
| 暂停、重试、取消、打开文件 | ❌ | ✅ |
| 设置下载目录 / 代理 | ❌ | ✅ |

扩展是"入口"，重活全在面板里干。

---

## 常见问题

**提示"视频受 DRM 保护"**

该站用了 Widevine/PlayReady 加密，本工具不解密也不打算支持。换一个没有加密的源，或按平台规则另行处理。

**提示 403 / 需要登录**

视频需要登录态。先在浏览器（Chrome / Edge）里登录，再从**同一个标签页**点扩展下载（扩展会把 Cookie 和 Referer 一起带上）。有些站还会校验 IP 或限时 token，那就得在播放器打开的那几秒内点下载。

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

**下载速度慢 / 卡在某个百分比**

HLS 是分片下载，进度条对"总大小未知"的流是估算值。慢一般是站点限速或代理问题。

---

## 开发

```powershell
npm run dev        # 服务热重载
npm run build:web  # 重新构建面板（改 web/ 之后）
npm test           # 单元测试 + 接口测试
npm run bench      # 本地测试台：现场 ffmpeg 转一套 1080p/720p HLS，起一个假"动画站"
npm run package    # 构建面板 + 打扩展 zip 到 release/
```

目录结构：

```
service/            本地服务（Node 原生 http，无框架）
  cli.mjs           启动入口 / 优雅退出
  probe.mjs         命令行探测
  lib/
    config.mjs      配置合并（config.json + config.local.json）
    binaries.mjs    yt-dlp / ffmpeg 解析与下载
    formats.mjs     格式解析、去重、选择器、m3u8 master 解析
    ytdlp.mjs       yt-dlp 调用、Cookie 转换、进度解析
    queue.mjs       下载队列（并发/暂停/取消/重试 + 事件）
    server.mjs      HTTP API + SSE + 静态面板
web/                React 19 + Vite 面板
extension/          MV3 扩展（Chrome / Edge，无构建步骤，直接加载）
scripts/            setup / make-icons / package
tests/              单元与接口测试、本地测试台
```

API 一览（全部 JSON，CORS 放开给扩展用）：

```
GET  /api/health             版本、路径、目录可写性
GET  /api/hello              扩展发现服务用
POST /api/probe              探测（可带 cookie/headers）
POST /api/download           入队（maxHeight / formatId）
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

## 免责声明

本工具只用于**保存你有权访问的内容**：自己的作品、公开授权的素材、已购买/已登录的合法内容，以及法律允许的私人使用范围。请遵守目标网站的条款与当地法律。作者不对滥用负责。
