import { fetchText, headRequest, normalizeTarget } from "./httpfetch.mjs";

/**
 * 播放页兜底提取：很多国内影视站（九九影院这类）的播放页是 JS 播放器，
 * 视频地址不在 HTML 里，而是要执行脚本/请求播放接口才拿得到。
 * yt-dlp 的 generic 提取器经常直接放弃，结果是「这个站不认识」。
 *
 * 这里做的是不依赖浏览器的最小兜底：把页面（以及页面里的 iframe / 播放器脚本）
 * 抓下来，扫出 .m3u8 / .mp4 之类的媒体地址，验证可用后交给 HLS 下载引擎。
 * 它不执行页面 JS，也不去碰播放接口的加密参数——扫不到就老实报错，不猜。
 */

const MEDIA_EXT = "(?:m3u8|mp4|flv|webm)";
const ABS_RE = new RegExp(`https?://[^\\s"'\`<>()\\\\]+?\\.${MEDIA_EXT}(?:\\?[^\\s"'\`<>()\\\\]*)?`, "gi");
const REL_RE = new RegExp(
  `["'\`(]([^"'\`()\\s<>]{1,400}?\\.${MEDIA_EXT}(?:\\?[^"'\`()\\s<>]*)?)["'\`)]`,
  "gi",
);
const MAX_IFRAMES = 6;
const MAX_SCRIPTS = 3;
const PLAYER_SCRIPT_RE = /(player|video|vod|hls|m3u8|play|index)/i;

/** 把 JSON 转义过的斜杠、HTML 实体还原，否则 https:\/\/... 扫不到 */
export function unescapePageText(html) {
  return String(html || "")
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/&#x2F;/gi, "/");
}

const TITLE_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
  "&ndash;": "–",
  "&hellip;": "…",
};

