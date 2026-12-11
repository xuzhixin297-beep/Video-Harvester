import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const US_PATH = path.join(ROOT, "userscript", "video-harvester.user.js");
const SOURCE = readFileSync(US_PATH, "utf8");

/** 在极简 Node 环境里加载油猴脚本：无 document → 只暴露纯函数与网络层。 */
function loadUserscript(extraGlobals = {}) {
  const store = new Map();
  const sandbox = {
    console,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: (...args) => globalThis.fetch(...args),
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    ...extraGlobals,
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: "video-harvester.user.js" });
  assert.ok(sandbox.__VH_US__, "脚本应在无 DOM 环境导出 __VH_US__");
  return { us: sandbox.__VH_US__, sandbox, store };
}

test("UserScript 元数据完整且符合安装要求", () => {
  assert.ok(SOURCE.startsWith("// ==UserScript=="), "元数据块必须在文件最开头");
  for (const line of [
    "// @name         Video Harvester",
    "// @match        *://*/*",
    "// @grant        GM_xmlhttpRequest",
    "// @grant        GM_cookie",
    "// @connect      127.0.0.1",
    "// @connect      localhost",
    "// @run-at       document-start",
    "// @noframes",
  ]) {
    assert.ok(SOURCE.includes(line), `缺少 ${line}`);
  }
  assert.match(SOURCE, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/.+\/userscript\/video-harvester\.user\.js/);
  assert.match(SOURCE, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/.+\/userscript\/video-harvester\.user\.js/);
});

test("isMediaUrl 只认 http(s) 的视频/流地址", () => {
  const { us } = loadUserscript();
  assert.equal(us.isMediaUrl("https://cdn.site/v/ep1.mp4?token=1"), true);
  assert.equal(us.isMediaUrl("https://cdn.site/hls/master.m3u8?sign=abc"), true);
  assert.equal(us.isMediaUrl("https://cdn.site/v/ep1.flv"), true);
  assert.equal(us.isMediaUrl("https://cdn.site/api/play?format=mp4&id=1"), true);
  assert.equal(us.isMediaUrl("blob:https://site/1234-5678"), false);
  assert.equal(us.isMediaUrl("data:video/mp4;base64,AAAA"), false);
  assert.equal(us.isMediaUrl("https://site/anime/ep1"), false);
});

test("guessHeight / heightLabel 从地址猜清晰度", () => {
  const { us } = loadUserscript();
  assert.equal(us.guessHeight("https://x/1080p/ep.mp4"), 1080);
  assert.equal(us.guessHeight("https://x/1920x1080/ep.mp4"), 1080);
  assert.equal(us.guessHeight("https://x/2160/stream.m3u8"), 2160);
  assert.equal(us.guessHeight("https://x/plain/ep.mp4"), null);
  assert.equal(us.heightLabel(2160), "4K");
  assert.equal(us.heightLabel(1080), "1080P");
  assert.equal(us.heightLabel(null), "");
});

test("normUrl 去 fragment 保 query；fileNameFor 生成合法文件名", () => {
  const { us } = loadUserscript();
  assert.equal(us.normUrl("https://x/a.mp4?q=1080#t=10"), "https://x/a.mp4?q=1080");
  assert.equal(us.normUrl("  https://x/a.mp4  "), "https://x/a.mp4");
  assert.equal(us.fileNameFor("https://x/%E7%AC%AC1%E9%9B%86.mp4", "t"), "第1集.mp4");
  assert.equal(us.fileNameFor("https://x/play/hls?id=1", "我的 视频"), "我的 视频.mp4");
});

test("buildCookieHeader 合并 GM_cookie 列表与 document.cookie 字符串", () => {
  const { us } = loadUserscript();
  assert.equal(
    us.buildCookieHeader([
      { name: "SESSDATA", value: "abc" },
      { name: "bili_jct", value: "def" },
      { name: "SESSDATA", value: "repeat" },
    ]),
    "SESSDATA=abc; bili_jct=def"
  );
  assert.equal(us.buildCookieHeader(" a=1;  b=2 ;"), "a=1; b=2");
  assert.equal(us.buildCookieHeader(null), "");
});

test("buildEnqueueBody 与面板 /api/download 字段对齐", () => {
  const { us } = loadUserscript();
  const base = us.buildEnqueueBody({ pageUrl: "https://site/ep1", title: "第1集", maxHeight: 1080, cookies: "a=1" });
  assert.equal(base.url, "https://site/ep1");
  assert.equal(base.webpageUrl, "https://site/ep1");
  assert.equal(base.referer, "https://site/ep1");
  assert.equal(base.maxHeight, 1080);
  assert.equal(base.cookies, "a=1");
  assert.equal(base.headers && typeof base.headers, "object");

  const best = us.buildEnqueueBody({ pageUrl: "https://site/ep1", maxHeight: 0 });
  assert.equal("maxHeight" in best, false, "最高画质不应把 0 传给服务端");

  const noRef = us.buildEnqueueBody({ pageUrl: "https://site/ep1" });
  assert.equal(noRef.referer, "https://site/ep1", "referer 缺省回落到页面地址");
  assert.equal(noRef.title, undefined);
});

