const updater = require("./updater");

// node src/update-check.js [--download]  —— 走真实 GitHub Release，只读，不动本机文件
async function main() {
  const current = require("../package.json").version;
  const info = await updater.check(current);
  console.log("仓库", updater.REPO);
  console.log("当前", current, "最新", info.version || "-", "有更新", info.available, info.noRelease ? "(还没发布版本)" : "");
  console.log("发布页", info.page);
  if (info.notes) console.log("说明", info.notes.slice(0, 200).replace(/\r/g, ""));
  if (!info.asset) {
    console.log("没有 Windows zip 资产");
    return;
  }
  console.log("资产", info.asset.name, Math.round(info.asset.size / 1048576) + "MB", "sha256:" + (info.asset.sha256 || "无"));
  if (!process.argv.includes("--download")) {
    console.log("加 --download 才会真下载");
    return;
  }
  const fs = require("fs");
  const path = require("path");
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "dockterm-update-check-"));
  const file = path.join(dir, info.asset.name);
  let shown = 0;
  await updater.download(info.asset, file, (got, total) => {
    const pct = Math.floor((got / (total || 1)) * 100);
    if (pct - shown >= 20) { shown = pct; console.log("下载", pct + "%"); }
  });
  console.log("下载完成，sha256 校验通过:", fs.statSync(file).size, "字节");
  const app = path.join(dir, "app");
  fs.mkdirSync(app, { recursive: true });
  require("child_process").execFileSync(
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${file}' -DestinationPath '${app}'`],
    { stdio: "inherit" }
  );
  console.log("解压得到:", fs.readdirSync(app).slice(0, 8).join(" "));
  console.log("换文件脚本(未执行):\n" + updater.applyScript(app, path.dirname(process.execPath), process.pid).replace(/\r\n/g, "\n"));
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error("失败:", err.message || err);
  process.exit(1);
});
