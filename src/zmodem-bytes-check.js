const { spawnPipes, spawnPty } = require("./pty");

// node src/zmodem-bytes-check.js —— 4KB 伪二进制（含 0x00/0x0a/0x0d/0x18/0x1b）过 ConPTY 会不会变形
// 结论决定 ssh 会话能不能从管道切到 ConPTY（切了才有正确的远端 pty 尺寸）
const size = 4096;
const payload = Buffer.alloc(size);
let x = 123456789;
for (let i = 0; i < size; i += 1) {
  x = (x * 1103515245 + 12345) & 0x7fffffff;
  payload[i] = x % 256;
}
payload[0] = 0x18; payload[1] = 0x18; payload[2] = 0x18; payload[3] = 0x18;

function run(spawn, label) {
  return new Promise((resolve) => {
    let got = Buffer.alloc(0);
    const b64 = payload.toString("base64");
    const script = `process.stdout.write(Buffer.from("${b64}","base64"))`;
    const child = spawn({
      command: `"${process.execPath}" -e "${script.replace(/"/g, '\\"')}"`,
      cols: 200,
      rows: 60,
      onData(chunk) { got = Buffer.concat([got, chunk]); },
      onExit() {
        const same = got.equals(payload);
        let firstDiff = -1;
        for (let i = 0; i < Math.min(got.length, size); i += 1) { if (got[i] !== payload[i]) { firstDiff = i; break; } }
        console.log(`${label}: 收到 ${got.length}/${size} 字节，${same ? "逐字节一致 ✓" : `首个差异在 #${firstDiff}（期望 0x${payload[firstDiff]?.toString(16)}，实得 0x${got[firstDiff]?.toString(16)}）`}`);
        resolve(same);
      },
    });
    setTimeout(() => { try { child.close(); } catch { /* gone */ } resolve(false); }, 15000);
  });
}

(async () => {
  const pipes = await run(spawnPipes, "管道（现在的做法）");
  const conpty = await run(spawnPty, "ConPTY（有正确尺寸）");
  console.log(conpty ? "ConPTY 可行：可以切过去换 pty 尺寸" : "ConPTY 会改字节：ZMODEM 依赖管道，尺寸问题不能用它解决");
  process.exit(conpty ? 0 : 1);
})();
