import https from "node:https";
import http from "node:http";
import { resolveFfmpeg } from "./binaries.mjs";
import { run } from "./proc.mjs";

/** 把用户输入（1080 / 720p / best / 4k）解析成最大高度，null 表示不限制 */
export function parseMaxHeight(value, fallback = 1080) {
  if (value === undefined || value === null || value === "") return fallback;
  const text = String(value).trim().toLowerCase();
  if (["best", "max", "maxres", "最高", "最佳"].includes(text)) return null;
  const m = text.match(/(\d{3,4})/);
  if (!m) return fallback;
  const n = Number(m[1]);
  return n >= 120 && n <= 4320 ? n : fallback;
}

const CODEC_ORDER = { avc1: 0, h264: 0, hev1: 1, hvc1: 1, h265: 1, av01: 2, vp9: 2, vp09: 2 };

function codecRank(codec = "") {
  const key = String(codec).toLowerCase().split(".")[0];
  return CODEC_ORDER[key] ?? 5;
}

export function classifyFormat(f) {
  const ext = (f.ext || "").toLowerCase();
  const vcodec = f.vcodec && f.vcodec !== "none" ? f.vcodec : null;
  const acodec = f.acodec && f.acodec !== "none" ? f.acodec : null;
  const protocol = f.protocol || "";
  const hasVideo = Boolean(vcodec) || (ext === "m3u8" && !acodec);
  const hasAudio = Boolean(acodec);
  return {
    id: f.format_id,
    ext,
    protocol,
    hasVideo,
    hasAudio,
    height: Number(f.height) || null,
    width: Number(f.width) || null,
    fps: Number(f.fps) || null,
    tbr: Number(f.tbr) || null,
    vcodec,
    acodec,
    filesize: Number(f.filesize || f.filesize_approx) || null,
    note: f.format_note || "",
    format: f.format || "",
  };
}

/**
 * 从 yt-dlp -J 的响应里整理出面板要展示的格式。
 * 返回按“推荐度”排序的格式数组（只包含可下载的完整格式）。
 */
export function shapeFormats(info) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const shaped = formats.map(classifyFormat);
  const complete = shaped.filter((f) => f.hasVideo && f.hasAudio);
  const videoOnly = shaped.filter((f) => f.hasVideo && !f.hasAudio);
  const audioOnly = shaped.filter((f) => !f.hasVideo && f.hasAudio);

  // 同样高度只保留一个（AVC 优先、码率高者优先）
  const byHeight = new Map();
  for (const f of [...complete, ...videoOnly]) {
    if (!f.height) continue;
    const prev = byHeight.get(f.height);
    if (!prev) {
      byHeight.set(f.height, f);
      continue;
    }
    const better =
      codecRank(f.vcodec) < codecRank(prev.vcodec) ||
      (codecRank(f.vcodec) === codecRank(prev.vcodec) && (f.tbr || 0) > (prev.tbr || 0));
    if (better) byHeight.set(f.height, f);
  }
  const bestAudio =
    [...audioOnly].sort(
      (a, b) => (b.tbr || 0) - (a.tbr || 0) || (b.filesize || 0) - (a.filesize || 0)
    )[0] || null;

  const list = [...byHeight.values()]
    .sort((a, b) => (b.height || 0) - (a.height || 0))
    .map((f) => ({
      ...f,
      label: f.height ? `${f.height}p` : f.note || f.format || "源",
      kind: f.hasAudio ? "muxed" : "video-only",
      audio: f.hasAudio ? null : bestAudio ? { id: bestAudio.id, ext: bestAudio.ext } : null,
    }));

  return {
    formats: list,
    audio: bestAudio ? { id: bestAudio.id, ext: bestAudio.ext, tbr: bestAudio.tbr } : null,
    bestAudioId: bestAudio?.id || null,
  };
}

/**
 * 根据面板选择构造 yt-dlp -f 表达式。
 * 选具体高度：优先「该高度视频 + 最佳音频」，否则用同高度完整格式。
 */
export function buildFormatSelector({ height = null, maxHeight = null, formatId = null } = {}) {
  if (formatId) return String(formatId);
  const cap = height ?? maxHeight;
  const h = cap == null ? "" : `[height<=${cap}]`;
  return (
    `bestvideo${h}+bestaudio/bestvideo${h}/best${h}/best`
  );
}

