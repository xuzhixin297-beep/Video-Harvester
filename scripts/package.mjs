// 打包扩展：生成可直接"加载已解压的扩展程序"的目录 + 一个 zip 方便分发。
//   npm run package
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT } from "../service/lib/config.mjs";

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
const outDir = path.join(ROOT, "release");
fs.mkdirSync(outDir, { recursive: true });

// 1. 面板：确保 web/dist 是新的
console.log("▶ 构建面板…");
execFileSync("npm", ["--prefix", path.join(ROOT, "web"), "run", "build"], {
  stdio: "inherit",
  shell: true,
});

// 2. 扩展 zip
const extDir = path.join(ROOT, "extension");
const zipPath = path.join(outDir, `video-harvester-extension-v${version}.zip`);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
console.log("▶ 打包扩展…");
execFileSync(
  "powershell",
  [
    "-NoProfile",
    "-Command",
    `Compress-Archive -Path '${extDir}\\*' -DestinationPath '${zipPath}' -Force`,
  ],
  { stdio: "inherit" },
);

// 3. 面板 zip（可选静态托管）
const webZip = path.join(outDir, `video-harvester-web-v${version}.zip`);
const webDist = path.join(ROOT, "web", "dist");
if (fs.existsSync(webDist)) {
  if (fs.existsSync(webZip)) fs.rmSync(webZip);
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${webDist}\\*' -DestinationPath '${webZip}' -Force`,
    ],
    { stdio: "inherit" },
  );
}

const kb = (f) => `${(fs.statSync(f).size / 1024).toFixed(1)} KB`;
console.log(`\n✓ 产出：`);
console.log(`  ${zipPath}  (${kb(zipPath)})`);
if (fs.existsSync(webZip)) console.log(`  ${webZip}  (${kb(webZip)})`);
console.log(`\n安装扩展：chrome://extensions → 打开"开发者模式" → 加载已解压的扩展程序 → 选 ${extDir}`);
