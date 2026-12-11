import { useState } from "react";

const HEIGHTS = [720, 1080, 1440, 2160];

export default function SettingsDialog({ health, onClose, onSave }) {
  const cfg = health?.config || {};
  const [form, setForm] = useState({
    downloadDir: health?.paths?.downloadDir || "",
    defaultMaxHeight: cfg.defaultMaxHeight ?? 1080,
    concurrency: cfg.concurrency ?? 2,
    networkProxy: cfg.networkProxy || "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const set = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave({
        downloadDir: form.downloadDir,
        defaultMaxHeight: Number(form.defaultMaxHeight),
        concurrency: Number(form.concurrency),
        networkProxy: form.networkProxy.trim(),
      });
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="设置">
        <header className="modal-head">
          <h2>设置</h2>
          <button className="btn btn-quiet" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <form onSubmit={submit} className="modal-body">
          <label className="field">
            <span className="field-label">下载目录</span>
            <input className="input" value={form.downloadDir} onChange={set("downloadDir")} spellCheck={false} />
            <small className="field-hint">必须是绝对路径（例如 D:\Videos），目录不存在会自动创建；相对路径会被拒绝。</small>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">默认清晰度上限</span>
              <select className="input" value={form.defaultMaxHeight} onChange={set("defaultMaxHeight")}>
                {HEIGHTS.map((h) => (
                  <option key={h} value={h}>
                    {h}p
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">同时下载数</span>
              <select className="input" value={form.concurrency} onChange={set("concurrency")}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="field">
            <span className="field-label">网络代理（可选）</span>
            <input
              className="input"
              value={form.networkProxy}
              onChange={set("networkProxy")}
              placeholder="如 http://127.0.0.1:7890，留空直连"
              spellCheck={false}
            />
            <small className="field-hint">下载引擎走这个代理；浏览器扩展不受影响。</small>
          </label>

          <div className="engine-info">
            <p>
              yt-dlp <code>{health?.versions?.ytdlp || "缺失"}</code>
            </p>
            <p>
              ffmpeg <code>{health?.versions?.ffmpeg || "缺失"}</code>
            </p>
            <p>
              ffmpeg 路径 <code>{health?.paths?.ffmpeg || "—"}</code>
            </p>
          </div>

          {error && <div className="alert alert-error">{error}</div>}

          <footer className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
