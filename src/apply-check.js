const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const updater = require("./updater");

// node src/apply-check.js —— 真跑一遍换文件脚本：等进程退出 -> robocopy 覆盖 -> 重新打开
const CMD = "C:\\Windows\\System32\\cmd.exe";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dockterm-apply-"));
const staging = path.join(dir, "staging");
const target = path.join(dir, "target");
fs.mkdirSync(staging, { recursive: true });
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync("C:\\Windows\\System32\\where.exe", path.join(staging, "dockterm.exe"));
fs.writeFileSync(path.join(staging, "MARKER.txt"), "new version");
fs.copyFileSync("C:\\Windows\\System32\\cmd.exe", path.join(target, "dockterm.exe"));
fs.writeFileSync(path.join(target, "OLD.txt"), "old");

const before = fs.statSync(path.join(target, "dockterm.exe")).size;
const script = path.join(dir, "apply-update.cmd");

// 用一个马上退出的进程当 pid，验证脚本确实是在等旧进程关掉
const waiter = spawn(CMD, ["/c", "ping -n 6 127.0.0.1 >nul"], { windowsHide: true, stdio: "ignore" });
fs.writeFileSync(script, updater.applyScript(staging, target, waiter.pid));
spawn(CMD, ["/c", script], { detached: true, windowsHide: true, stdio: "ignore" }).unref();

const deadline = Date.now() + 90000;
const timer = setInterval(() => {
  if (!fs.existsSync(path.join(target, "MARKER.txt"))) {
    if (Date.now() > deadline) {
      clearInterval(timer);
      console.error("超时：新文件没落到目标目录");
      fs.rmSync(dir, { recursive: true, force: true });
      process.exit(1);
    }
    return;
  }
  clearInterval(timer);
  assert.notStrictEqual(fs.statSync(path.join(target, "dockterm.exe")).size, before, "exe 应被替换");
  assert.ok(fs.existsSync(path.join(target, "OLD.txt")), "目标目录的旧文件不该被删");
  assert.strictEqual(fs.existsSync(script), false, "脚本应自删");
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("apply-check ok");
  process.exit(0);
}, 1000);
