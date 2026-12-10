#!/usr/bin/env node
// 命令行探测：不开面板先看看某个地址能不能抓、最高能到多少 P。
//   npm run probe -- https://example.com/anime/01
import { loadConfig } from "./lib/config.mjs";
import { probe } from "./lib/ytdlp.mjs";
import { recommendedOptions, shapeFormats } from "./lib/formats.mjs";

const url = process.argv[2];
if (!/^https?:\/\//i.test(url || "")) {
  console.error("用法: npm run probe -- <视频页地址>");
  process.exit(1);
}

const cfg = loadConfig();
console.log(`探测 ${url} …\n`);
const started = Date.now();
const info = await probe(url, { cfg, log: (m) => console.log(`  ${m}`) });
const cost = ((Date.now() - started) / 1000).toFixed(1);

const shaped = shapeFormats(info);
console.log(`\n标题：${info.title}`);
if (info.uploader) console.log(`作者：${info.uploader}`);
if (info.duration) console.log(`时长：${Math.round(info.duration)} 秒`);
if (info.engine) console.log(`引擎：${info.engine}`);
console.log(`耗时：${cost}s\n可用清晰度：`);
for (const f of shaped.formats) {
  const audio = f.kind === "muxed" ? "自带音轨" : `搭配 ${f.audio?.id || "?"}`;
  console.log(
    `  ${f.label.padStart(6)}  ${f.format_note || ""}  ${f.vcodec || ""}  ${audio}`,
  );
}
if (!shaped.formats.length) console.log("  （没有解析出可下载轨道）");
console.log("\n推荐按钮：", recommendedOptions(info, { maxHeight: cfg.defaultMaxHeight }).map((o) => o.label).join(" / "));
