import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelJob,
  clearJobs,
  connectEvents,
  formatBytes,
  formatDuration,
  getHealth,
  listJobs,
  openDownloadDir,
  openJob,
  pauseQueue,
  probe,
  removeJob,
  resumeQueue,
  retryJob,
  revealJob,
  saveConfig,
  startDownload,
} from "./api.js";
import ProbeCard from "./components/ProbeCard.jsx";
import QueueList from "./components/QueueList.jsx";
import SettingsDialog from "./components/SettingsDialog.jsx";
import Toasts from "./components/Toasts.jsx";

const ACTIVE = new Set(["queued", "running"]);

/** 候选列表里显示的短地址：主机名 + 路径末两段，避免一长串 token 把行撑爆 */
function shortUrl(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.split("/").filter(Boolean).slice(-2).join("/");
    return `${u.hostname}/${tail}${u.search ? "?…" : ""}`;
  } catch {
    return String(url).slice(0, 60);
  }
}

export default function App() {
  const [health, setHealth] = useState(null);
  const [jobs, setJobs] = useState({});
  const [stats, setStats] = useState(null);
  const [connected, setConnected] = useState(false);
  const [input, setInput] = useState("");
  const [probing, setProbing] = useState(false);
  const [probeData, setProbeData] = useState(null);
  const [probeError, setProbeError] = useState(null);
  const [selection, setSelection] = useState({ maxHeight: 1080, formatId: null, mergeAudio: false, label: "1080p" });
  const [showSettings, setShowSettings] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [paused, setPaused] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const autoProbed = useRef(false);

  const toast = useCallback((message, tone = "info") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), tone === "error" ? 8000 : 4200);
  }, []);

  const dismissToast = (id) => setToasts((prev) => prev.filter((t) => t.id !== id));

  const upsertJob = useCallback((job) => {
    setJobs((prev) => ({ ...prev, [job.id]: job }));
  }, []);

  const refreshHealth = useCallback(() => {
    getHealth()
      .then(setHealth)
      .catch((err) => toast(err.message, "error"));
  }, [toast]);

  // 初始化：健康检查 + 拉队列 + 订阅事件
  useEffect(() => {
    refreshHealth();
    listJobs()
      .then(({ jobs: list, stats: s }) => {
        setJobs(Object.fromEntries(list.map((j) => [j.id, j])));
        setStats(s);
      })
      .catch(() => {});
    let off = null;
    let timer = null;
    const start = () => {
      off = connectEvents({
        onJob: (job) => upsertJob(job),
        onRemoved: ({ id }) =>
          setJobs((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          }),
        onStatus: (s) => {
          setConnected(Boolean(s.connected));
          if (s.stats) setStats(s.stats);
        },
      });
    };
    start();
    timer = setInterval(() => {
      // SSE 断线时兜底对账（顺便刷新统计）；EventSource 重连成功会自动恢复实时推送
      if (document.hidden) return;
      listJobs()
        .then(({ jobs: list, stats: s }) => {
          setJobs(Object.fromEntries(list.map((j) => [j.id, j])));
          setStats(s);
        })
        .catch(() => {});
    }, 20000);
    return () => {
      clearInterval(timer);
      off?.();
    };
  }, [refreshHealth, upsertJob]);

  // 从扩展跳转过来时带 ?url=
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const incoming = params.get("url");
    if (incoming && !autoProbed.current) {
      autoProbed.current = true;
      setInput(incoming);
      window.history.replaceState({}, "", "/");
      runProbe(incoming).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runProbe = async (rawUrl, extra = {}) => {
    const url = String(rawUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      setProbeError("请输入以 http(s):// 开头的视频页面地址");
      return;
    }
    setProbing(true);
    setProbeError(null);
    setProbeData(null);
    try {
      const data = await probe({
        url,
        referer: extra.referer || "",
        headers: extra.headers || {},
        cookies: extra.cookies || "",
      });
      setProbeData({ ...data, referer: extra.referer || "", headers: extra.headers || {}, cookies: extra.cookies || "" });
      const opts = data.recommended || [];
      const preferred =
        opts.find((o) => o.maxHeight === data.defaultMaxHeight) ||
        opts.find((o) => o.maxHeight === 1080) ||
        opts[opts.length - 1];
      setSelection({
        maxHeight: preferred?.maxHeight ?? null,
        formatId: null,
        mergeAudio: false,
        label: preferred?.label || "最佳画质",
      });
    } catch (err) {
      setProbeError(err.message);
    } finally {
      setProbing(false);
    }
  };

  const handleProbe = (e) => {
    e?.preventDefault?.();
    const lines = input.split(/\s+/).filter(Boolean);
    if (lines.length > 1) {
      setBatchMode(true);
      setProbeError(null);
      return;
    }
    setBatchMode(false);
    runProbe(input);
  };

  const handleDownload = async (override) => {
    if (!probeData) return;
    const sel = override || selection;
    // format_id 只有 yt-dlp 引擎认；fallback（自己解析 m3u8 / ffprobe）时按高度选轨。
    const rawId = sel.formatId == null ? "" : String(sel.formatId).trim();
    const formatId =
      probeData.engine === "yt-dlp" && /^[A-Za-z0-9_-]+$/.test(rawId) ? rawId : null;
    try {
      await startDownload({
        // 优先用探测时真正解析到的地址（可能是页面里挖出来的 m3u8），
        // 输入框可能已经被用户改过，不能拿它兜底
        url: probeData.url || probeData.webpageUrl || input,
        title: probeData.title,
        thumbnail: probeData.thumbnail,
        webpageUrl: probeData.webpageUrl,
        maxHeight: sel.maxHeight,
        formatId,
        mergeAudio: sel.mergeAudio === true,
        referer: probeData.referer,
        headers: probeData.headers,
        cookies: probeData.cookies,
      });
      toast(`已加入队列：${probeData.title?.slice(0, 40) || "视频"} · ${sel.label}`, "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  const handleCandidateDownload = async (cand) => {
    if (!probeData) return;
    try {
      await startDownload({
        url: cand.url,
        title: probeData.title,
        webpageUrl: probeData.webpageUrl || input,
        maxHeight: health?.config?.defaultMaxHeight ?? 1080,
        referer: probeData.referer,
        headers: probeData.headers,
        cookies: probeData.cookies,
      });
      toast(`已加入队列：${cand.kind === "hls" ? "HLS" : "直链"}${cand.height ? ` ${cand.height}p` : ""}`, "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  const handleBatch = async () => {
    const lines = input.split(/\s+/).filter(Boolean);
    let ok = 0;
    for (const line of lines) {
      try {
        await startDownload({ url: line, maxHeight: health?.config?.defaultMaxHeight ?? 1080 });
        ok += 1;
      } catch (err) {
        toast(`${line} 入队失败：${err.message}`, "error");
      }
    }
    if (ok) toast(`已入队 ${ok} 个链接`, "success");
    setBatchMode(false);
    setInput("");
  };

  const handlePauseAll = async () => {
    try {
      if (paused) await resumeQueue();
      else await pauseQueue();
      setPaused(!paused);
      toast(paused ? "队列已恢复" : "队列已暂停（不影响正在下载的）", "info");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  const jobList = useMemo(
    () => Object.values(jobs).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    [jobs]
  );
  const activeCount = jobList.filter((j) => ACTIVE.has(j.status)).length;
  const enginesReady = health?.ok;

  const saveSettings = async (patch) => {
    try {
      await saveConfig(patch);
      toast("设置已保存", "success");
      refreshHealth();
    } catch (err) {
      toast(err.message, "error");
      throw err;
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">🎣</span>
          <div>
            <h1>Video Harvester</h1>
            <p className="brand-sub">把网页里的视频，原样搬到你的硬盘</p>
          </div>
        </div>
        <div className="topbar-actions">
          <span className={`chip ${connected ? "chip-ok" : "chip-warn"}`}>
            <i className="dot" />
            {connected ? "服务在线" : "连接中断"}
          </span>
          <span className={`chip ${enginesReady ? "chip-ok" : "chip-bad"}`} title={health ? `yt-dlp ${health.versions.ytdlp || "—"} · ffmpeg ${health.versions.ffmpeg || "—"}` : ""}>
            引擎 {enginesReady ? "就绪" : "待安装"}
          </span>
          <button className="btn btn-ghost" onClick={() => openDownloadDir().then(() => toast("已打开下载目录")).catch((e) => toast(e.message, "error"))}>
            打开下载目录
          </button>
          <button className="btn btn-ghost" onClick={() => setShowSettings(true)}>
            设置
          </button>
        </div>
      </header>

      <main className="layout">
        <section className="panel probe-panel">
          <form className="url-form" onSubmit={handleProbe}>
            <label className="field">
              <span className="field-label">视频页面地址</span>
              <div className="url-row">
                <input
                  className="input"
                  placeholder="粘贴视频页链接，或用扩展“发送到面板”自动填入"
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    setBatchMode(false);
                  }}
                  spellCheck={false}
                  autoFocus
                />
                <button className="btn btn-primary" type="submit" disabled={probing || !input.trim()}>
                  {probing ? "解析中…" : "解析"}
                </button>
              </div>
            </label>
          </form>

          {probeError && (
            <div className="alert alert-error">
              <strong>解析失败</strong>
              <p>{probeError}</p>
              <p className="alert-hint">
                建议：确认链接是视频页而不是首页；需要登录的站点请在浏览器扩展里点“带 Cookie 发送”。
              </p>
            </div>
          )}

          {batchMode && (
            <div className="alert">
              <strong>检测到 {input.split(/\s+/).filter(Boolean).length} 个链接</strong>
              <p>批量模式：将按默认清晰度（≤{health?.config?.defaultMaxHeight ?? 1080}p）依次入队，不逐个解析。</p>
              <button className="btn btn-primary" onClick={handleBatch}>
                全部入队
              </button>
            </div>
          )}

          {probeData && (
            <ProbeCard
              data={probeData}
              selection={selection}
              onSelect={setSelection}
              onDownload={handleDownload}
              onBatchQuality={(option) => handleDownload(option)}
            />
          )}

          {probeData?.candidates?.length > 1 && (
            <div className="alert">
              <strong>检测到 {probeData.candidates.length} 个可用媒体地址</strong>
              <p>
                同一个播放页里可能塞了多个清晰度、或多集的地址；如果默认下载出来还是上一集，直接点下面其它地址的“下载这个”
                （列表按页面顺序排列，通常第 2 条开始才是下一集）。
              </p>
              <ul style={{ margin: "8px 0 0", padding: 0, listStyle: "none", display: "grid", gap: 6 }}>
                {probeData.candidates.map((c, i) => (
                  <li key={c.url} style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
                    <span style={{ fontSize: 13, opacity: 0.85, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {i + 1}. {c.kind === "hls" ? "HLS" : "直链"}
                      {c.height ? ` ${c.height}p` : ""} · {shortUrl(c.url)}
                    </span>
                    <button className="btn btn-ghost btn-sm" onClick={() => handleCandidateDownload(c)}>
                      下载这个
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!probeData && !probeError && !batchMode && (
            <div className="empty-hint">
              <h2>三步拿到 1080p</h2>
              <ol>
                <li>在神秘动画站打开想收藏的那一集，等播放器出画面</li>
                <li>点浏览器扩展图标 → “发送到面板”（它会带上 Cookie 与 Referer）</li>
                <li>这里选 1080p → 下载；进度条跑完文件就在下载目录里</li>
              </ol>
              <p className="empty-note">
                本站没有 DRM 的视频都能下；有 Widevine/PlayReady 加密的会明确告诉你下不了，而不是卡住。
              </p>
            </div>
          )}
        </section>

        <section className="panel queue-panel">
          <div className="queue-head">
            <h2>
              下载队列 {activeCount > 0 && <span className="badge">{activeCount}</span>}
            </h2>
            <div className="queue-actions">
              <button className="btn btn-ghost btn-sm" onClick={handlePauseAll}>
                {paused ? "恢复队列" : "暂停排队"}
              </button>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  clearJobs(true)
                    .then(({ jobs: list }) => {
                      setJobs(Object.fromEntries(list.map((j) => [j.id, j])));
                      toast("已清空已完成任务");
                    })
                    .catch((e) => toast(e.message, "error"))
                }
              >
                清理已完成
              </button>
            </div>
          </div>

          <QueueList
            jobs={jobList}
            onCancel={(id) => cancelJob(id).then(upsertJob).catch((e) => toast(e.message, "error"))}
            onRetry={(id) => retryJob(id).then(upsertJob).catch((e) => toast(e.message, "error"))}
            onRemove={(id) =>
              removeJob(id)
                .then(() =>
                  setJobs((prev) => {
                    const next = { ...prev };
                    delete next[id];
                    return next;
                  })
                )
                .catch((e) => toast(e.message, "error"))
            }
            onOpen={(id) => openJob(id).then((r) => !r.ok && toast(r.error || "打不开文件", "error")).catch((e) => toast(e.message, "error"))}
            onReveal={(id) => revealJob(id).then((r) => !r.ok && toast(r.error || "打不开目录", "error")).catch((e) => toast(e.message, "error"))}
            stats={stats}
          />
        </section>
      </main>

      <footer className="statusbar">
        <span>下载目录：{health?.paths?.downloadDir || "…"}</span>
        <span>并发 {health?.config?.concurrency ?? "—"} · 默认上限 {health?.config?.defaultMaxHeight ?? "—"}p</span>
        <span>
          yt-dlp {health?.versions?.ytdlp || "缺失"} · ffmpeg {health?.versions?.ffmpeg || "缺失"}
        </span>
        <span className="statusbar-spacer" />
        <span className="statusbar-note">仅下载你有权保存的内容 · 受 DRM 保护的内容本工具不下</span>
      </footer>

      {showSettings && (
        <SettingsDialog
          health={health}
          onClose={() => setShowSettings(false)}
          onSave={saveSettings}
        />
      )}
      <Toasts items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
