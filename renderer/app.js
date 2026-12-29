import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";

const themes = {
  dark: { background: "#1e1e1e", foreground: "#d4d4d4", cursor: "#aeafad", selectionBackground: "#264f78" },
  light: { background: "#ffffff", foreground: "#1e1e1e", cursor: "#333333", selectionBackground: "#add6ff" },
  green: { background: "#0c1a0c", foreground: "#b6f5b6", cursor: "#b6f5b6", selectionBackground: "#245c24" },
};

// 与 src/main.js 的 LOCAL_SHELLS 保持一致（只用来显示副标题）
const LOCAL_LABEL = { cmd: "命令提示符", ps: "PowerShell", wsl: "WSL bash" };

const $ = (id) => document.getElementById(id);
// 实例 id = 会话id~序号（复制会话）；首个实例是纯会话id
const baseOf = (id) => String(id).split("~")[0];
let state = { folders: [], sessions: [], jumps: [], quickCommands: [], settings: {} };
const tabs = new Map();
const brokenLine = new Set();
let active = "";

function tabNeedsBreak(id) {
  const tab = tabs.get(id);
  if (!tab) return false;
  const row = tab.term.buffer.active.getLine(tab.term.buffer.active.cursorY + tab.term.buffer.active.baseY);
  return row && /\*B0{4,}/.test(row.translateToString(true));
}

function esc(text) {
  return String(text ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}
function labelOf(session) {
  return session.name || session.host;
}
function matchHotkey(event, spec) {
  if (!spec || event.repeat) return false;
  const parts = spec.split("+");
  const key = parts.pop();
  const want = { ctrl: parts.includes("Ctrl"), alt: parts.includes("Alt"), shift: parts.includes("Shift") };
  if (event.ctrlKey !== want.ctrl || event.altKey !== want.alt || event.shiftKey !== want.shift) return false;
  return event.key.toLowerCase() === key.toLowerCase();
}
function toast(error) {
  $("status").textContent = error && error.message ? error.message : String(error);
}

function renderSessions() {
  const q = $("filter").value.trim().toLowerCase();
  const groups = new Map([["", []]]);
  for (const folder of state.folders) groups.set(folder.id, []);
  for (const session of state.sessions) {
    const blob = [session.name, session.host, session.username, session.note].join(" ").toLowerCase();
    if (q && !blob.includes(q)) continue;
    const key = groups.has(session.folderId) ? session.folderId : "";
    groups.get(key).push(session);
  }
  const root = $("sessions");
  root.innerHTML = "";
  const paint = (name, list) => {
    if (name) {
      const head = document.createElement("div");
      head.className = "folder";
      head.textContent = name;
      root.append(head);
    }
    for (const session of list) {
      const row = document.createElement("div");
      row.className = "session" + (session.id === baseOf(active) ? " active" : "");
      const title = document.createElement("div");
      title.textContent = labelOf(session);
      const meta = document.createElement("small");
      meta.textContent = session.kind === "local"
        ? "本机 " + (LOCAL_LABEL[session.shell] || session.shell)
        : (session.username ? session.username + "@" : "") + session.host + ":" + session.port
          + (session.jumpId ? " ⇢ " + ((state.jumps || []).find((j) => j.id === session.jumpId) || {}).name : "");
      row.append(title, meta);
      row.ondblclick = () => openTab(session.id);
      row.oncontextmenu = (event) => sessionMenu(event, session);
      root.append(row);
    }
  };
  paint("", groups.get(""));
  for (const folder of state.folders) paint(folder.name, groups.get(folder.id));
}

function renderTabs() {
  const root = $("tabs");
  root.innerHTML = "";
  for (const [id, tab] of tabs) {
    const button = document.createElement("button");
    button.className = "tab" + (id === active ? " active" : "");
    const label = document.createElement("span");
    label.textContent = labelOf(tab.session) + (id.includes("~") ? " (" + id.split("~")[1] + ")" : "");
    const x = document.createElement("span");
    x.className = "tab-x";
    x.textContent = "×";
    x.title = "关闭（断开连接）";
    x.onclick = (event) => { event.stopPropagation(); closeTab(id); };
    button.append(label, x);
    button.onclick = () => showTab(id);
    button.oncontextmenu = (event) => tabMenu(event, id);
    root.append(button);
  }
}

// Xshell 式「复制会话」：同一台服务器再开一条连接，不新建侧栏条目
function tabMenu(event, id) {
  event.preventDefault();
  document.querySelector("menu.ctx")?.remove();
  const menu = document.createElement("menu");
  menu.className = "ctx";
  menu.style.left = event.clientX + "px";
  menu.style.top = event.clientY + "px";
  for (const [text, run] of [
    ["复制会话", () => {
      const base = baseOf(id);
      const nums = [...tabs.keys()].filter((k) => baseOf(k) === base).map((k) => (k.includes("~") ? Number(k.split("~")[1]) : 1));
      openTab(base + "~" + (Math.max(...nums) + 1));
    }],
    ["复制连接信息", () => {
      const s = state.sessions.find((x) => x.id === baseOf(id));
      if (s && s.kind !== "local") copyConnInfo(s);
    }],
    ["关闭", () => closeTab(id)],
  ]) {
    const button = document.createElement("button");
    button.textContent = text;
    button.onclick = () => { menu.remove(); run(); };
    menu.append(button);
  }
  document.body.append(menu);
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }));
}

