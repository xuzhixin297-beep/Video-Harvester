import fs from "node:fs";
import path from "node:path";
import { resolveFfmpeg } from "./binaries.mjs";
import { run } from "./proc.mjs";

/**
 * 播放器普遍能放的声音编码。
 * 注意：Opus/Vorbis 塞进 MP4 后，Windows 自带播放器（WMP/Media Player）经常直接静音，
 * 用户看到的就是“下载下来的视频没有声音”。
 */
export const PLAYER_SAFE_AUDIO = new Set(["aac", "mp3"]);

/**
 * 用 ffprobe 读文件里到底有哪些轨。
 * 返回 { ok, hasVideo, hasAudio, videoCodec, audioCodec, playerSafe, error? }
 */
export async function inspectMedia(filePath) {
  const ff = resolveFfmpeg();
  if (!ff.ffprobe) return { ok: false, error: "ffprobe 不可用" };
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: "文件不存在" };
  const r = await run(
    ff.ffprobe,
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", filePath],
    { timeoutMs: 60_000 },
  );
  if (!r.ok) return { ok: false, error: r.summary || "ffprobe 读取失败" };
  try {
    const streams = JSON.parse(r.stdout).streams || [];
    const video = streams.find((s) => s.codec_type === "video");
    const audio = streams.find((s) => s.codec_type === "audio");
    const audioCodec = audio?.codec_name || null;
    return {
      ok: true,
      hasVideo: Boolean(video),
      hasAudio: Boolean(audio),
      videoCodec: video?.codec_name || null,
      audioCodec,
      playerSafe: audioCodec ? PLAYER_SAFE_AUDIO.has(audioCodec) : false,
    };
  } catch (e) {
    return { ok: false, error: `ffprobe 输出解析失败：${e.message}` };
  }
}

/**
 * 把“播放器放不出声”的音频编码转成 AAC，视频轨直接 copy（不重新编码，几秒钟）。
 * 成功返回 { ok:true, filePath, transcoded:true }，filePath 可能因为容器换成 mp4 而变化。
 */
export async function transcodeAudioToAac(filePath, { log = () => {} } = {}) {
  const ff = resolveFfmpeg();
  if (!ff.ffmpeg) return { ok: false, error: "ffmpeg 不可用" };
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  // mp4/mkv 都能装 AAC，原地替换（文件名保持不变）；webm 装不了 AAC，换 mp4 容器
  const targetExt = ext === ".mp4" || ext === ".mkv" ? ext : ".mp4";
  const target = targetExt === ext ? filePath : path.join(dir, `${base}${targetExt}`);
  const tmp = path.join(dir, `.${base}.aacfix.tmp${targetExt}`);

  const r = await run(
    ff.ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      filePath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      tmp,
    ],
    { timeoutMs: 30 * 60 * 1000 },
  );
  if (!r.ok) {
    try { fs.unlinkSync(tmp); } catch {}
    return { ok: false, error: r.summary || "音频转码失败" };
  }
  try {
    fs.renameSync(tmp, target);
  } catch {
    fs.copyFileSync(tmp, target);
    try { fs.unlinkSync(tmp); } catch {}
  }
  // 换了容器（如 webm→mp4）时把旧文件删掉，避免目录里出现两份
  if (target !== filePath && fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch {}
  }
  log("🔊 音轨已转成 AAC（原编码在部分播放器上会没声音）");
  return { ok: true, filePath: target, transcoded: true };
}

/**
 * 下载完成后的统一收尾：确认有音轨，必要时转码。
 * 返回 { hasAudio, audioCodec, playerSafe, transcoded, warning, filePath, error? }
 */
export async function finalizeAudio(filePath, { log = () => {} } = {}) {
  const first = await inspectMedia(filePath);
  if (!first.ok) {
    return {
      hasAudio: null,
      audioCodec: null,
      playerSafe: null,
      transcoded: false,
      warning: null,
      filePath,
      error: first.error,
    };
  }
  if (!first.hasAudio) {
    const warning = "这个视频没有音频轨：站点只提供了视频流（或音频在单独的地址里），下载后自然没有声音。";
    log(`⚠ ${warning}`);
    return { ...first, transcoded: false, warning, filePath };
  }
  if (first.playerSafe) return { ...first, transcoded: false, warning: null, filePath };

  const turned = await transcodeAudioToAac(filePath, { log });
  if (!turned.ok) {
    const warning = `音轨是 ${first.audioCodec}，部分播放器可能没声音（自动转码失败：${turned.error}）`;
    log(`⚠ ${warning}`);
    return { ...first, transcoded: false, warning, filePath };
  }
  return {
    hasAudio: true,
    audioCodec: "aac",
    playerSafe: true,
    transcoded: true,
    warning: null,
    filePath: turned.filePath,
  };
}
