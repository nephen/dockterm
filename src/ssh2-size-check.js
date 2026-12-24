// 直连本机 sshd，确认 window-change 真的改了远端 stty size。不写用户会话。
const ssh = require("./ssh2-session");

const chunks = [];
const session = { host: "127.0.0.1", port: 22222, username: process.env.USER || "root", jumpMode: "nested" };

function waitFor(text, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("超时，收到: " + Buffer.concat(chunks).toString("utf8").slice(-200))), ms);
    const tick = () => {
      if (Buffer.concat(chunks).toString("utf8").includes(text)) {
        clearTimeout(timer);
        resolve();
      } else setTimeout(tick, 50);
    };
    tick();
  });
}

(async () => {
  const conn = await ssh.open({
    session, secret: "", cols: 80, rows: 24,
    knownHostsFile: process.env.DOCKTERM_KNOWN || require("os").homedir() + "/.ssh/known_hosts",
    onData(buf) { chunks.push(buf); },
    onExit() {},
    onHostKeyChanged() { console.error("host key changed"); },
  });
  conn.write("stty size\r");
  await waitFor("24 80", 8000);
  conn.resize(100, 40);
  conn.write("stty size\r");
  await waitFor("40 100", 8000);
  conn.close();
  chunks.length = 0;
  const via = await ssh.open({
    session, jump: { host: "127.0.0.1", port: 22222, username: session.username },
    secret: "", jumpSecret: "", cols: 90, rows: 30,
    knownHostsFile: process.env.DOCKTERM_KNOWN || require("os").homedir() + "/.ssh/known_hosts",
    onData(buf) { chunks.push(buf); },
    onExit() {},
    onHostKeyChanged() {},
  });
  via.write("stty size\r");
  await waitFor("30 90", 8000);
  via.resize(110, 42);
  via.write("stty size\r");
  await waitFor("42 110", 8000);
  via.close();
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const kh = require("./known-hosts");
  const bad = path.join(os.tmpdir(), "dockterm-kh-bad");
  fs.writeFileSync(bad, "[127.0.0.1]:22222 ssh-ed25519 AAAA\n");
  let changed = false;
  try {
    await ssh.open({
      session, secret: "", cols: 80, rows: 24, knownHostsFile: bad,
      onData() {}, onExit() {},
      onHostKeyChanged() { changed = true; },
    });
  } catch { /* 拒绝是预期 */ }
  if (!changed) throw new Error("改钥没有拒绝");
  const lines = fs.readFileSync(bad, "utf8").split("\n").filter((l) => l.startsWith("[127"));
  if (lines.length !== 1 || lines[0].endsWith(" AAAA") === false) throw new Error("改钥被写进去了");
  fs.rmSync(bad, { force: true });
  console.log("ssh2-size-check ok");
})().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