function applyTheme() {
  document.body.classList.toggle("light", state.settings.theme === "light");
  document.body.classList.toggle("green", state.settings.theme === "green");
  const scrollback = Number(state.settings.scrollback) || 5000;
  for (const tab of tabs.values()) {
    tab.term.options.fontFamily = state.settings.fontFamily;
    tab.term.options.fontSize = state.settings.fontSize;
    tab.term.options.theme = themes[state.settings.theme] || themes.dark;
    tab.term.options.scrollback = scrollback;
    tab.fit.fit();
  }
}

const ZOOM_MIN = 10;
const ZOOM_MAX = 28;
const ZOOM_DEFAULT = 14;
let zoomSave = null;

// 字号是全局设置（存 settings.fontSize），缩放后防抖一下再落盘，避免一滚就写十几次
function setZoom(size) {
  const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(size)));
  state.settings.fontSize = next;
  for (const tab of tabs.values()) {
    tab.term.options.fontSize = next;
    tab.fit.fit();
  }
  $("status").textContent = "字号 " + next + " px";
  clearTimeout(zoomSave);
  zoomSave = setTimeout(() => xs.saveSettings({ ...state.settings }).catch(toast), 300);
}

function zoomBy(delta) {
  setZoom((Number(state.settings.fontSize) || ZOOM_DEFAULT) + delta);
}

function openTab(id) {
  const session = state.sessions.find((item) => item.id === baseOf(id));
  if (!session) return;
  if (!tabs.has(id)) {
    const pane = document.createElement("div");
    pane.className = "pane";
    const host = document.createElement("div");
    host.className = "term";
    pane.append(host);
    $("stage").append(pane);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: state.settings.fontFamily,
      fontSize: state.settings.fontSize || 14,
      theme: themes[state.settings.theme] || themes.dark,
      scrollback: Number(state.settings.scrollback) || 5000,
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.open(host);
    fit.fit();
    term.onData((text) => {
      if (text === "\r" && tabNeedsBreak(id)) term.write("\r\n");
      xs.write(id, text).catch(toast);
    });
    term.onResize(({ cols, rows }) => xs.resize(id, cols, rows).catch(() => {}));
    const copySelection = () => {
      const text = term.getSelection();
      if (!text) return;
      xs.copy(text).then(() => { $("status").textContent = "已复制 " + text.length + " 个字符"; }).catch(() => {});
    };
    host.addEventListener("mouseup", () => setTimeout(copySelection, 0));
    host.addEventListener("dblclick", () => setTimeout(copySelection, 0));
    host.addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }, true);
    host.addEventListener("drop", (event) => {
      event.preventDefault();
      const paths = [...event.dataTransfer.files].map((file) => {
        try { return xs.pathForFile(file); } catch { return file.path; }
      }).filter(Boolean);
      if (paths.length) xs.uploadPaths(id, paths).catch(toast);
    }, true);
    host.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      xs.paste().then((text) => { if (text) term.paste(text); }).catch(toast);
    });
    // Ctrl+V / Ctrl+Shift+V 粘贴：xterm 自己把 Ctrl+V 当控制字符发出去（zsh 里是 quoted-insert），
    // 所以要在它之前接住，从系统剪贴板取文本发过去；不拦的话粘贴的是空的。
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = (event.key || "").toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "v" && !event.altKey) {
        event.preventDefault();
        xs.paste().then((text) => {
          if (!text) return;
          // term.paste 会在 shell 开了 bracketed paste 时自动包裹转义序列：
          // 多行内容整段插入不逐行执行；没开的 shell（如 PowerShell）则和右键粘贴一样
          term.paste(text);
        }).catch(toast);
        return false;
      }
      if ((event.ctrlKey || event.metaKey) && key === "c" && term.hasSelection()) {
        event.preventDefault();
        xs.copy(term.getSelection()).then(() => { $("status").textContent = "已复制选中内容"; }).catch(() => {});
        term.clearSelection();
        return false;
      }
      return true;
    });
    tabs.set(id, { session, pane, term, fit, search });
    // pane 默认 display:none，fit 在隐藏元素上量不到东西，会退回默认的 80x24；
    // 先让它可见再 fit，否则传给远端的尺寸是错的（stty 同步会把这个错值写死）
    pane.classList.add("active");
    fit.fit();
    xs.connect(id, term.cols, term.rows).catch(toast);
  }
  showTab(id);
}

