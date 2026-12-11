import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOutputName } from "../service/lib/ytdlp.mjs";

const PAGE_TITLE = "某某动画 第1集 在线观看 - 九九影院";

test("buildOutputName：同一个播放页标题下，不同媒体地址得到不同文件名", () => {
  const a = buildOutputName(PAGE_TITLE, "https://cdn.example.com/20251211/abc123/index.m3u8");
  const b = buildOutputName(PAGE_TITLE, "https://cdn.example.com/20251212/def456/index.m3u8");
  assert.notEqual(a, b);
  assert.match(a, /^某某动画 第1集 在线观看 - 九九影院 \[/);
  assert.match(b, /^某某动画 第1集 在线观看 - 九九影院 \[/);
});

test("buildOutputName：同一媒体地址 + 同一标题时结果稳定（重复下载不会每次变名）", () => {
  const url = "https://cdn.example.com/20251211/abc123/index.m3u8";
  assert.equal(buildOutputName(PAGE_TITLE, url), buildOutputName(PAGE_TITLE, url));
});

test("buildOutputName：index.m3u8 这类无信息文件名会用上一级目录做提示", () => {
  const name = buildOutputName("标题", "https://cdn.example.com/vod/20251211/xyz789/index.m3u8");
  assert.match(name, /xyz789/);
});

test("buildOutputName：清洗 Windows 非法字符并限制长度", () => {
  const name = buildOutputName('a/b\\c:d*e?f"g<h>i|j'.repeat(10), "https://cdn.example.com/x/y/index.m3u8");
  assert.doesNotMatch(name, /[\\/:*?"<>|]/);
  assert.ok(name.length <= 160);
});

test("buildOutputName：标题为空 / 是 URL / 无信息量时用「站点域名-日期」兜底", () => {
  const NAME_RE = /^cdn\.example\.com-\d{8} \[/;
  assert.match(buildOutputName("", "https://cdn.example.com/v/20251211/index.m3u8"), NAME_RE);
  assert.match(buildOutputName("   ", "https://cdn.example.com/v/a.m3u8"), NAME_RE);
  assert.match(buildOutputName("https://tuotugz.com/jjyyplay/56457-1-1.html", "https://cdn.example.com/v/a.m3u8"), NAME_RE);
  assert.match(buildOutputName("未命名视频", "https://cdn.example.com/v/a.m3u8"), NAME_RE);
  assert.match(buildOutputName("index", "https://cdn.example.com/v/a.m3u8"), NAME_RE);
});

test("buildOutputName：兜底命名会去掉站点域名里的 www. 前缀", () => {
  const name = buildOutputName(null, "https://www.example.org/v/a.m3u8");
  assert.match(name, /^example\.org-\d{8} \[/);
});
