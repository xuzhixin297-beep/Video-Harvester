import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFormatSelector,
  parseMaxHeight,
  parseM3u8Master,
  recommendedOptions,
  shapeFormats,
} from "../service/lib/formats.mjs";
import { humanizeError } from "../service/lib/queue.mjs";
import { cookieHeaderToNetscape } from "../service/lib/ytdlp.mjs";

test("parseMaxHeight 认识常见写法", () => {
  assert.equal(parseMaxHeight("1080", 720), 1080);
  assert.equal(parseMaxHeight("1080p"), 1080);
  assert.equal(parseMaxHeight("720P"), 720);
  assert.equal(parseMaxHeight("best"), null);
  assert.equal(parseMaxHeight("最高"), null);
  assert.equal(parseMaxHeight(""), 1080);
  assert.equal(parseMaxHeight(undefined, 480), 480);
  assert.equal(parseMaxHeight("abc", 720), 720);
  assert.equal(parseMaxHeight("99999", 720), 720, "超出 4320 的数值要回退");
});

const fixtureInfo = {
  title: "测试动画 第1话",
  thumbnail: "https://example.com/t.jpg",
  duration: 1440,
  uploader: "某字幕组",
  webpage_url: "https://example.com/watch/1",
  extractor_key: "Generic",
  formats: [
    { format_id: "137", ext: "mp4", vcodec: "avc1.640028", acodec: "none", height: 1080, width: 1920, tbr: 4500, fps: 30, filesize: 700_000_000 },
    { format_id: "248", ext: "webm", vcodec: "vp9", acodec: "none", height: 1080, width: 1920, tbr: 3000, fps: 30 },
    { format_id: "136", ext: "mp4", vcodec: "avc1.4d401f", acodec: "none", height: 720, width: 1280, tbr: 2500, fps: 30 },
    { format_id: "18", ext: "mp4", vcodec: "avc1.42001E", acodec: "mp4a.40.2", height: 360, width: 640, tbr: 800, fps: 30 },
    { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", tbr: 128 },
    { format_id: "251", ext: "webm", vcodec: "none", acodec: "opus", tbr: 160 },
  ],
};

test("shapeFormats 同高度去重并优先 AVC", () => {
  const shaped = shapeFormats(fixtureInfo);
  const heights = shaped.formats.map((f) => f.height);
  assert.deepEqual(heights, [1080, 720, 360]);
  const top = shaped.formats[0];
  assert.equal(top.id, "137", "1080p 两个候选里应选 avc1 而不是 vp9");
  assert.equal(top.kind, "video-only");
  assert.equal(top.audio.id, "251", "应搭配码率最高的音轨");
  assert.equal(shaped.formats[1].kind, "video-only");
  assert.equal(shaped.formats[2].kind, "muxed", "360p 自带音频");
});

test("recommendedOptions 按可用高度给按钮，且缺失默认高度时补一条", () => {
  const opts = recommendedOptions(fixtureInfo, { maxHeight: 1080 });
  const labels = opts.map((o) => o.label);
  assert.ok(labels.includes("1080p"));
  assert.ok(labels.includes("720p"));
  assert.equal(opts[opts.length - 1].label, "最佳画质");
  assert.equal(opts[opts.length - 1].maxHeight, null);

  const opts480 = recommendedOptions(fixtureInfo, { maxHeight: 480 });
  assert.ok(opts480.some((o) => o.key === "max480"), "没有 480p 轨道时应提供“最高 ≤480p”");
});

test("buildFormatSelector 生成合法的选择器", () => {
  assert.equal(buildFormatSelector({ maxHeight: 1080 }), "bestvideo[height<=1080]+bestaudio/bestvideo[height<=1080]/best[height<=1080]/best");
  assert.equal(buildFormatSelector({ formatId: "137" }), "137");
});

test("parseM3u8Master 解析清晰度变体并解析相对地址", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,FRAME-RATE=30.000,CODECS="avc1.640028,mp4a.40.2"',
    "1080/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,FRAME-RATE=30.000",
    "/abs/720/index.m3u8",
  ].join("\n");
  const variants = parseM3u8Master(master, "https://cdn.example.com/v/master.m3u8");
  assert.equal(variants.length, 2);
  assert.equal(variants[0].height, 1080);
  assert.equal(variants[0].url, "https://cdn.example.com/v/1080/index.m3u8");
  assert.equal(variants[1].url, "https://cdn.example.com/abs/720/index.m3u8");
  assert.equal(variants[1].codecs, "");
});

test("parseM3u8Master 对纯媒体播放列表返回自身", () => {
  const media = ["#EXTM3U", "#EXT-X-TARGETDURATION:4", "#EXTINF:4.0,", "seg0.ts"].join("\n");
  const variants = parseM3u8Master(media, "https://cdn.example.com/media.m3u8");
  assert.equal(variants.length, 1);
  assert.equal(variants[0].url, "https://cdn.example.com/media.m3u8");
});

test("humanizeError 把人话错误映射出来", () => {
  assert.match(humanizeError("ERROR: This video is DRM protected"), /DRM/);
  assert.match(humanizeError("HTTP Error 403: Forbidden"), /403/);
  assert.match(humanizeError("ERROR: Unsupported URL: https://x.y"), /不认识/);
  assert.match(humanizeError("ERROR: Requested format is not available"), /重新解析/);
  assert.equal(humanizeError(""), "");
});

test("cookieHeaderToNetscape 输出 yt-dlp 能读的格式", () => {
  const text = cookieHeaderToNetscape("a=1; b=2; broken; =nokey", "example.com");
  const lines = text.trim().split("\n");
  assert.equal(lines[0], "# Netscape HTTP Cookie File");
  assert.ok(lines.includes("example.com\tFALSE\t/\tFALSE\t0\ta\t1"));
  assert.ok(lines.includes("example.com\tFALSE\t/\tFALSE\t0\tb\t2"));
  assert.equal(lines.filter((l) => l.includes("\tbroken\t")).length, 0);
});
