const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = __dirname;
const dist = path.join(root, "node_modules", "electron", "dist");
const out = path.join(root, "release");
const appDir = path.join(out, "resources", "app");

function copy(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

fs.rmSync(out, { recursive: true, force: true });
copy(dist, out);
fs.renameSync(path.join(out, "electron.exe"), path.join(out, "dockterm.exe"));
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
console.log(path.join(out, "dockterm.exe"));

// GitHub Release 资产：进「检查更新」的下载包，zip 内层就是 release 目录的内容
const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const asset = path.join(root, "dist", "dockterm-win-x64.zip");
fs.mkdirSync(path.dirname(asset), { recursive: true });
fs.rmSync(asset, { force: true });
execFileSync(PS, ["-NoProfile", "-NonInteractive", "-Command", `Compress-Archive -Path '${out}\\*' -DestinationPath '${asset}' -Force`], { stdio: "inherit" });
console.log(asset);
