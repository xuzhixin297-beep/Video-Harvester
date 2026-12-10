#!/usr/bin/env node
import path from "node:path";
import { createServer } from "./lib/server.mjs";
import { binaryVersions, ensureBinaries } from "./lib/binaries.mjs";
import { loadConfig } from "./lib/config.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const idx = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (idx === -1) return fallback;
  const hit = args[idx];
  const eq = hit.indexOf("=");
  if (eq !== -1) return hit.slice(eq + 1);
  // 支持 `--port 9600` 这种空格写法；后面紧跟另一个 --flag 时按布尔开关处理
  const next = args[idx + 1];
  return next && !next.startsWith("--") ? next : true;
};

const log = (...parts) => {
  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  console.log(`\x1b[90m${time}\x1b[0m ${parts.join(" ")}`);
};

const cfg = loadConfig();
const port = Number(flag("port", cfg.port));
const host = String(flag("host", cfg.host));

log(`Video Harvester 正在启动…`);

if (!flag("no-setup", false)) {
  const versions = await binaryVersions();
  const missing = !versions.ytdlp || !versions.ffmpeg;
  if (missing) {
    log("首次运行：准备下载引擎（yt-dlp / ffmpeg）…");
    const res = await ensureBinaries({ autoDownload: true, log: (m) => log(`  ${m}`) });
    if (!res.ok) {
      log("\x1b[31m引擎准备失败：\x1b[0m" + (res.error || "未知错误"));
      log("可手动把 ffmpeg.exe/ffprobe.exe 放进 vendor/ffmpeg/，把 yt-dlp.exe 放进 vendor/ 后重试。");
    }
  }
}

const { server, queue, cfg: runtimeCfg } = await createServer({ overrides: { port, host }, log });

server.listen(port, host, () => {
  const url = `http://${host}:${port}/`;
  log(`\x1b[32m✓ 面板已就绪：\x1b[0m\x1b[4m${url}\x1b[0m`);
  log(`  下载目录：${runtimeCfg.downloadDir}`);
  log(`  并发数：${runtimeCfg.concurrency}　默认清晰度上限：${runtimeCfg.defaultMaxHeight}P`);
  binaryVersions().then((v) => {
    log(`  引擎：yt-dlp ${v.ytdlp || "未安装"}　ffmpeg ${v.ffmpeg || "未安装"}`);
    if (!v.ytdlp) log("  \x1b[33m警告：yt-dlp 缺失，下载会失败。运行 `npm run setup` 修复。\x1b[0m");
  });
  log("  按 Ctrl+C 停止服务");
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    log(`\x1b[31m端口 ${port} 已被占用。\x1b[0m换一个端口：npm start -- --port ${port + 1}`);
    process.exit(1);
  }
  log(`\x1b[31m服务错误：${err.message}\x1b[0m`);
  process.exit(1);
});

const shutdown = () => {
  log("正在停止…");
  for (const job of queue.list()) {
    if (job.status === "running") queue.cancel(job.id);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
