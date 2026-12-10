import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../service/lib/server.mjs";
import {
  hostAllowed,
  originAllowed,
  validateTargetUrl,
  sanitizeHeaders,
  sanitizeCookieHeader,
  sanitizeReferer,
  sanitizeProxy,
  isInside,
  checkOpenTarget,
  validateDownloadDir,
  RateLimiter,
} from "../service/lib/security.mjs";

/** 用原始 http 请求，才能自由设置 Host / Origin（fetch 会屏蔽） */
function rawRequest(base, { method = "GET", headers = {}, body = null } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, method, path: headers.__path || "/", headers }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("validateTargetUrl：只放行干净的 http(s) 地址", () => {
  assert.equal(validateTargetUrl("https://example.com/a.mp4").ok, true);
  for (const bad of [
    "ftp://example.com/a.mp4",
    "javascript:alert(1)",
    "-https://example.com",
    "https://exa mple.com/a.mp4",
    "https://user:pass@example.com/a.mp4",
    "",
    "not a url",
    "file:///C:/Windows/System32/calc.exe",
  ]) {
    const r = validateTargetUrl(bad);
    assert.equal(r.ok, false, `本应拒绝：${bad}`);
  }
});

test("sanitizeHeaders：丢掉越权头与换行注入", () => {
  const out = sanitizeHeaders({
    "X-From-Browser": "1",
    host: "evil.com",
    "content-length": "10",
    accept: "video/*",
    "x-bad": "a\r\nSet-Cookie: pwn=1",
    "bad name": "x",
  });
  assert.deepEqual(Object.keys(out).sort(), ["X-From-Browser", "accept"].sort());
});

test("sanitizeCookieHeader：换行注入被整条丢弃", () => {
  assert.equal(sanitizeCookieHeader("SESS=abc; k=v"), "SESS=abc; k=v");
  assert.equal(sanitizeCookieHeader("a=1\r\nSet-Cookie: x=y"), "");
  assert.equal(sanitizeCookieHeader("a=1; bad; b=2"), "a=1; b=2");
});

test("sanitizeReferer / sanitizeProxy 白名单", () => {
  assert.equal(sanitizeReferer("https://www.bilibili.com/video/x"), "https://www.bilibili.com/video/x");
  assert.equal(sanitizeReferer("file:///etc/passwd"), "");
  assert.equal(sanitizeProxy("socks5h://127.0.0.1:1080"), "socks5h://127.0.0.1:1080");
  assert.throws(() => sanitizeProxy("file:///tmp/x"), /代理/);
});

test("isInside / checkOpenTarget：挡住目录逃逸", () => {
  const root = path.join(os.tmpdir(), "vh-test-root");
  assert.equal(isInside(root, path.join(root, "a.mp4")), true);
  assert.equal(isInside(root, path.join(root, "..", "evil.exe")), false);
  assert.equal(checkOpenTarget(root, path.join(root, "a.mp4")).ok, true);
  assert.equal(checkOpenTarget(root, "C:\\Windows\\System32\\calc.exe").ok, false);
});

test("validateDownloadDir：系统目录/启动目录/UNC/相对路径全拒", () => {
  assert.equal(validateDownloadDir("downloads").ok, false);
  assert.equal(validateDownloadDir("\\\\evil\\share\\x").ok, false);
  assert.equal(validateDownloadDir("C:\\Windows\\System32").ok, false);
  const startup = path.join(process.env.APPDATA || "C:\\", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  assert.equal(validateDownloadDir(startup).ok, false);
  const ok = validateDownloadDir(path.join(os.tmpdir(), "vh-videos"));
  assert.equal(ok.ok, true);
});

test("RateLimiter：窗口内超出就拒绝", () => {
  const limiter = new RateLimiter({ limit: 2, windowMs: 60_000 });
  assert.equal(limiter.take("a"), true);
  assert.equal(limiter.take("a"), true);
  assert.equal(limiter.take("a"), false);
  assert.equal(limiter.take("b"), true);
});

test("hostAllowed / originAllowed 单元判断", () => {
  const cfg = { host: "127.0.0.1", port: 9527 };
  assert.equal(hostAllowed("127.0.0.1:9527", cfg), true);
  assert.equal(hostAllowed("localhost:9527", cfg), true);
  assert.equal(hostAllowed("evil.example:9527", cfg), false);
  assert.equal(hostAllowed("[::1]:9527", cfg), true);
  assert.equal(originAllowed("", cfg), true);
  assert.equal(originAllowed("http://127.0.0.1:9527", cfg), true);
  assert.equal(originAllowed("chrome-extension://abcdef", cfg), true);
  assert.equal(originAllowed("https://evil.example", cfg), false);
  assert.equal(originAllowed("null", cfg), false);
});

test("服务端集成：Host/Origin/Content-Type 三道闸", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vh-sec-"));
  const created = await createServer({ log: () => {}, overrides: { downloadDir: dir, port: 0 } });
  const server = created.server;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1) DNS rebinding：Host 不是本机
    const rebinding = await rawRequest(base, { headers: { host: "evil.example" } });
    assert.equal(rebinding.status, 403);

    // 2) 跨站读：Origin 不在白名单
    const crossRead = await rawRequest(base, {
      headers: { origin: "https://evil.example", __path: "/api/health" },
    });
    assert.equal(crossRead.status, 403);
    assert.equal(crossRead.headers["access-control-allow-origin"], undefined);

    // 3) 本面板 Origin 放行，且只回显该 Origin
    const panel = await rawRequest(base, {
      headers: { origin: "http://127.0.0.1:9527", __path: "/api/health" },
    });
    assert.equal(panel.status, 200);
    assert.equal(panel.headers["access-control-allow-origin"], "http://127.0.0.1:9527");
    assert.equal(panel.headers["x-content-type-options"], "nosniff");

    // 4) 扩展 Origin 放行
    const ext = await rawRequest(base, {
      headers: { origin: "chrome-extension://abcdefgh", __path: "/api/health" },
    });
    assert.equal(ext.status, 200);

    // 5) 写接口必须是 application/json（挡 simple request CSRF）
    const plain = await rawRequest(base, {
      method: "POST",
      headers: { "content-type": "text/plain", __path: "/api/probe" },
      body: JSON.stringify({ url: "https://example.com/a.mp4" }),
    });
    assert.equal(plain.status, 415);

    // 6) 非法代理被拒（不会落到写配置文件）
    const badProxy = await rawRequest(base, {
      method: "POST",
      headers: { "content-type": "application/json", __path: "/api/config" },
      body: JSON.stringify({ networkProxy: "file:///tmp/x" }),
    });
    assert.equal(badProxy.status, 400);
    assert.match(badProxy.body, /代理/);

    // 7) 面板首页带 CSP 与 nosniff
    const home = await rawRequest(base, { headers: { __path: "/" } });
    assert.equal(home.status, 200);
    assert.match(home.headers["content-security-policy"] || "", /default-src 'self'/);
    assert.equal(home.headers["x-frame-options"], "DENY");
  } finally {
    await created.queue.stop?.().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
