import path from "node:path";
import crypto from "node:crypto";

/**
 * 本地面板的防攻击层。
 *
 * 威胁模型：面板服务只监听 127.0.0.1，但浏览器里的**任何网页**都能向
 * http://127.0.0.1:9527 发请求（CSRF / DNS rebinding）。所以这里不做"密码"，
 * 而是用浏览器绕不过去的三重约束：
 *
 *   1. Host 必须是本机回环地址（挡 DNS rebinding：evil.com 解析到 127.0.0.1 也会被拒）
 *   2. 带 Origin 的请求必须来自本面板或浏览器扩展（网页的 Origin 改不了）
 *   3. 写操作必须 application/json（跨站 simple request 发不出这个 Content-Type，
 *      一旦要 preflight，就被第 2 条挡掉）
 *
 * 剩下的输入校验（URL/头/Cookie/目录/路径）负责限制"我们自己"别被
 * 远程内容诱导去写任意位置的文件。
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const LOOPBACK_ORIGIN_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const MAX_URL_LEN = 2048;
const MAX_HEADER_COUNT = 20;
const MAX_HEADER_LEN = 2048;
const MAX_COOKIE_LEN = 32 * 1024;
const MAX_COOKIE_COUNT = 200;

/** yt-dlp/HTTP 层会被忽略或有害的头，一律不允许透传 */
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-authenticate",
  "x-vh-token",
]);

const PROXY_PROTOCOLS = new Set(["http:", "https:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);

function splitHostPort(hostHeader) {
  const raw = String(hostHeader || "").trim().toLowerCase();
  if (!raw) return { host: "", port: "" };
  const m = raw.match(/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/);
  if (!m) return { host: "", port: "" };
  return { host: m[1], port: m[2] || "" };
}

/** Host 头必须是本机地址；用户显式改 host 监听局域网时才放行（并在启动日志里警告） */
export function hostAllowed(hostHeader, cfg = {}) {
  const { host } = splitHostPort(hostHeader);
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host)) return true;
  const bound = String(cfg.host || "").toLowerCase();
  // 只监听回环时，任何别的 Host 都视为 rebinding 尝试
  if (!bound || LOOPBACK_HOSTS.has(bound)) return false;
  // 监听 0.0.0.0 / LAN 地址：允许同地址访问，其余仍拒
  if (bound === "0.0.0.0" || bound === "::") {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host === "localhost";
  }
  return host === bound;
}

/** 能否给这个 Origin 回 CORS 头（缺 Origin 的本地客户端放行，但写操作仍要求 JSON） */
export function originAllowed(origin, cfg = {}) {
  if (!origin) return true; // curl / 我们的测试 / 非浏览器客户端
  const raw = String(origin).trim();
  if (raw === "null") return false;
  if (raw.startsWith("chrome-extension://")) return true; // 本扩展（未打包时 id 不固定）
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  if (LOOPBACK_ORIGIN_HOSTS.has(host)) {
    // 面板可能用 --port 0（测试）或任意端口访问，回环端口不限制
    return true;
  }
  const bound = String(cfg.host || "").toLowerCase();
  if (bound && !LOOPBACK_HOSTS.has(bound) && bound !== "0.0.0.0" && bound !== "::") {
    return host === bound;
  }
  if (bound === "0.0.0.0" || bound === "::") {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(host) && port === String(cfg.port || 9527);
  }
  return false;
}

/** 校验并规范化视频地址；返回 { ok, href } 或 { ok:false, error } */
export function validateTargetUrl(input) {
  if (typeof input !== "string") return { ok: false, error: "视频地址必须是字符串" };
  const raw = input.trim();
  if (!raw) return { ok: false, error: "请输入视频地址" };
  if (raw.length > MAX_URL_LEN) return { ok: false, error: "视频地址过长" };
  // 参数注入：spawn 是参数数组，理论上安全；仍拒绝以 - 开头的输入
  if (raw.startsWith("-")) return { ok: false, error: "视频地址不能以 - 开头" };
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, error: "视频地址包含非法字符" };
  if (/\s/.test(raw)) return { ok: false, error: "视频地址不能包含空白字符" };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: "请输入以 http(s):// 开头的视频地址" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "只支持 http / https 地址" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "视频地址里不要带账号密码" };
  }
  if (!parsed.hostname) return { ok: false, error: "视频地址缺少主机名" };
  return { ok: true, href: parsed.href };
}

/** 清理用户传进来的请求头，挡注入和越权头 */
export function sanitizeHeaders(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const [name, value] of Object.entries(input)) {
    if (Object.keys(out).length >= MAX_HEADER_COUNT) break;
    const key = String(name).trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) continue;
    if (FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
    let val = String(value ?? "");
    if (val.length > MAX_HEADER_LEN) val = val.slice(0, MAX_HEADER_LEN);
    if (/[\r\n\u0000]/.test(val)) continue;
    out[key] = val;
  }
  return out;
}

