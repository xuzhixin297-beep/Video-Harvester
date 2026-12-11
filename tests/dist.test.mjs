import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 面板产物 web/dist 现在随仓库发布（clone 下来不用 npm install 就有面板）。
// 这组测试守两件事：产物没被误删；index.html 引用的资源真的在仓库里。
// 改了 web/ 源码后忘了重新构建，这里也会因为资源名对不上而失败。

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "web", "dist");

test("web/dist/index.html 随仓库存在且引用了已提交的构建资源", () => {
  const indexPath = path.join(DIST, "index.html");
  assert.ok(fs.existsSync(indexPath), "web/dist/index.html 必须随仓库提交（面板免构建）");

  const html = fs.readFileSync(indexPath, "utf8");
  assert.match(html, /<div id="root">/, "index.html 应挂载到 #root");

  const refs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 2, `index.html 应至少引用一个 JS 和一个 CSS，实际：${refs.join(", ")}`);
  assert.ok(refs.some((r) => r.endsWith(".js")), "缺少 JS 入口");
  assert.ok(refs.some((r) => r.endsWith(".css")), "缺少 CSS");

  for (const ref of refs) {
    const file = path.join(DIST, ref.replace(/^\//, ""));
    assert.ok(fs.existsSync(file), `index.html 引用的 ${ref} 不存在，先 npm run build:web`);
    const size = fs.statSync(file).size;
    assert.ok(size > 1024, `${ref} 只有 ${size} 字节，疑似构建损坏`);
  }
});

test("web/dist 不残留开发态引用", () => {
  const html = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
  assert.doesNotMatch(html, /\/src\/main\.jsx/, "index.html 不应指向 Vite 开发态入口");
  assert.doesNotMatch(html, /@vite\/client/, "index.html 不应引用 Vite HMR client");
});
