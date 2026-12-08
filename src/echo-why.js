const { spawnPipes } = require("E:\\src\\dockterm\\src\\pty.js");

// 管道传输下，宿主机 zle 的降级是尺寸问题还是 termios(ECHO) 问题
const SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const cases = [
  ["A 什么都不做", "exec zsh -i"],
  ["B 只修尺寸", "stty rows 40 cols 120; exec zsh -i"],
  ["C 只关 ECHO", "stty -echo; exec zsh -i"],
  ["D 尺寸 + 关 ECHO", "stty rows 40 cols 120 -echo; exec zsh -i"],
];

function run(label, inner) {
  const remote = `stty -a 2>&1 | tail -2; ${inner}`;
  const command = [SSH, "-tt", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=8",
    "-p", "22222", "root@127.0.0.1", remote].join(" ");
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const child = spawnPipes({
      command,
      onData(c) { buf = Buffer.concat([buf, c]); },
    });
    setTimeout(() => child.write("git"), 5000);
    setTimeout(() => child.write(" checkout HEAD~3"), 7000);
    setTimeout(() => {
      const text = buf.toString("latin1").replace(/\r/g, "");
      const flags = (text.match(/(-?\becho\b)/g) || []).slice(0, 3).join(" ");
      const cup = (text.match(/\x1b\[\d+;\d+H/g) || []).length;
      const cub = (text.match(/\x1b\[\d+D/g) || []).length;
      const dbl = /\bg\b.bgi\b/.test(text) || /g.bgi/.test(text);
      console.log(`${label.padEnd(14)} flags:${flags.padEnd(12)} 绝对定位×${cup}  相对左移×${cub}  双重回显:${dbl ? "有" : "无"}`);
      try { child.close(); } catch { /* gone */ }
      resolve();
    }, 9500);
  });
}

(async () => {
  for (const [label, inner] of cases) await run(label, inner);
})();
