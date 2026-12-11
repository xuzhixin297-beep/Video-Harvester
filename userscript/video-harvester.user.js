// ==UserScript==
// @name         Video Harvester · 视频抓取器
// @name:en      Video Harvester
// @namespace    https://github.com/xuzhixin297-beep/Video-Harvester
// @version      0.3.0
// @description  把网页里的视频交给本机引擎（yt-dlp + ffmpeg）下载成 1080P+ MP4。任何浏览器 + Tampermonkey/Violentmonkey 可用；引擎没开时回退到本地 Web 面板。
// @author       xuzhixin297-beep
// @license      MIT
// @homepageURL  https://github.com/xuzhixin297-beep/Video-Harvester
// @supportURL   https://github.com/xuzhixin297-beep/Video-Harvester/issues
// @downloadURL  https://raw.githubusercontent.com/xuzhixin297-beep/Video-Harvester/main/userscript/video-harvester.user.js
// @updateURL    https://raw.githubusercontent.com/xuzhixin297-beep/Video-Harvester/main/userscript/video-harvester.user.js
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_cookie
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-start
// @noframes
// ==/UserScript==

/*
 * 运行方式（重要）：
 * 本脚本不负责下载，它只是「本地引擎的第三个客户端」：
 *   1. 嗅探当前页面里的视频源（fetch / XHR / <video> / <source>）
 *   2. 读当前站点的 Cookie（能读 HttpOnly 时优先）
 *   3. POST 到 http://127.0.0.1:9527 —— 队列、yt-dlp、ffmpeg 全部在本地服务里
 * 所以和 Chrome/Edge 扩展共享同一个下载引擎、同一份配置、同一个下载目录。
 *
 * 如果浏览器把 GM_xmlhttpRequest 请求拦掉（本地服务只认扩展/面板来源），
 * 点「打开面板」即可：面板本来就是被服务认可的客户端，会在本机完成解析与下载。
 */