function showTab(id) {
  active = id;
  for (const [key, tab] of tabs) {
    tab.pane.classList.toggle("active", key === id);
    if (key === id) requestAnimationFrame(() => tab.fit.fit());
  }
  renderTabs();
  renderSessions();
  renderQuick();
}

// Xshell 风格传输弹窗：main 推 zstate（起/停）与 zprog（进度）；非模态，× 只隐藏不取消
let zCur = null;
function zFmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) n = 0;
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : String(Math.round(n))) + " " + u[i];
}
xs.onZState(({ id, active: on, failed }) => {
  if (on) {
    zCur = { id, rate: 0, lastGot: 0, lastT: Date.now() };
    $("zdlg-title").textContent = "文件传输";
    $("zdlg-name").textContent = "";
    $("zdlg-size").textContent = "-";
    $("zdlg-got").textContent = "0 B";
    $("zdlg-rate").textContent = "-";
    $("zdlg-fill").style.width = "0%";
    if (!$("zdlg").open) $("zdlg").show();
  } else if (zCur && zCur.id === id) {
    if (failed) {
      $("zdlg-title").textContent = "传输失败: 连接已断开";
      $("zdlg-rate").textContent = "-";
      setTimeout(() => { if ($("zdlg").open) $("zdlg").close(); }, 2500);
    } else $("zdlg").close();
    zCur = null;
  }
});
xs.onZProg((p) => {
  if (!zCur || zCur.id !== p.id) return;
  $("zdlg-title").textContent = p.dir === "up" ? "文件传输: 用ZMODEM发送" : "文件传输: 用ZMODEM接收";
  $("zdlg-name").textContent = p.name;
  $("zdlg-size").textContent = zFmtBytes(p.size);
  $("zdlg-got").textContent = zFmtBytes(p.got);
  const now = Date.now();
  const dt = (now - zCur.lastT) / 1000;
  if (dt >= 0.5) {
    zCur.rate = 0.7 * (zCur.rate || 0) + 0.3 * ((p.got - zCur.lastGot) / dt);
    zCur.lastGot = p.got;
    zCur.lastT = now;
  }
  $("zdlg-rate").textContent = zFmtBytes(zCur.rate) + "/s";
  $("zdlg-fill").style.width = (p.size ? Math.min(100, p.got * 100 / p.size) : 0).toFixed(1) + "%";
});
$("zdlg-cancel").onclick = () => { if (zCur) xs.zCancel(zCur.id).catch(() => {}); };
$("zdlg-x").onclick = () => $("zdlg").close();

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  xs.disconnect(id).catch(() => {});
  tab.term.dispose();
  tab.pane.remove();
  tabs.delete(id);
  if (active === id) active = [...tabs.keys()].pop() || "";
  showTab(active);
}

function current() {
  return tabs.get(active);
}

function fields(items, values = {}) {
  return items.map((item) => {
    if (item.type === "check") {
      return `<label class="check"><input name="${item.key}" type="checkbox" ${values[item.key] !== false ? "checked" : ""}> ${esc(item.label)}</label>`;
    }
    if (item.type === "select") {
      const options = item.options.map((opt) => `<option value="${esc(opt.value)}" ${values[item.key] === opt.value ? "selected" : ""}>${esc(opt.label)}</option>`).join("");
      return `<label>${esc(item.label)}<select name="${item.key}">${options}</select></label>`;
    }
    if (item.key === "text") {
      return `<label>${esc(item.label)}<textarea name="${item.key}" rows="4">${esc(values[item.key] ?? "")}</textarea></label>`;
    }
    const type = item.secret ? "password" : "text";
    return `<label>${esc(item.label)}<input name="${item.key}" type="${type}" value="${esc(values[item.key] ?? item.value ?? "")}" ${item.hotkey ? "data-hotkey" : ""}></label>`;
  }).join("");
}

