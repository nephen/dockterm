const path = require("path");
const { spawnPipes } = require("./pty");

const out = [];
const ssh = spawnPipes({
  command: "C:\\Windows\\System32\\OpenSSH\\ssh.exe -tt -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new -o NumberOfPasswordPrompts=1 -p 22 example@127.0.0.1",
  env: {
    SSH_ASKPASS: path.join(__dirname, "askpass.cmd"),
    SSH_ASKPASS_REQUIRE: "force",
    DISPLAY: "1",
    DOCKTERM_NODE: process.execPath,
    DOCKTERM_SSH_PASS: "wrong-password",
  },
  onData(chunk) { out.push(Buffer.from(chunk)); },
  onExit(code) {
    const text = Buffer.concat(out).toString("utf8").replace(/wrong-password/g, "***");
    console.log("exit", code);
    console.log(text.slice(0, 500));
    process.exit(text ? 0 : 2);
  },
});
setTimeout(() => {
  console.error("timeout", Buffer.concat(out).toString("utf8").slice(0, 300));
  ssh.close();
  process.exit(1);
}, 12000);
