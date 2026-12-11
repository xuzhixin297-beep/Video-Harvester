import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import https from "node:https";
import http from "node:http";
import { VENDOR_DIR, ensureDir } from "./config.mjs";
import { run } from "./proc.mjs";

const EXE = process.platform === "win32" ? ".exe" : "";

export const paths = {
  ytdlp: path.join(VENDOR_DIR, `yt-dlp${EXE}`),
  ffmpegDir: path.join(VENDOR_DIR, "ffmpeg"),
  ffmpeg: path.join(VENDOR_DIR, "ffmpeg", `ffmpeg${EXE}`),
  ffprobe: path.join(VENDOR_DIR, "ffmpeg", `ffprobe${EXE}`),
};

function which(cmd) {
  return (
    (process.env.PATH || "")
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.join(dir, cmd + (process.platform === "win32" ? ".exe" : "")))
      .find((p) => fs.existsSync(p)) || null
  );
}

const cache = new Map();

// 版本探针要 spawn 2~3 个进程，/api/health 会频繁调用 → 缓存 60 秒
const VERSIONS_TTL = 60000;
let versionsCache = null;

/** 找到可用的 yt-dlp：环境变量 > vendor/ > PATH */
export function resolveYtDlp() {
  if (cache.has("ytdlp")) return cache.get("ytdlp");
  const found =
    [process.env.VH_YTDLP, paths.ytdlp, which("yt-dlp")].filter(Boolean).find((p) =>
      fs.existsSync(p)
    ) || null;
  cache.set("ytdlp", found);
  return found;
}

/** 找到可用的 ffmpeg/ffprobe：环境变量 > vendor/ > PATH */
export function resolveFfmpeg() {
  if (cache.has("ffmpeg")) return cache.get("ffmpeg");
  const ffmpeg =
    [process.env.VH_FFMPEG, paths.ffmpeg, which("ffmpeg")].filter(Boolean).find((p) =>
      fs.existsSync(p)
    ) || null;
  const ffprobe =
    [process.env.VH_FFPROBE, paths.ffprobe, which("ffprobe")].filter(Boolean).find((p) =>
      fs.existsSync(p)
    ) || null;
  const result = { ffmpeg, ffprobe, dir: ffmpeg ? path.dirname(ffmpeg) : null };
  cache.set("ffmpeg", result);
  return result;
}

export function invalidateBinaryCache() {
  cache.clear();
  versionsCache = null;
}

const httpGetJson = (url) =>
  new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(
      url,
      { headers: { "user-agent": "video-harvester", accept: "application/vnd.github+json" } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return httpGetJson(res.headers.location).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
  });

const download = (url, dest, headers = {}) =>
  new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    ensureDir(path.dirname(dest));
    const tmp = dest + ".part";
    const req = mod.get(url, { headers: { "user-agent": "video-harvester", ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location, dest, headers).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on("finish", () => {
        out.close();
        fs.renameSync(tmp, dest);
        resolve(dest);
      });
      out.on("error", (e) => { try { fs.unlinkSync(tmp); } catch {} reject(e); });
    });
    req.on("error", (e) => { try { fs.unlinkSync(tmp); } catch {} reject(e); });
    req.setTimeout(180000, () => req.destroy(new Error("download timeout")));
  });

const httpGetText = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(url, { headers: { "user-agent": "video-harvester", ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return httpGetText(res.headers.location, headers).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
  });

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}

/**
 * 用发布页自带的 SHA2-256SUMS 校验刚下载的二进制。
 * 这是防「下载通道被劫持/被投毒」的最后一道闸：哈希对不上就删掉重来。
 * 校验清单拿不到时只警告、不阻断（离线/镜像场景）。
 */
async function verifyReleaseAsset(release, assetName, dest, log = () => {}) {
  if (process.env.VH_SKIP_CHECKSUM === "1") return;
  try {
    const sumsAsset = (release.assets || []).find((a) => a.name === "SHA2-256SUMS");
    if (!sumsAsset) {
      log("发布页没有 SHA2-256SUMS，跳过哈希校验");
      return;
    }
    const text = await httpGetText(
      `https://api.github.com/repos/yt-dlp/yt-dlp/releases/assets/${sumsAsset.id}`,
      { accept: "application/octet-stream" },
    );
    const line = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.endsWith(`  ${assetName}`) || l.endsWith(` *${assetName}`));
    if (!line) {
      log(`校验清单里没有 ${assetName}，跳过哈希校验`);
      return;
    }
    const expected = line.split(/\s+/)[0].toLowerCase();
    const actual = await sha256File(dest);
    if (actual !== expected) {
      try { fs.unlinkSync(dest); } catch {}
      throw new Error(`${assetName} 的 SHA256 与官方发布不符（可能下载通道被篡改），已删除，请重试`);
    }
    log(`${assetName} SHA256 校验通过`);
  } catch (err) {
    if (/SHA256 与官方发布不符/.test(String(err.message))) throw err;
    log(`跳过哈希校验：${err.message}`);
  }
}

