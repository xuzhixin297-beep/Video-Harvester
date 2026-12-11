import { apiCall, detectBase, readCookies } from "./common.js";

const $ = (id) => document.getElementById(id);
let base = null;
let tab = null;
let config = { defaultMaxHeight: 1080 };
let pageInfo = null;
let pageReferer = "";
let pageCookies = "";

const fmtSize = (n) => {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
};

const fmtDuration = (s) => {
  if (!s) return "";
  const sec = Math.round(s);
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  const pad = (x) => String(x).padStart(2, "0");
  return h ? `${h}:${pad(m % 60)}:${pad(sec % 60)}` : `${m}:${pad(sec % 60)}`;
};

function setStatus(text, tone = "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${tone ? `status-${tone}` : ""}`;
}

function showError(message) {
  const el = $("error");
  el.textContent = message;
  el.classList.remove("hidden");
}

function clearError() {
  $("error").classList.add("hidden");
}

function showSetup() {
  $("setup").classList.remove("hidden");
  $("pageSection").classList.add("hidden");
  $("mediaSection").classList.add("hidden");
  setStatus("未找到本地服务", "bad");
}

async function init() {
  setStatus("正在寻找本地服务…", "checking");
  base = await detectBase();
  if (!base) {
    showSetup();
    return;
  }
  $("setup").classList.add("hidden");
  $("baseLabel").textContent = base;
  setStatus("服务在线", "ok");

  try {
    const health = await apiCall("/api/health");
    config = health.config || config;
  } catch {}

  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = current;
  if (!tab?.url || !/^https?:/i.test(tab.url)) {
    setStatus("当前页面不支持", "bad");
    showError("这个页面（chrome:// / edge://、扩展页、新标签页）没有可抓取的内容。打开视频页面再点扩展。");
    return;
  }

  pageReferer = tab.url;
  pageCookies = await readCookies(tab.url);

  await refreshMedia();
  await loadPage();
}

async function loadPage() {
  $("pageSection").classList.remove("hidden");
  const card = $("pageCard");
  card.innerHTML = "";
  const fav = safeImage(tab.favIconUrl);
  const thumb = fav
    ? `<img class="page-thumb" src="${escapeHtml(fav)}" alt="">`
    : `<div class="page-thumb-ph">🎬</div>`;
  card.innerHTML = `
    ${thumb}
    <div class="page-info">
      <p class="page-title">${escapeHtml(tab.title || tab.url)}</p>
      <p class="page-meta">正在解析…</p>
    </div>`;

  $("qualityRow").innerHTML = "";
  $("pageHint").textContent = "";
  clearError();

  try {
    pageInfo = await apiCall("/api/probe", {
      method: "POST",
      body: JSON.stringify({ url: tab.url, referer: pageReferer, cookies: pageCookies }),
    });
  } catch (err) {
    pageInfo = null;
    card.innerHTML = `
      ${thumb}
      <div class="page-info">
        <p class="page-title">${escapeHtml(tab.title || tab.url)}</p>
        <p class="page-meta">页面级解析失败</p>
      </div>`;
    showError(err.message);
    $("pageHint").textContent =
      "这类站点常常要播放一下才暴露真实地址：先点播放器让它开始播放，再点扩展的刷新按钮，下面的“检测到的视频流”会列出可下载的 m3u8。";
    return;
  }

  const data = pageInfo;
  const pageThumb = safeImage(data.thumbnail);
  card.innerHTML = `
    ${pageThumb ? `<img class="page-thumb" src="${escapeHtml(pageThumb)}" alt="">` : thumb}
    <div class="page-info">
      <p class="page-title">${escapeHtml(data.title || tab.title || "")}</p>
      <p class="page-meta">${[data.uploader, data.duration ? fmtDuration(data.duration) : "", data.engine === "yt-dlp" ? "" : "HLS 兜底"].filter(Boolean).join(" · ")}</p>
    </div>`;

  const formats = data.formats || [];
  const opts = (data.recommended || []).slice();
  const rank = (o) => (o.maxHeight === 1080 ? 0 : o.maxHeight === 720 ? 1 : o.maxHeight === null ? 4 : 2);
  opts.sort((a, b) => rank(a) - rank(b) || (b.maxHeight ?? 0) - (a.maxHeight ?? 0));
  const bestHeight = formats[0]?.height || null;
  const chosen = opts.slice(0, 4);

  const row = $("qualityRow");
  row.innerHTML = "";
  for (const option of chosen) {
    const height = option.maxHeight;
    const size = height ? formats.find((f) => f.height === height)?.filesize : formats[0]?.filesize;
    const btn = document.createElement("button");
    btn.className = "quality-btn";
    btn.innerHTML = `<strong>${escapeHtml(option.label)}</strong><small>${height ? `≤ ${height}p` : "不限"}${size ? ` · 约 ${fmtSize(size)}` : ""}</small>`;
    btn.onclick = () => sendDownload({
      url: data.webpageUrl || tab.url,
      title: data.title,
      thumbnail: data.thumbnail,
      webpageUrl: data.webpageUrl || tab.url,
      maxHeight: height,
      label: option.label,
    }, btn, [...row.querySelectorAll("button")]);
    row.appendChild(btn);
  }
  if (bestHeight && !chosen.some((o) => o.maxHeight === bestHeight)) {
    const btn = document.createElement("button");
    btn.className = "quality-btn";
    btn.innerHTML = `<strong>原画 ${bestHeight}p</strong><small>站点最高</small>`;
    btn.onclick = () => sendDownload({
      url: data.webpageUrl || tab.url,
      title: data.title,
      thumbnail: data.thumbnail,
      webpageUrl: data.webpageUrl || tab.url,
      maxHeight: bestHeight,
      label: `原画 ${bestHeight}p`,
    }, btn, [...row.querySelectorAll("button")]);
    row.appendChild(btn);
  }
  if (data.audio) $("pageHint").textContent = "已自动匹配最佳音轨，下载后合并为一个 MP4 文件。";
}

