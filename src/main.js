const { app, BrowserWindow, Menu, nativeImage, ipcMain, dialog, clipboard, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const http = require("http");
const store = require("./store");
const vault = require("./vault");
const updater = require("./updater");
const { FillController, consumeTypedSecret, shellPrompt } = require("./prompt");
const { feedZmodem, toleratePingZRPOS } = require("./zmodem-feed");
const Zmodem = require("zmodem.js");

const SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
// 同一会话可开多个连接（Xshell 的「复制会话」）：实例 id = 会话id~序号，首个实例保持纯会话id
const baseId = (id) => String(id).split("~")[0];
const KEYGEN = "C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe";
// 本机终端：只认这三个，不开自定义命令行（本机 HTTP API 也拿不到这个能力）
const LOCAL_SHELLS = {
  cmd: { label: "命令提示符", command: "C:\\Windows\\System32\\cmd.exe /d" },
  ps: { label: "PowerShell", command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoLogo -NoProfile" },
  wsl: { label: "WSL bash", command: "C:\\Windows\\System32\\wsl.exe" },
};
const terms = new Map();
const secretCache = new Map();
let state;
let dataFile;
let vaultFile;
let host;
let hostBuf = "";
let quitting = false;
let win;
let updateInfo = null;
let updateStaging = "";
let updateAttempt = "";

function findNode() {
  if (process.versions.electron) return process.execPath;
  const found = [process.env.DOCKTERM_NODE, "D:\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node.exe"]
    .filter(Boolean)
    .find((file) => fs.existsSync(file));
  if (!found) throw new Error("找不到 node.exe，设 DOCKTERM_NODE");
  return found;
}

function send(channel, payload) {
  if (channel === "state") payload = withSecretFlags(payload);
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// 给渲染层的 state 附上「是否已存密码」标记（只布尔，不含明文）；
// 落盘的 sessions.json 与 HTTP API 的 publicState 都不带这两个字段
function withSecretFlags(st) {
  const ventries = vault.load(vaultFile).entries;
  return {
    ...st,
    sessions: st.sessions.map((s) => ({
      ...s,
      hasLoginSecret: !!ventries[vault.entryKey("login", s.host, s.port, s.username)],
      hasSudoSecret: !!ventries[vault.entryKey("sudo", s.host, s.port, s.username)],
    })),
  };
}

function status(id, text) {
  if (String(id).includes("~zkill")) return; // 清理用隐形会话不打扰状态栏
  send("status", { id, text });
}

function hostSend(msg) {
  if (!host || !host.stdin.writable) throw new Error("终端进程没起来");
  host.stdin.write(JSON.stringify(msg) + "\n");
}

function writePty(id, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
  hostSend({ op: "write", id, data: buf.toString("base64") });
}

function quoteWin(arg) {
  const text = String(arg);
  if (!/[ \t"]/.test(text)) return text;
  return '"' + text.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1") + '"';
}

function shQuote(text) {
  return "'" + String(text).replace(/'/g, `'\\''`) + "'";
}

// 起 shell 前用 OSC 标题序列把本会话的 pts 报回来（渲染器不听 title，通道空闲），
// 取消传输时据此 pkill -t 精确清场，不误杀同机其它会话的 sz/rz；报不回来就退回全主机 pkill
const TTY_PROBE = `printf '\\033]0;%s\\007' "$(tty 2>/dev/null)"`;

function sshCommand(session, cols, rows, jump) {
  const user = session.username || "root";
  // ssh.exe 没有控制台时问不到窗口尺寸，只能给远端申请 0x0 的 pty；zsh 只好按 terminfo 的 80 列算换行，
  // 长自动建议就错位。这里在起 shell 前把尺寸补上（容器会从外层继承，一并治好）。
  // 代价：拖窗口/改字号后这个值会过期，要重开会话才跟上。
  let remoteCmd = "";
  if (session.syncSize !== false && Number(cols) > 0 && Number(rows) > 0) {
    remoteCmd = `stty rows ${Math.round(rows)} cols ${Math.round(cols)} 2>/dev/null; ${TTY_PROBE}; exec "\${SHELL:-/bin/sh}" -l`;
  }
  const opts = ["-tt", "-o", "StrictHostKeyChecking=accept-new", "-o", "NumberOfPasswordPrompts=3"];
  if (jump && session.jumpMode === "nested") {
    // 二跳：在跳板机上再 ssh，用跳板上的密钥认目标机（chinatraveljoy 那类只认跳板密钥的机器）。
    // 坑：Windows ssh.exe 会给「含空格且不含双引号」的远程参数再包一层双引号，shQuote 的单引号会被当成字面量；
    // 所以内层远程命令自己带双引号（ssh.exe 就不再加），\${SHELL} 防跳板展开、留给目标机展开
    // 内层用 StrictHostKeyChecking=no：跳板上的 OpenSSH 可能很老（CentOS7 是 7.4，不认 accept-new），
    // 与用户现有的 ctjrun 两跳脚本一致；外层 Windows ssh.exe 仍是 accept-new
    const inner = ["ssh", "-tt", "-o", "StrictHostKeyChecking=no", "-o", "NumberOfPasswordPrompts=3", "-p", String(session.port), user + "@" + session.host];
    if (remoteCmd) {
      // 跳板层会先解析一遍双引号内内容：$(tty) 加反斜杠留给目标机展开
      const nestedRemote = "stty rows " + Math.round(rows) + " cols " + Math.round(cols) + " 2>/dev/null; " + TTY_PROBE.replace("$(tty", "\\$(tty") + "; exec \\" + "${SHELL:-/bin/sh} -l";
      inner.push('"' + nestedRemote + '"');
    }
    const args = [SSH, ...opts, "-p", String(jump.port), (jump.username || "root") + "@" + jump.host, inner.join(" ")];
    return args.map(quoteWin).join(" ");
  }
  const args = [SSH, ...opts];
  if (jump) args.push("-J", (jump.username || "root") + "@" + jump.host + ":" + jump.port);
  args.push("-p", String(session.port), user + "@" + session.host);
  if (remoteCmd) args.push(remoteCmd);
  // 不用 BatchMode：没存密码的会话也要能当场输一次（dockterm 会识别提示并记住）
  return args.map(quoteWin).join(" ");
}

function normalizeHotkey(spec) {
  const text = String(spec || "").trim();
  if (!text) return "";
  const parts = text.split("+").filter(Boolean);
  const key = parts.pop();
  const mods = [];
  for (const part of parts) {
    const name = part.toLowerCase();
    if (name === "ctrl" || name === "control") mods.push("Ctrl");
    else if (name === "alt") mods.push("Alt");
    else if (name === "shift") mods.push("Shift");
    else throw new Error("快捷键只能用 Ctrl、Alt、Shift");
  }
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join("+");
}

function hotkeyTaken(spec, except) {
  if (!spec) return false;
  return state.sessions.some((s) => s.hotkey === spec && s.id !== except)
    || state.quickCommands.some((q) => q.hotkey === spec && q.id !== except);
}

function cacheKey(kind, session) {
  return vault.entryKey(kind, session.host, session.port, session.username);
}

async function remember(kind, session, secret) {
  await vault.set(vaultFile, kind, session.host, session.port, session.username, secret);
  secretCache.set(cacheKey(kind, session), secret || "");
}

async function recall(kind, session) {
  const key = cacheKey(kind, session);
  if (secretCache.has(key)) return secretCache.get(key);
  const secret = await vault.get(vaultFile, kind, session.host, session.port, session.username);
  secretCache.set(key, secret || "");
  return secret || "";
}

async function secretFor(session, kind) {
  if (kind === "sudo" && !session.sudoSame) {
    return (await recall("sudo", session)) || (await recall("login", session));
  }
  return recall("login", session);
}

function downloadDir() {
  return state.settings.downloadDir || app.getPath("downloads");
}

function safeName(name) {
  const base = path.basename(String(name || "download.bin")).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  return base && base !== "." && base !== ".." ? base : "download.bin";
}

async function sendFileList(term, zsession, filePaths) {
  let filesRemaining = filePaths.length;
  let bytesRemaining = filePaths.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  for (const file of filePaths) {
    const size = fs.statSync(file).size;
    const name = path.basename(file);
    const xfer = await zsession.send_offer({
      name, size, mode: 0o644, files_remaining: filesRemaining, bytes_remaining: bytesRemaining,
    });
    if (xfer) {
      let sent = 0;
      let shown = 0;
      send("zprog", { id: term.id, dir: "up", name, size, got: 0 });
      for await (const chunk of fs.createReadStream(file, { highWaterMark: 8192 })) {
        await xfer.send(chunk);
        // 上传必须背压：zmodem.js 是无 ack 的 firehose，不等 drain 会把整个文件按磁盘速度
        // 堆进 IPC（1.4GB 实测 main 进程 rss 冲到 3.8GB，再大就把 pty-host 压死 →「终端进程没起来」）；
        // 等 drain 后发送速率被网络自然限速，rss 稳定在几十 MB，传输总时长不变
        if (host && host.stdin.writableNeedDrain) await new Promise((r) => host.stdin.once("drain", r));
        sent += chunk.length;
        if (sent - shown >= 256 * 1024 || sent === size) {
          shown = sent;
          const pct = size ? Math.floor(sent * 100 / size) : 100;
          status(term.id, `上传 ${name} ${pct}%  ${sent}/${size}`);
          send("zprog", { id: term.id, dir: "up", name, size, got: sent });
        }
      }
      await xfer.end();
      status(term.id, `已上传 ${name}（${size} 字节）`);
    } else status(term.id, "远端拒绝 " + name);
    filesRemaining -= 1;
    bytesRemaining -= size;
  }
  await zsession.close();
  send("data", { id: term.id, data: Buffer.from("\r\n") });
}

async function sendFiles(term, zsession) {
  const picked = await dialog.showOpenDialog(win, {
    title: "选择要上传的文件",
    properties: ["openFile", "multiSelections"],
  });
  // 选文件期间用户可能已在传输弹窗里点了取消：原生 dialog 关不掉，回来后发现取消就直接收场
  if (term.zCancelled) return;
  if (picked.canceled || !picked.filePaths.length) {
    await zsession.close();
    status(term.id, "已取消上传");
    return;
  }
  await sendFileList(term, zsession, picked.filePaths);
}

function receiveFiles(term, zsession) {
  const dir = downloadDir();
  fs.mkdirSync(dir, { recursive: true });
  return new Promise((resolve) => {
    zsession.on("offer", async (offer) => {
      const details = offer.get_details();
      let dest = path.join(dir, safeName(details.name));
      if (fs.existsSync(dest)) dest = path.join(dir, Date.now() + "-" + safeName(details.name));
      const out = fs.createWriteStream(dest);
      term.zOut = out;
      term.zDest = dest;
      let got = 0;
      let shown = 0;
      const total = Number(details.size) || 0;
      const show = () => {
        const pct = total ? Math.min(100, Math.floor(got * 100 / total)) : 0;
        status(term.id, total ? `接收 ${path.basename(dest)} ${pct}%  ${got}/${total}` : `接收 ${path.basename(dest)} ${got} 字节`);
        send("zprog", { id: term.id, dir: "down", name: path.basename(dest), size: total, got });
      };
      show();
      try {
        const original = offer._input_handler.bind(offer);
        offer._input_handler = (payload) => {
          // zmodem.js counts these bytes once in the session and again in the offer.
          if (offer._file_offset > term.sentry.get_confirmed_session()._file_offset) {
            offer._file_offset -= payload.length;
          }
          return original(payload);
        };
        await offer.accept({
          on_input: (octets) => {
            const chunk = Buffer.from(octets);
            got += chunk.length;
            out.write(chunk);
            if (got - shown >= 256 * 1024) { shown = got; show(); }
          },
        });
        await new Promise((done, reject) => {
          out.on("error", reject);
          out.end(() => done());
        });
        term.zOut = term.zDest = null;
        status(term.id, `已保存 ${dest}（${got} 字节）`);
      } catch (err) {
        out.destroy();
        term.zOut = term.zDest = null;
        try { offer.skip(); } catch { /* already finished */ }
        if (!term.zCancelled) status(term.id, "接收失败: " + err.message);
      }
    });
    zsession.on("session_end", () => {
      send("data", { id: term.id, data: Buffer.from("\r\n") });
      resolve();
    });
    zsession.start();
  });
}

function attachZmodem(term) {
  let active = false;
  term.zActive = () => active;
  term.sentry = new Zmodem.Sentry({
    to_terminal(octets) {
      if (active) send("data", { id: term.id, data: Buffer.from(octets) });
    },
    sender(octets) {
      try {
        writePty(term.id, Buffer.from(octets));
      } catch (err) {
        status(term.id, "ZMODEM 发送失败: " + (err && err.message ? err.message : err));
      }
    },
    on_retract() {
      active = false;
      status(term.id, "ZMODEM 已取消");
    },
    async on_detect(detection) {
      active = true;
      term.zCancelled = false;
      term.zMute = false;
      send("zstate", { id: term.id, active: true });
      status(term.id, "ZMODEM 传输");
      try {
        const zsession = detection.confirm();
        term.zSession = zsession;
        if (zsession.type === "send") {
          toleratePingZRPOS(zsession);
          const queued = term.queuedUploads || [];
          term.queuedUploads = [];
          if (queued.length) await sendFileList(term, zsession, queued);
          else await sendFiles(term, zsession);
        }
        else await receiveFiles(term, zsession);
      } catch (err) {
        if (!term.zCancelled) status(term.id, "ZMODEM 失败: " + (err && err.message ? err.message : err));
        try { detection.deny(); } catch { /* already confirmed */ }
      } finally {
        active = false;
        term.zSession = null;
        term.zOut = term.zDest = null;
        send("zstate", { id: term.id, active: false });
      }
    },
  });
}

function consumeZmodem(term, buf) {
  if (!term.sentry) return;
  feedZmodem(term.sentry, buf, term);
}

async function handleFill(term, text) {
  if (term.local) return;
  const session = state.sessions.find((item) => item.id === baseId(term.id));
  if (!session) return;
  for (const action of term.fill.push(text)) {
    if (action.type === "reject") {
      term.capture = { kind: action.kind, buf: "" };
      status(term.id, (action.kind === "sudo" ? "sudo 密码" : "登录密码") + "被拒绝，再输入一次就会覆盖记忆");
    } else if (action.type === "capture") {
      if (!term.capture || term.capture.kind !== action.kind) term.capture = { kind: action.kind, buf: "" };
      status(term.id, action.kind === "sudo" ? "等待 sudo 密码" : "等待登录密码");
    } else if (action.type === "prompt") {
      const secret = await secretFor(session, action.kind);
      const enabled = term.arm || (action.kind === "login" ? session.autoFillLogin : session.autoFillSudo);
      if (secret && enabled) {
        term.arm = false;
        term.fill.markSent(action.kind);
        term.capture = null;
        writePty(term.id, secret + "\r");
        status(term.id, action.kind === "sudo" ? "已填入 sudo 密码" : "已填入登录密码");
      } else {
        term.capture = { kind: action.kind, buf: "" };
        status(term.id, (action.kind === "sudo" ? "sudo" : "登录") + "密码未记住，输入一次后按 IP 保存");
      }
    }
  }
}

function onHostLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.ev === "data") {
    const term = terms.get(msg.id);
    const buf = Buffer.from(msg.data, "base64");
    if (!term || (msg.gen && term.gen !== msg.gen)) return;
    // 捕获连接时远端报回的 pts（OSC 标题序列），供取消传输精确 pkill；跨 chunk 截断就放弃，退回全主机清场
    if (!term.remoteTty) {
      const m = buf.toString("latin1").match(/\x1b\]0;(\/dev\/(?:pts\/\d+|tty\d+))\x07/);
      if (m) term.remoteTty = m[1];
    }
    // 主机密钥变了：StrictHostKeyChecking=accept-new 只接受新主机，变更一律拒连（防中间人，这是对的）
    // 但不能只留一屏红字，要给用户一键清除旧记录重连的入口
    if (!term.hostKeyWarn && /REMOTE HOST IDENTIFICATION HAS CHANGED/.test(buf.toString("latin1"))) {
      term.hostKeyWarn = true;
      const hit = state.sessions.find((item) => item.id === baseId(msg.id));
      send("hostkey", { id: msg.id, host: hit ? hit.host : "", port: hit ? hit.port : 22 });
    }
    // 远端到底发了什么转义序列，看渲染错位时用它：DOCKTERM_DUMP=C:\\tmp\\dump.bin node/electron 启动
    if (process.env.DOCKTERM_DUMP) { try { fs.appendFileSync(process.env.DOCKTERM_DUMP, buf); } catch { /* 写不下就算了 */ } }
    // 取消后 sz 残余的百 MB 级垃圾若灌进渲染器，会把 main 主线程拖住十几秒（GC/IPC 积压），
    // 连取消序列都排队迟到；静音丢弃，静默 3 秒认为 sz 已死再放行并回车刷提示符
    if (term.zMute) {
      if (term.zArmUnmute) term.zArmUnmute();
      return;
    }
    const wasActive = term.zActive();
    try { consumeZmodem(term, buf); } catch (err) {
      status(msg.id, "ZMODEM 错误: " + (err && err.message ? err.message : err));
    }
    if (!term.zActive()) {
      send("data", { id: msg.id, data: buf });
      if (!wasActive) {
        const text = buf.toString("utf8");
        const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trim();
        if (!term.ready && plain && !/password|密码/i.test(plain)) {
          term.ready = true;
          const session = state.sessions.find((item) => item.id === baseId(msg.id));
          status(msg.id, session?.kind === "local"
            ? "本机终端 " + ((LOCAL_SHELLS[session.shell] || {}).label || session.shell)
            : "已连接 " + (session ? (session.username || "root") + "@" + session.host : ""));
        }
        handleFill(term, text).catch((err) => status(msg.id, err.message));
      }
    }
    return;
  }
  if (msg.ev === "exit") {
    const term = terms.get(msg.id);
    if (term && msg.gen && term.gen !== msg.gen) return;
    terms.delete(msg.id);
    send("exit", { id: msg.id, code: msg.code });
    status(msg.id, "已断开 (" + msg.code + ")");
    return;
  }
  if (msg.ev === "error") {
    terms.delete(msg.id);
    status(msg.id, msg.message);
    send("exit", { id: msg.id, code: 1 });
  }
}

function startHost() {
  host = spawn(findNode(), [path.join(__dirname, "pty-host.js")], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  host.stdout.on("data", (chunk) => {
    hostBuf += chunk.toString("utf8");
    let nl;
    while ((nl = hostBuf.indexOf("\n")) >= 0) {
      const line = hostBuf.slice(0, nl);
      hostBuf = hostBuf.slice(nl + 1);
      if (line.trim()) onHostLine(line);
    }
  });
  host.stderr.on("data", (chunk) => {
    fs.appendFileSync(path.join(app.getPath("userData"), "dockterm.log"), chunk);
  });
  host.on("exit", () => {
    for (const id of [...terms.keys()]) {
      terms.delete(id);
      send("exit", { id, code: 1 });
    }
    if (!quitting) startHost();
  });
}

async function connect(id, cols, rows) {
  if (terms.has(id)) return;
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (!session) throw new Error("会话不存在");
  const local = session.kind === "local";
  const shell = LOCAL_SHELLS[session.shell] || LOCAL_SHELLS.ps;
  if (!local && !fs.existsSync(SSH)) throw new Error("找不到 " + SSH);
  const jump = !local && session.jumpId ? state.jumps.find((j) => j.id === session.jumpId) : null;
  if (!local && session.jumpId && !jump) throw new Error("选过的跳板机已被删除，编辑会话重选");
  const secret = local ? "" : await secretFor(session, "login");
  const jumpSecret = jump ? await recall("login", jump) : "";
  // 密码分发：二跳时 askpass 只喂跳板（目标机的密码提示出现在终端里，由既有的提示识别/自动填入处理）；
  // -J 时两段都由本机 ssh.exe 问 askpass，用 map 按提示里的主机名分发，避免串密码
  let passEnv = null;
  if (jump && session.jumpMode === "nested") {
    if (jumpSecret) passEnv = { DOCKTERM_SSH_PASS: jumpSecret };
  } else if (jump) {
    const entries = [];
    if (jumpSecret) entries.push({ match: jump.host, pass: jumpSecret });
    if (secret) entries.push({ match: session.host, pass: secret });
    if (entries.length) passEnv = { DOCKTERM_SSH_PASS_MAP: JSON.stringify(entries) };
  } else if (secret) {
    passEnv = { DOCKTERM_SSH_PASS: secret };
  }
  const term = { id, gen: crypto.randomUUID(), fill: new FillController(), capture: null, arm: false, tail: Buffer.alloc(0), local };
  if (local) term.zActive = () => false;
  else attachZmodem(term);
  terms.set(id, term);
  hostSend({
    op: "spawn",
    id,
    gen: term.gen,
    // 本机 shell 需要真控制台才有回显、行编辑和正确尺寸，所以走 ConPTY；
    // ssh 会话继续走管道，那是 ZMODEM 字节保真的前提
    pty: local,
    command: local ? shell.command : sshCommand(session, cols, rows, jump),
    cwd: app.getPath("home"),
    cols: cols || 80,
    rows: rows || 24,
    env: passEnv ? {
      SSH_ASKPASS: path.join(__dirname, "askpass.cmd"),
      SSH_ASKPASS_REQUIRE: "force",
      DISPLAY: "1",
      DOCKTERM_NODE: findNode(),
      ELECTRON_RUN_AS_NODE: "1",
      ...passEnv,
    } : undefined,
  });
  status(id, local ? "本机终端 " + shell.label : "正在连接 " + (session.username || "root") + "@" + session.host + (jump ? "（经 " + jump.name + "）" : ""));
}

function cleanSession(input, prev) {
  const kind = input.kind === "local" || prev?.kind === "local" ? "local" : "ssh";
  const hostName = kind === "local" ? "localhost" : String(input.host || "").trim();
  if (kind === "ssh" && !/^[A-Za-z0-9_.:[\]-]+$/.test(hostName)) throw new Error("主机只能是 IP 或域名");
  const port = kind === "local" ? 0 : Number(input.port || 22);
  if (kind === "ssh" && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error("端口不合法");
  const username = kind === "local" ? "" : String(input.username || "").trim() || "root";
  if (kind === "ssh" && !/^[A-Za-z0-9_.\\-]+$/.test(username)) throw new Error("用户名含不支持的字符");
  const shell = LOCAL_SHELLS[input.shell] ? input.shell : (prev?.shell || "ps");
  const id = prev?.id || crypto.randomUUID();
  return {
    id,
    kind,
    shell,
    folderId: String(input.folderId || (kind === "local" ? store.LOCAL_FOLDER.id : "")),
    name: String(input.name || "").trim() || (kind === "local" ? "本机 " + LOCAL_SHELLS[shell].label : hostName),
    host: hostName,
    port,
    username,
    note: String(input.note || "").slice(0, 200),
    commands: Array.isArray(prev?.commands) ? prev.commands : [],
    sudoSame: input.sudoSame !== false,
    autoFillLogin: input.autoFillLogin !== false,
    autoFillSudo: input.autoFillSudo !== false,
    syncSize: input.syncSize !== false,
    jumpId: String(input.jumpId || ""),
    jumpMode: input.jumpMode === "proxy" ? "proxy" : "nested",
  };
}

function publicState() {
  return {
    folders: state.folders,
    jumps: state.jumps,
    sessions: (() => {
      const ventries = vault.load(vaultFile).entries;
      return state.sessions.map(({ id, folderId, name, host, port, username, note, commands, sudoSame, autoFillLogin, autoFillSudo, syncSize, jumpId, jumpMode }) => ({
        id, folderId, name, host, port, username, note, commands, sudoSame, autoFillLogin, autoFillSudo, syncSize, jumpId, jumpMode,
        connected: [...terms.keys()].some((k) => baseId(k) === id),
        hasLoginSecret: !!ventries[vault.entryKey("login", host, port, username)],
        hasSudoSecret: !!ventries[vault.entryKey("sudo", host, port, username)],
      }));
    })(),
    quickCommands: state.quickCommands,
  };
}

async function upsertSession(input) {
  if (input.group) {
    const name = String(input.group).trim();
    let folder = state.folders.find((item) => item.name === name);
    if (!folder) {
      folder = { id: crypto.randomUUID(), name };
      state.folders.push(folder);
    }
    input.folderId = folder.id;
  }
  const prev = state.sessions.find((item) => item.id === input.id)
    || state.sessions.find((item) => item.host === input.host && item.port === Number(input.port || 22) && item.username === (input.username || "root"));
  const session = cleanSession(input, prev);
  if (prev) Object.assign(prev, session);
  else state.sessions.push(session);
  if (input.password) await remember("login", session, input.password);
  if (!session.sudoSame && input.sudoPassword) await remember("sudo", session, input.sudoPassword);
  if (session.sudoSame) await remember("sudo", session, "");
  store.save(dataFile, state);
  send("state", state);
  return { id: session.id, host: session.host, port: session.port, username: session.username };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new Error("请求体不是 JSON")); }
    });
    req.on("error", reject);
  });
}

function startApi() {
  const token = crypto.randomBytes(16).toString("hex");
  const apiFile = path.join(app.getPath("userData"), "api.json");
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const sendJson = (code, body) => {
      res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== "Bearer " + token) return sendJson(401, { error: "unauthorized" });
    try {
      if (req.method === "GET" && url.pathname === "/v1/state") return sendJson(200, publicState());
      if (req.method === "POST" && url.pathname === "/v1/sessions") {
        const body = await readBody(req);
        const items = Array.isArray(body.sessions) ? body.sessions : [body];
        const saved = [];
        for (const item of items) saved.push(await upsertSession(item));
        return sendJson(200, { sessions: saved });
      }
      const command = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/commands$/);
      if (req.method === "POST" && command) {
        const body = await readBody(req);
        body.sessionId = decodeURIComponent(command[1]);
        await new Promise((resolve, reject) => {
          const session = state.sessions.find((item) => item.id === body.sessionId);
          if (!session) return reject(new Error("会话不存在"));
          session.commands ||= [];
          session.commands.push({ id: crypto.randomUUID(), name: String(body.name || "未命名"), text: String(body.text || "") });
          store.save(dataFile, state);
          send("state", state);
          resolve();
        });
        return sendJson(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/v1/quick-commands") {
        const body = await readBody(req);
        state.quickCommands.push({ id: crypto.randomUUID(), name: String(body.name || "未命名"), text: String(body.text || "") });
        store.save(dataFile, state);
        send("state", state);
        return sendJson(200, { ok: true });
      }
      const connectPath = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/connect$/);
      if (req.method === "POST" && connectPath) {
        await connect(decodeURIComponent(connectPath[1]), 120, 32);
        return sendJson(200, { ok: true });
      }
      sendJson(404, { error: "not found" });
    } catch (err) {
      sendJson(400, { error: err.message || String(err) });
    }
  });
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    fs.writeFileSync(apiFile, JSON.stringify({ url: "http://127.0.0.1:" + port, token, docs: "API.md" }, null, 2));
  });
}

function updateDir() {
  return path.join(app.getPath("temp"), "dockterm-update");
}

function psQuote(text) {
  return "'" + String(text).replace(/'/g, "''") + "'";
}

const TAR = "C:\\Windows\\System32\\tar.exe";
const PSEXEC = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

// 跑一个外部命令并保证 stdout/stderr 都被吃掉：spawn 默认给子进程开管道，
// 没人读 stdout 的话 64KB 填满后子进程会永久阻塞（之前的“一直解压中”就是这么挂的）。
function runTool(file, args, ms) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true });
    let err = "";
    child.stdout.on("data", () => { /* 必须消费 */ });
    child.stderr.on("data", (chunk) => { err += chunk; if (err.length > 4000) err = err.slice(-2000); });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已退 */ }
      reject(new Error("解压超时（超过 " + Math.round(ms / 1000) + " 秒）"));
    }, ms);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code) reject(new Error("解压失败: " + err.trim().slice(0, 200)));
      else resolve();
    });
  });
}

// Windows 自带 bsdtar 解 zip：实测 123MB/266 个文件 4 秒，Expand-Archive 要 13 秒
async function expandZip(zip, dest) {
  if (fs.existsSync(TAR)) {
    await runTool(TAR, ["-xf", zip, "-C", dest], 300000);
    return;
  }
  await runTool(PSEXEC,
    ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath ${psQuote(zip)} -DestinationPath ${psQuote(dest)} -Force`],
    300000);
}

async function checkUpdate(manual) {
  try {
    updateInfo = await updater.check(app.getVersion());
  } catch (err) {
    updateInfo = { current: app.getVersion(), available: false, notes: "", asset: null, error: err.message || String(err), page: "https://github.com/" + updater.REPO + "/releases" };
  }
  updateInfo.manual = Boolean(manual);
  return updateInfo;
}

async function downloadUpdate() {
  const asset = updateInfo && updateInfo.asset;
  if (!asset) throw new Error("先点检查更新");
  const root = updateDir();
  const dir = updater.newAttemptDir(root);
  updateAttempt = dir;
  const zip = path.join(dir, safeName(asset.name));
  send("update-progress", { phase: "download", got: 0, total: asset.size });
  await updater.download(asset, zip, (got, total) => send("update-progress", { phase: "download", got, total }));
  const appDir = path.join(dir, "app");
  fs.mkdirSync(appDir, { recursive: true });   // tar 要求目标目录已存在，否则 could not chdir
  let ticked = 0;
  send("update-progress", { phase: "extract", got: 0, total: 0, secs: 0 });
  const ticking = setInterval(() => send("update-progress", { phase: "extract", got: 0, total: 0, secs: ++ticked }), 1000);
  try {
    await expandZip(zip, appDir);
  } finally {
    clearInterval(ticking);
  }
  // zip 可能多一层目录，找到真含 dockterm.exe 的那个
  let staging = appDir;
  if (!fs.existsSync(path.join(staging, "dockterm.exe"))) {
    const only = fs.readdirSync(appDir, { withFileTypes: true }).filter((item) => item.isDirectory());
    const found = only.find((item) => fs.existsSync(path.join(appDir, item.name, "dockterm.exe")));
    if (!found) throw new Error("更新包里没找到 dockterm.exe");
    staging = path.join(appDir, found.name);
  }
  updateStaging = staging;
  return { ready: true };
}

function applyUpdate() {
  if (path.basename(process.execPath).toLowerCase() === "electron.exe") {
    throw new Error("当前是源码运行，更新请用 git pull");
  }
  if (!updateStaging || !fs.existsSync(path.join(updateStaging, "dockterm.exe"))) throw new Error("更新包还没下载好");
  const target = path.dirname(process.execPath);
  if (target.toLowerCase() === path.dirname(updateStaging).toLowerCase()) throw new Error("更新包位置异常");
  const script = path.join(updateAttempt || updateDir(), "apply-update.cmd");
  fs.writeFileSync(script, updater.applyScript(updateStaging, target, process.pid, updateAttempt || undefined));
  const child = spawn("C:\\Windows\\System32\\cmd.exe", ["/c", script], { detached: true, windowsHide: true, stdio: "ignore" });
  child.unref();
  quitting = true;
  app.quit();
  return { restarting: true };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 860,
    minHeight: 520,
    backgroundColor: "#1e1e1e",
    title: "dockterm",
    icon: nativeImage.createFromPath(path.join(__dirname, "..", "build", "dockterm.png")),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // 默认最大化开（跟 Xshell 一样）：窗口尺寸不再变，远端 pty 尺寸就不会过期，
  // 不需要拖完窗口重连。先 maximize 再 show，避免先小后大的闪烁和多余一次 fit
  win.once("ready-to-show", () => {
    win.maximize();
    win.show();
  });
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

process.on("uncaughtException", (err) => {
  try {
    fs.appendFileSync(path.join(path.dirname(process.execPath), "dockterm-error.log"), String(err && err.stack || err) + "\n");
  } catch { /* no log location */ }
});

app.setName("dockterm");
app.setAppUserModelId("dockterm.terminal");

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const dir = app.getPath("userData");
  fs.mkdirSync(dir, { recursive: true });
  dataFile = path.join(dir, "sessions.json");
  vaultFile = path.join(dir, "vault.json");
  state = store.load(dataFile);
  startHost();
  startApi();
  createWindow();
  if (state.settings.updateCheck !== false) {
    setTimeout(() => checkUpdate(false).then((info) => { if (info.available) send("update", info); }).catch(() => {}), 6000);
  }
});

app.on("before-quit", () => {
  quitting = true;
  if (host) host.kill();
});

ipcMain.handle("get-state", () => withSecretFlags(state));

ipcMain.handle("save-session", async (_e, input) => {
  await upsertSession(input);
  return state;
});

ipcMain.handle("delete-session", async (_e, id) => {
  const session = state.sessions.find((item) => item.id === id);
  for (const tid of [...terms.keys()]) if (baseId(tid) === id) hostSend({ op: "kill", id: tid });
  if (session) {
    await remember("login", session, "");
    await remember("sudo", session, "");
  }
  state.sessions = state.sessions.filter((item) => item.id !== id);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("save-folder", (_e, input) => {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("分组名称不能为空");
  if (input.id) {
    const folder = state.folders.find((item) => item.id === input.id);
    if (folder) folder.name = name;
  } else state.folders.push({ id: crypto.randomUUID(), name });
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("delete-folder", (_e, id) => {
  if (id === store.LOCAL_FOLDER.id) throw new Error("「本机」是内置分组，不能删除");
  state.folders = state.folders.filter((item) => item.id !== id);
  for (const session of state.sessions) if (session.folderId === id) session.folderId = "";
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("save-quick", (_e, input) => {
  const id = input.id || crypto.randomUUID();
  const quick = {
    id,
    name: String(input.name || "").trim() || "未命名",
    text: String(input.text || ""),
  };
  const prev = state.quickCommands.find((item) => item.id === id);
  if (prev) Object.assign(prev, quick);
  else state.quickCommands.push(quick);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("save-session-command", (_e, input) => {
  const session = state.sessions.find((item) => item.id === input.sessionId);
  if (!session) throw new Error("会话不存在");
  session.commands ||= [];
  const command = {
    id: input.id || crypto.randomUUID(),
    name: String(input.name || "").trim() || "未命名",
    text: String(input.text || ""),
  };
  const prev = session.commands.find((item) => item.id === command.id);
  if (prev) Object.assign(prev, command);
  else session.commands.push(command);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("delete-session-command", (_e, { sessionId, id }) => {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session) session.commands = (session.commands || []).filter((item) => item.id !== id);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("delete-quick", (_e, id) => {
  state.quickCommands = state.quickCommands.filter((item) => item.id !== id);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("save-settings", (_e, settings) => {
  const sb = Math.round(Number(settings.scrollback));
  state.settings = {
    ...state.settings,
    fontFamily: String(settings.fontFamily || state.settings.fontFamily),
    fontSize: Math.min(28, Math.max(10, Number(settings.fontSize) || 14)),
    theme: ["dark", "light", "green"].includes(settings.theme) ? settings.theme : "dark",
    downloadDir: settings.downloadDir ? String(settings.downloadDir) : state.settings.downloadDir,
    updateCheck: settings.updateCheck !== false,
    // 上限 20 万行：再高就是拿内存换历史，不值（xterm 本身能收到 uint32）
    scrollback: Number.isFinite(sb) ? Math.min(200000, Math.max(0, sb)) : Number(state.settings.scrollback) || 5000,
  };
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("connect", (_e, { id, cols, rows }) => connect(id, cols, rows));
ipcMain.handle("disconnect", (_e, id) => { if (terms.has(id)) hostSend({ op: "kill", id }); });
ipcMain.handle("resize", (_e, { id, cols, rows }) => { if (terms.has(id)) hostSend({ op: "resize", id, cols, rows }); });

ipcMain.handle("write", async (_e, { id, text }) => {
  const term = terms.get(id);
  if (!term) return;
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (term.capture && session) {
    const next = consumeTypedSecret(term.capture, text);
    term.capture.buf = next.buf;
    if (next.done) {
      const kind = term.capture.kind;
      term.capture = null;
      if (!next.abort && next.secret) {
        await remember(kind, session, next.secret);
        if (kind === "sudo" && session.sudoSame) {
          session.sudoSame = false;
          store.save(dataFile, state);
          send("state", state);
        }
        status(id, "已记住 " + session.host + " 的" + (kind === "sudo" ? " sudo " : "登录") + "密码");
      }
    }
  }
  writePty(id, text);
});

ipcMain.handle("hotkey", async (_e, id) => {
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (session?.kind === "local") return;
  if (!session) return;
  if (!terms.has(id)) {
    await connect(id, 80, 24);
    const opened = terms.get(id);
    if (opened) opened.arm = true;
    return;
  }
  const term = terms.get(id);
  const kind = term.fill.currentKind();
  if (kind !== "login" && kind !== "sudo") {
    status(id, "当前没有密码提示，不会把密码打进命令行");
    return;
  }
  const secret = await secretFor(session, kind);
  if (!secret) {
    term.capture = { kind, buf: "" };
    status(id, "还没有记住密码");
    return;
  }
  term.fill.markSent(kind);
  term.capture = null;
  writePty(id, secret + "\r");
  status(id, kind === "sudo" ? "已按快捷键填入 sudo 密码" : "已按快捷键填入登录密码");
});

ipcMain.handle("quick", (_e, { id, quickId, sessionCommand }) => {
  const session = state.sessions.find((item) => item.id === baseId(id));
  const quick = sessionCommand
    ? (session?.commands || []).find((item) => item.id === quickId)
    : state.quickCommands.find((item) => item.id === quickId);
  if (!quick || !terms.has(id)) return;
  writePty(id, quick.text.replace(/\n/g, "\r"));
});

ipcMain.handle("upload", (_e, id) => {
  if (terms.get(id)?.local) throw new Error("本机终端不用 ZMODEM，直接拖文件就行");
  if (!terms.has(id)) throw new Error("还没连接");
  writePty(id, "rz\r");
  status(id, "已发送 rz，等待远端进入接收");
});

ipcMain.handle("zmodem-cancel", (_e, id) => {
  const term = terms.get(id);
  if (!term || !term.zActive || !term.zActive()) return;
  term.zCancelled = true;
  // abort() 发 ZMODEM 标准取消序列（5×CAN+5×BS），触发 session_end，并把 sender 换成抛错桩
  try { if (term.zSession && !term.zSession.aborted()) term.zSession.abort(); } catch { /* sender 已断，效果相同 */ }
  // abort 后 sentry 若还挂着会话，每个 chunk 都会抛 already_aborted；放掉它让后续输出流回终端
  if (term.sentry) term.sentry._zsession = null;
  if (term.zOut) {
    const dest = term.zDest;
    // Windows 上 fd 还开着时 rmSync 会 EBUSY：close 时删一次，再无条件延 2 秒兜底删一次
    const rm = () => { try { fs.rmSync(dest, { force: true }); } catch { /* 清不掉就算了 */ } };
    term.zOut.once("close", rm);
    setTimeout(rm, 2000);
    try { term.zOut.destroy(); } catch { /* 已关 */ }
    term.zOut = term.zDest = null;
  }
  term.zMute = true;
  term.zArmUnmute = () => {
    clearTimeout(term.zUnmuteTimer);
    term.zUnmuteTimer = setTimeout(() => {
      term.zMute = false;
      try { writePty(id, "\r"); } catch { /* 会话已没了 */ }
    }, 3000);
  };
  term.zArmUnmute();
  status(id, "已取消传输");
  // 实测：firehose 状态的 lrzsz sz/rz 收到 CAN 会停发但挂死不退出（屏蔽 TERM/HUP），
  // 还会拖住它所在的 sshd 会话；唯一可靠清理是 -9。开一条隐形一次性会话去 pkill，
  // 本机还有其它传输在进行时跳过，避免误杀并发传输
  setTimeout(() => {
    for (const t of terms.values()) if (t !== term && t.zActive && t.zActive()) return;
    const session = state.sessions.find((item) => item.id === baseId(id));
    if (!session || session.kind === "local" || !terms.has(id)) return;
    const killId = session.id + "~zkill";
    // 精确到本会话的 pts；没捕到 pts（syncSize 关/探针被截断）才退回全主机
    const ttyName = term.remoteTty ? term.remoteTty.replace(/^\/dev\//, "") : "";
    const pk = ttyName ? `pkill -9 -t ${ttyName} -x sz; pkill -9 -t ${ttyName} -x rz` : "pkill -9 -x sz; pkill -9 -x rz";
    connect(killId, 80, 24).then(() => {
      writePty(killId, pk + "; true\r");
      setTimeout(() => { try { hostSend({ op: "kill", id: killId }); } catch { /* 已退出 */ } }, 4000);
    }).catch(() => { /* 连不上就算了，sz 挂着不碍本机 */ });
  }, 1500);
});

ipcMain.handle("upload-paths", (_e, { id, paths }) => {
  const term = terms.get(id);
  if (!term) throw new Error("还没连接");
  if (term.local) throw new Error("本机终端不用 ZMODEM，文件已在本地");
  const files = (paths || []).filter((file) => fs.existsSync(file) && fs.statSync(file).isFile());
  if (!files.length) throw new Error("没有可上传的文件");
  term.queuedUploads = files;
  writePty(id, "rz\r");
  status(id, "准备上传 " + files.length + " 个文件");
  setTimeout(() => {
    if (term.queuedUploads && term.queuedUploads.length) {
      term.queuedUploads = [];
      status(id, "远端没有进入 rz 接收，先安装 lrzsz");
    }
  }, 5000);
});

ipcMain.handle("download", (_e, { id, remotePath }) => {
  if (terms.get(id)?.local) throw new Error("本机终端不用 ZMODEM，文件已在本地");
  if (!terms.has(id)) throw new Error("还没连接");
  const remote = String(remotePath || "").trim();
  if (!remote) throw new Error("需要远端路径");
  writePty(id, "sz " + shQuote(remote) + "\r");
  status(id, "已发送 sz");
});

ipcMain.handle("choose-dir", async () => {
  const picked = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
  if (picked.canceled || !picked.filePaths[0]) return "";
  state.settings.downloadDir = picked.filePaths[0];
  store.save(dataFile, state);
  send("state", state);
  return state.settings.downloadDir;
});

ipcMain.handle("export-json", async () => {
  const picked = await dialog.showSaveDialog(win, { defaultPath: "dockterm-sessions.json", filters: [{ name: "JSON", extensions: ["json"] }] });
  if (picked.canceled || !picked.filePath) return;
  const copy = JSON.parse(JSON.stringify(state));
  copy.note = "不含密码";
  fs.writeFileSync(picked.filePath, JSON.stringify(copy, null, 2));
});

ipcMain.handle("import-json", async () => {
  const picked = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
  if (picked.canceled || !picked.filePaths[0]) return state;
  const incoming = store.load(picked.filePaths[0]);
  state.folders = incoming.folders;
  state.sessions = incoming.sessions;
  state.quickCommands = incoming.quickCommands;
  state.settings = incoming.settings;
  store.save(dataFile, state);
  send("state", state);
  return state;
});

// 本机终端：每种 shell 固定一个会话条目，重复点就是重开而不是堆一堆
ipcMain.handle("open-local", async (_e, shell) => {
  const key = LOCAL_SHELLS[shell] ? shell : "ps";
  let session = state.sessions.find((item) => item.kind === "local" && item.shell === key);
  if (!session) {
    session = cleanSession({ kind: "local", shell: key });
    state.sessions.push(session);
  }
  store.save(dataFile, state);
  send("state", state);
  // 不在这里 connect：让渲染进程先建好终端再连，否则开机 banner 会被吐在没有标签页的时候
  send("open-tab", session.id);
  return session.id;
});

ipcMain.handle("save-jump", async (_e, input) => {
  const host = String(input.host || "").trim();
  if (!/^[A-Za-z0-9_.:[\]-]+$/.test(host)) throw new Error("主机只能是 IP 或域名");
  const port = Number(input.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口不合法");
  const username = String(input.username || "").trim() || "root";
  if (!/^[A-Za-z0-9_.\\-]+$/.test(username)) throw new Error("用户名含不支持的字符");
  let jump = state.jumps.find((j) => j.id === input.id)
    || state.jumps.find((j) => j.host === host && j.port === port && j.username === username);
  if (!jump) {
    jump = { id: crypto.randomUUID() };
    state.jumps.push(jump);
  }
  Object.assign(jump, { host, port, username, name: String(input.name || "").trim() || host });
  if (input.password) await remember("login", jump, input.password);
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("delete-jump", async (_e, id) => {
  const jump = state.jumps.find((j) => j.id === id);
  if (jump) await remember("login", jump, "");
  state.jumps = state.jumps.filter((j) => j.id !== id);
  for (const session of state.sessions) if (session.jumpId === id) session.jumpId = "";
  store.save(dataFile, state);
  send("state", state);
  return state;
});

ipcMain.handle("clear-host-key", (_e, id) => {
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (!session) throw new Error("会话不存在");
  if (session.kind === "local") throw new Error("本机终端没有 host key");
  const target = Number(session.port) && Number(session.port) !== 22 ? `[${session.host}]:${session.port}` : String(session.host);
  let out = "";
  try {
    out = execFileSync(KEYGEN, ["-R", target], { encoding: "utf8" });
  } catch (err) {
    if (err.status === 3) return { cleared: false, message: target + " 本来就没有旧记录" };  // ssh-keygen: 找不到条目
    throw new Error("ssh-keygen 失败: " + String(err.message || err).slice(0, 160));
  }
  return { cleared: true, message: out.split("\n").map((l) => l.trim()).filter(Boolean)[0] || "已清除" };
});

ipcMain.handle("check-update", (_e, manual) => checkUpdate(manual));
ipcMain.handle("download-update", () => downloadUpdate());
ipcMain.handle("apply-update", () => applyUpdate());
ipcMain.handle("open-release", () => {
  if (updateInfo && updateInfo.page) shell.openExternal(updateInfo.page);
});

// 已存密码的查看/复制：先过 Windows 登录密码闸门（浏览器存密码同款语义）；
// 明文只在这两个 invoke 的返回值里过一次性 IPC，复制路径明文不进渲染进程
ipcMain.handle("verify-win-pass", (_e, pass) => vault.verifyWindowsPassword(String(pass || "")));
ipcMain.handle("reveal-secret", async (_e, { id, kind }) => {
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (!session) return "";
  return recall(kind, session);
});
ipcMain.handle("copy-secret", async (_e, { id, kind }) => {
  const session = state.sessions.find((item) => item.id === baseId(id));
  if (!session) return 0;
  const secret = await recall(kind, session);
  if (!secret) return 0;
  clipboard.writeText(secret);
  return secret.length;
});

ipcMain.handle("copy", (_e, text) => clipboard.writeText(String(text || "")));
ipcMain.handle("paste", () => clipboard.readText());
