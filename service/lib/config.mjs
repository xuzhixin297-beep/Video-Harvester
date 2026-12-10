import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

/** 合并 config.json + 本机私有 config.local.json（后者优先，且不入库） */
export function loadConfig(overrides = {}) {
  const base = readJson(path.join(ROOT, "config.json"));
  const local = readJson(CONFIG_LOCAL);
  const cfg = { ...DEFAULTS, ...base, ...local, ...overrides };
  if (!path.isAbsolute(cfg.downloadDir)) {
    cfg.downloadDir = path.resolve(ROOT, cfg.downloadDir);
  }
  cfg.port = Number(cfg.port) || 9527;
  cfg.concurrency = Math.max(1, Math.min(8, Number(cfg.concurrency) || 2));
  cfg.defaultMaxHeight = Number(cfg.defaultMaxHeight) || 1080;
  return cfg;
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
