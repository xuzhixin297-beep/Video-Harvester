import { useMemo, useState } from "react";
import { formatBytes, formatDuration } from "../api.js";

export default function ProbeCard({ data, selection, onSelect, onDownload, onBatchQuality }) {
  const [showAll, setShowAll] = useState(false);
  const formats = data.formats || [];
  const options = data.recommended || [];
  const isFallback = data.engine !== "yt-dlp";

  const best = useMemo(() => formats[0] || null, [formats]);

  const pick = (option) =>
    onSelect({ maxHeight: option.maxHeight, formatId: null, mergeAudio: false, label: option.label });

  const pickFormat = (f) => {
    const numericId = /^\d+$/.test(String(f.id)) ? String(f.id) : null;
    const videoOnly = f.kind === "video-only";
    onSelect({
      maxHeight: f.height ?? null,
      formatId: isFallback ? null : numericId,
      // 纯视频轨没有声音：下载时让 yt-dlp 自动配上最佳音频再合并
      mergeAudio: !isFallback && videoOnly,
      label: `${f.height ? `${f.height}p` : "原始"} · ${f.protocol}${videoOnly ? " · 自动配音频" : ""}`,
    });
    setShowAll(false);
  };

  return (
    <article className="result-card">
      <div className="result-head">
        <div className="thumb-wrap">
          {data.thumbnail ? (
            <img className="thumb" src={data.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />
          ) : (
            <div className="thumb thumb-fallback">🎬</div>
          )}
          {data.duration ? <span className="thumb-duration">{formatDuration(data.duration)}</span> : null}
        </div>
        <div className="result-meta">
          <h2 className="result-title" title={data.title}>
            {data.title || "未命名视频"}
          </h2>
          <div className="meta-chips">
            {data.uploader && <span className="meta-chip">UP：{String(data.uploader).slice(0, 28)}</span>}
            {data.extractor && <span className="meta-chip">{data.extractor}</span>}
            {isFallback && <span className="meta-chip meta-chip-warn">HLS 兜底解析</span>}
            {data.isLive && <span className="meta-chip meta-chip-warn">直播流</span>}
            {best?.height && <span className="meta-chip">最高 {best.height}p</span>}
            {best?.filesize && <span className="meta-chip">约 {formatBytes(best.filesize)}</span>}
          </div>
          <p className="result-url" title={data.webpageUrl}>
            {data.webpageUrl}
          </p>
        </div>
      </div>

      <div className="quality-block">
        <div className="quality-head">
          <span className="quality-label">清晰度</span>
          <button className="link-btn" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "收起格式列表" : `查看全部 ${formats.length} 个格式`}
          </button>
        </div>
        <div className="quality-grid">
          {options.map((option) => {
            const active = option.maxHeight === selection.maxHeight && !selection.formatId;
            return (
              <button
                key={option.key}
                className={`quality-tile ${active ? "is-active" : ""}`}
                onClick={() => pick(option)}
                title={option.maxHeight ? `下载不超过 ${option.maxHeight}p 的最高画质` : "站点提供的最高画质（可能是 4K）"}
              >
                <strong>{option.label}</strong>
                <small>{option.maxHeight ? `≤ ${option.maxHeight}p` : "不限"}</small>
              </button>
            );
          })}
        </div>

        {showAll && (
          <div className="format-table">
            <div className="format-row format-row-head">
              <span>分辨率</span>
              <span>编码</span>
              <span>帧率</span>
              <span>体积</span>
              <span />
            </div>
            {formats.map((f) => (
              <div className="format-row" key={f.id + (f.protocol || "")}>
                <span>
                  {f.height ? `${f.width || "?"}×${f.height}` : f.note || "未知"}
                  {f.kind === "video-only" && <em className="tag">纯视频</em>}
                </span>
                <span>{(f.vcodec || "—").split(".")[0]} / {(f.acodec || "—").split(".")[0]}</span>
                <span>{f.fps ? `${Math.round(f.fps)}fps` : "—"}</span>
                <span>{f.filesize ? formatBytes(f.filesize) : "—"}</span>
                <span>
                  <button className="btn btn-ghost btn-sm" onClick={() => pickFormat(f)}>
                    用这个
                  </button>
                </span>
              </div>
            ))}
            {formats.length === 0 && <p className="muted">这个页面没有暴露可选格式，直接用“最佳画质”试试。</p>}
          </div>
        )}
      </div>

      <div className="result-foot">
        <span className="muted">
          将下载：<b>{selection.label}</b>
          {selection.mergeAudio ? " · 自动匹配最佳音轨" : data.audio ? " · 自动匹配最佳音轨" : ""}
        </span>
        <div className="result-actions">
          <button className="btn btn-primary btn-lg" onClick={() => onDownload()}>
            下载
          </button>
          {best?.height && (selection.maxHeight ?? 0) < best.height && (
            <button className="btn btn-ghost" onClick={() => onBatchQuality({ maxHeight: best.height, label: `原画 ${best.height}p` })}>
              原画 {best.height}p
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