export async function binaryVersions() {
  if (versionsCache && Date.now() - versionsCache.at < VERSIONS_TTL) return versionsCache.value;
  const ytdlp = resolveYtDlp();
  const ff = resolveFfmpeg();
  const version = async (exe, args) => {
    if (!exe) return null;
    const r = await run(exe, args, { timeoutMs: 15000 });
    const line = (r.stdout || r.stderr || "").split(/\r?\n/)[0];
    return r.ok && line ? line.trim() : null;
  };
  const value = {
    ytdlp: ytdlp ? await version(ytdlp, ["--version"]) : null,
    ffmpeg: ff.ffmpeg ? await version(ff.ffmpeg, ["-version"]) : null,
    ffprobe: ff.ffprobe ? await version(ff.ffprobe, ["-version"]) : null,
  };
  versionsCache = { at: Date.now(), value };
  return value;
}

/**
 * 自动安装 yt-dlp：走 GitHub API 的 asset 地址（github.com 直连被墙时也可用）。
 */
export async function installYtDlp(log = () => {}) {
  const release = await httpGetJson("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest");
  const asset = (release.assets || []).find((a) =>
    process.platform === "win32" ? a.name === "yt-dlp.exe" : a.name === "yt-dlp"
  );
  if (!asset) throw new Error("找不到 yt-dlp 发布产物");
  log(`下载 yt-dlp ${release.tag_name} …`);
  await download(
    `https://api.github.com/repos/yt-dlp/yt-dlp/releases/assets/${asset.id}`,
    paths.ytdlp,
    { accept: "application/octet-stream" }
  );
  await verifyReleaseAsset(release, asset.name, paths.ytdlp, log);
  if (process.platform !== "win32") fs.chmodSync(paths.ytdlp, 0o755);
  invalidateBinaryCache();
  return paths.ytdlp;
}

/** gyan.dev 的 ffmpeg 包自带 .sha256 旁路文件；拿得到就校验，拿不到只警告 */
async function verifyFfmpegZip(zipPath, log = () => {}) {
  if (process.env.VH_SKIP_CHECKSUM === "1") return;
  const url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256";
  try {
    const text = (await httpGetText(url)).trim();
    const expected = (text.match(/[0-9a-fA-F]{64}/) || [""])[0].toLowerCase();
    if (!expected) {
      log("ffmpeg 校验文件格式不认识，跳过哈希校验");
      return;
    }
    const actual = await sha256File(zipPath);
    if (actual !== expected) {
      try { fs.unlinkSync(zipPath); } catch {}
      throw new Error("ffmpeg 压缩包 SHA256 与官方发布不符（可能下载通道被篡改），已删除，请重试");
    }
    log("ffmpeg 压缩包 SHA256 校验通过");
  } catch (err) {
    if (/SHA256 与官方发布不符/.test(String(err.message))) throw err;
    log(`跳过 ffmpeg 哈希校验：${err.message}`);
  }
}

/**
 * 自动安装 ffmpeg（Windows：gyan.dev essentials 包）。
 */
export async function installFfmpeg(log = () => {}) {
  if (process.platform !== "win32") {
    throw new Error(
      "非 Windows 平台请用系统包管理器安装 ffmpeg（如 brew install ffmpeg），或设置 VH_FFMPEG。"
    );
  }
  const zip = path.join(os.tmpdir(), "video-harvester-ffmpeg.zip");
  log("下载 ffmpeg essentials …");
  await download("https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip", zip);
  await verifyFfmpegZip(zip, log);
  log("解压 ffmpeg …");
  const tmpDir = path.join(os.tmpdir(), `vh-ffmpeg-${Date.now()}`);
  ensureDir(tmpDir);
  const r = await run(
    "powershell.exe",
    ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${tmpDir}' -Force`],
    { timeoutMs: 180000 }
  );
  if (!r.ok) throw new Error(`解压失败：${r.summary || "powershell 报错"}`);
  const root = fs
    .readdirSync(tmpDir, { withFileTypes: true })
    .find((d) => d.isDirectory() && d.name.toLowerCase().startsWith("ffmpeg"));
  if (!root) throw new Error("解压目录里找不到 ffmpeg-* 文件夹");
  ensureDir(paths.ffmpegDir);
  for (const file of ["ffmpeg.exe", "ffprobe.exe", "ffplay.exe"]) {
    const from = path.join(tmpDir, root.name, "bin", file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(paths.ffmpegDir, file));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  try { fs.unlinkSync(zip); } catch {}
  invalidateBinaryCache();
  return paths.ffmpeg;
}

/** 首次启动时确保依赖就绪 */
export async function ensureBinaries({ autoDownload = true, log = () => {} } = {}) {
  const missing = [];
  if (!resolveYtDlp()) {
    if (autoDownload) await installYtDlp(log).catch((e) => missing.push(`yt-dlp: ${e.message}`));
    else missing.push("yt-dlp");
  }
  const ff = resolveFfmpeg();
  if (!ff.ffmpeg || !ff.ffprobe) {
    if (autoDownload) await installFfmpeg(log).catch((e) => missing.push(`ffmpeg: ${e.message}`));
    else missing.push("ffmpeg/ffprobe");
  }
  const versions = await binaryVersions();
  return { ok: Boolean(versions.ytdlp && versions.ffmpeg), missing, versions };
}
