// 扩展与本地服务之间的公共工具（popup 与 background 共用）
export const PORTS = [9527, 9528, 9529, 9530, 9531];

let cachedBase = null;

export async function getStoredBase() {
  const { base } = await chrome.storage.local.get("base");
  return base || null;
}

export async function detectBase() {
  if (cachedBase) return cachedBase;
  const stored = await getStoredBase();
  const candidates = stored ? [stored, ...PORTS.map((p) => `http://127.0.0.1:${p}`)] : PORTS.map((p) => `http://127.0.0.1:${p}`);
  for (const base of new Set(candidates)) {
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1200) });
      if (!res.ok) continue;
      const data = await res.json();
      if (data.app === "video-harvester") {
        cachedBase = base;
        await chrome.storage.local.set({ base });
        return base;
      }
    } catch {
      /* 这个端口没有服务，试下一个 */
    }
  }
  return null;
}

export async function apiCall(path, init) {
  const base = await detectBase();
  if (!base) throw new Error("本地服务没启动。先在项目目录运行 npm start，再点重试。");
  const res = await fetch(`${base}${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const err = new Error(data.error || `请求失败（${res.status}）`);
    err.raw = data.raw;
    throw err;
  }
  return data;
}

export async function readCookies(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  } catch {
    return "";
  }
}

export const MEDIA_PATTERN = /\.(m3u8|mp4|webm|mpd|flv|mov)(\?|#|$)/i;

export function isMediaUrl(url) {
  return MEDIA_PATTERN.test(url) || /type=m3u8|format=m3u8|\.ts(\?|$)/i.test(url);
}
