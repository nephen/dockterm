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
      // 出参用 uintptr_t *：koffi 对 void * 传 [null] 会报 ambiguous value
      _logon = {
        logon: advapi.func("bool __stdcall LogonUserW(void *user, void *domain, void *pass, uint32_t logon, uint32_t provider, uintptr_t *token)"),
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

function logonFast(pass) {
  const b = logonBindings();
  if (!b) return "n/a";
  try {
    const token = [0];
    const ok = b.logon(wide(require("os").userInfo().username), wide("."), wide(pass), 3, 0, token);
    if (ok) {
      try { b.close(token[0]); } catch { /* 句柄关不掉无所谓 */ }
      return true;
    }
    return b.lastError();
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
