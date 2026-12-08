const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const updater = require("./updater");

const insecure = process.env.DOCKTERM_UPDATE_INSECURE === "1";

assert.strictEqual(updater.compareVersion("v0.2.0", "0.1.9"), 1);
assert.strictEqual(updater.compareVersion("0.1.0", "0.1.0"), 0);
assert.strictEqual(updater.compareVersion("1.0.0", "v1.0.1"), -1);
assert.strictEqual(updater.compareVersion("0.10.0", "0.9.0"), 1);
assert.strictEqual(updater.compareVersion("garbage", "0.1.0"), 0);
assert.deepStrictEqual(updater.parseVersion("v1.2.3-beta"), [1, 2, 3]);

const release = {
  tag_name: "v0.2.0",
  name: "0.2.0",
  body: "- 修了 X",
  html_url: "https://github.com/nephen/dockterm/releases/tag/v0.2.0",
  published_at: "2026-12-07T00:00:00Z",
  assets: [
    { name: "source.zip", browser_download_url: "https://github.com/a/archive.zip", size: 1, digest: "sha256:aa" },
    { name: "dockterm-win-x64.zip", browser_download_url: "https://github.com/x/dockterm-win-x64.zip", size: 99, digest: "sha256:BEEF" },
  ],
};
assert.deepStrictEqual(updater.pickAsset(release), {
  name: "dockterm-win-x64.zip",
  url: "https://github.com/x/dockterm-win-x64.zip",
  size: 99,
  sha256: "beef",
});
assert.strictEqual(updater.pickAsset({ assets: [] }), null);
const info = updater.releaseInfo(release, "0.1.0");
assert.strictEqual(info.available, true);
assert.strictEqual(info.version, "0.2.0");
assert.strictEqual(updater.releaseInfo(release, "0.2.0").available, false);
assert.strictEqual(updater.releaseInfo(release, "0.3.0").available, false);

for (const bad of ["http://127.0.0.1:1/x", "https://evil.com/x.zip", "not a url"]) {
  if (insecure && bad.startsWith("http://")) continue;
  assert.rejects(updater.download({ url: bad }, path.join(os.tmpdir(), "nope.zip")), /https|无效|主机/, bad);
}
assert.strictEqual(updater.allowedHost("objects.githubusercontent.com"), true);
assert.strictEqual(updater.allowedHost("api.github.com"), true);
assert.strictEqual(updater.allowedHost("example.com"), false);

const script = updater.applyScript("C:\\temp\\dockterm-update\\app", "D:\\dockterm", 4321);
assert.ok(script.includes("@echo off"), "batch header");
assert.ok(script.includes("robocopy \"C:\\temp\\dockterm-update\\app\" \"D:\\dockterm\""), script.split("\r\n")[12]);
assert.ok(script.includes("\"D:\\dockterm\\dockterm.exe\""), "relaunch path keeps single backslashes");
assert.ok(script.includes("Get-Process -Id 4321"), "用 PowerShell 等旧进程退出");
assert.ok(!script.includes("tasklist"), "tasklist 在无控制台子进程里会卡住");
assert.ok(!script.includes("rmdir"), "不传 cleanup 就不加清理行");
const cleanupScript = updater.applyScript("C:\\temp\\up\\app", "D:\\dockterm", 4321, "C:\\temp\\up");
assert.ok(cleanupScript.includes('rmdir /s /q "C:\\temp\\up"'), "传了 cleanup 要清临时目录");
assert.ok(cleanupScript.indexOf("rmdir") < cleanupScript.indexOf('del "%~f0"'), "先清目录再删脚本自己");

// 旧临时目录被别的进程扣住文件时（Windows 上 rmdir 会 EBUSY，rmSync 的 force 只容 ENOENT），
// newAttemptDir 必须还能给出可用目录。Linux 没有文件共享模式，这题只在 Windows 上真跑。
{
  const { spawn, spawnSync } = require("child_process");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dockterm-busy-"));
  const inner = path.join(root, "app", "resources");
  fs.mkdirSync(inner, { recursive: true });
  const locked = path.join(inner, "default_app.asar");
  fs.writeFileSync(locked, "locked");
  let holder = null;
  if (process.platform === "win32") {
    const ps = path.join(root, "hold.ps1");
    fs.writeFileSync(ps, "$f=[IO.File]::Open('" + locked.replace(/'/g, "''") + "','Open','Read','None'); Start-Sleep -Seconds 12; $f.Close()");
    holder = spawn("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps], { stdio: "ignore", windowsHide: true });
    // 等句柄真打开
    spawnSync("ping", ["-n", "4", "127.0.0.1"], { stdio: "ignore" });
    let threw = null;
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (err) { threw = err.code; }
    console.log("  锁住文件后直接 rmSync:", threw ? "" + threw : "居然删掉了（环境没复现到）");
    assert.ok(threw, "这个测试环境得先能重现 EBUSY，否则测不到东西");
  }
  const dir = updater.newAttemptDir(root);
  fs.writeFileSync(path.join(dir, "ok.txt"), "1");
  assert.ok(fs.existsSync(path.join(dir, "ok.txt")), "被占用时也要能写新目录");
  assert.ok(dir === root || !fs.existsSync(path.join(dir, "app", "resources", "default_app.asar")),
    "给出的目录里不能带着那份锁住的旧 app 树");
  if (process.platform === "win32") {
    assert.notStrictEqual(dir, root, "Windows 上旧 app 树还在时必须换目录");
    console.log("  旧目录被锁住 → 换到", path.relative(root, dir));
  }
  if (holder) {
    holder.kill();
    spawnSync("ping", ["-n", "3", "127.0.0.1"], { stdio: "ignore" });  // 等句柄真释放
  }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 还锁着就算了，反正是临时目录 */ }
}
assert.ok(script.includes("ie4uinit.exe\" -show"), "换完文件后刷一次图标缓存");
assert.ok(script.indexOf("ie4uinit") < script.indexOf("start "), "刷缓存要在重新拉起之前");
assert.ok(!script.includes("tasklist"), "tasklist 在无控制台子进程里会卡住");
assert.ok(script.includes("\r\n"), "bat needs CRLF");
assert.throws(() => updater.applyScript("C:\\a", "C:\\b", "x"), /进程号/);
assert.throws(() => updater.applyScript("C:\\a", "C:\\b", 0), /进程号/);

async function main() {
  if (!insecure) {
    console.log("updater.test.js ok");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dockterm-update-test-"));
  const zip = path.join(dir, "dockterm-win-x64.zip");
  fs.writeFileSync(zip, "PK fake zip body for the download test");
  const sha = crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
  let payload = true;
  const server = http.createServer((req, res) => {
    if (!payload) { res.statusCode = 500; res.end("nope"); return; }
    res.setHeader("content-length", String(fs.statSync(zip).size));
    fs.createReadStream(zip).pipe(res);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const good = path.join(dir, "good.zip");
    await updater.download({ url: base + "/file", sha256: sha }, good);
    assert.ok(fs.readFileSync(good).equals(fs.readFileSync(zip)), "bytes match");

    const evil = path.join(dir, "evil.zip");
    await assert.rejects(updater.download({ url: base + "/file", sha256: "00".repeat(32) }, evil), /sha256/);
    assert.strictEqual(fs.existsSync(evil), false, "bad checksum must be deleted");

    payload = false;
    await assert.rejects(updater.download({ url: base + "/file", sha256: sha }, path.join(dir, "500.zip")), /HTTP 500/);
    console.log("updater.test.js ok (with local download server)");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