function ask(title, body, values) {
  const modal = $("modal");
  const form = $("modal-form");
  form.innerHTML = `<h3>${esc(title)}</h3>${typeof body === "string" ? body : fields(body, values)}
    <div class="actions"><button value="cancel" type="button" id="modal-cancel">取消</button><button value="default">保存</button></div>`;
  const hotkey = form.querySelector("[data-hotkey]");
  if (hotkey) hotkey.addEventListener("keydown", (event) => {
    event.preventDefault();
    if (["Control", "Alt", "Shift"].includes(event.key)) return;
    const mods = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift"].filter(Boolean);
    hotkey.value = [...mods, event.key.length === 1 ? event.key.toUpperCase() : event.key].join("+");
  });
  if (!modal.open) modal.showModal();   // 跳板列表→编辑表单是同一个 dialog 原地换内容，不能先 close 再开（close 事件会把新 ask 立刻判成取消）
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    form.onsubmit = () => {
      const data = {};
      for (const el of form.elements) {
        if (!el.name) continue;
        data[el.name] = el.type === "checkbox" ? el.checked : el.value;
      }
      finish(data);
    };
    modal.addEventListener("close", () => finish(null), { once: true });
    $("modal-cancel").onclick = () => modal.close();
  });
}

function sessionFields() {
  return [
    { key: "name", label: "名称" },
    { key: "folderId", label: "分组", type: "select", options: [{ value: "", label: "（无）" }, ...state.folders.map((f) => ({ value: f.id, label: f.name }))] },
    { key: "host", label: "主机 / IP" },
    { key: "port", label: "端口", value: "22" },
    { key: "username", label: "用户名（留空为 root）" },
    { key: "password", label: "登录密码（留空走免密登录）", secret: true },
    { key: "sudoSame", label: "sudo 使用同一密码", type: "check" },
    { key: "sudoPassword", label: "单独的 sudo 密码", secret: true },
    { key: "autoFillLogin", label: "出现登录提示时自动填入", type: "check" },
    { key: "autoFillSudo", label: "出现 sudo 提示时自动填入", type: "check" },
    { key: "syncSize", label: "连接时同步终端尺寸（内置 SSH 已实时同步，此项仅保留给旧数据）", type: "check" },
    { key: "jumpId", label: "跳板机", type: "select", options: [{ value: "", label: "（直连）" }, ...(state.jumps || []).map((j) => ({ value: j.id, label: j.name + "（" + j.host + "）" }))] },
    { key: "jumpMode", label: "跳板方式", type: "select", options: [
      { value: "nested", label: "二跳：在跳板上再 ssh（用跳板上的密钥/密码认目标机）" },
      { value: "proxy", label: "转发：-J 隧道（用本机密钥认目标机，跳板只转发）" },
    ] },
    { key: "note", label: "备注" },
  ];
}

// 已存密码的查看/复制（浏览器存密码同款语义）：先过 Windows 登录密码闸门。
// 闸门与明文都用独立小 dialog，不复用 #modal——编辑表单的草稿不能被原地换内容毁掉
function winGate() {
  return new Promise((res) => {
    const d = $("secdlg");
    $("secdlg-title").textContent = "系统验证：输入当前 Windows 登录密码";
    $("secdlg-body").innerHTML = `<input id="sec-pass" type="password" autofocus><div class="actions"><button type="button" id="sec-ok">验证</button><button type="button" id="sec-no">取消</button></div>`;
    d.showModal();
    const finish = (v) => { d.onclose = null; d.close(); res(v); };
    d.onclose = () => res(false);
    $("sec-no").onclick = () => finish(false);
    $("sec-ok").onclick = async () => {
      if (!$("sec-pass").value) { $("sec-pass").placeholder = "先输入密码"; return; }
      // 兜底路径（PowerShell 冷启动）要几秒，没 pending 态看着像没反应
      const okBtn = $("sec-ok");
      okBtn.disabled = true;
      okBtn.textContent = "验证中…";
      const r = await xs.verifyWinPass($("sec-pass").value).catch(() => ({ ok: false, attempts: ["验证进程异常"] }));
      if (!r.ok) {
        $("sec-pass").value = "";
        // 带上失败链路与错误码：异地（尤其域机）排障不用再靠猜
        $("sec-pass").placeholder = r.attempts ? "密码不对（" + r.attempts.join(" · ") + "）" : "密码不对，再试";
        okBtn.disabled = false;
        okBtn.textContent = "验证";
        return;
      }
      finish(true);
    };
    $("sec-pass").onkeydown = (e) => { if (e.key === "Enter") $("sec-ok").click(); };
  });
}

