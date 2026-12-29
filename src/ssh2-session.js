// 内置 SSH：直连 / -J 转发由 ssh2 申请真 pty，resize 发 window-change。
// nested 只对跳板申请 pty，再写入内层 ssh 命令；之后靠跳板 SIGWINCH 把尺寸转给目标。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Client } = require("ssh2");
const knownHosts = require("./known-hosts");

function keyFiles() {
  const dir = path.join(os.homedir(), ".ssh");
  return ["id_ed25519", "id_rsa"].map((name) => path.join(dir, name)).filter((file) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  });
}

function readKeys() {
  return keyFiles().map((file) => {
    try { return fs.readFileSync(file); } catch { return null; }
  }).filter(Boolean);
}

// 先公钥，再密码。只有公钥时 ssh2 失败不会自动改试密码，所以分两轮。
async function connectClient({ host, port, username, password, sock, onHostKey }) {
  const attempts = readKeys().map((privateKey) => ({ privateKey }));
  if (password) attempts.push({ password });
  if (!attempts.length) attempts.push({});
  let last;
  for (const attempt of attempts) {
    try {
      return await connectOnce({ host, port, username, sock, onHostKey, ...attempt });
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

function connectOnce({ host, port, username, password, privateKey, sock, onHostKey }) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { client.end(); } catch { /* already closed */ }
      reject(err instanceof Error ? err : new Error(String(err && err.message || err)));
    };
    client.on("error", fail);
    client.on("ready", () => {
      if (settled) return;
      settled = true;
      resolve(client);
    });
    const config = {
      host,
      port: Number(port) || 22,
      username: username || "root",
      readyTimeout: 20000,
      tryKeyboard: Boolean(password),
      hostVerifier(key) {
        return onHostKey ? onHostKey(key) : true;
      },
    };
    if (sock) config.sock = sock;
    if (privateKey) config.privateKey = privateKey;
    if (password) config.password = password;
    client.on("keyboard-interactive", (_n, _i, _l, prompts, finish) => {
      finish(prompts.map(() => password || ""));
    });
    try { client.connect(config); } catch (err) { fail(err); }
  });
}

function openShell(client, cols, rows) {
  return new Promise((resolve, reject) => {
    client.shell({ term: "xterm-256color", cols: cols || 80, rows: rows || 24 }, (err, stream) => {
      if (err) reject(err);
      else resolve(stream);
    });
  });
}

function openExec(client, command, cols, rows) {
  return new Promise((resolve, reject) => {
    client.exec(command, { pty: { term: "xterm-256color", cols: cols || 80, rows: rows || 24 } }, (err, stream) => {
      if (err) reject(err);
      else resolve(stream);
    });
  });
}

function openTunnel(client, host, port) {
  return new Promise((resolve, reject) => {
    client.forwardOut("127.0.0.1", 0, host, Number(port) || 22, (err, sock) => {
      if (err) reject(err);
      else resolve(sock);
    });
  });
}

// 返回 {write, resize, close}。onData 收原始字节；onExit 在流结束时回调。
async function open({ session, jump, secret, jumpSecret, cols, rows, knownHostsFile, onData, onExit, onHostKeyChanged }) {
  const file = knownHostsFile || knownHosts.defaultPath();
  const seen = new Map();
  function gate(host, port) {
    return (key) => {
      const verdict = knownHosts.check(file, host, port, key);
      const slot = host + ":" + port;
      const prev = seen.get(slot);
      // 公钥失败后会换密码再握一次手：同一把钥不要弹两次
      if (!(prev && prev.key.equals(Buffer.from(key)) && prev.verdict.changed)) {
        seen.set(slot, { key: Buffer.from(key), verdict });
      }
      if (!verdict.ok) {
        if (onHostKeyChanged && !(prev && prev.verdict.changed)) onHostKeyChanged({ host, port });
        return false;
      }
      return true;
    };
  }
  function persist(host, port) {
    const hit = seen.get(host + ":" + port);
    if (hit && hit.verdict.fresh) knownHosts.remember(file, host, port, hit.key);
  }

  const cols0 = cols || 80;
  const rows0 = rows || 24;
  let stream;
  let outer;
  let inner;
  if (jump && session.jumpMode === "nested") {
    outer = await connectClient({
      host: jump.host, port: jump.port, username: jump.username,
      password: jumpSecret, onHostKey: gate(jump.host, jump.port),
    });
    persist(jump.host, jump.port);
    const user = session.username || "root";
    // exec 而不是写进交互 shell：登录横幅会把键入的命令拆开。pty 让 window-change 变成 SIGWINCH。
    const cmd = "printf '\\033]0;%s\\007' \"\$(tty)\"; exec ssh -tt -o StrictHostKeyChecking=no -o NumberOfPasswordPrompts=3 -p "
      + String(session.port) + " " + user + "@" + session.host;
    stream = await openExec(outer, cmd, cols0, rows0);
  } else if (jump) {
    outer = await connectClient({
      host: jump.host, port: jump.port, username: jump.username,
      password: jumpSecret, onHostKey: gate(jump.host, jump.port),
    });
    persist(jump.host, jump.port);
    const sock = await openTunnel(outer, session.host, session.port);
    inner = await connectClient({
      sock, username: session.username, password: secret, onHostKey: gate(session.host, session.port),
    });
    persist(session.host, session.port);
    stream = await openShell(inner, cols0, rows0);
  } else {
    inner = await connectClient({
      host: session.host, port: session.port, username: session.username,
      password: secret, onHostKey: gate(session.host, session.port),
    });
    persist(session.host, session.port);
    stream = await openShell(inner, cols0, rows0);
  }

  let closed = false;
  let pending = null;
  stream.on("data", (chunk) => onData(Buffer.from(chunk)));
  if (stream.stderr) stream.stderr.on("data", (chunk) => onData(Buffer.from(chunk)));
  const finish = (code) => {
    if (closed) return;
    closed = true;
    if (onExit) onExit(code);
  };
  stream.on("close", () => finish(0));
  stream.on("error", () => finish(1));
  return {
    write(data) {
      if (closed) return;
      const ok = stream.write(data);
      if (!ok) pending = new Promise((resolve) => stream.once("drain", resolve));
    },
    wait() {
      const p = pending;
      pending = null;
      return p;
    },
    resize(nextCols, nextRows) {
      if (closed) return;
      try { stream.setWindow(nextRows, nextCols, 0, 0); } catch { /* stream already gone */ }
    },
    close() {
      try { stream.close(); } catch { /* already closed */ }
      try { if (inner) inner.end(); } catch { /* already closed */ }
      try { if (outer) outer.end(); } catch { /* already closed */ }
      finish(0);
    },
  };
}

module.exports = { open, keyFiles };
