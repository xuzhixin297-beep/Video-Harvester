import { spawn } from "node:child_process";

/**
 * 跨平台启动子进程并收集输出。
 * onLine 接收合并后的 stdout+stderr 行（yt-dlp 把进度打到 stderr）。
 */
export function runCommand(cmd, args, { cwd, env, onLine, timeoutMs = 0, signal } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        LANG: "en_US.UTF-8",
        ...env,
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try { child.kill("SIGKILL"); } catch {}
          }, timeoutMs)
        : null;

    const attach = (stream, sink, kind) => {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        sink(chunk);
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, "");
          buf = buf.slice(idx + 1);
          if (line) onLine?.(line, kind);
        }
      });
      stream.on("end", () => {
        if (buf.trim()) onLine?.(buf.trim(), kind);
      });
    };
    attach(child.stdout, (c) => (stdout += c), "stdout");
    attach(child.stderr, (c) => (stderr += c), "stderr");

    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut && !error,
        code,
        stdout,
        stderr,
        timedOut,
        error: error || (timedOut ? new Error(`timed out after ${timeoutMs}ms`) : null),
        // yt-dlp/ffmpeg 的可读错误在 stderr 尾部，统一摘出来
        summary: summarizeError(stderr || stdout),
      });
    };

    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code, null));
    return child;
  });
}

/** 从工具输出中提炼“人话”报错 */
export function summarizeError(text) {
  if (!text) return "";
  const lines = String(text).split(/\r?\n/).filter(Boolean);
  const pick = [...lines]
    .reverse()
    .find((l) => /ERROR|error:|Unsupported|Unable|failed|HTTP Error/i.test(l));
  if (pick) return pick.trim().slice(0, 800);
  return lines.slice(-3).join(" ").trim().slice(0, 800);
}

export function run(cmd, args, opts = {}) {
  return runCommand(cmd, args, opts);
}
