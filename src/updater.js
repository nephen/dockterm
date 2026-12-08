const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const { once } = require("events");

// 更新源：本仓库的 GitHub Release（latest）。REPO 可用环境变量改，方便 fork。
const REPO = process.env.DOCKTERM_REPO || "nephen/dockterm";
const MAX_BYTES = 600 * 1024 * 1024;
// shortcut: 只为本地 mock server 跑测试放行 http，日常使用不要设这个变量
const INSECURE = process.env.DOCKTERM_UPDATE_INSECURE === "1";

function allowedHost(host) {
  if (INSECURE && /^(127\.0\.0\.1|localhost)$/.test(host)) return true;
  return host === "api.github.com" || host === "github.com" || /(^|\.)githubusercontent\.com$/.test(host);
}

function open(url) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error("更新地址无效")); }
    if (u.protocol !== "https:" && !(INSECURE && u.protocol === "http:")) return reject(new Error("更新只能走 https"));
    if (!allowedHost(u.hostname)) return reject(new Error("不允许的更新主机: " + u.hostname));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { headers: { "user-agent": "dockterm", accept: "application/json" }, timeout: 20000 }, resolve);
    req.on("timeout", () => req.destroy(new Error("更新服务超时")));
    req.on("error", reject);
    req.end();
  });
}

function collect(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

async function readJson(url, redirects) {
  const res = await open(url);
  if (res.statusCode === 404) return null;
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects) {
    return readJson(new URL(res.headers.location, url).href, redirects - 1);
  }
  const body = await collect(res);
  if (res.statusCode >= 400) throw new Error("更新服务返回 HTTP " + res.statusCode);
  return JSON.parse(body.toString("utf8"));
}

function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text || "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersion(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

// 只认 Windows x64 的绿色包；digest 由 GitHub API 提供（sha256:...）
function pickAsset(release) {
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  const zips = assets.filter((a) => a && typeof a.browser_download_url === "string" && /\.zip$/i.test(a.name || ""));
  const asset = zips.find((a) => /win/i.test(a.name) && /x64|x86_64/i.test(a.name)) || zips[0];
  if (!asset) return null;
  return {
    name: String(asset.name),
    url: String(asset.browser_download_url),
    size: Number(asset.size) || 0,
    sha256: String(asset.digest || "").replace(/^sha256:/i, "").toLowerCase(),
  };
}

function releaseInfo(json, current) {
  const tag = String((json && json.tag_name) || "");
  return {
    current: String(current || ""),
    available: compareVersion(tag, current) > 0,
    version: tag.replace(/^v/, ""),
    notes: String((json && json.body) || "").slice(0, 4000),
    publishedAt: (json && json.published_at) || "",
    page: (json && json.html_url) || "https://github.com/" + REPO + "/releases",
    asset: pickAsset(json),
  };
}

async function check(current) {
  const json = await readJson("https://api.github.com/repos/" + REPO + "/releases/latest", 3);
  if (!json) {
    return { current: String(current || ""), available: false, noRelease: true, notes: "", asset: null, page: "https://github.com/" + REPO + "/releases" };
  }
  return releaseInfo(json, current);
}

// 断点续传不需要；先落临时文件，校验通过才解压
async function download(asset, dest, onProgress) {
  let res = await open(asset.url);
  for (let i = 0; i < 5 && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location; i += 1) {
    res = await open(new URL(res.headers.location, asset.url).href);
  }
  if (res.statusCode >= 400) throw new Error("下载失败 HTTP " + res.statusCode);
  const total = Number(res.headers["content-length"]) || asset.size || 0;
  fs.rmSync(dest, { force: true });
  const out = fs.createWriteStream(dest);
  const hash = crypto.createHash("sha256");
  let got = 0;
  let failed = null;
  res.on("data", (chunk) => {
    if (failed) return;
    got += chunk.length;
    if (got > MAX_BYTES) { failed = new Error("更新包超出大小上限"); res.destroy(); return; }
    hash.update(chunk);
    if (!out.write(chunk)) { res.pause(); once(out, "drain").then(() => res.resume()); }
    if (onProgress) onProgress(got, total);
  });
  res.on("error", (err) => { failed = err; out.destroy(); });
  await Promise.race([once(res, "end"), once(res, "error"), once(out, "close")]);
  if (failed) { fs.rmSync(dest, { force: true }); throw failed; }
  if (out.writable) await new Promise((done) => out.end(done));
  if (asset.sha256 && hash.digest("hex") !== asset.sha256) {
    fs.rmSync(dest, { force: true });
    throw new Error("更新包 sha256 校验不通过，已删除");
  }
  return dest;
}

// cmd 里的路径只加双引号，反斜杠不能转义
function batPath(text) {
  const clean = String(text).replace(/["\r\n]/g, "");
  return '"' + clean + '"';
}

// 上一次的临时目录可能被杀软/残留句柄扣住（Windows 上 rmdir 会 EBUSY，rmSync 的 force 只容 ENOENT）。
// 删不掉就另开一个本次专用目录 —— 旧 app\ 子树还在的话，Expand-Archive 会再去覆盖那个锁住的文件，又炸。
function newAttemptDir(root) {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch { /* 占用：留着 */ }
  if (!fs.existsSync(path.join(root, "app"))) {
    try {
      fs.mkdirSync(root, { recursive: true });
      return root;
    } catch { /* 连目录都建不了，往下走 */ }
  }
  const fresh = path.join(root, "run-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex"));
  fs.mkdirSync(fresh, { recursive: true });
  return fresh;
}

// 绿色版 exe 会锁住自己的文件，只能由外部脚本等进程退出后再覆盖。
// 不用 tasklist：无控制台的 detached 子进程里它会直接卡住；改用 PowerShell 查进程。
function applyScript(staging, target, pid, cleanup) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) throw new Error("无效的进程号");
  // 用 Windows 分隔符拼，path.join 在非 Windows 上会用 /
  const exe = String(target).replace(/[\\/]+$/, "") + "\\dockterm.exe";
  const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const wait = `for($i=0;$i -lt 120;$i++){ if (-not (Get-Process -Id ${num} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }`;
  return [
    "@echo off",
    `"${PS}" -NoProfile -NonInteractive -Command "${wait}"`,
    `robocopy ${batPath(staging)} ${batPath(target)} /E /NFL /NDL /NJH /NJS /R:3 /W:2`,
    // 图标资源换了但 Windows 会把旧图标缓存住（同一 exe 路径尤其黏），重启前刷一次
    "\"C:\\Windows\\System32\\ie4uinit.exe\" -show >nul 2>&1",
    `if exist ${batPath(exe)} start "" ${batPath(exe)}`,
    // 清掉本次下载的临时包（每个版本 123MB，不清会堆在 %TEMP%）
    ...(cleanup ? [`rmdir /s /q ${batPath(cleanup)} >nul 2>&1`] : []),
    `del "%~f0" >nul 2>&1`,
    "",
  ].join("\r\n");
}

module.exports = { REPO, check, download, readJson, releaseInfo, pickAsset, parseVersion, compareVersion, applyScript, allowedHost, newAttemptDir };
