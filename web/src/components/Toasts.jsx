export default function Toasts({ items, onDismiss }) {
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {items.map((t) => (
        <button key={t.id} className={`toast toast-${t.tone}`} onClick={() => onDismiss(t.id)}>
          <span className="toast-icon">{t.tone === "error" ? "!" : t.tone === "success" ? "✓" : "i"}</span>
          <span className="toast-text">{t.message}</span>
        </button>
      ))}
    </div>
  );
}
