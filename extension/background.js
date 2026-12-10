// 后台：监听网络请求，把页面里的视频流地址（m3u8/mp4…）记下来给 popup 用
import { isMediaUrl } from "./common.js";

const MAX_PER_TAB = 40;
const TTL = 15 * 60 * 1000;

/** tabId -> Map(url -> entry) */
const media = new Map();

function bucket(tabId) {
  let m = media.get(tabId);
  if (!m) {
    m = new Map();
    media.set(tabId, m);
  }
  return m;
}

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const url = details.url;
    if (!isMediaUrl(url)) return;
    // 分片（.ts / .m4s）数量太多，忽略
    if (/\.(ts|m4s)(\?|#|$)/i.test(url)) return;
    const m = bucket(details.tabId);
    if (m.has(url)) return;
    m.set(url, {
      url,
      type: /\.m3u8/i.test(url) ? "hls" : /\.mpd/i.test(url) ? "dash" : "file",
      status: details.statusCode,
      at: Date.now(),
    });
    if (m.size > MAX_PER_TAB) {
      const oldest = [...m.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) m.delete(oldest[0]);
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading" && info.url) {
    media.delete(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => media.delete(tabId));

function cleanup() {
  const now = Date.now();
  for (const [, m] of media) {
    for (const [url, entry] of m) if (now - entry.at > TTL) m.delete(url);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "getMedia") {
    cleanup();
    const tabId = msg.tabId ?? sender?.tab?.id;
    const list = [...(media.get(tabId)?.values() || [])].sort((a, b) => b.at - a.at);
    sendResponse({ ok: true, media: list });
    return true;
  }
  if (msg?.type === "clearMedia") {
    media.delete(msg.tabId);
    sendResponse({ ok: true });
    return true;
  }
  return false;
});

// 安装时清一次旧数据，避免版本升级后残留
chrome.runtime.onInstalled.addListener(() => {
  media.clear();
});
