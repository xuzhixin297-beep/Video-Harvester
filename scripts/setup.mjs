#!/usr/bin/env node
/**
 * 一键准备运行环境：下载 yt-dlp 与 ffmpeg 到 vendor/，并做自检。
 * 用法：npm run setup [-- --force] [-- --proxy http://127.0.0.1:7890]
 */
import { binaryVersions, ensureBinaries, resolveFfmpeg, resolveYtDlp } from "../service/lib/binaries.mjs";
import { loadConfig, isWritableDir } from "../service/lib/config.mjs";

const args = process.argv.slice(2);
const force = args.includes("--force");
const proxyArg = args.find((a) => a.startsWith("--proxy="))?.split("=")[1] || "";

const log = (...p) => console.log(...p);

log("Video Harvester · 环境准备\n");
const cfg = loadConfig(proxyArg ? { networkProxy: proxyArg } : {});
if (cfg.networkProxy) log(`代理：${cfg.networkProxy}`);

const before = await binaryVersions();
log(`当前状态：yt-dlp ${before.ytdlp || "缺失"}　ffmpeg ${before.ffmpeg || "缺失"}`);

const res = await ensureBinaries({
  autoDownload: true,
  force,
  proxy: cfg.networkProxy,
  log: (m) => log(`  ${m}`),
});

const after = await binaryVersions();
log("");
log("────────── 自检 ──────────");
log(` yt-dlp : ${after.ytdlp || "✗ 缺失"}  →  ${resolveYtDlp()}`);
const ff = resolveFfmpeg();
log(` ffmpeg : ${after.ffmpeg || "✗ 缺失"}  →  ${ff.ffmpeg}`);
log(` 下载目录可写 : ${isWritableDir(cfg.downloadDir) ? "✓" : "✗ 不可写：" + cfg.downloadDir}`);
log("──────────────────────────\n");

if (!res.ok || !after.ytdlp || !after.ffmpeg) {
  log("准备未完成。常见原因：");
  log(" - 网络无法访问 github.com（yt-dlp 下载源）。可先开代理再执行 npm run setup -- --proxy=http://127.0.0.1:7890");
  log(" - 公司网络拦截 gyan.dev（ffmpeg 下载源）。可手动下载 ffmpeg 压缩包，把 bin 里的 ffmpeg.exe/ffprobe.exe 放进 vendor/ffmpeg/。");
  process.exit(1);
}
log("✓ 环境就绪。现在运行：npm start");
