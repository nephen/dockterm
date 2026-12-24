const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const kh = require("./known-hosts");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dockterm-kh-"));
const file = path.join(dir, "known_hosts");
function blob(type, key) {
  const t = Buffer.from(type);
  const k = Buffer.from(key);
  const out = Buffer.alloc(4 + t.length + k.length);
  out.writeUInt32BE(t.length, 0);
  t.copy(out, 4);
  k.copy(out, 4 + t.length);
  return out;
}
const key = blob("ssh-ed25519", "AAAA");

assert.strictEqual(kh.hostToken("Example.COM", 22), "example.com");
assert.strictEqual(kh.hostToken("example.com", 2222), "[example.com]:2222");

assert.strictEqual(kh.check(file, "h", 22, key).fresh, true);
kh.remember(file, "h", 22, key);
assert.strictEqual(fs.readFileSync(file, "utf8").includes("h ssh-ed25519 " + key.toString("base64")), true);
assert.strictEqual(kh.check(file, "h", 22, key).ok, true);
assert.strictEqual(kh.check(file, "h", 22, blob("ssh-ed25519", "BBBB")).changed, true);
kh.remember(file, "h", 22, blob("ssh-ed25519", "BBBB"));
assert.strictEqual(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, 1);
assert.strictEqual(kh.check(file, "other", 22, key).fresh, true);

// 注释、证书行、hashed 行不当成已记录
fs.appendFileSync(file, "# comment\n@cert-authority h ssh-ed25519 AAAA\n|1|abc|def ssh-ed25519 AAAA\n");
assert.strictEqual(kh.check(file, "h", 22, key).ok, true);

fs.rmSync(dir, { recursive: true, force: true });
console.log("known-hosts.test.js ok");
