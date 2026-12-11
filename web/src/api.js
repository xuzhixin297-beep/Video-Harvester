async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data.error || `请求失败（${res.status}）`);
    err.raw = data.raw;
    err.status = res.status;
    throw err;
  }
  return data;
}

export const getHealth = () => request("/api/health");
export const getConfig = () => request("/api/config");
export const saveConfig = (patch) =>
  request("/api/config", { method: "POST", body: JSON.stringify(patch) });
export const probe = (payload) =>
  request("/api/probe", { method: "POST", body: JSON.stringify(payload) });
export const startDownload = (payload) =>
  request("/api/download", { method: "POST", body: JSON.stringify(payload) });
export const listJobs = () => request("/api/jobs");
export const cancelJob = (id) => request(`/api/jobs/${id}/cancel`, { method: "POST" });
export const retryJob = (id) => request(`/api/jobs/${id}/retry`, { method: "POST" });
export const removeJob = (id) => request(`/api/jobs/${id}`, { method: "DELETE" });
export const openJob = (id) => request(`/api/jobs/${id}/open`, { method: "POST" });
export const revealJob = (id) => request(`/api/jobs/${id}/reveal`, { method: "POST" });
export const openDownloadDir = () => request("/api/open-dir", { method: "POST" });
export const pauseQueue = () => request("/api/queue/pause", { method: "POST" });
export const resumeQueue = () => request("/api/queue/resume", { method: "POST" });
export const clearJobs = (finishedOnly = true) =>
  request("/api/jobs/clear", { method: "POST", body: JSON.stringify({ finishedOnly }) });

/** 订阅服务端事件流；返回关闭函数 */
export function connectEvents({ onJob, onRemoved, onStatus }) {
  const source = new EventSource("/api/events");
  const off = () => source.close();
  source.addEventListener("hello", (e) => {
    const data = JSON.parse(e.data);
    onStatus?.({ connected: true, stats: data.stats });
  });
  source.addEventListener("job", (e) => onJob?.(JSON.parse(e.data)));
  source.addEventListener("removed", (e) => onRemoved?.(JSON.parse(e.data)));
  source.onopen = () => onStatus?.({ connected: true });
  source.onerror = () => onStatus?.({ connected: false });
  return off;
}

export function formatBytes(n) {
  if (!n && n !== 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return "";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (x) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}
