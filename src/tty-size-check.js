const { spawnPipes } = require("./pty");

// node src/tty-size-check.js —— 用 dockterm 实际的「命名管道」传输连一次本机 WSL，看远端 pty 到底多大
const SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const HOST = process.argv[2] || "127.0.0.1";
const PORT = process.argv[3] || "22222";   // 本机 WSL 的 sshd 端口
const probes = [
  ["远端 pty 尺寸", "stty size"],
  ["zsh 看到的宽高", "echo COLUMNS=$COLUMNS LINES=$LINES"],
  ["terminfo 报的宽", "tput cols"],
];

function run(remoteCommand) {
  const command = [SSH, "-tt", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=8", "-p", PORT,
    "root@" + HOST, remoteCommand].join(" ");
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const p = spawnPipes({
      command,
      onData(chunk) { buf = Buffer.concat([buf, chunk]); },
      onExit(code) {
        const lines = buf.toString("utf8").replace(/\r/g, "").split("\n")
          .map((l) => l.trim()).filter((l) => l && !/Connection to /.test(l));
        resolve({ out: lines.join("  /  ") || "(空)", code });
      },
    });
    setTimeout(() => { p.close(); resolve({ out: "timeout", code: -1 }); }, 15000);
  });
}

(async () => {
  for (const [label, cmd] of probes) {
    const r = await run(cmd);
    console.log(`${label.padEnd(18)} → ${r.out}`);
  }
  console.log("\n判读：");
  console.log("  stty size 出 0 0 / 空 = 远端 pty 没有尺寸，zsh-autosuggestions、less、vim、top 会按错误宽度排版（就是你看到的错乱）");
  console.log("  原因：ssh.exe 是被 CreateProcess 挂在匿名管道上启动的（没有控制台），它拿不到窗口尺寸，只能给远端申请 0x0");
})();
