// 本地测试台：造一个假的"动画站"，用 ffmpeg 现场转出一套 1080p/720p 的 HLS，
// 用来在不碰真实网站的情况下验证 探测 → 选轨 → 下载 → 落盘 整条链路。
//
//   node tests/bench.mjs            # 起服务，打印地址
//   node tests/bench.mjs --gen      # 只生成媒体，不起服务
//
// 生成失败（比如没装 ffmpeg）时会退回到 mux.dev 的公开测试流。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ROOT, VENDOR_DIR } from "../service/lib/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_DIR = path.join(ROOT, "bench", "media");
const PORT = Number(process.env.VH_BENCH_PORT || 8099);
const PUBLIC_STREAM =
  "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8";

export function ffmpegBin() {
  const candidates = [
    process.env.VH_FFMPEG,
    path.join(VENDOR_DIR, "ffmpeg", "ffmpeg.exe"),
    path.join(VENDOR_DIR, "ffmpeg", "ffmpeg"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // 继续找
    }
  }
  return null;
}

/** 生成 20 秒、双码率（1080p/720p）的 HLS 媒体，返回 master.m3u8 的绝对路径 */
export function generateMedia({ seconds = 20, log = console.log } = {}) {
  const master = path.join(MEDIA_DIR, "master.m3u8");
  if (fs.existsSync(master)) {
    log(`[bench] 复用已有媒体 ${master}`);
    return master;
  }
  const ffmpeg = ffmpegBin();
  if (!ffmpeg) {
    log("[bench] 没找到 ffmpeg，跳过生成");
    return null;
  }
  fs.mkdirSync(path.join(MEDIA_DIR, "v0"), { recursive: true });
  fs.mkdirSync(path.join(MEDIA_DIR, "v1"), { recursive: true });
  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-f", "lavfi", "-i", `testsrc2=size=1920x1080:rate=30:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-filter_complex",
    "[0:v]split=2[v0][v1];[v0]scale=1920:1080[v1080];[v1]scale=1280:720[v720]",
    "-map", "[v1080]", "-map", "1:a",
    "-map", "[v720]", "-map", "1:a",
    "-c:v", "libx264", "-preset", "veryfast",
    "-b:v:0", "4000k", "-b:v:1", "1800k",
    "-c:a", "aac", "-b:a", "128k",
    "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod",
    "-master_pl_name", "master.m3u8",
    "-var_stream_map", "v:0,a:0 v:1,a:1",
    "-hls_segment_filename", path.join(MEDIA_DIR, "v%v", "seg_%03d.ts"),
    path.join(MEDIA_DIR, "v%v", "index.m3u8"),
  ];
  log(`[bench] 生成测试媒体（约 ${seconds} 秒，1080p+720p）…`);
  const res = spawnSync(ffmpeg, args, { encoding: "utf8", windowsHide: true, timeout: 180_000 });
  if (res.status !== 0 || !fs.existsSync(master)) {
    log(`[bench] 生成失败，退回公开测试流：${(res.stderr || "").split("\n").slice(-3).join(" ")}`);
    return null;
  }
  log(`[bench] 生成完成 ${master}`);
  // Windows 上 ffmpeg 会写 `v0\index.m3u8`，HLS 客户端不认反斜杠，统一成正斜杠。
  const text = fs.readFileSync(master, "utf8").replace(/\\/g, "/");
  fs.writeFileSync(master, text, "utf8");
  return master;
}

// 没装 ffmpeg / 生成失败时的兜底：指向 mux.dev 的公开测试流（外部网络）。
function fallbackMaster() {
  return [
    "#EXTM3U",
    "# 测试台：公开测试流（生成本地媒体失败时的兜底）",
    `#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n${PUBLIC_STREAM}`,
  ].join("\n") + "\n";
}

const TYPES = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".mp4": "video/mp4",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

function page({ title, src }) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{background:#111;color:#ddd;font-family:system-ui;margin:0;padding:40px}video{width:80%;max-width:960px;background:#000}</style>
</head><body>
<h1>${title}</h1>
<video id="player" controls preload="metadata" src="${src}"></video>
<h2>第 01 话</h2><p>这是本地测试台的假页面。它只是个普通网页，播放器地址是 HLS。</p>
<script>window.__BENCH__ = true;</script>
</body></html>`;
}

function serveFile(res, file) {
  if (!fs.existsSync(file)) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, {
    "content-type": TYPES[path.extname(file)] || "application/octet-stream",
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
}

export function createBenchServer({ log = console.log } = {}) {
  const localMaster = generateMedia({ log });
  const masterPath = localMaster
    ? "/video/master.m3u8"
    : "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/video/master.m3u8") {
      if (localMaster) {
        // 直接用 ffmpeg 生成的 master（里面已经是 v0 / v1 两个码率，路径相对当前目录）
        res.writeHead(200, {
          "content-type": TYPES[".m3u8"],
          "access-control-allow-origin": "*",
          "cache-control": "no-store",
        });
        fs.createReadStream(localMaster).pipe(res);
        return;
      }
      const body = fallbackMaster();
      res.writeHead(200, {
        "content-type": TYPES[".m3u8"],
        "access-control-allow-origin": "*",
      });
      res.end(body);
      return;
    }
    if (pathname.startsWith("/video/")) {
      const file = path.join(MEDIA_DIR, pathname.slice("/video/".length));
      if (file.startsWith(MEDIA_DIR)) serveFile(res, file);
      else res.writeHead(403).end("forbidden");
      return;
    }
    if (pathname === "/anime/01") {
      res.writeHead(200, { "content-type": TYPES[".html"] });
      res.end(page({ title: "神秘动画 第 01 话 | 测试台", src: masterPath }));
      return;
    }
    if (pathname === "/anime/02") {
      res.writeHead(200, { "content-type": TYPES[".html"] });
      res.end(
        page({
          title: "神秘动画 第 02 话 | 测试台（MP4 直链）",
          src: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
        }),
      );
      return;
    }
    if (pathname === "/") {
      res.writeHead(200, { "content-type": TYPES[".html"] });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Video Harvester 测试台</title>
<body style="background:#111;color:#ddd;font-family:system-ui;padding:40px">
<h1>🎬 本地测试台</h1>
<p>假"神秘动画站"，HLS 媒体${localMaster ? "由 ffmpeg 现场生成（1080p + 720p）" : "走 mux.dev 公开测试流"}。</p>
<ul>
<li><a style="color:#7dd3fc" href="/anime/01">/anime/01</a> —— 有播放器页面的剧集（探测主入口）</li>
<li><a style="color:#7dd3fc" href="/anime/02">/anime/02</a> —— 另一集</li>
<li><a style="color:#7dd3fc" href="/video/master.m3u8">/video/master.m3u8</a> —— 直接给 yt-dlp 的地址</li>
</ul>
<p>把 <code>http://127.0.0.1:${PORT}/anime/01</code> 贴进面板地址栏即可测试。</p>
</body>`,
      );
      return;
    }
    res.writeHead(404).end("not found");
  });
  server.benchInfo = {
    masterUrl: `http://127.0.0.1:${PORT}/video/master.m3u8`,
    episodeUrl: `http://127.0.0.1:${PORT}/anime/01`,
    localMedia: Boolean(localMaster),
  };
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--gen")) {
    const master = generateMedia();
    process.exit(master ? 0 : 1);
  }
  const server = createBenchServer();
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`\n测试台就绪：\n  http://127.0.0.1:${PORT}/anime/01   （剧集页）`);
    console.log(`  ${server.benchInfo.masterUrl}   （HLS 主播放列表）`);
    console.log("按 Ctrl+C 停止。\n");
  });
}
