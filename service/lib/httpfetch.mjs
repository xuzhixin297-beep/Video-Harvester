import https from "node:https";
import http from "node:http";

export const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata.azure.com"]);

/** 只放行 http(s)，并拒绝云元数据地址（防止把本机身份令牌当成视频地址抓） */
export function normalizeTarget(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error("地址不是合法的 URL");
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error("只支持 http(s) 视频地址");
  if (METADATA_HOSTS.has(u.hostname)) throw new Error("不允许访问云元数据地址");
  return u.toString();
}

/**
 * 取文本（HTML / m3u8 / JSON）。
 * maxBytes 是调用方要的读取上限：拿到足够内容就主动断开，不把整个视频文件读进内存。
 */
export const fetchText = (url, { headers = {}, redirect = 3, timeoutMs = 25000, maxBytes = MAX_FETCH_BYTES } = {}) =>
  new Promise((resolve, reject) => {
    let target;
    try {
      target = normalizeTarget(url);
    } catch (e) {
      return reject(e);
    }
    const mod = target.startsWith("https") ? https : http;
    const req = mod.get(target, { headers, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirect > 0) {
        res.resume();
        let next;
        try {
          next = new URL(res.headers.location, target).toString();
          if (!/^https?:/i.test(next)) throw new Error("重定向到了非 http(s) 地址，已拒绝");
        } catch (e) {
          return reject(e instanceof Error ? e : new Error("重定向地址非法"));
        }
        return fetchText(next, { headers, redirect: redirect - 1, timeoutMs, maxBytes }).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = "";
      let bytes = 0;
      res.setEncoding("utf8");
      res.on("data", (c) => {
        bytes += Buffer.byteLength(c);
        if (bytes > maxBytes) {
          req.destroy();
          // 读到上限也算成功：调用方只要开头一段（播放列表 / 页面片段）
          res.removeAllListeners("data");
          resolve({ text: data, url: target, headers: res.headers, truncated: true });
          return;
        }
        data += c;
      });
      res.on("end", () => resolve({ text: data, url: target, headers: res.headers, truncated: false }));
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
  });

/** 探测直链是否真的存在（只看响应头和 content-type，不下载内容） */
export const headRequest = (url, { headers = {}, timeoutMs = 15000 } = {}) =>
  new Promise((resolve, reject) => {
    let target;
    try {
      target = normalizeTarget(url);
    } catch (e) {
      return reject(e);
    }
    const mod = target.startsWith("https") ? https : http;
    const req = mod.request(target, { method: "HEAD", headers, timeout: timeoutMs }, (res) => {
      res.resume();
      resolve({
        status: res.statusCode,
        contentType: String(res.headers["content-type"] || ""),
        contentLength: Number(res.headers["content-length"]) || 0,
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.end();
  });
