import { formatBytes } from "../api.js";

const STATUS_TEXT = {
  queued: "排队中",
  running: "下载中",
  done: "已完成",
  error: "失败",
  cancelled: "已取消",
};

const STAGE_TEXT = {
  queued: "等待空闲下载位",
  starting: "正在解析地址…",
  download: "下载轨道中",
  merging: "合并音视频…",
  remuxing: "封装 MP4…",
  postprocess: "后处理…",
  cancelling: "正在取消…",
  done: "已保存到磁盘",
  error: "已中断",
  cancelled: "已取消",
};

function fmtSpeed(bytes) {
  if (!bytes) return null;
  return `${formatBytes(bytes)}/s`;
}

function fmtEta(eta) {
  if (eta === null || eta === undefined) return null;
  const s = Math.round(Number(eta));
  if (!Number.isFinite(s) || s <= 0) return null;
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}分${String(s % 60).padStart(2, "0")}秒` : `${s}秒`;
}

export default function QueueList({ jobs, onCancel, onRetry, onRemove, onOpen, onReveal, stats }) {
  if (jobs.length === 0) {
    return (
      <div className="queue-empty">
        <p>队列是空的。</p>
        {stats && stats.total > 0 && <p className="muted">共 {stats.total} 条历史记录已清理。</p>}
      </div>
    );
  }
  return (
    <ul className="job-list">
      {jobs.map((job) => {
        const percent = job.status === "done" ? 100 : Math.max(0, Math.min(100, Number(job.percent) || 0));
        const active = job.status === "running" || job.status === "queued";
        return (
          <li key={job.id} className={`job job-${job.status}`}>
            <div className="job-main">
              <div className="job-title-row">
                <span className={`status-dot status-${job.status}`} />
                <h3 className="job-title" title={job.title}>
                  {job.title || job.url}
                </h3>
                <span className="job-status">{STATUS_TEXT[job.status] || job.status}</span>
                {job.status === "done" && job.hasAudio === false && (
                  <span className="job-audio-chip" title="站点没有提供音频流，这个文件本来就没有声音">
                    无音轨
                  </span>
                )}
                {job.status === "running" && job.percent > 0 && <span className="job-percent">{percent.toFixed(1)}%</span>}
              </div>

              {active && (
                <div className={`progress ${percent === 0 && job.status === "running" ? "progress-indeterminate" : ""}`}>
                  <div className="progress-bar" style={{ width: `${job.status === "queued" ? 0 : percent}%` }} />
                </div>
              )}

              <div className="job-meta">
                <span className="stage">{STAGE_TEXT[job.stage] || job.stage || ""}</span>
                {job.totalBytes ? (
                  <span>
                    {formatBytes(job.bytes)} / {formatBytes(job.totalBytes)}
                  </span>
                ) : job.bytes ? (
                  <span>已下载 {formatBytes(job.bytes)}</span>
                ) : null}
                {fmtSpeed(job.speed) && <span>{fmtSpeed(job.speed)}</span>}
                {fmtEta(job.eta) && <span>剩 {fmtEta(job.eta)}</span>}
                <span className="muted">{job.maxHeight ? `≤${job.maxHeight}p` : "最佳画质"}</span>
              </div>

              {job.error && <p className="job-error">{job.error}</p>}
              {job.status === "done" && job.audioWarning && <p className="job-warning">⚠ {job.audioWarning}</p>}
              {job.filePath && <p className="job-path" title={job.filePath}>{job.filePath}</p>}
            </div>

            <div className="job-actions">
              {active && (
                <button className="btn btn-ghost btn-sm" onClick={() => onCancel(job.id)} disabled={job.stage === "cancelling"}>
                  {job.stage === "cancelling" ? "取消中" : "取消"}
                </button>
              )}
              {(job.status === "error" || job.status === "cancelled") && (
                <button className="btn btn-ghost btn-sm" onClick={() => onRetry(job.id)}>
                  重试
                </button>
              )}
              {job.status === "done" && (
                <>
                  <button className="btn btn-ghost btn-sm" onClick={() => onOpen(job.id)}>
                    播放
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => onReveal(job.id)}>
                    所在文件夹
                  </button>
                </>
              )}
              {job.status !== "running" && (
                <button className="btn btn-quiet btn-sm" onClick={() => onRemove(job.id)} title="从列表移除">
                  ✕
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
