import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadConfig } from "../service/lib/config.mjs";

test("loadConfig 把坏配置归一成安全值，而不是留给下载中途炸", () => {
  const cfg = loadConfig({
    container: "avi",
    networkProxy: "javascript:alert(1)",
    preferCodec: "",
    extraYtDlpArgs: ["--proxy", "", 42, "x".repeat(300)],
    defaultMaxHeight: 99999,
    concurrency: 99,
    host: "",
  });
  assert.equal(cfg.container, "mp4", "不支持的容器退回 mp4");
  assert.equal(cfg.networkProxy, "", "非法的代理地址被清空");
  assert.equal(cfg.preferCodec, "avc1");
  assert.equal(cfg.defaultMaxHeight, 4320, "分辨率上限钳到 4320");
  assert.equal(cfg.concurrency, 8, "并发钳到 8");
  assert.deepEqual(cfg.extraYtDlpArgs, ["--proxy", "42"], "过滤空值/超长参数");
  assert.equal(cfg.host, "127.0.0.1");
});

test("loadConfig 把下载目录归一成绝对路径", () => {
  const cfg = loadConfig({ downloadDir: "downloads" });
  assert.ok(path.isAbsolute(cfg.downloadDir));
});

test("loadConfig 接受合法配置不改动", () => {
  const cfg = loadConfig({
    container: "mkv",
    networkProxy: "socks5://127.0.0.1:1080",
    extraYtDlpArgs: ["--no-playlist"],
    defaultMaxHeight: 1440,
    concurrency: 3,
  });
  assert.equal(cfg.container, "mkv");
  assert.equal(cfg.networkProxy, "socks5://127.0.0.1:1080");
  assert.deepEqual(cfg.extraYtDlpArgs, ["--no-playlist"]);
  assert.equal(cfg.defaultMaxHeight, 1440);
  assert.equal(cfg.concurrency, 3);
});
