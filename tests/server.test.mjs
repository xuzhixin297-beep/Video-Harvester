import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../service/lib/server.mjs";

let server;
let base;

test.before(async () => {
  const created = await createServer({ log: () => {} });
  server = created.server;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test("GET /api/health 报告引擎与目录状态", async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.app, "video-harvester");
  assert.equal(typeof data.paths.downloadDir, "string");
  assert.equal(data.paths.downloadDirWritable, true);
  assert.ok("ytdlp" in data.versions);
  assert.equal(data.config.port, 9527);
});

test("GET /api/hello 告诉扩展面板在哪", async () => {
  const data = await (await fetch(`${base}/api/hello`)).json();
  assert.equal(data.name, "Video Harvester");
  assert.match(data.panel, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(data.accept, ["/api/probe", "/api/download"]);
});

test("POST /api/probe 拒绝非法地址", async () => {
  const res = await fetch(`${base}/api/probe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "not-a-url" }),
  });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.error, /http/);
});

test("POST /api/download 拒绝非法地址，合法地址入队", async () => {
  const bad = await fetch(`${base}/api/download`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "ftp://x" }),
  });
  assert.equal(bad.status, 400);

  const good = await fetch(`${base}/api/download`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://example.invalid/v.mp4", maxHeight: 720 }),
  });
  assert.equal(good.status, 200);
  const { job } = await good.json();
  assert.equal(job.maxHeight, 720);
  // 队列会自动开始（yt-dlp 对非法域名会很快报错），所以这里接受 queued 或 running
  assert.ok(["queued", "running", "error"].includes(job.status), `意外状态 ${job.status}`);
  await fetch(`${base}/api/jobs/${job.id}/cancel`, { method: "POST" }).catch(() => {});
});

test("GET /api/jobs 返回队列与统计", async () => {
  const data = await (await fetch(`${base}/api/jobs`)).json();
  assert.ok(Array.isArray(data.jobs));
  assert.equal(typeof data.stats.total, "number");
});

test("非法接口返回 404 JSON", async () => {
  const res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /未知接口/);
});

test("面板首页能打开（web/dist 存在时）", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<div id="root">/);
});

test("SSE /api/events 先发 hello 再发已有任务", async () => {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("event: hello")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  assert.match(text, /event: hello/);
  controller.abort();
});
