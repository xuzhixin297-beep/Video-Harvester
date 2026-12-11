import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeHeaders, sanitizeProxy, sanitizeReferer } from "./security.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（service/lib 的上两级） */
export const ROOT = path.resolve(here, "../..");
export const VENDOR_DIR = path.join(ROOT, "vendor");
export const WEB_DIST = path.join(ROOT, "web", "dist");
export const DEVICE_STATE_DIR = path.join(ROOT, "data");
export const CONFIG_LOCAL = path.join(ROOT, "config.local.json");

const DEFAULTS = {
  host: "127.0.0.1",
  port: 9527,
  downloadDir: "downloads",
  concurrency: 2,
  defaultMaxHeight: 1080,
  preferCodec: "avc1",
  container: "mp4",
  extraYtDlpArgs: [],
  autoDownloadBinaries: true,
  networkProxy: "",
  userAgent: "",
};

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

const CONTAINERS = new Set(["mp4", "mkv", "webm"]);

/** 把任意来源的配置归一成安全值：坏值退回默认，而不是在下载中途炸掉 */
function normalize(cfg) {
  cfg.port = Number(cfg.port) || 9527;
  cfg.concurrency = Math.max(1, Math.min(8, Number(cfg.concurrency) || 2));
  cfg.defaultMaxHeight = Math.max(144, Math.min(4320, Number(cfg.defaultMaxHeight) || 1080));
  cfg.container = CONTAINERS.has(cfg.container) ? cfg.container : "mp4";
  cfg.preferCodec = typeof cfg.preferCodec === "string" && cfg.preferCodec ? cfg.preferCodec : "avc1";
  try { cfg.networkProxy = sanitizeProxy(cfg.networkProxy) || ""; } catch { cfg.networkProxy = ""; }
  cfg.userAgent = String(cfg.userAgent || "").slice(0, 512);
  cfg.extraYtDlpArgs = Array.isArray(cfg.extraYtDlpArgs)
    ? cfg.extraYtDlpArgs.map(String).filter((a) => a.length > 0 && a.length <= 256).slice(0, 32)
    : [];
  cfg.host = String(cfg.host || "127.0.0.1").slice(0, 128);
  cfg.autoDownloadBinaries = Boolean(cfg.autoDownloadBinaries);
  if (!path.isAbsolute(cfg.downloadDir)) {
    cfg.downloadDir = path.resolve(ROOT, cfg.downloadDir);
  }
  return cfg;
}

/** 合并 config.json + 本机私有 config.local.json（后者优先，且不入库） */
export function loadConfig(overrides = {}) {
  const base = readJson(path.join(ROOT, "config.json"));
  const local = readJson(CONFIG_LOCAL);
  const cfg = { ...DEFAULTS, ...base, ...local, ...overrides };
  return normalize(cfg);
}

/** 用户可见的配置文件路径（用于面板显示） */
export function configPaths() {
  return {
    config: path.join(ROOT, "config.json"),
    local: CONFIG_LOCAL,
  };
}

export function writeLocalConfig(patch) {
  const current = readJson(CONFIG_LOCAL);
  const next = { ...current, ...patch };
  fs.mkdirSync(path.dirname(CONFIG_LOCAL), { recursive: true });
  fs.writeFileSync(CONFIG_LOCAL, JSON.stringify(next, null, 2), "utf8");
  return next;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
