const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = __dirname;
const dist = path.join(root, "node_modules", "electron", "dist");
const out = path.join(root, "release");
const appDir = path.join(out, "resources", "app");
const icon = path.join(root, "build", "dockterm.ico");
const rceditBin = path.join(root, "node_modules", "rcedit", "bin", "rcedit-x64.exe");
const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

function copy(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

// 正在运行时 koffi 的 .node 被内存映射，覆盖会失败
const running = execFileSync("C:\\Windows\\System32\\tasklist.exe", ["/NH", "/FI", "IMAGENAME eq dockterm.exe"], { encoding: "utf8" });
if (/dockterm\.exe/i.test(running)) {
  console.error("dockterm 正在运行，先关掉再打包");
  process.exit(1);
}

// 默认只刷应用文件（秒级）；带 --full 才重拷 Electron 运行时，--zip 才产出 Release 资产
const full = process.argv.includes("--full") || !fs.existsSync(path.join(out, "dockterm.exe"));
if (full) {
  fs.rmSync(out, { recursive: true, force: true });
  copy(dist, out);
  fs.renameSync(path.join(out, "electron.exe"), path.join(out, "dockterm.exe"));
}
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });
for (const name of ["package.json", "src", "renderer", "build"]) copy(path.join(root, name), path.join(appDir, name));
copy(path.join(root, "node_modules", "koffi"), path.join(appDir, "node_modules", "koffi"));
fs.cpSync(
  path.join(root, "node_modules", "koffi", "build", "koffi", "win32_x64"),
  path.join(appDir, "node_modules", "koffi", "build", "koffi", "win32_x64"),
  { recursive: true, force: true }
);
copy(path.join(root, "node_modules", "zmodem.js"), path.join(appDir, "node_modules", "zmodem.js"));
copy(path.join(root, "node_modules", "crc-32"), path.join(appDir, "node_modules", "crc-32"));
for (const name of ["ssh2", "asn1", "safer-buffer", "bcrypt-pbkdf", "tweetnacl"]) {
  copy(path.join(root, "node_modules", name), path.join(appDir, "node_modules", name));
}

// 任务栏图标来自 exe 自带的图标资源，不是窗口图标：electron.exe 改名后里面还是 Electron 原子标
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
if (fs.existsSync(rceditBin) && fs.existsSync(icon)) {
  execFileSync(rceditBin, [path.join(out, "dockterm.exe"),
    "--set-icon", icon,
    "--set-file-version", version,
    "--set-product-version", version,
    "--set-version-string", "ProductName", "dockterm",
    "--set-version-string", "FileDescription", "dockterm SSH 终端",
    "--set-version-string", "OriginalFilename", "dockterm.exe",
  ], { stdio: "inherit" });
} else {
  console.warn("没找到 rcedit 或 build\\dockterm.ico，exe 图标会继续用 Electron 默认图标");
}
console.log(path.join(out, "dockterm.exe"), full ? "(完整)" : "(只更新应用文件)");

// GitHub Release 资产：进「检查更新」的下载包，zip 内层就是 release 目录的内容
if (process.argv.includes("--zip")) {
  const asset = path.join(root, "dist", "dockterm-win-x64.zip");
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  fs.rmSync(asset, { force: true });
  execFileSync(PS, ["-NoProfile", "-NonInteractive", "-Command", `Compress-Archive -Path '${out}\\*' -DestinationPath '${asset}' -Force`], { stdio: "inherit" });
  console.log(asset);
}
