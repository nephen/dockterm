const { spawnPty } = require("E:\\src\\dockterm\\src\\pty.js");

// 外层 pty 改尺寸（ResizePseudoConsole → 内核发 SIGWINCH）能不能传进容器
const SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const command = [SSH, "-tt", "-o", "StrictHostKeyChecking=accept-new", "-p", "22222", "root@127.0.0.1",
  "docker run --rm -i -t nginx:alpine sh"].join(" ");

let buf = Buffer.alloc(0);
const pty = spawnPty({
  command,
  cols: 120,
  rows: 40,
  onData(c) { buf = Buffer.concat([buf, c]); },
});

const ask = (tag) => { pty.write("stty size\r"); setTimeout(() => {
  const found = buf.slice(-400).toString("utf8").match(/\d+ \d+/g) || [];
  console.log(`${tag} → 容器里报 ${found[found.length - 1] || "没读到"}`);
}, 3000); };

setTimeout(() => ask("① 进容器时外层是 120x40"), 6000);
setTimeout(() => { console.log("② 现在把外层改成 90x30（ResizePseudoConsole）"); pty.resize(90, 30); }, 10000);
setTimeout(() => { buf = Buffer.alloc(0); ask("③ 再问一次容器"); }, 12000);
setTimeout(() => { try { pty.close(); } catch { /* gone */ } process.exit(0); }, 18000);
