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
// 拿不到（工作组本地账户常见）就退回 SAM 名
function currentIdentity() {
  const b = logonBindings();
  try {
    const buf = Buffer.alloc(1024);
    const len = [512];
    if (b.userNameEx(2, buf, len)) {
      const s = buf.toString("utf16le", 0, Math.min(buf.length, len[0] * 2)).replace(/\0+$/, "");
      if (s) return s;
    }
  } catch { /* 拿不到就用 SAM 名 */ }
  return require("os").userInfo().username;
}

function logonFast(pass) {
  const b = logonBindings();
  if (!b) return "n/a";
  try {
    const token = [0];
    // 1) UPN/MSA/域主体 + NULL 域 + NETWORK（只验不建会话）
    if (b.logonN(wide(currentIdentity()), 0, wide(pass), 3, 0, token)) {
      try { b.close(token[0]); } catch { /* 句柄关不掉无所谓 */ }
      return true;
    }
    const err = b.lastError();
    if (err === 1326) return 1326; // 密码错，秒判（单次尝试，不触发域锁定）
    // 2) NETWORK 被策略拒等非密码错误：换 SAM 名 + 本机域 + INTERACTIVE 再试一次
    if (b.logonD(wide(require("os").userInfo().username), wide("."), wide(pass), 2, 0, token)) {
      try { b.close(token[0]); } catch { /* 同上 */ }
      return true;
    }
    const err2 = b.lastError();
    if (err2 === 1326) return 1326;
    return "n/a"; // 其它错误码交给 PowerShell 兜底
  } catch {
    return "n/a";
  }
}

async function verifyWindowsPassword(pass) {
  const fast = logonFast(String(pass));
  if (fast === true) return true;
  if (fast === 1326) return false;
  const out = await runPs(VERIFY, Buffer.from(String(pass), "utf8").toString("base64"));
  return out === "true";
}

module.exports = { get, set, entryKey, load, verifyWindowsPassword };
