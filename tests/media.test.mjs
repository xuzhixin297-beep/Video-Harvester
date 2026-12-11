import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveFfmpeg } from "../service/lib/binaries.mjs";
import { inspectMedia, finalizeAudio } from "../service/lib/media.mjs";
import { formatSelector } from "../service/lib/ytdlp.mjs";

const ff = resolveFfmpeg();
const skip = ff.ffmpeg ? false : "本机没有 ffmpeg";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-media-"));

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function make(args) {
  const r = spawnSync(ff.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `ffmpeg 生成测试素材失败：${r.stderr}`);
}

const videoOnly = path.join(tmp, "video-only.mp4");
const withAac = path.join(tmp, "aac.mp4");
const withOpus = path.join(tmp, "opus.mp4");

test("ffprobe 能认出“只有视频轨”的成品，并标成没有音轨", { skip }, async () => {
  make(["-f", "lavfi", "-i", "testsrc2=d=1:s=320x240:r=25", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", videoOnly]);
  const info = await inspectMedia(videoOnly);
  assert.equal(info.ok, true);
  assert.equal(info.hasVideo, true);
  assert.equal(info.hasAudio, false);
  assert.equal(info.playerSafe, false);
});

test("AAC 音轨被视为播放器安全，不会触发转码", { skip }, async () => {
  make([
    "-f", "lavfi", "-i", "testsrc2=d=1:s=320x240:r=25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", withAac,
  ]);
  const info = await inspectMedia(withAac);
  assert.equal(info.hasAudio, true);
  assert.equal(info.playerSafe, true);
  const done = await finalizeAudio(withAac, {});
  assert.equal(done.warning, null);
  assert.equal(done.transcoded, false);
});

test("没有音频轨的成品会明确给出 warning（不再“静音成功”）", { skip }, async () => {
  make(["-f", "lavfi", "-i", "testsrc2=d=1:s=320x240:r=25", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", videoOnly]);
  const lines = [];
  const done = await finalizeAudio(videoOnly, { log: (m) => lines.push(m) });
  assert.equal(done.hasAudio, false);
  assert.match(done.warning, /没有音频轨/);
  assert.ok(lines.some((l) => l.includes("没有音频轨")));
});

test("Opus 音轨自动转成 AAC（WMP 放 Opus 会静音）", { skip }, async () => {
  const gen = spawnSync(
    ff.ffmpeg,
    [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=d=1:s=320x240:r=25",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "libopus", "-shortest", withOpus,
    ],
    { encoding: "utf8" },
  );
  // 某些 ffmpeg 构建不允许 opus in mp4，直接跳过而不是误报失败
  if (gen.status !== 0) {
    test.skip("当前 ffmpeg 构建不支持 opus-in-mp4");
    return;
  }
  const before = await inspectMedia(withOpus);
  assert.equal(before.hasAudio, true);
  assert.equal(before.playerSafe, false);
  const done = await finalizeAudio(withOpus, {});
  assert.equal(done.transcoded, true);
  assert.equal(done.audioCodec, "aac");
  const after_ = await inspectMedia(done.filePath);
  assert.equal(after_.audioCodec, "aac");
});

test("格式选择器优先选“自带声音”的完整格式，纯视频兜底仍然保留", () => {
  const sel = formatSelector({ maxHeight: 1080 });
  assert.match(sel, /^bv\*\[height<=1080\]\+ba/);
  assert.match(sel, /b\[height<=1080\]\[acodec!='none'\]/);
  assert.match(sel, /b\[acodec!='none'\]/);
  // 最后的兜底仍然是 b，让“站点只有视频流”时还能把视频拿下来（但会被标记无音轨）
  assert.match(sel, /\/b$/);

  const only = formatSelector({ maxHeight: null });
  assert.match(only, /acodec!='none'/);

  assert.equal(formatSelector({ formatId: "137" }), "137");
  assert.equal(formatSelector({ formatId: "137", mergeAudio: true }), "137+bestaudio/b[acodec!='none']/bestvideo+bestaudio");
});