/** Cookie 头清洗：去掉换行/控制符，防止往 Netscape 文件里注入额外条目 */
export function sanitizeCookieHeader(input) {
  if (!input) return "";
  const raw = String(input);
  if (raw.length > MAX_COOKIE_LEN) return "";
  const parts = [];
  for (const part of raw.split(";")) {
    if (parts.length >= MAX_COOKIE_COUNT) break;
    const pair = part.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/.test(name)) continue;
    if (/[;\r\n\u0000]/.test(value)) continue;
    if (value.length > 4096) continue;
    parts.push(`${name}=${value}`);
  }
  return parts.join("; ");
}

/** 只允许 http(s) 且字符干净的 referer */
export function sanitizeReferer(input) {
  if (!input) return "";
  const v = String(input).trim().slice(0, MAX_URL_LEN);
  if (!/^https?:\/\//i.test(v)) return "";
  if (/[\s\u0000-\u001f]/.test(v)) return "";
  return v;
}

export function sanitizeProxy(input) {
  if (!input) return "";
  const v = String(input).trim();
  if (v.length > 500 || /\s/.test(v)) throw new Error("代理地址不合法");
  let parsed;
  try {
    parsed = new URL(v);
  } catch {
    throw new Error("代理地址不合法");
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol)) throw new Error("代理只支持 http/https/socks");
  return v;
}

function isUncOrDevice(p) {
  return /^\\\\/.test(p) || /^\/\//.test(p);
}

export function isInside(root, target) {
  if (!root || !target) return false;
  const r = path.resolve(root);
  const t = path.resolve(target);
  if (isUncOrDevice(t)) return false;
  const rel = path.relative(r, t);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** /api/open 之类只允许操作下载目录里的真实文件 */
export function checkOpenTarget(root, target) {
  const t = path.resolve(target);
  if (isUncOrDevice(t)) return { ok: false, error: "不允许打开网络路径" };
  if (t !== path.resolve(root) && !isInside(root, t)) return { ok: false, error: "只允许打开下载目录里的文件" };
  return { ok: true, path: t };
}

function protectedRoots() {
  const env = process.env;
  const list = [
    env.SystemRoot || "C:\\Windows",
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.ProgramData,
    env.APPDATA ? path.join(env.APPDATA, "Microsoft", "Windows", "Start Menu") : null,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Microsoft") : null,
    env.USERPROFILE ? path.join(env.USERPROFILE, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu") : null,
  ];
  return list.filter(Boolean).map((p) => path.resolve(p).toLowerCase());
}

/**
 * 下载目录必须：绝对路径、非 UNC、不在系统/自启动目录里。
 * 这条挡的是「网页诱导把下载目录改到启动文件夹」这类持久化手法。
 */
export function validateDownloadDir(input, cfg = {}) {
  if (typeof input !== "string" || !input.trim()) return { ok: false, error: "下载目录不能为空" };
  const raw = input.trim();
  if (isUncOrDevice(path.resolve(raw))) return { ok: false, error: "下载目录不能用网络路径" };
  if (!path.isAbsolute(raw)) return { ok: false, error: "请填写绝对路径，例如 D:\\Videos" };
  const abs = path.resolve(raw);
  const lower = abs.toLowerCase();
  const roots = protectedRoots();
  const startup = path.join(
    process.env.APPDATA || "",
    "Microsoft", "Windows", "Start Menu", "Programs", "Startup",
  ).toLowerCase();
  if (startup.length > 10 && (lower === startup || lower.startsWith(startup + path.sep))) {
    return { ok: false, error: "不能把下载目录设成系统启动目录" };
  }
  for (const root of roots) {
    if (lower === root || lower.startsWith(root + path.sep)) {
      return { ok: false, error: "不能把下载目录设成系统目录" };
    }
  }
  return { ok: true, path: abs };
}

/** 滑动窗口限流：挡网页/脚本刷探测接口（顺手也是防资源耗尽） */
export class RateLimiter {
  constructor({ limit = 20, windowMs = 60_000 } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  take(key = "default") {
    const now = Date.now();
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 200) {
      for (const [k, v] of this.hits) if (!v.length || now - v[v.length - 1] > this.windowMs) this.hits.delete(k);
    }
    return true;
  }
}

/** 随机文件名后缀，避免并发 Cookie 文件互相覆盖 */
export function randomTag() {
  return crypto.randomBytes(6).toString("hex");
}

/** 响应头：禁止 MIME 嗅探、限制 referer、API 不缓存 */
export function applySecurityHeaders(res, { api = false } = {}) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  if (api) res.setHeader("cache-control", "no-store");
}

export const PANEL_CSP = [
  "default-src 'self'",
  "img-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");