export function decodeTitleEntities(input) {
  return String(input || "").replace(/&[a-z#0-9x]+;/gi, (m) => TITLE_ENTITIES[m.toLowerCase()] ?? TITLE_ENTITIES[m] ?? m);
}

function stripTags(input) {
  return String(input || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * 播放页标题：优先 og:title / twitter:title（站点给搜索引擎的「视频真名」），
 * 其次正文 <h1>，最后才是 <title>（常带「- 某某影院」「在线观看」这类尾巴）。
 * 纯函数，方便单测。
 */
export function extractPageTitle(html) {
  const src = unescapePageText(html);
  const metaRe = /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:title|twitter:title)["'][^>]*>/gi;
  for (const tag of String(src).match(metaRe) || []) {
    const c = tag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const v = decodeTitleEntities(c?.[1] ?? c?.[2] ?? "").trim();
    if (v) return v.slice(0, 200);
  }
  const h1 = src.match(/<h1[^>]*>([\s\S]{1,400}?)<\/h1>/i);
  if (h1) {
    const v = decodeTitleEntities(stripTags(h1[1])).trim();
    if (v) return v.slice(0, 200);
  }
  const t = src.match(/<title[^>]*>([\s\S]{1,400}?)<\/title>/i);
  if (t) {
    const v = decodeTitleEntities(stripTags(t[1])).trim();
    if (v) return v.slice(0, 200);
  }
  return "";
}

function mediaKind(url) {
  return /\.m3u8(?:$|[?#])/i.test(url) ? "hls" : "file";
}

function toAbsolute(candidate, baseUrl) {
  try {
    const u = new URL(candidate, baseUrl);
    if (!/^https?:$/i.test(u.protocol)) return null;
    return normalizeTarget(u.toString());
  } catch {
    return null;
  }
}

/**
 * 从一段 HTML/JS 文本里扫出媒体地址（纯函数，方便单测）。
 * 顺序：m3u8 优先（HLS 能拿到多清晰度），其次直链文件。
 */
export function scanPageForMedia(html, baseUrl) {
  const text = unescapePageText(html);
  const seen = new Set();
  const out = [];
  const push = (candidate) => {
    const abs = toAbsolute(candidate.trim(), baseUrl);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    out.push({ url: abs, kind: mediaKind(abs) });
  };

  for (const m of text.matchAll(ABS_RE)) push(m[0]);
  for (const m of text.matchAll(REL_RE)) push(m[1]);

  // 播放器常把地址塞进 base64（如 "aHR0cHM6Ly8uLi5tM3U4"），能解出 http 且含媒体的就收
  for (const m of text.matchAll(/["']([A-Za-z0-9+/]{40,}={0,2})["']/g)) {
    try {
      const decoded = Buffer.from(m[1], "base64").toString("utf8");
      if (/^https?:\/\//i.test(decoded) && new RegExp(`\\.${MEDIA_EXT}`, "i").test(decoded)) {
        push(decoded);
      }
    } catch {
      // 不是 base64，跳过
    }
  }

  return out.sort((a, b) => (a.kind === "hls" ? -1 : 1) - (b.kind === "hls" ? -1 : 1));
}

function iframeSrcs(html, baseUrl) {
  return [...String(html).matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => toAbsolute(m[1], baseUrl))
    .filter(Boolean)
    .slice(0, MAX_IFRAMES);
}

function playerScriptSrcs(html, baseUrl) {
  return [...String(html).matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => toAbsolute(m[1], baseUrl))
    .filter((u) => u && PLAYER_SCRIPT_RE.test(u))
    .slice(0, MAX_SCRIPTS);
}

/**
 * 抓播放页 → 扫媒体地址；页面里没有就进一层 iframe / 播放器脚本再扫。
 * 返回候选列表（未验证），可能为空。
 */
export async function collectPageMedia(pageUrl, { headers = {}, referer = "", timeoutMs = 20000, log = () => {} } = {}) {
  const reqHeaders = { "user-agent": headers["user-agent"] || "Mozilla/5.0", ...headers };
  if (referer) reqHeaders.referer = referer;

  const page = await fetchText(pageUrl, { headers: reqHeaders, timeoutMs });
  const direct = scanPageForMedia(page.text, page.url);
  if (direct.length) return direct;

  log?.("播放页里没直接扫到媒体地址，继续检查 iframe 和播放器脚本…");

  const visited = new Set([page.url]);
  for (const src of [...iframeSrcs(page.text, page.url), ...playerScriptSrcs(page.text, page.url)]) {
    if (visited.has(src)) continue;
    visited.add(src);
    try {
      const sub = await fetchText(src, { headers: reqHeaders, timeoutMs, maxBytes: 2 * 1024 * 1024 });
      const found = scanPageForMedia(sub.text, sub.url);
      if (found.length) return found;
    } catch (e) {
      log?.(`跳过 ${src.split("?")[0]}：${e.message}`);
    }
  }
  return [];
}

/** 从 master 播放列表里取第一个变体的分辨率（单码率列表没有 STREAM-INF，返回 null） */
function readVariantMeta(text) {
  const line = String(text || "")
    .split(/\r?\n/)
    .find((l) => l.trim().startsWith("#EXT-X-STREAM-INF:"));
  if (!line) return { height: null, bandwidth: null };
  const attrs = line.slice(line.indexOf(":") + 1);
  const get = (name) => (attrs.match(new RegExp(`${name}=("[^"]*"|[^,]*)`)) || [])[1]?.replace(/"/g, "");
  const height = Number((get("RESOLUTION") || "").split("x")[1]) || null;
  const bandwidth = Number(get("BANDWIDTH")) || null;
  return { height, bandwidth };
}

/** 验证候选真的可下载：m3u8 要能读到 #EXTM3U，直链文件要 HEAD 到 2xx */
export async function verifyMediaCandidate(candidate, { headers = {}, referer = "", timeoutMs = 15000 } = {}) {
  const reqHeaders = { "user-agent": headers["user-agent"] || "Mozilla/5.0", ...headers };
  if (referer) reqHeaders.referer = referer;
  try {
    if (candidate.kind === "hls") {
      const res = await fetchText(candidate.url, { headers: reqHeaders, timeoutMs, maxBytes: 64 * 1024 });
      if (!res.text.includes("#EXTM3U")) return null;
      const meta = readVariantMeta(res.text);
      return { url: candidate.url, kind: "hls", height: meta.height, bandwidth: meta.bandwidth };
    }
    const head = await headRequest(candidate.url, { headers: reqHeaders, timeoutMs });
    if (head.status >= 200 && head.status < 300) {
      return { url: candidate.url, kind: "file", height: null, bandwidth: null };
    }
  } catch {
    // 验证失败就当这个候选不可用，换下一个
  }
  return null;
}

/**
 * 播放页 → 全部可用媒体地址（验证过）。
 * 同一个页面里可能既有多清晰度、又有多集（有些站把整季的 m3u8 都塞在一个页面里），
 * 所以这里返回列表而不是单个地址，让上层能选、能展示给用户。
 */
export async function resolvePageMediaCandidates(pageUrl, opts = {}, { limit = 8 } = {}) {
  const candidates = await collectPageMedia(pageUrl, opts);
  if (!candidates.length) return [];
  const out = [];
  const seen = new Set();
  for (const candidate of candidates.slice(0, limit)) {
    const verified = await verifyMediaCandidate(candidate, opts);
    if (!verified || seen.has(verified.url)) continue;
    seen.add(verified.url);
    out.push({ ...verified, order: out.length });
  }
  // HLS 优先；同类型里分辨率高的排前面；其余保持页面里的先后顺序（通常第一集在最前）
  out.sort((a, b) => {
    const ka = a.kind === "hls" ? 0 : 1;
    const kb = b.kind === "hls" ? 0 : 1;
    return ka - kb || (b.height || 0) - (a.height || 0) || a.order - b.order;
  });
  return out;
}

/** 默认选中的候选：第一路 HLS（或第一个可用地址） */
export function pickDefaultMedia(candidates = []) {
  return candidates.find((c) => c.kind === "hls") || candidates[0] || null;
}

/**
 * 播放页 → 一个可下载媒体地址（带验证）。
 * 找不到返回 null，由调用方给出「扫描不到」的明确报错。
 */
export async function resolvePageMedia(pageUrl, opts = {}) {
  return pickDefaultMedia(await resolvePageMediaCandidates(pageUrl, opts));
}

// 探测阶段解析出的「播放页 → 媒体地址」缓存：
// 面板拿页面 URL 入队时，下载阶段据此把目标换成真正的 m3u8/文件地址。
const PAGE_MEDIA_TTL = 15 * 60 * 1000;
const pageMediaCache = new Map();

export function rememberPageMedia(pageUrl, mediaUrl) {
  if (!pageUrl || !mediaUrl) return;
  pageMediaCache.set(String(pageUrl), { mediaUrl: String(mediaUrl), at: Date.now() });
  if (pageMediaCache.size > 200) {
    const oldest = [...pageMediaCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) pageMediaCache.delete(oldest[0]);
  }
}

export function lookupPageMedia(pageUrl) {
  const hit = pageMediaCache.get(String(pageUrl));
  if (!hit) return null;
  if (Date.now() - hit.at > PAGE_MEDIA_TTL) {
    pageMediaCache.delete(String(pageUrl));
    return null;
  }
  return hit.mediaUrl;
}

export function clearPageMediaCache() {
  pageMediaCache.clear();
}
