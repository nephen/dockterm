const { spawnPipes, spawnPty } = require("./pty");

// node src/autosuggest-why.js —— 短建议正常、长建议错位：到底是尺寸还是 TERM
const SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const TARGET = "root@127.0.0.1";
const PORT = "22222";

function run({ label, pty, remote, env }) {
  const command = [SSH, "-tt", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=8", "-p", PORT,
    TARGET, remote].join(" ");
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const marks = [];
    const child = (pty ? spawnPty : spawnPipes)({
      command,
      cols: 120,
      rows: 40,
      env,
      onData(chunk) { buf = Buffer.concat([buf, chunk]); },
    });
    const snap = (n) => marks.push([n, buf.length]);
    setTimeout(() => { snap("环境"); }, 4000);
    setTimeout(() => { snap("输入 git"); child.write("git"); }, 4200);
    setTimeout(() => { snap("输入长建议"); child.write(" checkout HEAD~3"); }, 6000);
    setTimeout(() => {
      let from = 0;
      const out = [];
      for (const [n, at] of marks) { out.push(`### ${label} ${n}\n${fmt(buf.subarray(from, at))}`); from = at; }
      out.push(`### ${label} 之后\n${fmt(buf.subarray(from))}`);
      try { child.close(); } catch { /* gone */ }
      resolve(out.join("\n"));
    }, 9000);
  });
}

function fmt(buf) {
  const text = buf.toString("latin1").replace(/\r/g, "");
  const cup = (text.match(/\\?\x1b\[\d+;\d+H/g) || []).length;
  const cub = (text.match(/\x1b\[\d+D/g) || []).length;
  const first = text.split("\n").find((l) => l.trim()) || "";
  return `绝对定位 \\e[r;cH ×${cup}   相对左移 \\e[nD ×${cub}   字节 ${buf.length}\n  原文: ${text.split("\n").slice(0, 4).join(" ⏎ ").slice(0, 150)}`;
}

const REPORT = "echo TERM=$TERM; stty size; ";

(async () => {
  console.log(await run({ label: "A 管道（现状）", remote: REPORT + "exec zsh -i" }));
  console.log(await run({ label: "B 管道 + 远端 stty 120x40", remote: "stty rows 40 cols 120; " + REPORT + "exec zsh -i" }));
  console.log(await run({ label: "C 管道 + 远端 export TERM=xterm-256color", remote: "export TERM=xterm-256color; " + REPORT + "exec zsh -i" }));
  console.log(await run({ label: "D 管道 + 客户端 env TERM=xterm-256color", remote: REPORT + "exec zsh -i", env: { TERM: "xterm-256color" } }));
  console.log(await run({ label: "E ConPTY（参照）", pty: true, remote: REPORT + "exec zsh -i" }));
})();
