const { spawnPipes } = require("./pty");

// node src/size-check.js 80 24 —— 看 ConPTY 里的程序能不能读到正确的终端尺寸
const cols = Number(process.argv[2] || 100);
const rows = Number(process.argv[3] || 30);
const script = "console.log('SIZE', process.stdout.columns + 'x' + process.stdout.rows)";
let out = Buffer.alloc(0);
const pty = spawnPipes({
  command: `"${process.execPath}" -e "${script.replace(/"/g, '\\"')}"`,
  cols,
  rows,
  onData(chunk) { out = Buffer.concat([out, chunk]); },
  onExit() {
    const text = out.toString("utf8").replace(/\r/g, "");
    const hit = /SIZE (\d+)x(\d+)/.exec(text);
    console.log(`请求 ${cols}x${rows} → ConPTY 内读到 ${hit ? hit[1] + "x" + hit[2] : "读不到"}`);
    if (!hit) console.log("原始输出:", JSON.stringify(text.slice(0, 200)));
    process.exit(hit && hit[1] === String(cols) && hit[2] === String(rows) ? 0 : 1);
  },
});
setTimeout(() => { console.log("timeout", JSON.stringify(out.toString("utf8").slice(0, 200))); pty.close(); process.exit(2); }, 8000);