// 右键「复制连接信息」：分享给别人的主机信息；存过密码先过 Windows 登录密码闸门
async function copyConnInfo(session) {
  const lines = ["IP: " + session.host, "端口: " + (session.port || 22), "用户名: " + (session.username || "root")];
  let pw = "";
  if (session.hasLoginSecret) {
    if (!(await winGate())) return;
    pw = await xs.revealSecret(session.id, "login");
  }
  lines.push(pw ? "密码: " + pw : "密码: 免密或未存（登录时手输）");
  const jump = session.jumpId && (state.jumps || []).find((j) => j.id === session.jumpId);
  if (jump) lines.push("注: 本机经跳板机连接：" + jump.username + "@" + jump.host + ":" + jump.port);
  await xs.copy(lines.join("\n"));
  $("status").textContent = "已复制连接信息" + (pw ? "（含密码）" : "");
}

function secretRowHtml(session) {
  const parts = [];
  if (session.hasLoginSecret) parts.push(`<span>已存登录密码</span><button type="button" data-sec="login:show">查看</button><button type="button" data-sec="login:copy">复制</button>`);
  if (session.hasSudoSecret) parts.push(`<span>已存 sudo 密码</span><button type="button" data-sec="sudo:show">查看</button><button type="button" data-sec="sudo:copy">复制</button>`);
  return parts.length ? `<div class="secret-row">${parts.join("")}</div>` : "";
}

function wireSecretButtons(session) {
  for (const b of $("modal-form").querySelectorAll("[data-sec]")) {
    b.onclick = async () => {
      const [kind, act] = b.dataset.sec.split(":");
      if (!(await winGate())) return;
      if (act === "copy") {
        const n = await xs.copySecret(session.id, kind).catch(() => 0);
        $("status").textContent = n ? `已复制${kind === "login" ? "登录" : " sudo "}密码（${n} 字符）` : "没有可复制的密码";
      } else {
        const plain = await xs.revealSecret(session.id, kind);
        const d = $("secdlg");
        $("secdlg-title").textContent = (kind === "login" ? "登录" : "sudo") + "密码明文";
        $("secdlg-body").innerHTML = `<textarea readonly rows="2">${esc(plain)}</textarea><div class="actions"><button type="button" id="sec-copy">复制</button><button type="button" id="sec-done">关闭</button></div>`;
        d.showModal();
        $("sec-copy").onclick = () => xs.copySecret(session.id, kind).then(() => { $("sec-copy").textContent = "已复制"; });
        $("sec-done").onclick = () => d.close();
      }
    };
  }
}

async function editSession(session) {
  const local = session?.kind === "local";
  const defaults = { port: 22, sudoSame: true, autoFillLogin: true, autoFillSudo: true, syncSize: true, jumpMode: "nested" };
  const list = local ? localSessionFields() : sessionFields();
  const withSecrets = session && !local && (session.hasLoginSecret || session.hasSudoSecret);
  const promise = ask(session ? "编辑会话" : "新建会话", withSecrets ? fields(list, session) + secretRowHtml(session) : list, session || defaults);
  if (withSecrets) wireSecretButtons(session);
  const data = await promise;
  if (!data) return;
  if (session) data.id = session.id;
  if (local) data.kind = "local";
  xs.saveSession(data).catch(toast);
}

function localSessionFields() {
  return [
    { key: "name", label: "名称" },
    { key: "shell", label: "本机 shell", type: "select", options: Object.entries(LOCAL_LABEL).map(([value, label]) => ({ value, label })) },
    { key: "folderId", label: "分组", type: "select", options: [{ value: "", label: "（无）" }, ...state.folders.map((f) => ({ value: f.id, label: f.name }))] },
    { key: "note", label: "备注" },
  ];
}

$("local").onclick = async () => {
  const data = await ask("本机终端", [{ key: "shell", label: "开哪个", type: "select", options: Object.entries(LOCAL_LABEL).map(([value, label]) => ({ value, label })) }], { shell: "ps" });
  if (data?.shell) xs.openLocal(data.shell).catch(toast);
};

function sessionMenu(event, session) {
  event.preventDefault();
  document.querySelector("menu.ctx")?.remove();
  const menu = document.createElement("menu");
  menu.className = "ctx";
  menu.style.left = event.clientX + "px";
  menu.style.top = event.clientY + "px";
  const items = [["连接", () => openTab(session.id)], ["编辑", () => editSession(session)]];
  if (session.kind !== "local") items.push(["复制连接信息", () => copyConnInfo(session)]);
  items.push(["删除", () => xs.deleteSession(session.id).catch(toast)]);
  for (const [text, run] of items) {
    const button = document.createElement("button");
    button.textContent = text;
    button.onclick = () => { menu.remove(); run(); };
    menu.append(button);
  }
  document.body.append(menu);
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }));
}

