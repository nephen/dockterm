const { spawnPty } = require("./pty");

// node src/local-shell-check.js [cmd|ps|wsl] —— 本机终端走 ConPTY 能不能正常交互
const SHELLS = {
  cmd: "C:\\Windows\\System32\\cmd.exe /d",
  ps: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoLogo -NoProfile",
  wsl: "C:\\Windows\\System32\\wsl.exe",
};
const name = process.argv[2] || "cmd";
const command = SHELLS[name];
if (!command) {
  console.error("未知 shell:", name, "可选", Object.keys(SHELLS).join("/"));
  process.exit(2);
}

let out = Buffer.alloc(0);
const pty = spawnPty({
  command,
  cols: 100,
  rows: 30,
  onData(chunk) { out = Buffer.concat([out, chunk]); },
});

// 每个 shell 用它自己的语法问一次终端尺寸
const probe = name === "wsl" ? "stty size\n" : "echo $env:COLUMNS\n";
setTimeout(() => pty.write("echo DOCKTERM-LOCAL-OK\r"), 2500);
setTimeout(() => pty.write(name === "cmd" ? "mode CON | findstr /C:\"列\" /C:\"Columns\"\r" : probe), 4500);
setTimeout(() => {
  const text = out.toString("utf8");
  const ran = (text.match(/DOCKTERM-LOCAL-OK/g) || []).length >= 2;
  const size = (text.match(/30 100|100[^\d]{0,4}30/) || ["没报尺寸"])[0];
  console.log(`${name}: 起进程 ${text.length > 20 ? "✓" : "✗"}  输入被吃进并执行 ${ran ? "✓" : "✗"}  终端尺寸 ${size}`);
  pty.close();
  process.exit(ran ? 0 : 1);
}, 8000);