async function sendDownload(payload, button, siblings = []) {
  clearError();
  const buttons = button ? [button, ...siblings] : [];
  buttons.forEach((b) => (b.disabled = true));
  const original = button?.innerHTML;
  if (button) button.innerHTML = `<strong>加入中…</strong><small>请稍候</small>`;
  try {
    await apiCall("/api/download", {
      method: "POST",
      body: JSON.stringify({
        url: payload.url,
        title: payload.title,
        thumbnail: payload.thumbnail,
        webpageUrl: payload.webpageUrl,
        maxHeight: payload.maxHeight,
        referer: pageReferer,
        cookies: pageCookies,
      }),
    });
    if (button) button.innerHTML = `<strong>✓ 已入队</strong><small>${escapeHtml(payload.label || "任务已创建")}</small>`;
    setTimeout(() => {
      buttons.forEach((b) => (b.disabled = false));
      if (button && original) button.innerHTML = original;
    }, 2600);
    setStatus(`已加入队列：${payload.label || ""}`, "ok");
  } catch (err) {
    if (button && original) button.innerHTML = original;
    buttons.forEach((b) => (b.disabled = false));
    showError(err.message);
  }
}

async function refreshMedia() {
  const section = $("mediaSection");
  let list = [];
  try {
    const res = await chrome.runtime.sendMessage({ type: "getMedia", tabId: tab.id });
    list = res?.media || [];
  } catch {}
  // 再从 DOM 里补一遍 <video>/<source>
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const urls = [];
        for (const v of document.querySelectorAll("video")) {
          if (v.currentSrc) urls.push({ url: v.currentSrc, type: "file" });
          if (v.src) urls.push({ url: v.src, type: "file" });
          for (const s of v.querySelectorAll("source")) {
            if (s.src) urls.push({ url: s.src, type: "file" });
          }
        }
        for (const p of performance.getEntriesByType("resource")) {
          if (/\.m3u8(\?|$)/i.test(p.name)) urls.push({ url: p.name, type: "hls" });
        }
        return urls;
      },
    });
    for (const item of injection?.result || []) {
      if (!item.url?.startsWith("blob:") && !list.some((m) => m.url === item.url)) {
        list.push({ ...item, at: Date.now() });
      }
    }
  } catch {}

  $("mediaCount").textContent = String(list.length);
  const ul = $("mediaList");
  ul.innerHTML = "";
  for (const entry of list.slice(0, 8)) {
    const li = document.createElement("li");
    li.className = "media-item";
    li.innerHTML = `<span class="media-kind">${escapeHtml(entry.type || "media")}</span><span class="media-url" title="${escapeHtml(entry.url)}">${escapeHtml(shortUrl(entry.url))}</span>`;
    const btn = document.createElement("button");
    btn.className = "btn btn-sm";
    btn.textContent = "下载";
    btn.onclick = () =>
      sendDownload({
        url: entry.url,
        title: `${tab.title || "视频"} (流)`,
        webpageUrl: entry.url,
        maxHeight: config.defaultMaxHeight,
        label: `${config.defaultMaxHeight}p 流`,
      }, btn);
    li.appendChild(btn);
    ul.appendChild(li);
  }
  if (list.length) section.classList.remove("hidden");
  else section.classList.add("hidden");
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.split("/").pop() || "";
    return `${u.hostname}${u.pathname.length > 40 ? "…/" : "/"}${tail}${u.search ? "?…" : ""}`;
  } catch {
    return url;
  }
}

function escapeHtml(text = "") {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** 只允许 http(s) 图片地址进 <img src>：网页里的图标 URL 也可能带引号/事件处理器 */
function safeImage(url = "") {
  const text = String(url || "").trim();
  return /^https?:\/\//i.test(text) ? text : "";
}

$("retry").addEventListener("click", () => init());
$("openPanel").addEventListener("click", () => {
  const target = base || "http://127.0.0.1:9527";
  chrome.tabs.create({ url: `${target}/?url=${encodeURIComponent(tab?.url || "")}` });
});
// 后台检测到的流会持续增加，popup 打开期间每 2.5 秒补一次
setInterval(() => {
  if (tab && base) refreshMedia().catch(() => {});
}, 2500);

init().catch((err) => {
  showSetup();
  showError(String(err?.message || err));
});