function commandRow(quick, run, menuItems) {
  const row = document.createElement("div");
  row.className = "quick";
  row.title = quick.text;
  const title = document.createElement("div");
  title.textContent = quick.name;
  const meta = document.createElement("small");
  meta.textContent = quick.text;
  row.append(title, meta);
  row.ondblclick = run;
  row.oncontextmenu = (event) => {
    event.preventDefault();
    document.querySelector("menu.ctx")?.remove();
    const menu = document.createElement("menu");
    menu.className = "ctx";
    menu.style.left = event.clientX + "px";
    menu.style.top = event.clientY + "px";
    for (const [text, action] of menuItems) {
      const button = document.createElement("button");
      button.textContent = text;
      button.onclick = () => { menu.remove(); action(); };
      menu.append(button);
    }
    document.body.append(menu);
    setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }));
  };
  return row;
}

function renderQuick() {
  const session = state.sessions.find((item) => item.id === baseOf(active));
  const sessionRoot = $("session-quick-list");
  sessionRoot.innerHTML = "";
  for (const quick of session?.commands || []) {
    sessionRoot.append(commandRow(quick, () => {
      if (!active) return;
      xs.quick(active, quick.id, true).catch(toast);
    }, [["编辑", () => editSessionCommand(session, quick)], ["删除", () => xs.deleteSessionCommand(session.id, quick.id).catch(toast)]]));
  }
  const root = $("quick-list");
  root.innerHTML = "";
  for (const quick of state.quickCommands) {
    root.append(commandRow(quick, () => {
      if (!active) return toast(new Error("先打开一个会话"));
      xs.quick(active, quick.id).catch(toast);
    }, [["编辑", () => editQuick(quick)], ["删除", () => xs.deleteQuick(quick.id).catch(toast)]]));
  }
}

async function editSessionCommand(session, command) {
  const data = await ask(command ? "编辑本会话命令" : "新建本会话命令", [
    { key: "name", label: "名称" },
    { key: "text", label: "命令，一行一条，只发给这个会话" },
  ], command || { text: "" });
  if (!data) return;
  data.sessionId = session.id;
  if (command) data.id = command.id;
  xs.saveSessionCommand(data).catch(toast);
}

async function editQuick(quick) {
  const data = await ask(quick ? "编辑快速命令" : "新建快速命令", [
    { key: "name", label: "名称" },
    { key: "text", label: "命令，一行一条，双击后按顺序发送" },
  ], quick || { text: "" });
  if (!data) return;
  if (quick) data.id = quick.id;
  xs.saveQuick(data).catch(toast);
}

$("add-session").onclick = () => editSession(null);
$("add-folder").onclick = async () => {
  const data = await ask("新建分组", [{ key: "name", label: "名称" }]);
  if (data) xs.saveFolder(data).catch(toast);
};

async function editJump(jump) {
  const data = await ask(jump ? "编辑跳板机" : "新建跳板机", [
    { key: "name", label: "名称" },
    { key: "host", label: "主机 / IP" },
    { key: "port", label: "端口", value: "22" },
    { key: "username", label: "用户名（留空为 root）" },
    { key: "password", label: jump ? "登录密码（留空不改；免密登录不用填）" : "登录密码（免密登录不用填）", secret: true },
  ], jump || { port: 22 });
  if (!data) { jumpsDialog(); return; }
  if (jump) data.id = jump.id;
  await xs.saveJump(data).catch(toast);
  jumpsDialog();
}

function jumpsDialog() {
  const modal = $("modal");
  const form = $("modal-form");
  const rows = (state.jumps || []).map((j) =>
    `<div class="row" data-jump="${esc(j.id)}"><label style="flex:1">${esc(j.name)}<small>${esc(j.username)}@${esc(j.host)}:${esc(j.port)}</small></label>
     <button type="button" data-edit>编辑</button><button type="button" data-del>删除</button></div>`).join("");
  form.innerHTML = `<h3>跳板机</h3>${rows || "<p>还没有跳板机。新建后在会话里选「跳板机」即可经它登录。</p>"}
    <p class="note">二跳＝在跳板上再 ssh，用跳板上的密钥认目标机；转发＝-J 隧道，用本机密钥。目标机密码在终端里输一次会被记住。</p>
    <div class="actions"><button type="button" id="jump-close">关闭</button><button type="button" id="jump-add">新建跳板机</button></div>`;
  if (!modal.open) modal.showModal();
  $("jump-close").onclick = () => modal.close();
  $("jump-add").onclick = () => editJump(null);
  for (const row of form.querySelectorAll("[data-jump]")) {
    const jump = state.jumps.find((j) => j.id === row.dataset.jump);
    row.querySelector("[data-edit]").onclick = () => editJump(jump);
    row.querySelector("[data-del]").onclick = async () => {
      await xs.deleteJump(jump.id).catch(toast);
      jumpsDialog();
    };
  }
}

