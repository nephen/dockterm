const fs = require("fs");
const { spawn } = require("child_process");

const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

// stdin is base64 so the secret is not on the command line.
// shortcut: PowerShell DPAPI round-trip, switch to CryptProtectData if encoding ever corrupts non-ascii
const PROTECT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
Add-Type -AssemblyName System.Security
$prot = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($prot))
`;

const UNPROTECT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
Add-Type -AssemblyName System.Security
$plain = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($plain))
`;

function runPs(script, stdin) {
  return new Promise((resolve, reject) => {
    const ps = spawn(PS, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    const out = [];
    const err = [];
    ps.stdout.on("data", (b) => out.push(b));
    ps.stderr.on("data", (b) => err.push(b));
    ps.on("error", reject);
    ps.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(Buffer.concat(err).toString("utf8") || "dpapi exit " + code));
        return;
      }
      resolve(Buffer.concat(out).toString("utf8").trim());
    });
    ps.stdin.write(stdin);
    ps.stdin.end();
  });
}

function entryKey(kind, host, port, username) {
  return [kind, String(host || "").trim().toLowerCase(), String(port || 22), String(username || "")].join("|");
}

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && data.entries ? data : { entries: {} };
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return { entries: {} };
  }
}

function save(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

async function get(file, kind, host, port, username) {
  const data = load(file);
  const blob = data.entries[entryKey(kind, host, port, username)];
  if (!blob) return "";
  const b64 = await runPs(UNPROTECT, blob);
  return Buffer.from(b64, "base64").toString("utf8");
}

async function set(file, kind, host, port, username, secret) {
  const data = load(file);
  const key = entryKey(kind, host, port, username);
  if (!secret) {
    delete data.entries[key];
  } else {
    data.entries[key] = await runPs(PROTECT, Buffer.from(secret, "utf8").toString("base64"));
  }
  save(file, data);
}

// 查看/复制已存密码前的授权闸门：验证当前 Windows 登录密码（浏览器存密码同款语义）。
// 注意这只是 UI 授权层，不是加密边界：DPAPI CurrentUser 同用户进程本就不需要密码能解。
// PrincipalContext 对 Microsoft 账号可能验不过（本机库），失败时提示用别的方式。
const VERIFY = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
$b64 = [Console]::In.ReadToEnd().Trim()
$pw = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
Add-Type -AssemblyName System.DirectoryServices.AccountManagement
$ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext([System.DirectoryServices.AccountManagement.ContextType]::Machine)
[Console]::Out.Write($ctx.ValidateCredentials([Environment]::UserName, $pw).ToString().ToLower())
`;

// 快路径：koffi 直调 LogonUserW（NETWORK 型，只验密码不建交互会话），毫秒级。
// 1326=ERROR_LOGON_FAILURE 直接判错；其它错误码（账号策略/MSA 离线等）才退回
// PowerShell PrincipalContext 兑底——冷启动 PowerShell 要 3~6 秒，不能走常路
let _logon = undefined;
function logonBindings() {
  if (_logon === undefined) {
    try {
      const koffi = require("koffi");
      const advapi = koffi.load("advapi32.dll");
      const kernel32 = koffi.load("kernel32.dll");
      // 出参用 uintptr_t *：koffi 对 void * 传 [null] 会报 ambiguous value；
      // 域参数同理：logonN 用 uintptr_t 传 0 表示 NULL 域（让系统自己路由 UPN/MSA/域）
      const secur32 = koffi.load("secur32.dll");
      _logon = {
        logonN: advapi.func("bool __stdcall LogonUserW(void *user, uintptr_t domain, void *pass, uint32_t logon, uint32_t provider, uintptr_t *token)"),
        logonD: advapi.func("bool __stdcall LogonUserW(void *user, void *domain, void *pass, uint32_t logon, uint32_t provider, uintptr_t *token)"),
        userNameEx: secur32.func("bool __stdcall GetUserNameExW(int format, void *buf, uint32_t *len)"),
        close: kernel32.func("bool __stdcall CloseHandle(uintptr_t handle)"),
        lastError: kernel32.func("uint32_t __stdcall GetLastError()"),
      };
    } catch {
      _logon = null;
    }
  }
  return _logon;
}
const wide = (s) => Buffer.from(s + "\0", "utf16le");

// NameUserPrincipal=2：MSA 返回微软账号邮箱、域返回 user@domain，都是 LogonUser 认的登录主体；
// 拿不到（工作组/本地账户常见）返回空串。
function tryUpn() {
  const b = logonBindings();
  if (!b) return "";
  try {
    const buf = Buffer.alloc(1024);
    const len = [512];
    if (b.userNameEx(2, buf, len)) {
      const s = buf.toString("utf16le", 0, Math.min(buf.length, len[0] * 2)).replace(/\0+$/, "");
      if (s) return s;
    }
  } catch { /* 拿不到就算了 */ }
  return "";
}

// 域机判定：登录域 USERDOMAIN 存在且不等于机器名/WORKGROUP。
// 本机账户 USERDOMAIN==COMPUTERNAME；混合加入 Entra 的机器也是本机名，走 UPN 路径即可。
function logonDomain() {
  const ud = process.env.USERDOMAIN || "";
  const cn = process.env.COMPUTERNAME || require("os").hostname();
  if (!ud) return "";
  if (ud.toUpperCase() === cn.toUpperCase() || ud.toUpperCase() === "WORKGROUP") return "";
  return ud;
}

function logonOnce(b, user, domain, pass, type) {
  const token = [0];
  const ok = domain === 0
    ? b.logonN(wide(user), 0, wide(pass), type, 0, token)
    : b.logonD(wide(user), wide(domain), wide(pass), type, 0, token);
  if (ok) {
    try { b.close(token[0]); } catch { /* 句柄关不掉无所谓 */ }
    return { ok: true };
  }
  return { ok: false, err: b.lastError() };
}

// 验证链（0.2.13 域感知重写，修「域账户正确密码被判密码不对」）：
// 0.2.12 只有 UPN+NETWORK 一条路能碰到域，而 NETWORK 型不走凭据缓存（MS 文档明确），
// 离线必败；UPN 后缀解析不了时返回的也是 1326，会被当成密码错立即误判。
// 旧兜底（"." 域 / PrincipalContext(Machine)）全是本机场，整条链没有一步验域。
// 现在：UPN+NETWORK（在线快速路）→ 域+INTERACTIVE（离线吃缓存凭据）→ 本机+INTERACTIVE。
// shortcut: 域机上输错一次密码会留 2 次失败登录（UPN+域各 1），低于常规锁定阈值(>=5)，
// 换的是离线/UPN 怪癖下正确密码不再被误判；非域机仍保持单次 1326 秒判。
function logonFast(pass) {
  const b = logonBindings();
  if (!b) return null; // koffi 不可用，交给 PowerShell 兜底
  const sam = require("os").userInfo().username;
  const upn = tryUpn();
  const dom = logonDomain();
  const attempts = [];
  const run = (label, user, domain, type, definitive) => {
    let r;
    try { r = logonOnce(b, user, domain, pass, type); } catch { r = { ok: false, err: "throw" }; }
    if (r.ok) { attempts.push(label + ":ok"); return { ok: true, path: label, attempts }; }
    attempts.push(`${label}:${r.err}`);
    // 1326 且这一步的身份形式可信时才是「密码错」定论，否则继续下一条路
    if (r.err === 1326 && definitive) return { ok: false, path: label, attempts };
    return null;
  };
  // 1) UPN + NULL 域 + NETWORK：本机/MSA/在线域通用；域机上的 1326 不立即定案（见上）。
  //    守卫：本地账户的 NameUserPrincipal 会返回 "MACHINE\\user"（非 UPN，NULL 域必拒），
  //    只认含 @ 的形式；非 UPN 形式直接交给后面的本机/域路径。
  if (upn && upn.includes("@")) { const v = run("UPN", upn, 0, 3, !dom); if (v) return v; }
  // 2) 域机：SAM 名 + NetBIOS 域 + INTERACTIVE —— 在线问 DC，离线吃缓存凭据
  if (dom) { const v = run("域" + dom, sam, dom, 2, true); if (v) return v; }
  // 3) 本机账户/MSA 兜底；域机上同名本机账户的 1326 不定案（密码是域的）
  return run("本机", sam, ".", 2, !dom);
}

// 返回 {ok, path, attempts}：attempts 是逐步错误码，闸门失败时原样展示，异地排障不再靠猜。
async function verifyWindowsPassword(pass) {
  const p = String(pass || "");
  const fast = logonFast(p);
  if (fast) return fast;
  const out = await runPs(VERIFY, Buffer.from(p, "utf8").toString("base64")).catch(() => "false");
  return { ok: out === "true", path: "PS", attempts: ["PS:" + out] };
}

module.exports = { get, set, entryKey, load, verifyWindowsPassword, tryUpn, logonDomain };