(function () {
  "use strict";

  const DEFAULT_SERVICE = "http://127.0.0.1:9527";
  const SCRIPT_VERSION = "0.3.0";

  /* ---------------------------------------------------------------- *
   * 纯函数区（无 DOM / 无网络副作用；Node vm 测试直接读这些）
   * ---------------------------------------------------------------- */

  /** 视频/流地址判定。blob:/data:/mediasource 都不算可下载源。 */
  function isMediaUrl(raw) {
    const url = String(raw || "").trim();
    if (!/^https?:\/\//i.test(url)) return false;
    if (/\.(mp4|m4v|webm|mkv|flv|mov|ts|m3u8|mpd)(\?|#|$)/i.test(url)) return true;
    // 有些站点把扩展名藏进 query：?format=mp4 / &type=video/mp4
    return /[?&](format|type|ext)=[^&]*(mp4|m3u8|webm|flv)/i.test(url);
  }

  /** 从地址里猜高度（仅用于展示，最终清晰度由本地引擎探测决定）。 */
  function guessHeight(raw) {
    const url = String(raw || "");
    let m = url.match(/(?:^|[^0-9])(\d{3,4})p(?:[^0-9]|$)/i);
    if (m) return Number(m[1]);
    m = url.match(/(?:^|[^0-9])(\d{3,4})[x×](\d{3,4})(?:[^0-9]|$)/i);
    if (m) return Number(m[2]);
    m = url.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360|240)(?:[^0-9]|$)/);
    if (m) return Number(m[1]);
    return null;
  }

  function heightLabel(h) {
    if (!h) return "";
    if (h >= 4320) return "8K";
    if (h >= 2160) return "4K";
    if (h >= 1440) return "2K";
    return h + "P";
  }

  /** 去重键：去掉 #fragment，保留 query（query 常决定画质）。 */
  function normUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      const u = new URL(s);
      u.hash = "";
      return u.toString();
    } catch {
      return s.split("#")[0];
    }
  }

  function fileNameFor(raw, fallbackTitle) {
    const title = String(fallbackTitle || "video").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 80) || "video";
    try {
      const u = new URL(raw);
      const base = decodeURIComponent((u.pathname.split("/").pop() || "").trim());
      const ext = (base.match(/\.([a-z0-9]{2,5})$/i) || [])[1];
      if (ext) return base.replace(/\.[a-z0-9]{2,5}$/i, "") + "." + ext.toLowerCase();
    } catch {
      /* 走兜底 */
    }
    return title + ".mp4";
  }

  /** GM_cookie 返回的 [{name,value}] → "a=1; b=2"；也接受 document.cookie 字符串。 */
  function buildCookieHeader(list) {
    if (!list) return "";
    if (typeof list === "string") {
      return list
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .join("; ");
    }
    if (!Array.isArray(list)) return "";
    const seen = new Set();
    const parts = [];
    for (const c of list) {
      const name = c && c.name;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      parts.push(name + "=" + (c.value == null ? "" : String(c.value)));
    }
    return parts.join("; ");
  }

  /** 「下载本页」的请求体，字段与 Web 面板 /api/download 完全一致。 */
  function buildEnqueueBody(input) {
    const pageUrl = String(input.pageUrl || "").trim();
    const body = {
      url: pageUrl,
      title: String(input.title || "").trim() || undefined,
      webpageUrl: pageUrl,
      referer: String(input.referer || pageUrl),
      headers: input.headers || {},
      cookies: String(input.cookies || ""),
    };
    const h = Number(input.maxHeight);
    if (h > 0) body.maxHeight = h;
    return body;
  }

  /* ---------------------------------------------------------------- *
   * 网络层：GM_xmlhttpRequest 优先（跨源、无 CORS 预检），其次 fetch
   * ---------------------------------------------------------------- */

  function gmAvailable() {
    return typeof GM_xmlhttpRequest === "function";
  }

  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      try {
        GM_xmlhttpRequest({
          method: opts.method || "GET",
          url: opts.url,
          headers: opts.headers || {},
          data: opts.data,
          timeout: opts.timeout || 30000,
          onload: (res) => resolve({ status: res.status || 0, text: res.responseText || "" }),
          onerror: () => reject(new Error("本地服务连不上（服务没启动？或浏览器拦了跨源请求）")),
          ontimeout: () => reject(new Error("本地服务响应超时")),
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function fetchRequest(opts) {
    // 浏览器里用 AbortController 做超时；Node 测试环境没有它就退化为不带 signal
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeout || 30000) : null;
    return fetch(opts.url, {
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.data,
      signal: ctrl ? ctrl.signal : undefined,
      credentials: "omit",
    })
      .then(async (res) => ({ status: res.status, text: await res.text() }))
      .finally(() => clearTimeout(timer));
  }

  function serviceUrl() {
    if (typeof GM_getValue === "function") {
      try {
        const v = GM_getValue("vh:service", "");
        if (v) return String(v).replace(/\/+$/, "");
      } catch {
        /* ignore */
      }
    }
    try {
      const v = localStorage.getItem("vh:service");
      if (v) return String(v).replace(/\/+$/, "");
    } catch {
      /* ignore */
    }
    return DEFAULT_SERVICE;
  }

  function setServiceUrl(url) {
    const clean = String(url || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^\s]+$/i.test(clean)) return false;
    try {
      if (typeof GM_setValue === "function") GM_setValue("vh:service", clean);
      localStorage.setItem("vh:service", clean);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 调本地服务。返回 { ok, status, data }；非 2xx 时 data.error 是给人看的中文原因。
   * 无需 Cookie 的只读接口（/api/health）与写接口都用它。
   */
  async function api(path, options) {
    const method = (options && options.method) || "GET";
    const body = options && options.body;
    const headers = Object.assign({ Accept: "application/json" }, (options && options.headers) || {});
    let data;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      data = JSON.stringify(body);
    }
    const url = serviceUrl() + path;
    let res;
    try {
      res = gmAvailable()
        ? await gmRequest({ method, url, headers, data, timeout: (options && options.timeout) || 30000 })
        : await fetchRequest({ method, url, headers, data, timeout: (options && options.timeout) || 30000 });
    } catch (err) {
      return { ok: false, status: 0, data: { error: (err && err.message) || "网络错误" } };
    }
    let parsed = null;
    try {
      parsed = res.text ? JSON.parse(res.text) : null;
    } catch {
      parsed = { error: String(res.text || "").slice(0, 200) };
    }
    const ok = res.status >= 200 && res.status < 300;
    if (ok) return { ok: true, status: res.status, data: parsed };

    const base = (parsed && (parsed.error || parsed.message)) || "请求失败";
    let hint = "";
    if (res.status === 403) hint = "（本地服务不认识这个来源，点「打开面板」改走面板下载）";
    else if (res.status === 415) hint = "（请求体不是 JSON）";
    else if (res.status === 413) hint = "（请求体过大）";
    else if (res.status === 429) hint = "（请求太频繁，等几秒再试）";
    else if (res.status === 0) hint = "（连接被拦截或服务未启动）";
    return { ok: false, status: res.status, data: { error: base + hint } };
  }

  function getHealth() {
    return api("/api/health", { timeout: 8000 });
  }

  function enqueueDownload(input) {
    const body = buildEnqueueBody(input);
    return api("/api/download", { method: "POST", body, timeout: 120000 });
  }

  /** 把任意视频页/直链交给本地 Web 面板去解析（面板是服务认可的客户端）。 */
  function openPanel(url) {
    const target = serviceUrl() + "/?url=" + encodeURIComponent(String(url || ""));
    try {
      const w = window.open(target, "_blank", "noopener,noreferrer");
      if (!w) location.href = target;
    } catch {
      location.href = target;
    }
  }

  /* ---------------------------------------------------------------- *
   * 页面侧：Cookie 读取、视频嗅探、DOM 扫描
   * ---------------------------------------------------------------- */

  async function readCookies() {
    // 优先 GM_cookie：能读到 HttpOnly 的会话 Cookie（bilibili SESSDATA 就是 HttpOnly）
    if (typeof GM_cookie === "object" && GM_cookie && typeof GM_cookie.list === "function") {
      const cookie = await new Promise((resolve) => {
        try {
          const ret = GM_cookie.list({ url: location.href }, (list, err) => {
            if (err || !Array.isArray(list)) resolve([]);
            else resolve(list);
          });
          // 某些实现返回 Promise
          if (ret && typeof ret.then === "function") ret.then((l) => resolve(Array.isArray(l) ? l : []), () => resolve([]));
        } catch {
          resolve([]);
        }
      });
      if (cookie.length) return buildCookieHeader(cookie);
    }
    try {
      return buildCookieHeader(document.cookie || "");
    } catch {
      return "";
    }
  }

  function pageTitle() {
    const raw = (document.title || "").replace(/\s+/g, " ").trim();
    return raw.slice(0, 120);
  }

  /** 给页面窗口打补丁，记录一切像视频的请求地址。 */
  function installSniffer(win, onUrl) {
    if (!win) return () => {};
    const seen = new WeakSet();
    const hooked = [];

    function report(u) {
      try {
        if (isMediaUrl(u)) onUrl(String(u));
      } catch {
        /* 嗅探失败不影响页面 */
      }
    }

    const nativeFetch = win.fetch;
    if (typeof nativeFetch === "function" && !nativeFetch.__vhPatched) {
      const patched = function (input, init) {
        try {
          const u = typeof input === "string" ? input : input && input.url;
          if (u) report(u);
        } catch {
          /* ignore */
        }
        return nativeFetch.apply(this, arguments);
      };
      patched.__vhPatched = true;
      try {
        win.fetch = patched;
        hooked.push(() => (win.fetch = nativeFetch));
      } catch {
        /* ignore */
      }
    }

    const XHR = win.XMLHttpRequest;
    if (XHR && XHR.prototype && typeof XHR.prototype.open === "function" && !XHR.prototype.open.__vhPatched) {
      const nativeOpen = XHR.prototype.open;
      const openPatched = function (method, url) {
        report(url);
        return nativeOpen.apply(this, arguments);
      };
      openPatched.__vhPatched = true;
      try {
        XHR.prototype.open = openPatched;
        hooked.push(() => (XHR.prototype.open = nativeOpen));
      } catch {
        /* ignore */
      }
    }

    return () => hooked.forEach((fn) => fn());
  }

  /** 扫 <video>/<source>，拿当前真实播放地址。 */
  function scanDom(doc) {
    const out = [];
    const push = (url, via) => {
      const u = String(url || "").trim();
      if (!u || /^(blob|data|mediasource):/i.test(u)) return;
      out.push({ url: u, via });
    };
    try {
      for (const v of Array.from(doc.querySelectorAll("video"))) {
        push(v.currentSrc || v.src, "video");
        const attr = v.getAttribute("src");
        if (attr) push(new URL(attr, doc.baseURI).toString(), "video@src");
        if (v.currentSrc || v.src) push(v.poster, "poster");
      }
      for (const s of Array.from(doc.querySelectorAll("video source, source[type^='video/']"))) {
        push(s.getAttribute("src") ? new URL(s.getAttribute("src"), doc.baseURI).toString() : "", "source");
      }
    } catch {
      /* 某些站点会重写 DOM 导致 querySelector 抛错，忽略 */
    }
    return out;
  }

  /* ---------------------------------------------------------------- *
   * UI（Shadow DOM，暗色玻璃风格，和本地面板同一套语言）
   * ---------------------------------------------------------------- */

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
    .pill {
      position: fixed; right: 18px; bottom: 18px; z-index: 2147483647;
      width: 46px; height: 46px; border-radius: 999px; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      background: linear-gradient(145deg, #1f6feb, #7c3aed);
      box-shadow: 0 8px 24px rgba(0,0,0,.45);
      color: #fff; font-size: 20px; border: none; padding: 0;
      transition: transform .15s ease, opacity .15s ease; opacity: .92;
    }
    .pill:hover { transform: translateY(-2px); opacity: 1; }
    .pill .count {
      position: absolute; top: -4px; right: -4px; min-width: 18px; height: 18px;
      border-radius: 9px; background: #f97316; color: #0d1117;
      font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; padding: 0 4px;
    }
    .panel {
      position: fixed; right: 18px; bottom: 74px; z-index: 2147483647;
      width: min(384px, calc(100vw - 24px)); max-height: min(72vh, 560px);
      display: flex; flex-direction: column; overflow: hidden;
      background: rgba(13, 17, 23, .96); color: #e6edf3;
      border: 1px solid rgba(255,255,255,.1); border-radius: 14px;
      box-shadow: 0 18px 48px rgba(0,0,0,.55);
      backdrop-filter: blur(14px);
      font-size: 13px; line-height: 1.45;
    }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid rgba(255,255,255,.08); }
    .logo { font-size: 15px; }
    .title { font-weight: 600; font-size: 13px; }
    .title small { color: #8b949e; font-weight: 400; margin-left: 4px; }
    .spacer { flex: 1; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #d29922; flex: 0 0 auto; }
    .dot.ok { background: #3fb950; box-shadow: 0 0 8px rgba(63,185,80,.7); }
    .dot.bad { background: #f85149; }
    .status-text { color: #8b949e; font-size: 11px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .icon-btn { background: transparent; border: 0; color: #8b949e; cursor: pointer; font-size: 14px; padding: 4px 6px; border-radius: 6px; }
    .icon-btn:hover { color: #e6edf3; background: rgba(255,255,255,.08); }
    .list { overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
    .empty { color: #8b949e; padding: 16px 12px; text-align: center; font-size: 12px; line-height: 1.7; }
    .item { border: 1px solid rgba(255,255,255,.07); border-radius: 10px; padding: 8px 10px; background: rgba(255,255,255,.03); }
    .item-top { display: flex; align-items: center; gap: 6px; margin-bottom: 2px; }
    .kind { font-size: 11px; color: #e6edf3; background: rgba(124,58,237,.22); border: 1px solid rgba(124,58,237,.4); border-radius: 5px; padding: 0 5px; flex: 0 0 auto; }
    .item-title { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .url { color: #8b949e; font-size: 11px; word-break: break-all; margin: 3px 0 6px; max-height: 30px; overflow: hidden; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; }
    .btn { border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.06); color: #e6edf3; border-radius: 7px; padding: 4px 9px; font-size: 11.5px; cursor: pointer; }
    .btn:hover { background: rgba(255,255,255,.12); }
    .btn.primary { background: #1f6feb; border-color: #1f6feb; color: #fff; font-weight: 600; }
    .btn.primary:hover { background: #2f81f7; }
    .btn:disabled { opacity: .45; cursor: not-allowed; }
    .foot { border-top: 1px solid rgba(255,255,255,.08); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
    .foot-row { display: flex; gap: 6px; align-items: center; }
    .foot-row .btn.primary { flex: 1; padding: 7px 10px; font-size: 12.5px; }
    select { background: #161b22; color: #e6edf3; border: 1px solid rgba(255,255,255,.14); border-radius: 7px; padding: 5px 6px; font-size: 12px; }
    .toast { margin: 0 10px 10px; padding: 8px 10px; border-radius: 8px; font-size: 12px; line-height: 1.5; }
    .toast.info { background: rgba(31,111,235,.16); border: 1px solid rgba(31,111,235,.35); }
    .toast.err { background: rgba(248,81,73,.14); border: 1px solid rgba(248,81,73,.4); }
    .toast.ok { background: rgba(63,185,80,.14); border: 1px solid rgba(63,185,80,.4); }
    .hint { color: #8b949e; font-size: 11px; }
    @media (max-width: 480px) { .panel { right: 8px; left: 8px; width: auto; bottom: 68px; } .pill { right: 12px; bottom: 12px; } }
  `;

  function boot() {
    const host = document.createElement("div");
    host.id = "vh-us-root";
    host.dataset.vhUs = SCRIPT_VERSION;
    host.style.cssText = "all:initial;position:fixed;inset:auto 0 0 auto;z-index:2147483647;";
    // 给页面留一个可检测的标记：自检页 / 排障时用它确认脚本真的注入了
    try {
      document.documentElement.setAttribute("data-vh-us", SCRIPT_VERSION);
      console.info(`[Video Harvester] userscript v${SCRIPT_VERSION} 已注入`);
    } catch {}
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = CSS;
    root.appendChild(style);

    const pill = document.createElement("button");
    pill.className = "pill";
    pill.type = "button";
    pill.title = "Video Harvester（Alt+Shift+V）";
    pill.textContent = "🎣";
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = "0";
    count.style.display = "none";
    pill.appendChild(count);

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.style.display = "none";
    panel.innerHTML = `
      <div class="head">
        <span class="logo">🎣</span>
        <span class="title">Video Harvester <small>v${SCRIPT_VERSION}</small></span>
        <span class="spacer"></span>
        <span class="dot" data-status></span>
        <span class="status-text" data-status-text>检查本地服务…</span>
        <button class="icon-btn" data-close title="收起">✕</button>
      </div>
      <div class="list" data-list></div>
      <div class="foot">
        <div class="foot-row">
          <select data-quality title="下载清晰度">
            <option value="0">最高画质</option>
            <option value="1080" selected>1080P</option>
            <option value="720">720P</option>
            <option value="480">480P</option>
          </select>
          <button class="btn primary" data-download>下载本页 1080P</button>
          <button class="btn" data-panel title="用本地 Web 面板解析本页（带 Cookie 更稳）">面板</button>
        </div>
        <div class="foot-row">
          <span class="hint" data-hint>引擎离线时先启动本地服务</span>
          <span class="spacer"></span>
          <button class="icon-btn" data-refresh title="重新扫描">⟳</button>
        </div>
      </div>
      <div class="toast" data-toast style="display:none"></div>
    `;

    root.appendChild(pill);
    root.appendChild(panel);

    // 挂到页面：先藏起来，避免污染站点布局
    host.style.display = "none";
    (document.body || document.documentElement).appendChild(host);

    const $ = (sel) => panel.querySelector(sel);
    const listEl = $("[data-list]");
    const statusDot = $("[data-status]");
    const statusText = $("[data-status-text]");
    const qualitySel = $("[data-quality]");
    const downloadBtn = $("[data-download]");
    const toastEl = $("[data-toast]");
    const hintEl = $("[data-hint]");

    const state = {
      items: new Map(), // normUrl -> { url, via, height, title }
      pageUrl: location.href,
      title: pageTitle(),
      health: null,
      open: false,
      busy: false,
      toastTimer: 0,
    };

    function toast(message, tone) {
      toastEl.textContent = String(message || "");
      toastEl.className = "toast " + (tone || "info");
      toastEl.style.display = "block";
      clearTimeout(state.toastTimer);
      state.toastTimer = setTimeout(() => (toastEl.style.display = "none"), tone === "err" ? 9000 : 5000);
    }

    function setStatus(online, text) {
      statusDot.className = "dot" + (online === true ? " ok" : online === false ? " bad" : "");
      statusText.textContent = text || (online ? "引擎在线" : "引擎离线");
      statusText.title = statusText.textContent;
      downloadBtn.disabled = online === false;
    }

    async function refreshHealth() {
      const r = await getHealth();
      if (!r.ok) {
        state.health = null;
        setStatus(false, r.status === 0 ? "服务没启动" : "服务异常");
        hintEl.textContent = "本地服务不可用：先运行 start.cmd";
        return;
      }
      state.health = r.data;
      const engines = r.data && r.data.ok ? "引擎就绪" : "引擎缺依赖";
      setStatus(Boolean(r.data && r.data.ok), engines);
      hintEl.textContent = "下载走本地 yt-dlp + ffmpeg，不经过任何第三方";
    }

    function addItem(url, via, extraTitle) {
      const key = normUrl(url);
      if (!key) return false;
      if (!/^https?:\/\//i.test(key)) return false;
      if (state.items.has(key)) return false;
      // 排除纯图片（poster 兜底场景）
      if (/\.(jpe?g|png|webp|gif|svg|avif)(\?|$)/i.test(key)) return false;
      state.items.set(key, {
        url: key,
        via: via || "media",
        height: guessHeight(key),
        title: extraTitle || "",
      });
      return true;
    }

    function refreshItems() {
      let changed = false;
      if (location.href !== state.pageUrl) {
        state.pageUrl = location.href;
        state.items.clear();
        changed = true;
      }
      for (const hit of scanDom(document)) {
        if (addItem(hit.url, hit.via)) changed = true;
      }
      if (changed) renderItems();
    }

    function renderItems() {
      const items = Array.from(state.items.values());
      count.textContent = String(items.length);
      count.style.display = items.length ? "block" : "none";
      pill.style.display = "flex";
      const frag = document.createDocumentFragment();
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "还没发现视频。等播放器出画面后再点 ⟳；有些站点只在播放时暴露真实地址。";
        frag.appendChild(empty);
      } else {
        for (const it of items) {
          const box = document.createElement("div");
          box.className = "item";

          const top = document.createElement("div");
          top.className = "item-top";
          const kind = document.createElement("span");
          kind.className = "kind";
          const isHls = /\.m3u8(\?|$)/i.test(it.url);
          kind.textContent = isHls ? "HLS" : "MP4";
          const title = document.createElement("span");
          title.className = "item-title";
          title.textContent = (it.title || fileNameFor(it.url, "视频源")) + (it.height ? " · " + heightLabel(it.height) : "");
          title.title = it.url;
          top.appendChild(kind);
          top.appendChild(title);
          box.appendChild(top);

          const urlLine = document.createElement("div");
          urlLine.className = "url";
          urlLine.textContent = it.url;
          box.appendChild(urlLine);

          const row = document.createElement("div");
          row.className = "row";
          const copy = makeBtn("复制", () => copyText(it.url));
          const panelBtn = makeBtn("面板解析", () => openPanel(it.url));
          const save = makeBtn("直存", () => directSave(it.url));
          row.appendChild(copy);
          row.appendChild(panelBtn);
          row.appendChild(save);
          box.appendChild(row);
          frag.appendChild(box);
        }
      }
      listEl.replaceChildren(frag);
    }

    function makeBtn(label, onClick) {
      const b = document.createElement("button");
      b.className = "btn";
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          onClick();
        } catch (err) {
          toast(String(err && err.message ? err.message : err), "err");
        }
      });
      return b;
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        toast("已复制链接", "ok");
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          toast("已复制链接", "ok");
        } catch {
          toast("复制失败，请手动选中地址", "err");
        }
        ta.remove();
      }
    }

    function directSave(url) {
      if (/\.m3u8(\?|$)/i.test(url)) {
        toast("HLS 不能直接存，请点「面板解析」交给本地引擎合并", "info");
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = fileNameFor(url, state.title);
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast("已交给浏览器下载（跨站源可能需要 Cookies，失败就换「面板解析」）", "info");
    }

    async function downloadPage() {
      if (state.busy) return;
      state.busy = true;
      downloadBtn.disabled = true;
      const label = downloadBtn.textContent;
      downloadBtn.textContent = "提交中…";
      try {
        const cookies = await readCookies();
        const maxHeight = Number(qualitySel.value) || 0;
        const r = await enqueueDownload({
          pageUrl: location.href,
          referer: location.href,
          title: state.title,
          maxHeight,
          cookies,
          headers: {},
        });
        if (!r.ok) {
          toast((r.data && r.data.error) || "入队失败", "err");
          return;
        }
        const jobId = r.data && r.data.job && r.data.job.id ? r.data.job.id : "";
        toast("已加入本地队列" + (jobId ? "（" + jobId + "）" : "") + "，点「面板」看进度", "ok");
      } catch (err) {
        toast(String(err && err.message ? err.message : err), "err");
      } finally {
        state.busy = false;
        downloadBtn.disabled = false;
        downloadBtn.textContent = label;
      }
    }

    function togglePanel(force) {
      state.open = force === undefined ? !state.open : Boolean(force);
      panel.style.display = state.open ? "flex" : "none";
      if (state.open) {
        refreshItems();
        refreshHealth();
      }
    }

    pill.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
    $("[data-close]").addEventListener("click", () => togglePanel(false));
    $("[data-refresh]").addEventListener("click", () => {
      refreshItems();
      refreshHealth();
    });
    $("[data-panel]").addEventListener("click", () => openPanel(location.href));
    $("[data-download]").addEventListener("click", downloadPage);
    qualitySel.addEventListener("change", () => {
      downloadBtn.textContent = "下载本页 " + (qualitySel.value === "0" ? "最高画质" : qualitySel.value + "P");
    });
    panel.addEventListener("click", (e) => e.stopPropagation());

    // 键盘：Alt+Shift+V 开合
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.altKey && e.shiftKey && (e.key === "V" || e.key === "v")) {
          e.preventDefault();
          togglePanel();
        }
      },
      true
    );

    if (typeof GM_registerMenuCommand === "function") {
      try {
        GM_registerMenuCommand("Video Harvester：开合面板", () => togglePanel());
        GM_registerMenuCommand("Video Harvester：设置本地服务地址", () => {
          const cur = serviceUrl();
          const next = window.prompt("本地服务地址（默认 " + DEFAULT_SERVICE + "）", cur);
          if (next && setServiceUrl(next)) toast("已保存：" + next, "ok");
        });
      } catch {
        /* ignore */
      }
    }

    // 嗅探：接到地址就记下来（面板没打开也记，打开即见）
    const snifferTarget = typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;
    installSniffer(snifferTarget, (url) => {
      if (addItem(url, "sniff")) {
        renderItems();
        if (state.open) toast("发现新的视频源", "info");
      }
    });

    // 首屏与周期扫描
    const startScan = () => {
      refreshItems();
      renderItems();
      setInterval(refreshItems, 2500);
      host.style.display = "block";
      refreshHealth();
      setInterval(() => {
        if (state.open) refreshHealth();
      }, 15000);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startScan, { once: true });
    else startScan();
  }

  /* ---------------------------------------------------------------- *
   * 入口：浏览器里 boot()；Node 测试环境只暴露纯函数
   * ---------------------------------------------------------------- */

  const exposed = {
    isMediaUrl,
    guessHeight,
    heightLabel,
    normUrl,
    fileNameFor,
    buildCookieHeader,
    buildEnqueueBody,
    api,
    serviceUrl,
    setServiceUrl,
    buildEnqueuePayload: buildEnqueueBody,
    scriptVersion: SCRIPT_VERSION,
  };

  if (typeof document === "undefined" || !document.documentElement) {
    // 供 tests/userscript.test.mjs 在 Node 里加载
    globalThis.__VH_US__ = exposed;
    return;
  }

  // @noframes 已经挡住 iframe，这里再兜一层
  if (window.top !== window.self) return;

  const run = () => {
    try {
      boot();
    } catch (err) {
      console.error("[Video Harvester] 启动失败", err);
    }
  };
  if (document.documentElement) run();
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true });
})();