$("add-jump").onclick = () => jumpsDialog();
$("filter").oninput = renderSessions;
$("upload").onclick = () => active && xs.upload(active).catch(toast);
$("download").onclick = async () => {
  if (!active) return;
  const data = await ask("下载远端文件", [{ key: "remotePath", label: "远端路径" }]);
  if (data?.remotePath) xs.download(active, data.remotePath).catch(toast);
};
$("reconnect").onclick = () => {
  const tab = current();
  if (!tab) return;
  xs.disconnect(active).catch(() => {});
  setTimeout(() => xs.connect(active, tab.term.cols, tab.term.rows).catch(toast), 200);
};
$("disconnect").onclick = () => active && closeTab(active);
$("find").onclick = () => { $("searchbar").hidden = false; $("search-input").focus(); };
$("searchbar").onsubmit = (event) => { event.preventDefault(); current()?.search.findNext($("search-input").value); };
$("search-prev").onclick = () => current()?.search.findPrevious($("search-input").value);
$("quick").onclick = () => $("quickbar").classList.toggle("hidden");
$("quick-add").onclick = () => editQuick(null);
$("session-command-add").onclick = () => {
  const session = state.sessions.find((item) => item.id === baseOf(active));
  if (!session) return toast(new Error("先打开一个会话"));
  editSessionCommand(session, null);
};
$("settings").onclick = async () => {
  const data = await ask("设置", [
    { key: "fontFamily", label: "字体" },
    { key: "fontSize", label: "字号" },
    { key: "theme", label: "配色", type: "select", options: [{ value: "dark", label: "深色" }, { value: "light", label: "浅色" }, { value: "green", label: "绿色" }] },
    { key: "downloadDir", label: "ZMODEM 下载目录（可留空使用系统下载目录）" },
    { key: "scrollback", label: "回滚行数（能往上翻多少历史）", type: "select", options: [
      { value: "1000", label: "1000 行（最省内存）" },
      { value: "5000", label: "5000 行（默认）" },
      { value: "20000", label: "20000 行" },
      { value: "50000", label: "50000 行" },
      { value: "100000", label: "100000 行（内存占用大）" },
    ] },
    { key: "updateCheck", label: "启动时自动检查更新", type: "check" },
  ], { ...state.settings, scrollback: String(Number(state.settings.scrollback) || 5000) });
  if (data) xs.saveSettings(data).catch(toast);
};

function mb(bytes) {
  return (Number(bytes) / 1048576).toFixed(0) + " MB";
}

function updateBody(info) {
  if (info.error) return `<p>检查失败：${esc(info.error)}</p>`;
  if (info.noRelease) return "<p>还没有发布版本。</p>";
  if (!info.available) return `<p>当前 ${esc(info.current)} 已是最新版。</p>`;
  const date = info.publishedAt ? " · " + esc(String(info.publishedAt).slice(0, 10)) : "";
  return `<p>新版本 ${esc(info.version)}（当前 ${esc(info.current)}）${date}</p>`
    + (info.notes ? `<pre class="notes">${esc(info.notes)}</pre>` : "")
    + (info.asset ? `<p>下载 ${esc(info.asset.name)}，约 ${mb(info.asset.size)}</p>` : "<p>这个版本没有 Windows 安装包，只能去发布页看。</p>");
}

function showUpdate(info) {
  const modal = $("modal");
  const form = $("modal-form");
  form.innerHTML = `<h3>${info.available ? "发现新版本 " + esc(info.version) : "检查更新"}</h3>${updateBody(info)}
    <p class="note" id="upd-note" hidden></p>
    <div class="actions">
      <button type="button" id="upd-later">稍后</button>
      <button type="button" id="upd-page">发布页</button>
      ${info.available && info.asset ? '<button type="button" id="upd-go">下载并更新</button>' : ""}
    </div>`;
  modal.showModal();
  $("upd-later").onclick = () => modal.close();
  $("upd-page").onclick = () => xs.openRelease();
  const go = $("upd-go");
  if (go) go.onclick = () => runUpdate(go);
}