/**
 * 探测结果 → 面板 payload 的格式列表。
 * 各引擎返回的 formats 可能“已经整理过”（normalizeInfo / probeFallback），
 * 再 shape 一次会丢 id 和音轨信息，所以统一在这里把关。
 */
export function finalizeProbe(info) {
  if (info?.shaped) {
    return {
      formats: Array.isArray(info.formats) ? info.formats : [],
      audio: info.audio || null,
      bestAudioId: info.bestAudioId || null,
    };
  }
  return shapeFormats(info || {});
}

/** 给面板生成“推荐选项”按钮 */
export function recommendedOptions(info, { maxHeight = 1080 } = {}) {
  const { formats } = shapeFormats(info);
  const heights = [...new Set(formats.map((f) => f.height).filter(Boolean))].sort((a, b) => b - a);
  const options = [];
  const has = (h) => heights.includes(h);
  const label = (h, text) => ({ key: String(h), label: text, maxHeight: h });
  if (has(4320)) options.push(label(4320, "8K 4320p"));
  if (has(2160)) options.push(label(2160, "4K 2160p"));
  if (has(1440)) options.push(label(1440, "2K 1440p"));
  if (has(1080)) options.push(label(1080, "1080p"));
  if (has(720)) options.push(label(720, "720p"));
  if (maxHeight && !heights.includes(maxHeight)) {
    options.unshift({ key: `max${maxHeight}`, label: `最高 ≤${maxHeight}p`, maxHeight });
  }
  options.push({ key: "best", label: "最佳画质", maxHeight: null });
  return options;
}

const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata.azure.com"]);

function normalizeTarget(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error("地址不是合法的 URL"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("只支持 http(s) 视频地址");
  if (METADATA_HOSTS.has(u.hostname)) throw new Error("不允许访问云元数据地址");
  return u.toString();
}

const fetchText = (url, { headers = {}, redirect = 3 } = {}) =>
  new Promise((resolve, reject) => {
    let target;
    try { target = normalizeTarget(url); } catch (e) { return reject(e); }
    const mod = target.startsWith("https") ? https : http;
    const req = mod.get(target, { headers, timeout: 25000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirect > 0) {
        res.resume();
        let next;
        try {
          next = new URL(res.headers.location, target).toString();
          if (!/^https?:/i.test(next)) throw new Error("重定向到了非 http(s) 地址，已拒绝");
        } catch (e) {
          return reject(e instanceof Error ? e : new Error("重定向地址非法"));
        }
        return fetchText(next, { headers, redirect: redirect - 1 }).then(resolve, reject);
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
        if (bytes > MAX_FETCH_BYTES) {
          req.destroy();
          reject(new Error("页面内容过大（超过 8MB），已放弃解析"));
          return;
        }
        data += c;
      });
      res.on("end", () => resolve({ text: data, url: target, headers: res.headers }));
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
  });

/** URL 里的文件名解码失败时退回原文，别让一个怪名字炸掉整个探测 */
function safeDecode(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** 解析 HLS master playlist，返回各清晰度变体 */
export function parseM3u8Master(text, baseUrl) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const variants = [];
  let pending = null;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const attrs = line.slice("#EXT-X-STREAM-INF:".length);
      const get = (name) => (attrs.match(new RegExp(`${name}=("[^"]*"|[^,]*)`)) || [])[1]?.replace(/"/g, "");
      pending = {
        width: Number(get("RESOLUTION")?.split("x")[0]) || null,
        height: Number(get("RESOLUTION")?.split("x")[1]) || null,
        bandwidth: Number(get("BANDWIDTH")) || null,
        frameRate: Number(get("FRAME-RATE")) || null,
        codecs: get("CODECS") || "",
      };
    } else if (!line.startsWith("#") && pending) {
      variants.push({ ...pending, url: new URL(line, baseUrl).toString() });
      pending = null;
    }
  }
  // 纯媒体播放列表（没有 master）也当作单变体
  if (!variants.length && lines.some((l) => l.startsWith("#EXTINF") || l.startsWith("#EXT-X-TARGETDURATION"))) {
    variants.push({ width: null, height: null, bandwidth: null, url: baseUrl });
  }
  return variants;
}

