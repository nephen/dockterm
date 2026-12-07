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

module.exports = { get, set, entryKey, load };