async function runUpdate(btn) {
  const note = $("upd-note");
  btn.disabled = true;
  note.hidden = false;
  note.textContent = "下载中…";
  try {
    await xs.downloadUpdate();
    note.textContent = "已下载并校验通过。点「重启完成更新」后程序会自动替换文件并重新打开。";
    btn.textContent = "重启完成更新";
    btn.disabled = false;
    btn.onclick = () => xs.applyUpdate().catch(toast);
  } catch (err) {
    note.textContent = err.message || String(err);
    btn.disabled = false;
  }
}

// 主机密钥变更：ssh 拒连是对的（防中间人），但要给用户一个明确的补救入口
function hostKeyDialog(info) {
  const session = state.sessions.find((item) => item.id === baseOf(info.id)) || info;
  const modal = $("modal");
  const form = $("modal-form");
  form.innerHTML = `<h3>主机密钥变了</h3>
    <p>${esc(session.name || session.host)}（${esc(session.host)}:${esc(session.port)}）送来的 host key
    和本机 <code>~/.ssh/known_hosts</code> 里记录的不一致，已拒绝连接。</p>
    <p>常见原因：那台机器重装了系统或 sshd、换了另一台同 IP 的机器。<br>
    少见但危险的原因：有人在中间截你的连接。不确定就先别清除，先核对指纹。</p>
    <div class="actions">
      <button type="button" id="hk-cancel">取消</button>
      <button type="button" id="hk-go">清除旧记录并重连</button>
    </div>`;
  modal.showModal();
  $("hk-cancel").onclick = () => modal.close();
  $("hk-go").onclick = async () => {
    const btn = $("hk-go");
    btn.disabled = true;
    btn.textContent = "处理中…";
    try {
      const result = await xs.clearHostKey(info.id);
      modal.close();
      $("status").textContent = result.message + "，正在重连";
      const tab = tabs.get(info.id);
      xs.disconnect(info.id).catch(() => {});
      setTimeout(() => xs.connect(info.id, tab ? tab.term.cols : 120, tab ? tab.term.rows : 32).catch(toast), 500);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = err.message || String(err);
    }
  };
}

$("update").onclick = () => xs.checkUpdate(true).then(showUpdate).catch(toast);
xs.onHostKey(hostKeyDialog);
xs.onUpdate((info) => { if (info.available) showUpdate(info); });
xs.onUpdateProgress(({ phase, got, total, secs }) => {
  const note = $("upd-note");
  if (!note || $("modal").open === false) return;
  note.hidden = false;
  note.textContent = phase === "extract"
    ? `校验并解压中 ${secs || 0} 秒…` + (secs >= 30 ? "（偏慢，可能在被杀毒软件扫）" : "")
    : `下载中 ${Math.floor((got / (total || 1)) * 100)}%  ${mb(got)}/${mb(total)}`;
});

document.addEventListener("wheel", (event) => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  zoomBy(event.deltaY < 0 ? 1 : -1);
}, { capture: true, passive: false });

// capture 阶段先接住，不让 Ctrl+-/=/0 落到 xterm 的隐藏 textarea 里变成控制字符发给远端
document.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    event.stopPropagation();
    zoomBy(1);
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    event.stopPropagation();
    zoomBy(-1);
  } else if (event.key === "0") {
    event.preventDefault();
    event.stopPropagation();
    setZoom(ZOOM_DEFAULT);
  }
}, true);

document.addEventListener("keydown", (event) => {
  if (event.target.closest("input, textarea, select, dialog")) return;
  if (event.ctrlKey && event.key === "Tab") {
    const ids = [...tabs.keys()];
    const next = ids[(ids.indexOf(active) + (event.shiftKey ? -1 : 1) + ids.length) % ids.length];
    if (next) showTab(next);
  }
});

window.addEventListener("resize", () => current()?.fit.fit());
xs.onState((next) => {
  state = next;
  for (const tab of tabs.values()) {
    const fresh = state.sessions.find((item) => item.id === tab.session.id);
    if (fresh) tab.session = fresh;
  }
  applyTheme();
  renderSessions();
  renderTabs();
  renderQuick();
});
xs.onOpenTab((id) => openTab(id));
xs.onData(({ id, data }) => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.data || data);
  tabs.get(id)?.term.write(bytes);
});
xs.onExit(({ id }) => tabs.get(id)?.term.writeln("\r\n[已断开]"));
xs.onStatus(({ text }) => { $("status").textContent = text; });
xs.getState().then((next) => {
  state = next;
  applyTheme();
  renderSessions();
  renderQuick();
}).catch(toast);
