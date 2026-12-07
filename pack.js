const fs = require("fs");
const path = require("path");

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