test("api() 走 fetch 时：URL/方法/JSON 头/请求体都正确", async () => {
  const calls = [];
  const { us, sandbox } = loadUserscript();
  sandbox.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, job: { id: "job_1" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const r = await us.api("/api/download", { method: "POST", body: { url: "https://x/e.mp4" } });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:9527/api/download");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { url: "https://x/e.mp4" });
  assert.equal(calls[0].init.credentials, "omit");
});

test("api() 把本地服务的拒绝翻译成人话（403/415/429）", async () => {
  const { us, sandbox } = loadUserscript();
  const cases = [
    [403, "forbidden", "本地服务不认识这个来源"],
    [415, "content type", "请求体不是 JSON"],
    [429, "rate", "请求太频繁"],
  ];
  for (const [status, msg, needle] of cases) {
    sandbox.fetch = async () =>
      new Response(JSON.stringify({ ok: false, error: msg }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const r = await us.api("/api/download", { method: "POST", body: {} });
    assert.equal(r.ok, false);
    assert.equal(r.status, status);
    assert.ok(r.data.error.includes(needle), `403/415/429 应带提示，实际：${r.data.error}`);
  }
});

test("api() 网络失败返回 status 0 而不是抛异常", async () => {
  const { us, sandbox } = loadUserscript();
  sandbox.fetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  const r = await us.api("/api/health");
  assert.equal(r.ok, false);
  assert.equal(r.status, 0);
  assert.ok(String(r.data.error).length > 0);
});

test("setServiceUrl 允许改地址且校验协议", () => {
  const { us } = loadUserscript();
  assert.equal(us.setServiceUrl("http://127.0.0.1:9999/"), true);
  assert.equal(us.serviceUrl(), "http://127.0.0.1:9999");
  assert.equal(us.setServiceUrl("javascript:alert(1)"), false);
});

test("浏览器装配路径：boot() 在最小 DOM 桩上跑通，不抛异常", async () => {
  const makeEl = (tag = "div") => ({
    tagName: String(tag).toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    className: "",
    textContent: "",
    title: "",
    value: "",
    href: "",
    download: "",
    disabled: false,
    innerHTML: "",
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    append(...cs) {
      this.children.push(...cs);
    },
    replaceChildren(...cs) {
      this.children = cs;
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    querySelector() {
      return makeEl();
    },
    querySelectorAll() {
      return [];
    },
    attachShadow() {
      return makeEl("shadow-root");
    },
    remove() {},
    click() {},
  });

  const doc = {
    readyState: "complete",
    documentElement: makeEl("html"),
    body: makeEl("body"),
    head: makeEl("head"),
    baseURI: "https://example.test/anime/01",
    createElement: (t) => makeEl(t),
    createDocumentFragment: () => makeEl("fragment"),
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const win = { addEventListener() {}, prompt: () => null, open: () => ({}) };
  win.top = win;
  win.self = win;

  const menuCommands = [];
  const bootErrors = [];
  const sandbox = {
    console: { log: (...a) => console.log(...a), error: (...a) => bootErrors.push(a.map(String).join(" ")) },
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    fetch: (...args) => globalThis.fetch(...args),
    localStorage: { getItem: () => null, setItem() {} },
    document: doc,
    window: win,
    unsafeWindow: win,
    location: { href: "https://example.test/anime/01", hostname: "example.test" },
    GM_registerMenuCommand: (label, fn) => {
      menuCommands.push({ label, fn });
    },
  };
  vm.createContext(sandbox);
  assert.doesNotThrow(() => vm.runInContext(SOURCE, sandbox, { filename: "video-harvester.user.js" }));
  assert.equal(sandbox.__VH_US__, undefined, "浏览器路径不应再导出测试钩子");

  // 等 health 请求（async）落地，避免未处理拒绝
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(bootErrors, [], "boot() 不应吞掉异常：" + bootErrors.join(" | "));
  assert.equal(menuCommands.length, 2, "应注册「开合面板」与「设置服务地址」两个菜单");
  assert.ok(menuCommands.some((m) => m.label.includes("开合面板")));
  assert.ok(doc.body.children.length >= 1, "脚本容器应挂到 body");
});

// 真实探针：只在 VH_LIVE=1 时跑（默认离线，保证 npm test 不依赖网络）
test("真实链路：油猴脚本的 api() 能直连本地 9527 探针", { skip: process.env.VH_LIVE !== "1" }, async () => {
  const { us } = loadUserscript();
  const health = await us.api("/api/health");
  assert.equal(health.ok, true, "本地服务应在 9527 运行（npm start）");

  const probe = await us.api("/api/probe", {
    method: "POST",
    body: { url: "https://www.bilibili.com/video/BV1GJ411x7h7" },
    timeout: 120000,
  });
  assert.equal(probe.ok, true, JSON.stringify(probe.data).slice(0, 300));
  assert.ok(Array.isArray(probe.data.formats), "探针结果应带回 formats");
});