/** 当 yt-dlp 不认这个站时：用 HLS/直链解析兜底，产出统一 info 结构 */
export async function probeFallback(url, { headers = {}, referer = "" } = {}) {
  const reqHeaders = { "user-agent": headers["user-agent"] || "Mozilla/5.0", ...headers };
  if (referer) reqHeaders.referer = referer;
  const res = await fetchText(url, { headers: reqHeaders });
  const contentType = String(res.headers["content-type"] || "");
  const finalUrl = res.url;

  if (/mpegurl|m3u8/i.test(contentType) || /\.m3u8(\?|$)/i.test(finalUrl) || res.text.includes("#EXTM3U")) {
    const variants = parseM3u8Master(res.text, finalUrl);
    if (!variants.length) throw new Error("这个 HLS 播放列表里没有可下载的清晰度");
    const formats = variants
      .map((v, i) => ({
        id: `hls-${v.height || i}`,
        ext: "mp4",
        protocol: "m3u8_native",
        hasVideo: true,
        hasAudio: true,
        height: v.height,
        width: v.width,
        fps: v.frameRate,
        tbr: v.bandwidth ? Math.round(v.bandwidth / 1000) : null,
        vcodec: v.codecs?.split(",")[0] || "h264",
        acodec: "aac",
        filesize: null,
        note: v.height ? `${v.height}p` : "HLS",
        format: `${v.height || "auto"}p (HLS)`,
        url: v.url,
        label: v.height ? `${v.height}p` : "HLS",
        kind: "muxed",
        audio: null,
      }))
      .sort((a, b) => (b.height || 0) - (a.height || 0));
    return {
      ok: true,
      engine: "hls-fallback",
      url,
      webpage_url: finalUrl,
      title: safeDecode(finalUrl.split("/").pop()?.split("?")[0] || "video"),
      duration: null,
      thumbnail: null,
      formats,
      audio: null,
      shaped: true,
      extractor: "generic-hls",
      is_live: false,
      _raw: { masterText: res.text },
    };
  }

  if (/^image\//i.test(contentType)) throw new Error("这个链接是图片，不是视频");
  // 直链媒体文件：用 ffprobe 读分辨率（带上防盗链 Referer / UA，否则部分站点会 403）
  const ff = resolveFfmpeg();
  if (!ff.ffprobe) throw new Error("缺少 ffprobe，无法探测直链视频");
  const ffHeaders = Object.entries(reqHeaders)
    .filter(([k]) => /^(referer|origin|user-agent|cookie)$/i.test(k))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n");
  const r = await run(ff.ffprobe, [
    "-v", "error",
    ...(ffHeaders ? ["-headers", ffHeaders + "\r\n"] : []),
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height,codec_name,avg_frame_rate",
    "-show_entries", "format=format_name,duration,size,bit_rate",
    "-of", "json",
    finalUrl,
  ], { timeoutMs: 30000 });
  if (!r.ok) throw new Error(`这个链接既不是能识别的页面，也不是可直接下载的视频（${r.summary || "探测失败"}）`);
  const data = JSON.parse(r.stdout || "{}");
  const v = data.streams?.[0] || {};
  const f = data.format || {};
  const height = Number(v.height) || null;
  return {
    ok: true,
    engine: "direct-media",
    url,
    webpage_url: finalUrl,
    title: safeDecode(finalUrl.split("/").pop()?.split("?")[0] || "video"),
    duration: f.duration ? Number(f.duration) : null,
    thumbnail: null,
    formats: [
      {
        id: "direct",
        ext: (finalUrl.split("?")[0].split(".").pop() || "mp4").toLowerCase(),
        protocol: "https",
        hasVideo: true,
        hasAudio: true,
        height,
        width: Number(v.width) || null,
        fps: v.avg_frame_rate ? Math.round(Number(v.avg_frame_rate.split("/")[0]) / Number(v.avg_frame_rate.split("/")[1] || 1)) : null,
        tbr: f.bit_rate ? Math.round(Number(f.bit_rate) / 1000) : null,
        vcodec: v.codec_name || null,
        acodec: null,
        filesize: f.size ? Number(f.size) : null,
        note: height ? `${height}p` : "直链",
        format: `${height ? `${height}p` : ""} 直链`,
        url: finalUrl,
        label: height ? `${height}p` : "直链",
        kind: "muxed",
        audio: null,
      },
    ],
    audio: null,
    shaped: true,
    extractor: "direct",
    is_live: false,
  };
}
