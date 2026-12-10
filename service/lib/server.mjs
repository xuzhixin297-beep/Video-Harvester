import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { probe, writeCookieFile } from "./ytdlp.mjs";
import {
  parseMaxHeight,
  recommendedOptions,
  shapeFormats,
} from "./formats.mjs";
import { binaryVersions, ensureBinaries, resolveFfmpeg, resolveYtDlp } from "./binaries.mjs";
import { loadConfig, writeLocalConfig, isWritableDir, WEB_DIST, ensureDir } from "./config.mjs";
import { humanizeError } from "./queue.mjs";

const EXTENSION_NOTES = {
  "localhost": "本地面板",
  "video-harvester": "Video Harvester 扩展",
};

function cors(res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type,x-vh-token");
  res.setHeader("access-control-max-age", "86400");
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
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

    if (method === "OPTIONS") {
      cors(res);
      res.writeHead(204);
      return res.end();
    }

    if (route === "/health" && method === "GET") {
      const versions = await binaryVersions();
      return json(res, 200, {
        ok: Boolean(versions.ytdlp && versions.ffmpeg),
        app: "video-harvester",
        version: "0.1.0",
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
      const body = JSON.parse((await readBody(req)) || "{}");
      const allowed = ["downloadDir", "defaultMaxHeight", "concurrency", "networkProxy", "container", "preferCodec"];
      const patch = {};
      for (const key of allowed) if (key in body) patch[key] = body[key];
      if (patch.concurrency) patch.concurrency = Math.max(1, Math.min(8, Number(patch.concurrency)));
      if (patch.defaultMaxHeight) patch.defaultMaxHeight = parseMaxHeight(patch.defaultMaxHeight, 1080);
      if (patch.downloadDir) {
        const abs = path.isAbsolute(patch.downloadDir)
          ? patch.downloadDir
          : path.resolve(cfg.downloadDir, "..", patch.downloadDir);
        if (!isWritableDir(abs)) return json(res, 400, { error: `目录不可写：${abs}` });
        patch.downloadDir = abs;
      }
      writeLocalConfig(patch);
      return json(res, 200, { ok: true, patch });
    }

    // 解析视频信息
    if (route === "/probe" && method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const target = String(body.url || "").trim();
      if (!/^https?:\/\//i.test(target)) return json(res, 400, { error: "请输入以 http(s):// 开头的视频地址" });
      const referer = body.referer || "";
      const headers = body.headers || {};
      let cookieFile = null;
      const tmpDir = path.join(cfg.downloadDir, ".parts");
      try {
        if (body.cookies) cookieFile = writeCookieFile(tmpDir, body.cookies, new URL(target).hostname);
      } catch {}
      try {
        const info = await probe(target, { cfg, cookieFile, referer, headers, log });
        const shaped = shapeFormats(info);
        const payload = {
          ok: true,
          engine: info.engine,
          title: info.title,
          thumbnail: info.thumbnail,
          duration: info.duration,
          uploader: info.uploader,
          webpageUrl: info.webpage_url || target,
          extractor: info.extractor,
          isLive: info.is_live,
          formats: shaped.formats,
          audio: shaped.audio,
          recommended: recommendedOptions(info, { maxHeight: cfg.defaultMaxHeight }),
          defaultMaxHeight: cfg.defaultMaxHeight,
        };
        probeCache.set(target, { at: Date.now(), payload });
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
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!/^https?:\/\//i.test(String(body.url || ""))) return json(res, 400, { error: "视频地址无效" });
      const job = queue.enqueue({
        url: body.url,
        title: body.title,
        thumbnail: body.thumbnail,
        webpageUrl: body.webpageUrl,
        maxHeight: body.maxHeight === null ? null : parseMaxHeight(body.maxHeight, cfg.defaultMaxHeight),
        formatId: body.formatId || null,
        referer: body.referer || "",
        headers: body.headers || {},
        cookies: body.cookies || "",
      });
      return json(res, 200, { ok: true, job });
    }

    if (route === "/jobs" && method === "GET") {
      return json(res, 200, { jobs: queue.list(), stats: queue.stats() });
    }
    if (route === "/jobs/clear" && method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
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
        return json(res, 200, await openPath(job.filePath));
      }
      if (action === "reveal" && method === "POST") {
        const job = queue.get(id);
        const target = job?.filePath ? path.dirname(job.filePath) : cfg.downloadDir;
        return json(res, 200, await openPath(target));
      }
      const job = queue.get(id);
      return json(res, job ? 200 : 404, job ? { job } : { error: "任务不存在" });
    }

    if (route === "/open-dir" && method === "POST") {
      return json(res, 200, await openPath(cfg.downloadDir));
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
        version: "0.1.0",
        panel: `http://${cfg.host}:${cfg.port}/`,
        accept: ["/api/probe", "/api/download"],
      });
    }

    // SSE 实时事件
    if (route === "/events" && method === "GET") {
      cors(res);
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
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    cors(res);
    if (url.pathname.startsWith("/api/")) {
      try {
        await api(req, res, url);
      } catch (err) {
        log(`API 错误：${err?.message || err}`);
        if (!res.headersSent) json(res, 500, { error: humanizeError(err?.message || String(err)) });
        else res.end();
      }
      return;
    }
    serveStatic(req, res, url);
  });

  function serveStatic(req, res, url) {
    const dist = WEB_DIST;
    const rel = decodeURIComponent(url.pathname);
    let file = path.join(dist, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dist)) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "index.html"); // SPA 回退
    }
    if (!fs.existsSync(file)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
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
    res.writeHead(200, {
      "content-type": types[ext] || "application/octet-stream",
      "cache-control": ext === ".html" ? "no-store" : "public, max-age=3600",
    });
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
