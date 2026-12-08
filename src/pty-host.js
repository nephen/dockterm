const { spawnPipes, spawnPty } = require("./pty");

const sessions = new Map();
let buf = "";

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(msg) {
  if (msg.op === "spawn") {
    try {
      const pty = (msg.pty ? spawnPty : spawnPipes)({
        command: msg.command,
        cwd: msg.cwd,
        env: msg.env,
        cols: msg.cols || 80,
        rows: msg.rows || 24,
        onData(chunk) {
          send({ ev: "data", id: msg.id, gen: msg.gen, data: chunk.toString("base64") });
        },
        onExit(code) {
          sessions.delete(msg.id);
          send({ ev: "exit", id: msg.id, gen: msg.gen, code });
        },
      });
      sessions.set(msg.id, pty);
      send({ ev: "spawned", id: msg.id, pid: pty.pid });
    } catch (err) {
      send({ ev: "error", id: msg.id, message: err.message });
    }
    return;
  }
  const pty = sessions.get(msg.id);
  if (!pty) return;
  if (msg.op === "write") pty.write(Buffer.from(msg.data, "base64"));
  else if (msg.op === "resize") pty.resize(msg.cols, msg.rows);
  else if (msg.op === "kill") pty.close();
}

process.stdin.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      handle(JSON.parse(line));
    } catch (err) {
      send({ ev: "error", id: "", message: err.message });
    }
  }
});
