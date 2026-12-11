# 油猴脚本版 · 任何浏览器都能用

> 这是 Video Harvester 的**第三个客户端**：同一套本地引擎，多一种入口。
> 它自己**不下载**——只把「页面地址 + 站点 Cookie + Referer」交给本机 `127.0.0.1:9527`，下载、合并、命名、落盘全部由本地服务（yt-dlp + ffmpeg）完成。

---

## 它和 Chrome / Edge 扩展有什么区别

| | 浏览器扩展 | 油猴脚本 |
| --- | --- | --- |
| 支持浏览器 | Chrome / Edge（Chromium） | **Firefox、Safari、Chrome、Edge、Opera、Vivaldi……**，凡是能装 Tampermonkey / Violentmonkey 的都行 |
| 安装方式 | 加载解压目录（开发者模式） | 点一下安装链接，30 秒 |
| 嗅探页面视频 | ✅ 网络请求 + DOM | ✅ 网络请求（fetch / XHR）+ `<video>` / `<source>` |
| 读取 HttpOnly Cookie | ✅（`chrome.cookies`，bilibili 的 SESSDATA 就是 HttpOnly） | ✅（`GM_cookie`，Tampermonkey / Violentmonkey 都支持）；读不到时退回 `document.cookie` |
| 下载队列 / 进度 | 交给面板 | 交给面板（脚本里点「面板」跳转） |
| 更新 | 手动替换文件 | 脚本头带 `@updateURL`，管理器可一键检查更新 |

两者**互不替代、可以同时装**：同一个服务、同一个队列、同一个下载目录，装哪个都行。

---

## 安装

### 1. 装一个用户脚本管理器

- **Tampermonkey**：<https://www.tampermonkey.net/>（Chrome / Edge / Firefox / Safari / Opera 都有）
- **Violentmonkey**：<https://violentmonkey.github.io/>（开源，Firefox / Chrome 系）
- Safari 用户：装 Tampermonkey 的 Safari 版，或 Userscripts 扩展

### 2. 装脚本

有两条路，任选一条：

**A. 本地服务地址（国内网络推荐，不会超时）**——先 `npm start`，然后在浏览器打开：

```
http://127.0.0.1:9527/video-harvester.user.js
```

Tampermonkey 会直接弹出安装页，点「安装」。这个地址和你仓库里的文件逐字节相同，只是从本机发出去，不需要访问 GitHub。

**B. GitHub 原始地址**（网络顺畅时）：

```
https://raw.githubusercontent.com/xuzhixin297-beep/Video-Harvester/main/userscript/video-harvester.user.js
```

也可以在管理器里「添加新脚本」，把 [`video-harvester.user.js`](./video-harvester.user.js) 全选粘贴进去保存。

装完建议立刻自检（服务要开着）：

```
http://127.0.0.1:9527/userscript-selftest
```

三项全绿就说明：脚本已注入、🎣 面板在、本地引擎在线。只差这一步的常见原因是**没点安装页上的「安装」按钮**，或者服务没启动。

### 3. 先让本地服务跑起来

油猴脚本只是「遥控器」，下载引擎还是要本机启动：

```powershell
npm start          # 或双击 start.cmd
```

然后打开任意视频页面，右下角会出现 🎣 小圆钮（开始播放后才会扫到真实地址）。

---

## 怎么用

点 🎣 打开面板：

| 操作 | 说明 |
| --- | --- |
| **下载本页 1080P** | 把当前页面地址 + 本站 Cookie + Referer 交给本地引擎；引擎自己用 yt-dlp 解析、选 1080P、合并音视频。适合 bilibili、常见 HLS 站。 |
| 画质下拉 | 最高画质 / 1080P / 720P / 480P。选「最高画质」时交给引擎自己挑。 |
| 列表里的「复制」 | 复制该视频源地址 |
| 列表里的「面板解析」 | 把这个**源地址**交给本地 Web 面板去探测（直链 m3u8 也能解析） |
| 列表里的「直存」 | 让浏览器直接保存（仅适合普通 .mp4；HLS 请走前两个） |
| **面板** 按钮 | 用本地 Web 面板解析当前页（最稳的路径，见下） |
| ⟳ | 重新扫描（有些站点要等播放器加载完才暴露地址） |

快捷键：`Alt + Shift + V` 开合面板。
管理器菜单里还有「设置本地服务地址」（默认 `http://127.0.0.1:9527`，改端口后用）。

---

## 为什么有时「面板」比脚本直连更稳

本地服务有一条安全规则：**只接受本机 Host，且带 Origin 的请求必须是本面板或本扩展**。这是为了挡住恶意网页 CSRF。

用户脚本管理器发出的请求通常不带 Origin（像本机工具一样），可以直接用；但个别浏览器 / 管理器版本会把它标成扩展来源，被服务 403。这时：

- 脚本会提示「本地服务不认识这个来源」；
- 点脚本里的 **面板** 按钮，浏览器会打开 `http://127.0.0.1:9527/?url=…`，由面板（服务认可的客户端）完成解析与入队。

这条回退路径在**所有浏览器**上都成立，所以「任何浏览器可用」是兜底的，不依赖管理器实现细节。

---

## 权限说明（都在脚本头里，可自行收紧）

| 声明 | 用途 |
| --- | --- |
| `@match *://*/*` | 要能在任意站点嗅探视频。想只对固定几个站生效，把这一行改成对应 `@match` 即可。 |
| `@grant GM_xmlhttpRequest` | 跨源请求本地服务（绕过网页的 CORS 限制）。 |
| `@grant GM_cookie` | 读取当前站点 Cookie（含 HttpOnly），让需要登录态的站点也能拿到 1080p。 |
| `@grant unsafeWindow` | 给页面原生的 `fetch` / `XMLHttpRequest` 打补丁，捕获播放器真实请求。 |
| `@connect 127.0.0.1` / `@connect localhost` | **只**允许连本机，不连任何外部服务器。 |
| `@grant GM_registerMenuCommand` | 管理器菜单里的开关与设置项。 |

脚本不加载远程代码、不 `eval`、不把数据发给 127.0.0.1 以外的任何地址；所有网络行为都能在脚本里一行行读到。

---

## 故障排查

| 现象 | 原因 / 处理 |
| --- | --- |
| 点了「下载本页」提示「服务没启动」 | 先 `npm start` / 双击 `start.cmd`，面板能打开就说明服务活着 |
| 提示「本地服务不认识这个来源」 | 用「面板」按钮走回退路径（见上一节） |
| 列表是空的 / 只有 `<video>` 但没地址 | 先点播放，等 HLS 分片加载；再点 ⟳。有的站用 `blob:`，真实地址只在网络请求里出现，脚本已经在抓了 |
| 只找到 `.m3u8`，直存失败 | 正常：HLS 要引擎合并分片，用「面板解析」 |
| 下载下来没声音 | 1080P 以上常见音视频分离；引擎会自动追配音轨。若仍无声，把链接发到面板里看探测结果的音轨 |
| 管理器里没有「设置本地服务地址」 | 脚本更新到最新版；或手动改脚本里的 `DEFAULT_SERVICE` |

---

## 卸载

管理器里删除该脚本即可；它不会在页面留下持久数据（只在 `localhost` 存一个服务地址偏好）。
