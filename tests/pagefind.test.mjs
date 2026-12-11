import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  scanPageForMedia,
  collectPageMedia,
  resolvePageMedia,
  resolvePageMediaCandidates,
  rememberPageMedia,
  lookupPageMedia,
  clearPageMediaCache,
  extractPageTitle,
} from "../service/lib/pagefind.mjs";
import { probeFallback } from "../service/lib/formats.mjs";

/** 起一个本地站点模拟「JS 播放器页面」 */
async function startSite(routes) {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    const route = routes[pathname];
    if (!route) {
      res.writeHead(404).end("not found");
      return;
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-type": route.type, "content-length": route.body.length });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": route.type });
    res.end(route.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

const MASTER = [
  "#EXTM3U",
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
  "v1080/index.m3u8",
  '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
  "v720/index.m3u8",
  "",
].join("\n");

const INLINE_PAGE = `<!doctype html><html><head><title>测试播放页</title></head><body>
<div id="player"></div>
<script>
  var playerConfig = {
    poster: "/images/poster.jpg",
    source: "\\/hls\\/index.m3u8",
    title: "第一集"
  };
</script>
</body></html>`;

const IFRAME_PAGE = `<!doctype html><html><body><iframe src="/play/inline.html" width="100%" height="100%"></iframe></body></html>`;
const EMPTY_PAGE = `<!doctype html><html><body><img src="/images/poster.jpg"><p>暂无视频</p></body></html>`;

test("scanPageForMedia：认出转义斜杠、相对路径与 base64 里的媒体地址", () => {
  const html = `
    <script>var a = "https:\\/\\/cdn.example.com\\/hls\\/master.m3u8?sign=1&amp;t=2";</script>
    <video src="/media/clip.mp4"></video>
    <script>var b = "aHR0cHM6Ly9jZG4uZXhhbXBsZS5jb20vdmlkZW8vZmlsbS5tM3U4";</script>
    <img src="/cover.jpg">
  `;
  const found = scanPageForMedia(html, "https://site.example.com/play/1.html");
  assert.deepEqual(
    found.map((f) => f.url),
    [
      "https://cdn.example.com/hls/master.m3u8?sign=1&t=2",
      "https://cdn.example.com/video/film.m3u8",
      "https://site.example.com/media/clip.mp4",
    ],
  );
  assert.equal(found[0].kind, "hls");
});

test("scanPageForMedia：页面里没有媒体地址时返回空数组", () => {
  assert.deepEqual(scanPageForMedia(EMPTY_PAGE, "https://site.example.com/1.html"), []);
});

test("collectPageMedia：本页没有媒体地址时跟进 iframe", async () => {
  const site = await startSite({
    "/play/frame.html": { type: "text/html; charset=utf-8", body: IFRAME_PAGE },
    "/play/inline.html": { type: "text/html; charset=utf-8", body: INLINE_PAGE },
    "/images/poster.jpg": { type: "image/jpeg", body: "x" },
  });
  try {
    const found = await collectPageMedia(`${site.base}/play/frame.html`);
    assert.equal(found.length, 1);
    assert.match(found[0].url, /\/hls\/index\.m3u8$/);
  } finally {
    await site.close();
  }
});

test("resolvePageMedia：跳过不可用候选，选中能读到 #EXTM3U 的地址", async () => {
  const page = `<!doctype html><html><body><script>
    var dead = "/hls/dead.m3u8";
    var good = "/hls/index.m3u8";
  </script></body></html>`;
  const site = await startSite({
    "/play/page.html": { type: "text/html", body: page },
    "/hls/index.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
  });
  try {
    const found = await resolvePageMedia(`${site.base}/play/page.html`);
    assert.ok(found);
    assert.equal(found.kind, "hls");
    assert.equal(found.url, `${site.base}/hls/index.m3u8`);
  } finally {
    await site.close();
  }
});

test("resolvePageMedia：媒体地址全部失效时返回 null（不乱猜）", async () => {
  const site = await startSite({
    "/play/page.html": { type: "text/html", body: `<script>var u = "/hls/dead.m3u8";</script>` },
  });
  try {
    assert.equal(await resolvePageMedia(`${site.base}/play/page.html`), null);
  } finally {
    await site.close();
  }
});

test("probeFallback：播放页 → 提取 m3u8 → 返回带清晰度的 HLS 格式，并写进下载缓存", async () => {
  clearPageMediaCache();
  const site = await startSite({
    "/play/56457-1-1.html": { type: "text/html; charset=utf-8", body: INLINE_PAGE },
    "/hls/index.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
  });
  try {
    const url = `${site.base}/play/56457-1-1.html`;
    const info = await probeFallback(url, {});
    assert.equal(info.engine, "page-hls");
    assert.ok(info.formats.length >= 2);
    assert.equal(info.formats[0].height, 1080);
    assert.equal(lookupPageMedia(url), `${site.base}/hls/index.m3u8`);
  } finally {
    await site.close();
  }
});

test("resolvePageMediaCandidates：同一页面里有多集/多清晰度时全部返回，1080p 排到最前", async () => {
  const page = `<!doctype html><html><body><script>
    var list = ["/hls/ep1.m3u8", "/hls/ep2.m3u8"];
  </script></body></html>`;
  const site = await startSite({
    "/play/56457-1-1.html": { type: "text/html; charset=utf-8", body: page },
    "/hls/ep1.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
    "/hls/ep2.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
  });
  try {
    const list = await resolvePageMediaCandidates(`${site.base}/play/56457-1-1.html`);
    assert.equal(list.length, 2);
    assert.equal(list[0].kind, "hls");
    assert.equal(list[0].height, 1080);
    // 同分辨率下保持页面里的先后顺序（第一集在前）
    assert.match(list[0].url, /\/hls\/ep1\.m3u8$/);
    assert.match(list[1].url, /\/hls\/ep2\.m3u8$/);
  } finally {
    await site.close();
  }
});

test("probeFallback：多集页面返回 candidates 列表，默认 mediaUrl 指向第一个", async () => {
  const page = `<!doctype html><html><head><title>多集播放页</title></head><body><script>
    var list = ["/hls/ep1.m3u8", "/hls/ep2.m3u8"];
  </script></body></html>`;
  const site = await startSite({
    "/play/multi.html": { type: "text/html; charset=utf-8", body: page },
    "/hls/ep1.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
    "/hls/ep2.m3u8": { type: "application/vnd.apple.mpegurl", body: MASTER },
  });
  try {
    const info = await probeFallback(`${site.base}/play/multi.html`, {});
    assert.equal(info.engine, "page-hls");
    assert.equal(info.title, "多集播放页");
    assert.equal(info.candidates.length, 2);
    assert.equal(info.candidates[0].height, 1080);
    assert.match(info.mediaUrl, /\/hls\/ep1\.m3u8$/);
    assert.match(lookupPageMedia(`${site.base}/play/multi.html`), /\/hls\/ep1\.m3u8$/);
  } finally {
    await site.close();
  }
});

test("页面媒体地址缓存：记住、命中、可清空", () => {
  clearPageMediaCache();
  rememberPageMedia("https://a.example/p", "https://cdn.example/v.m3u8");
  assert.equal(lookupPageMedia("https://a.example/p"), "https://cdn.example/v.m3u8");
  assert.equal(lookupPageMedia("https://a.example/other"), null);
  clearPageMediaCache();
  assert.equal(lookupPageMedia("https://a.example/p"), null);
});

test("extractPageTitle：优先 og:title，其次 h1，最后 title", () => {
  const html = `<html><head><title>第 05 话 在线观看 - 九九影院</title>
    <meta property="og:title" content="神秘动画 第 05 话 &amp; 特别篇"></head>
    <body><h1>H1 标题</h1></body></html>`;
  assert.equal(extractPageTitle(html), "神秘动画 第 05 话 & 特别篇");

  const noMeta = `<html><head><title>网页标题</title></head><body><h1>正文 <b>一级标题</b></h1></body></html>`;
  assert.equal(extractPageTitle(noMeta), "正文 一级标题");

  const onlyTitle = `<html><head><title>只有 title</title></head><body></body></html>`;
  assert.equal(extractPageTitle(onlyTitle), "只有 title");

  assert.equal(extractPageTitle("<html></html>"), "");
});
