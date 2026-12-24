// OpenSSH known_hosts 的最小子集：只认一行一个 [host]:port 或 host，类型 + base64 公钥。
// hashed |1| 条目、证书、通配符不认（当没这条）。与 ssh.exe 的 accept-new 同一语义：
// 没有记录就接受并追加；有记录但对不上就拒绝，绝不静默换钥。
const fs = require("fs");
const os = require("os");
const path = require("path");

function defaultPath() {
  return path.join(os.homedir(), ".ssh", "known_hosts");
}

function hostToken(host, port) {
  const name = String(host).toLowerCase();
  const p = Number(port) || 22;
  return p === 22 ? name : "[" + name + "]:" + p;
}

function parseLine(line) {
  const text = line.trim();
  if (!text || text.startsWith("#") || text.startsWith("@") || text.startsWith("|")) return null;
  const parts = text.split(/\s+/);
  if (parts.length < 3) return null;
  const hosts = parts[0].split(",").map((h) => h.toLowerCase());
  return { hosts, keyType: parts[1], key: parts[2] };
}

function load(file) {
  try {
    return fs.readFileSync(file, "utf8").split(/\r?\n/).map(parseLine).filter(Boolean);
  } catch {
    return [];
  }
}

// ssh2 hostVerifier 给的就是 OpenSSH known_hosts 里 base64 的那一整包（类型长度 + 类型名 + 公钥）。
function unpack(blob) {
  const buf = Buffer.from(blob);
  if (buf.length < 8) return null;
  const typeLen = buf.readUInt32BE(0);
  if (typeLen < 1 || typeLen > 64 || 4 + typeLen >= buf.length) return null;
  const keyType = buf.subarray(4, 4 + typeLen).toString("ascii");
  if (!/^ssh-/.test(keyType)) return null;
  return { keyType, key: buf.toString("base64") };
}

// 返回 {ok, changed, fresh}。changed 时调用方必须拒绝，不能写入。
function check(file, host, port, blob) {
  const parsed = unpack(blob);
  if (!parsed) return { ok: false, changed: true, fresh: false };
  const token = hostToken(host, port);
  const rows = load(file).filter((row) => row.hosts.includes(token));
  if (!rows.length) return { ok: true, changed: false, fresh: true, ...parsed };
  const hit = rows.some((row) => row.key === parsed.key);
  return { ok: hit, changed: !hit, fresh: false, ...parsed };
}

function remember(file, host, port, blob) {
  const parsed = unpack(blob);
  if (!parsed) return;
  const token = hostToken(host, port);
  if (load(file).some((row) => row.hosts.includes(token))) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, token + " " + parsed.keyType + " " + parsed.key + "\n");
}

module.exports = { defaultPath, hostToken, check, remember };
