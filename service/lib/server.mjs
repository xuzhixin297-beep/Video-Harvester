import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { probe, writeCookieFile } from "./ytdlp.mjs";
import {
  parseMaxHeight,
  recommendedOptions,
  finalizeProbe,
} from "./formats.mjs";
import { binaryVersions, ensureBinaries, resolveFfmpeg, resolveYtDlp } from "./binaries.mjs";
import { loadConfig, writeLocalConfig, isWritableDir, WEB_DIST, ROOT, ensureDir } from "./config.mjs";
import { humanizeError } from "./queue.mjs";
import {
  RateLimiter,
  applySecurityHeaders,
  checkOpenTarget,
  hostAllowed,
  originAllowed,
  sanitizeCookieHeader,
  sanitizeHeaders,
  sanitizeProxy,
  sanitizeReferer,
  validateDownloadDir,
  validateTargetUrl,
  PANEL_CSP,
} from "./security.mjs";

const EXTENSION_NOTES = {
  "localhost": "本地面板",
  "video-harvester": "Video Harvester 扩展",
};

// 版本号只有一个来源：根 package.json，改版本时不需要再手动同步服务端。
const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

function applyCors(req, res, cfg) {
  // 只有当来源是本面板或本扩展时才回 CORS 头；网页拿不到响应，也就读不走数据
  const origin = req.headers.origin;
  if (!origin || !originAllowed(origin, cfg)) return;
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("vary", "origin");
  res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type");
  res.setHeader("access-control-max-age", "86400");
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  applySecurityHeaders(res, { api: true });
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let oversized = false;
    const chunks = [];
    req.on("data", (c) => {
      if (oversized) return;
      size += c.length;
      if (size > limit) {
        oversized = true;
        const err = new Error("请求体过大");
        err.statusCode = 413;
        reject(err);
        req.pause(); // 不再收数据，交给上层回 413 后断开
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { if (!oversized) resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not object");
    return value;
  } catch {
    const err = new Error("请求体不是合法 JSON 对象");
    err.statusCode = 400;
    throw err;
  }
}

const PROBE_CACHE_MAX = 50;
const PROBE_CACHE_TTL = 30 * 60 * 1000;

function trimProbeCache(cache) {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.at > PROBE_CACHE_TTL) cache.delete(key);
  }
  while (cache.size > PROBE_CACHE_MAX) {
    cache.delete(cache.keys().next().value);
  }
}

/** 进程被强杀时可能残留带 Cookie 的临时文件，启动时清掉 6 小时前的 */
function cleanupStaleCookieFiles(cfg, log = () => {}) {
  try {
    const dir = path.join(cfg.downloadDir, ".parts");
    if (!fs.existsSync(dir)) return;
    const cutoff = Date.now() - 6 * 3600_000;
    for (const name of fs.readdirSync(dir)) {
      if (!/^cookies-.*\.txt$/.test(name)) continue;
      const full = path.join(dir, name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {}
    }
  } catch (err) {
    log(`清理过期 Cookie 临时文件失败：${err.message}`);
  }
}

function parseMultipart(text, boundary) {
  const out = {};
  const parts = text.split(`--${boundary}`);
  for (const part of parts) {
    const m = part.match(/name="([^"]+)"(?:; filename="([^"]*)")?\r?\n(?:[^\r\n]*\r?\n)*\r?\n([\s\S]*?)\r?\n$/);
    if (m) out[m[1]] = m[3];
  }
  return out;
}

function nowMs() {
  return Date.now();
}

/**
 * 启动 HTTP 服务。
 * 返回 { server, queue, cfg, url }
 */
export async function createServer({ overrides = {}, log = () => {} } = {}) {
  const cfg = loadConfig(overrides);
  ensureDir(cfg.downloadDir);

  const { DownloadQueue } = await import("./queue.mjs");
  const queue = new DownloadQueue(cfg, { log });

  const probeLimiter = new RateLimiter({ limit: 20, windowMs: 60_000 });
  const writeLimiter = new RateLimiter({ limit: 120, windowMs: 60_000 });
  cleanupStaleCookieFiles(cfg, log);
  log("安全边界：只接受本机 Host；带 Origin 的请求必须是本面板或本扩展；写接口要求 application/json。");
  if (cfg.host && !["127.0.0.1", "localhost", "::1"].includes(String(cfg.host))) {
    log(`⚠ 当前监听 ${cfg.host}（非回环），同网段的设备可能访问到面板，请确认这是你想要的。`);
  }

  // SSE 客户端
  const sseClients = new Set();
  const send = (res, event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const broadcast = (event, data) => {
    for (const res of sseClients) {
      try { send(res, event, data); } catch { sseClients.delete(res); }
    }
  };
  queue.on("job:created", (job) => broadcast("job", job));
  queue.on("job:updated", (job) => broadcast("job", job));
  queue.on("job:finished", (job) => broadcast("job", job));
  queue.on("job:removed", ({ id }) => broadcast("removed", { id }));

  const probeCache = new Map();

  const api = async (req, res, url) => {
    const route = url.pathname.replace(/^\/api/, "") || "/";
    const method = req.method || "GET";

    // 写操作必须 application/json：网页的跨站 simple request 发不出这个类型，
    // 一旦带它就会触发 preflight，而 preflight 已被 Origin 白名单挡掉。
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const ct = String(req.headers["content-type"] || "");
      if (!/^application\/json\b/i.test(ct)) {
        return json(res, 415, { error: "写接口只接受 application/json" });
      }
      if (!writeLimiter.take(req.socket?.remoteAddress || "local")) {
        return json(res, 429, { error: "操作太频繁，请稍后再试" });
      }
    }

    if (route === "/health" && method === "GET") {
      const versions = await binaryVersions();
      return json(res, 200, {
        ok: Boolean(versions.ytdlp && versions.ffmpeg),
        app: "video-harvester",
        version: APP_VERSION,
        versions,
        paths: {
          downloadDir: cfg.downloadDir,
          downloadDirWritable: isWritableDir(cfg.downloadDir),
          ffmpeg: resolveFfmpeg().ffmpeg,
          ytdlp: resolveYtDlp(),
        },
        config: {
          port: cfg.port,
          concurrency: cfg.concurrency,
          defaultMaxHeight: cfg.defaultMaxHeight,
          networkProxy: cfg.networkProxy,
        },
        time: nowMs(),
      });
    }

    // 读取或修改本机配置（config.local.json）
    if (route === "/config" && method === "GET") {
      return json(res, 200, cfg);
    }
    if (route === "/config" && method === "POST") {
      const body = await readJson(req);
      const allowed = ["downloadDir", "defaultMaxHeight", "concurrency", "networkProxy", "container", "preferCodec"];
      const patch = {};
      for (const key of allowed) if (key in body) patch[key] = body[key];
      if (patch.concurrency) patch.concurrency = Math.max(1, Math.min(8, Number(patch.concurrency)));
      if (patch.defaultMaxHeight) patch.defaultMaxHeight = parseMaxHeight(patch.defaultMaxHeight, 1080);
      if (patch.container !== undefined && !["mp4", "mkv", "webm"].includes(patch.container)) {
        return json(res, 400, { error: "容器只支持 mp4 / mkv / webm" });
      }
      if (patch.networkProxy !== undefined) {
        try {
          patch.networkProxy = sanitizeProxy(patch.networkProxy);
        } catch (err) {
          return json(res, 400, { error: err.message });
        }
      }
      if (patch.downloadDir !== undefined) {
        const dirCheck = validateDownloadDir(patch.downloadDir, cfg);
        if (!dirCheck.ok) return json(res, 400, { error: dirCheck.error });
        if (!isWritableDir(dirCheck.path)) return json(res, 400, { error: `目录不可写：${dirCheck.path}` });
        const old = cfg.downloadDir;
        patch.downloadDir = dirCheck.path;
        cfg.downloadDir = dirCheck.path;
        ensureDir(cfg.downloadDir);
        log(`下载目录：${old} → ${cfg.downloadDir}`);
      }
      writeLocalConfig(patch);
      return json(res, 200, { ok: true, patch });
    }

    // 解析视频信息
    if (route === "/probe" && method === "POST") {
      const body = await readJson(req);
      const checked = validateTargetUrl(body.url);
      if (!checked.ok) return json(res, 400, { error: checked.error });
      if (!probeLimiter.take(req.socket?.remoteAddress || "local")) {
        return json(res, 429, { error: "探测太频繁，歇一分钟再试" });
      }
      const target = checked.href;
      const referer = sanitizeReferer(body.referer);
      const headers = sanitizeHeaders(body.headers);
      const cookies = sanitizeCookieHeader(body.cookies);
      let cookieFile = null;
      const tmpDir = path.join(cfg.downloadDir, ".parts");
      try {
        if (cookies) cookieFile = writeCookieFile(tmpDir, cookies, new URL(target).hostname);
      } catch {}
      try {
        const info = await probe(target, { cfg, cookieFile, referer, headers, log });
        const shaped = finalizeProbe(info);
        const payload = {
          ok: true,
          engine: info.engine,
          url: target,
          title: info.title,
          thumbnail: info.thumbnail,
          duration: info.duration,
          uploader: info.uploader,
          webpageUrl: info.webpage_url || target,
          extractor: info.extractor,
          isLive: info.is_live,
          formats: shaped.formats,
          audio: shaped.audio,
          mediaUrl: info.mediaUrl || null,
          candidates: Array.isArray(info.candidates) ? info.candidates : [],
          recommended: recommendedOptions(info, { maxHeight: cfg.defaultMaxHeight }),
          defaultMaxHeight: cfg.defaultMaxHeight,
        };
        // 播放页解析结果不缓存：同一个 URL 切集后页面内容会变，缓存会一直回放上一集
        if (info.engine !== "page-hls") {
          probeCache.set(target, { at: Date.now(), payload });
          trimProbeCache(probeCache);
        }
        return json(res, 200, payload);
      } catch (err) {
        const hint = /Unsupported URL|could not find any|Unable to extract/i.test(String(err?.message))
          ? "yt-dlp 不认识这个页面。请在浏览器里用扩展的“发到面板”把页面里真正的视频流地址一起带过来。"
          : humanizeError(err?.message || String(err));
        return json(res, 422, { error: hint, raw: String(err?.message || err) });
      } finally {
        if (cookieFile) { try { fs.unlinkSync(cookieFile); } catch {} }
      }
    }

    // 元数据缓存（面板返回时快速恢复）
    if (route === "/probe-cache" && method === "GET") {
      const target = url.searchParams.get("url") || "";
      const hit = probeCache.get(target);
      return json(res, hit ? 200 : 404, hit ? hit.payload : { error: "no cache" });
    }

    // 新建下载
    if (route === "/download" && method === "POST") {
      const body = await readJson(req);
      const checked = validateTargetUrl(body.url);
      if (!checked.ok) return json(res, 400, { error: checked.error });
      const job = queue.enqueue({
        url: checked.href,
        title: String(body.title || "").slice(0, 300),
        thumbnail: sanitizeReferer(body.thumbnail) || null,
        webpageUrl: sanitizeReferer(body.webpageUrl) || null,
        maxHeight: body.maxHeight === null ? null : parseMaxHeight(body.maxHeight, cfg.defaultMaxHeight),
        formatId: body.formatId ? String(body.formatId).replace(/[\r\n\u0000]/g, "").slice(0, 300) : null,
        mergeAudio: body.mergeAudio === true,
        referer: sanitizeReferer(body.referer),
        headers: sanitizeHeaders(body.headers),
        cookies: sanitizeCookieHeader(body.cookies),
      });
      return json(res, 200, { ok: true, job });
    }

    if (route === "/jobs" && method === "GET") {
      return json(res, 200, { jobs: queue.list(), stats: queue.stats() });
    }
    if (route === "/jobs/clear" && method === "POST") {
      const body = await readJson(req);
      if (body.finishedOnly === false) {
        for (const job of queue.list()) queue.remove(job.id);
      } else {
        queue.clearFinished();
      }
      return json(res, 200, { ok: true, jobs: queue.list() });
    }
    const jobMatch = route.match(/^\/jobs\/([^/]+)(?:\/(cancel|retry|open|reveal))?$/);
    if (jobMatch) {
      const [, id, action] = jobMatch;
      if (!action && method === "DELETE") {
        return json(res, 200, { ok: queue.remove(id) });
      }
      if (action === "cancel" && method === "POST") {
        return json(res, 200, { ok: true, job: queue.cancel(id) });
      }
      if (action === "retry" && method === "POST") {
        return json(res, 200, { ok: true, job: queue.retry(id) });
      }
      if (action === "open" && method === "POST") {
        const job = queue.get(id);
        if (!job?.filePath) return json(res, 404, { error: "文件还不存在" });
        const check = checkOpenTarget(cfg.downloadDir, job.filePath);
        if (!check.ok) return json(res, 403, { error: check.error });
        return json(res, 200, await openPath(check.path));
      }
      if (action === "reveal" && method === "POST") {
        const job = queue.get(id);
        const target = job?.filePath ? path.dirname(job.filePath) : cfg.downloadDir;
        const check = checkOpenTarget(cfg.downloadDir, target);
        if (!check.ok) return json(res, 403, { error: check.error });
        return json(res, 200, await openPath(check.path));
      }
      const job = queue.get(id);
      return json(res, job ? 200 : 404, job ? { job } : { error: "任务不存在" });
    }

    if (route === "/open-dir" && method === "POST") {
      const check = checkOpenTarget(cfg.downloadDir, cfg.downloadDir);
      if (!check.ok) return json(res, 403, { error: check.error });
      return json(res, 200, await openPath(check.path));
    }

    // 队列控制
    if (route === "/queue/pause" && method === "POST") {
      queue.paused = true;
      return json(res, 200, { ok: true, paused: true });
    }
    if (route === "/queue/resume" && method === "POST") {
      queue.paused = false;
      queue.pump();
      return json(res, 200, { ok: true, paused: false });
    }

    // 扩展发现：返回面板地址与版本
    if (route === "/hello" && method === "GET") {
      return json(res, 200, {
        ok: true,
        name: "Video Harvester",
        version: APP_VERSION,
        panel: `http://${cfg.host}:${cfg.port}/`,
        accept: ["/api/probe", "/api/download"],
      });
    }

    // SSE 实时事件
    if (route === "/events" && method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write("retry: 3000\n\n");
      send(res, "hello", { time: nowMs(), stats: queue.stats() });
      for (const job of queue.list()) send(res, "job", job);
      sseClients.add(res);
      const ping = setInterval(() => {
        try { res.write(": ping\n\n"); } catch { sseClients.delete(res); }
      }, 25000);
      req.on("close", () => {
        clearInterval(ping);
        sseClients.delete(res);
      });
      return;
    }

    return json(res, 404, { error: `未知接口 ${method} ${url.pathname}` });
  };

  const server = http.createServer(async (req, res) => {
    // 闸门一：Host 必须是本机地址（挡 DNS rebinding）
    if (!hostAllowed(req.headers.host, cfg)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      return res.end("forbidden: unexpected host");
    }
    // 闸门二：带 Origin 的请求只能来自本面板/本扩展（挡网页 CSRF 与跨站读数据）
    if (!originAllowed(req.headers.origin, cfg)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      return res.end("forbidden: unexpected origin");
    }
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      return res.end("bad request");
    }
    const isApi = url.pathname.startsWith("/api/");
    applySecurityHeaders(res, { api: isApi });
    applyCors(req, res, cfg);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    if (isApi) {
      try {
        await api(req, res, url);
      } catch (err) {
        const status = err?.statusCode || 500;
        if (status >= 500) log(`API 错误：${err?.message || err}`);
        if (!res.headersSent) {
          json(res, status, {
            error: status === 500 ? humanizeError(err?.message || String(err)) : String(err?.message || err),
          });
          // 请求体没读完：响应发出后立刻断开，避免残留数据占着连接
          if (status === 413) res.once("finish", () => { try { req.destroy(); } catch {} });
        } else res.end();
      }
      return;
    }
    // 油猴安装入口：浏览器打开即弹 Tampermonkey 安装页；自检页用来确认脚本确实注入了
    if (url.pathname === "/video-harvester.user.js" || url.pathname === "/userscript-selftest") {
      return serveUserscript(req, res, url);
    }
    serveStatic(req, res, url);
  });

  // 只读的两个文件：仓库里的脚本本体 + 自检页。不碰用户目录、不走 dist 目录。
  function serveUserscript(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
      return res.end("method not allowed");
    }
    const isScript = url.pathname === "/video-harvester.user.js";
    const file = path.join(ROOT, "userscript", isScript ? "video-harvester.user.js" : "selftest.html");
    let body;
    try {
      body = fs.readFileSync(file);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end(`找不到 ${path.basename(file)}，请确认仓库文件完整`);
    }
    res.writeHead(200, {
      "content-type": isScript ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
      "content-length": body.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    res.end(body);
  }

  function serveStatic(req, res, url) {
    const dist = WEB_DIST;
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      return res.end("bad request");
    }
    if (rel.includes("\u0000")) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      return res.end("bad request");
    }
    let file = path.resolve(dist, rel === "/" ? "index.html" : "." + rel);
    const relFromDist = path.relative(dist, file);
    if (relFromDist.startsWith("..") || path.isAbsolute(relFromDist)) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "index.html"); // SPA 回退
    }
    // 符号链接可能把路径带出 dist：用 realpath 再确认一次
    try {
      const realDist = fs.realpathSync(dist);
      const realFile = fs.existsSync(file) ? fs.realpathSync(file) : file;
      const rel = path.relative(realDist, realFile);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        res.writeHead(403);
        return res.end("forbidden");
      }
      file = realFile;
    } catch {
      // 路径解析失败（并发删除等）就按原路径继续，下面还有存在性检查兜底
    }
    if (!fs.existsSync(file)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": PANEL_CSP });
      return res.end(
        `<!doctype html><meta charset="utf-8"><title>Video Harvester</title>
        <body style="font:16px/1.7 system-ui;background:#101014;color:#e8e8ee;padding:40px;max-width:720px;margin:auto">
        <h1>Video Harvester 服务已启动</h1>
        <p>面板还没构建。运行 <code style="background:#22222a;padding:2px 6px;border-radius:4px">npm run build:web</code> 后刷新本页。</p>
        <p>API 正常：<a style="color:#7aa2ff" href="/api/health">/api/health</a></p></body>`
      );
    }
    const ext = path.extname(file).toLowerCase();
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
      ".webmanifest": "application/manifest+json",
      ".woff2": "font/woff2",
    };
    const headers = {
      "content-type": types[ext] || "application/octet-stream",
      "cache-control": ext === ".html" ? "no-store" : "public, max-age=3600",
    };
    if (ext === ".html") headers["content-security-policy"] = PANEL_CSP;
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  return { server, queue, cfg, sseClients };
}

function openPath(target) {
  return new Promise((resolve) => {
    import("node:child_process").then(({ spawn }) => {
      const platform = process.platform;
      const child =
        platform === "win32"
          ? spawn("explorer.exe", [target], { detached: true, stdio: "ignore" })
          : platform === "darwin"
            ? spawn("open", [target], { detached: true, stdio: "ignore" })
            : spawn("xdg-open", [target], { detached: true, stdio: "ignore" });
      child.on("error", (err) => resolve({ ok: false, error: err.message }));
      child.unref();
      resolve({ ok: true, target });
    });
  });
}
