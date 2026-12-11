import test from "node:test";
import assert from "node:assert/strict";
import { DownloadQueue, humanizeError } from "../service/lib/queue.mjs";

function makeQueue(overrides = {}) {
  const cfg = {
    downloadDir: "C:/tmp/vh-test-downloads",
    concurrency: 2,
    defaultMaxHeight: 1080,
    ...overrides,
  };
  const q = new DownloadQueue(cfg, { log: () => {} });
  q.paused = true; // 测试里不要真的去 spawn yt-dlp
  return q;
}

const sample = { url: "https://example.com/video/1", title: "第一话", maxHeight: 1080 };

test("enqueue 创建排队任务并发出事件", () => {
  const q = makeQueue();
  const events = [];
  q.on("job:created", (job) => events.push(job.id));
  const a = q.enqueue(sample);
  const b = q.enqueue({ url: "https://example.com/video/2" });
  assert.equal(a.status, "queued");
  assert.equal(a.stage, "queued");
  assert.equal(a.title, "第一话");
  assert.equal(b.title, "https://example.com/video/2", "没给标题时用地址兜底");
  assert.equal(q.list().length, 2);
  assert.equal(q.list()[0].id, b.id, "新任务排在前面");
  assert.deepEqual(events, [a.id, b.id]);
});

test("enqueue 缺少地址时报错", () => {
  const q = makeQueue();
  assert.throws(() => q.enqueue({ title: "无地址" }), /缺少视频地址/);
});

test("enqueue 记住 mergeAudio 标记（纯视频轨自动配音）", () => {
  const q = makeQueue();
  const job = q.enqueue({ ...sample, formatId: "137", mergeAudio: true });
  assert.equal(job.formatId, "137");
  assert.equal(job.mergeAudio, true);
  const plain = q.enqueue({ url: "https://example.com/video/6" });
  assert.equal(plain.mergeAudio, false);
});

test("cancel 排队中的任务立即变 cancelled", () => {
  const q = makeQueue();
  const job = q.enqueue(sample);
  const finished = [];
  q.on("job:finished", (j) => finished.push(j.id));
  q.cancel(job.id);
  assert.equal(q.get(job.id).status, "cancelled");
  assert.ok(q.get(job.id).finishedAt);
  assert.deepEqual(finished, [job.id]);
});

test("retry 把失败任务放回队首并重置进度", () => {
  const q = makeQueue();
  const job = q.enqueue(sample);
  q.patch(job.id, { status: "error", error: "403", percent: 42, filePath: "C:/x.mp4" });
  q.retry(job.id);
  const after = q.get(job.id);
  assert.equal(after.status, "queued");
  assert.equal(after.percent, 0);
  assert.equal(after.error, null);
  assert.equal(after.filePath, null);
  assert.equal(q.list()[0].id, job.id);
});

test("进行中的任务不能 retry", () => {
  const q = makeQueue();
  const job = q.enqueue(sample);
  q.patch(job.id, { status: "running" });
  assert.throws(() => q.retry(job.id), /还在进行/);
});

test("stats 统计各状态数量", () => {
  const q = makeQueue();
  const a = q.enqueue(sample);
  const b = q.enqueue({ url: "https://example.com/video/3" });
  q.patch(a.id, { status: "done" });
  q.patch(b.id, { status: "error" });
  const stats = q.stats();
  assert.equal(stats.total, 2);
  assert.equal(stats.done, 1);
  assert.equal(stats.error, 1);
  assert.equal(stats.running, 0);
});

test("clearFinished 只清终态任务", () => {
  const q = makeQueue();
  const a = q.enqueue(sample);
  const b = q.enqueue({ url: "https://example.com/video/4" });
  const c = q.enqueue({ url: "https://example.com/video/5" });
  q.patch(a.id, { status: "done" });
  q.patch(b.id, { status: "error" });
  q.clearFinished();
  assert.equal(q.list().length, 1);
  assert.equal(q.list()[0].id, c.id);
});

test("humanizeError 对未知错误保留原文尾部", () => {
  const long = "x".repeat(900);
  assert.equal(humanizeError(long).length, 500);
  assert.equal(humanizeError("some strange failure"), "some strange failure");
});

test("humanizeError 认识 DNS / 连接失败", () => {
  assert.match(
    humanizeError(
      "HTTPSConnection(host='example.invalid', port=443): Failed to resolve 'example.invalid' ([Errno 11001] getaddrinfo failed)",
    ),
    /域名解析失败/,
  );
  assert.match(humanizeError("Connection reset by peer"), /网络连接被中断/);
});
