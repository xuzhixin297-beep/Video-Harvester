import { EventEmitter } from "node:events";
import path from "node:path";
import fs from "node:fs";
import { download, writeCookieFile } from "./ytdlp.mjs";
import { ensureDir } from "./config.mjs";

const TERMINAL = new Set(["done", "error", "cancelled"]);

/**
 * 下载队列：限并发、进度事件、取消/重试。
 * 事件：job:created / job:updated / job:finished / job:removed
 */
export class DownloadQueue extends EventEmitter {
  constructor(cfg, { log = () => {} } = {}) {
    super();
    this.cfg = cfg;
    this.log = log;
    this.jobs = new Map();
    this.order = [];
    this.running = new Map(); // id -> AbortController
    this.seq = 0;
  }

  list() {
    return this.order.map((id) => this.jobs.get(id)).filter(Boolean);
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  stats() {
    const jobs = this.list();
    const count = (s) => jobs.filter((j) => j.status === s).length;
    return {
      queued: count("queued"),
      running: count("running"),
      done: count("done"),
      error: count("error"),
      cancelled: count("cancelled"),
      total: jobs.length,
    };
  }

  /**
   * 入队。input:
   * { url, title?, thumbnail?, maxHeight?, formatId?, referer?, headers?, cookies? }
   */
  enqueue(input) {
    if (!input?.url) throw new Error("缺少视频地址");
    const job = {
      id: `job_${Date.now().toString(36)}_${(++this.seq).toString(36)}`,
      url: input.url,
      title: input.title || input.url,
      thumbnail: input.thumbnail || null,
      webpageUrl: input.webpageUrl || input.url,
      maxHeight: input.maxHeight ?? this.cfg.defaultMaxHeight,
      formatId: input.formatId || null,
      mergeAudio: input.mergeAudio === true,
      referer: input.referer || "",
      headers: input.headers || {},
      cookies: input.cookies || "",
      status: "queued",
      stage: "queued",
      percent: 0,
      speed: null,
      eta: null,
      bytes: null,
      totalBytes: null,
      filePath: null,
      error: null,
      // 成品音轨信息（下载完成后由 finalizeAudio 填写）
      hasAudio: null,
      audioCodec: null,
      audioTranscoded: false,
      audioWarning: null,
      logTail: [],
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    };
    this.jobs.set(job.id, job);
    this.order.unshift(job.id);
    this.emit("job:created", job);
    this.pump();
    return job;
  }

  cancel(id) {
    const job = this.get(id);
    if (!job) throw new Error("任务不存在");
    if (job.status === "queued") {
      this.patch(id, { status: "cancelled", stage: "cancelled", finishedAt: Date.now() });
      this.emit("job:finished", job);
      return job;
    }
    if (job.status === "running") {
      const ac = this.running.get(id);
      try { ac?.abort(new Error("用户取消")); } catch {}
      this.patch(id, { stage: "cancelling" });
      return job;
    }
    return job;
  }

  retry(id) {
    const job = this.get(id);
    if (!job) throw new Error("任务不存在");
    if (!TERMINAL.has(job.status)) throw new Error("任务还在进行，不能重试");
    this.patch(id, {
      status: "queued",
      stage: "queued",
      percent: 0,
      speed: null,
      eta: null,
      error: null,
      filePath: null,
      hasAudio: null,
      audioCodec: null,
      audioTranscoded: false,
      audioWarning: null,
      startedAt: null,
      finishedAt: null,
      logTail: [],
    });
    // 重试排到队首
    this.order = [id, ...this.order.filter((x) => x !== id)];
    this.emit("job:updated", job);
    this.pump();
    return job;
  }

  remove(id) {
    const job = this.get(id);
    if (!job) return false;
    if (job.status === "running") this.cancel(id);
    this.jobs.delete(id);
    this.order = this.order.filter((x) => x !== id);
    this.emit("job:removed", { id });
    return true;
  }

  clearFinished() {
    for (const job of this.list()) {
      if (TERMINAL.has(job.status)) this.remove(job.id);
    }
  }

  patch(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return;
    Object.assign(job, patch);
    this.emit("job:updated", job);
  }

  pump() {
    if (this.paused) return;
    const active = [...this.running.keys()].length;
    const slots = Math.max(0, this.cfg.concurrency - active);
    if (slots <= 0) return;
    const queued = this.order.map((id) => this.jobs.get(id)).filter((j) => j && j.status === "queued").reverse();
    for (const job of queued.slice(0, slots)) this.start(job);
  }

  async start(job) {
    const ac = new AbortController();
    this.running.set(job.id, ac);
    this.patch(job.id, { status: "running", stage: "starting", startedAt: Date.now() });
    const tmpDir = path.join(this.cfg.downloadDir, ".parts");
    ensureDir(tmpDir);

    let cookieFile = null;
    try {
      if (job.cookies) {
        // cookie 文件按站点域名生成（而不是 referer：referer 是带路径的 URL，不是域）
        let domain = "";
        try { domain = new URL(job.url).hostname; } catch {}
        cookieFile = writeCookieFile(tmpDir, job.cookies, domain);
      }
      const result = await download({
        url: job.url,
        title: job.title,
        cfg: this.cfg,
        maxHeight: job.maxHeight,
        formatId: job.formatId,
        mergeAudio: job.mergeAudio,
        cookieFile,
        referer: job.referer,
        headers: job.headers,
        signal: ac.signal,
        onProgress: (p) => {
          // HLS 分片的“总大小”是估算值，进度会来回跳；显示上只许前进不许后退。
          const current = this.jobs.get(job.id);
          const percent = Math.max(current?.percent || 0, Math.min(100, p.percent || 0));
          this.patch(job.id, {
            percent: p.stage === "merging" ? 100 : percent,
            bytes: p.bytes,
            totalBytes: p.totalBytes,
            speed: p.speed,
            eta: p.eta,
            stage: p.stage,
          });
        },
        onLog: (line) => {
          const tail = job.logTail;
          tail.push(line);
          if (tail.length > 120) tail.splice(0, tail.length - 120);
        },
      });
      if (ac.signal.aborted) {
        this.patch(job.id, { status: "cancelled", stage: "cancelled", finishedAt: Date.now() });
      } else if (result.ok) {
        let size = null;
        try {
          if (result.filePath) size = fs.statSync(result.filePath).size;
        } catch {
          // 文件路径可能还没同步（极端情况），忽略
        }
        this.patch(job.id, {
          status: "done",
          stage: "done",
          percent: 100,
          filePath: result.filePath,
          bytes: size ?? job.bytes,
          totalBytes: size ?? job.totalBytes,
          finishedAt: Date.now(),
          speed: null,
          eta: null,
          // 成品质检结果：hasAudio=false 表示站点本来就没有音频轨；
          // audioWarning 非空表示这次要明确告诉用户（不再“静音成功”）
          hasAudio: result.audio?.hasAudio ?? null,
          audioCodec: result.audio?.audioCodec ?? null,
          audioTranscoded: result.audio?.transcoded ?? false,
          audioWarning: result.audio?.warning ?? null,
        });
      } else {
        this.patch(job.id, {
          status: "error",
          stage: "error",
          error: humanizeError(result.summary || result.stderr),
          finishedAt: Date.now(),
        });
      }
    } catch (err) {
      const cancelled = ac.signal.aborted || /abort|用户取消/i.test(String(err?.message));
      this.patch(job.id, {
        status: cancelled ? "cancelled" : "error",
        stage: cancelled ? "cancelled" : "error",
        error: cancelled ? null : humanizeError(err?.message || String(err)),
        finishedAt: Date.now(),
      });
    } finally {
      if (cookieFile) { try { fs.unlinkSync(cookieFile); } catch {} }
      this.running.delete(job.id);
      // 任务可能在下载途中被 remove() 删掉，此时不再发 finished（否则前端收到 undefined）
      const current = this.jobs.get(job.id);
      if (current) this.emit("job:finished", current);
      this.pump();
    }
  }
}

/** 把 yt-dlp 的报错翻译成人话 */
export function humanizeError(text = "") {
  const t = String(text);
  if (/DRM|encrypted|Widevine|PlayReady/i.test(t)) {
    return "该视频是受 DRM 加密保护的流，无法下载（这不是工具的 bug，任何下载器都拿不到解密密钥）。";
  }
  if (/HTTP Error 403|Forbidden/i.test(t)) {
    return "服务器拒绝访问（403）。常见原因：需要登录 Cookie、防盗链 Referer 不对、或 IP 被限制。请在扩展里带上 Cookie 重试。";
  }
  if (/HTTP Error 404/i.test(t)) return "视频地址失效（404），可能已下架或链接需要重新从页面获取。";
  if (/Failed to resolve|getaddrinfo|name or service not known|NameResolutionError|nodename nor servname/i.test(t)) {
    return "域名解析失败（DNS）：找不到站点的 IP。检查网络/代理是否正常，或该站点是否已失效。";
  }
  if (/Connection reset|Connection refused|SSLError|Tunnel connection failed|TLS/i.test(t)) {
    return "网络连接被中断（被重置或被拒绝）。多半是代理/VPN 或站点风控，换个线路或稍后重试。";
  }
  if (/这个播放页里没有找到可下载的媒体流/.test(t)) return t;
  if (/Unsupported URL/i.test(t)) {
    return "这个站点 yt-dlp 还不认识。新版会先抓播放页、从脚本/iframe 里找 m3u8 再下载；如果还不行，可在浏览器按 F12 → 网络(Network) → 筛选 m3u8，把媒体地址直接粘进输入框。";
  }
  if (/Sign in|login|authentication|premium|members/i.test(t)) return "需要登录或会员权限。请在浏览器登录后，用扩展带上 Cookie 发送。";
  if (/geo|country|blocked/i.test(t)) return "该视频有地区限制。";
  if (/Requested format is not available/i.test(t)) return "选择的清晰度不存在（站点临时抽换了轨道），请在面板重新解析后选择。";
  if (/timed out|timeout|Could not connect|Failed to connect/i.test(t)) return "网络连接超时。检查代理设置，或稍后重试。";
  return t.length > 500 ? t.slice(-500) : t;
}
