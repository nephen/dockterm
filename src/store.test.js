const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const store = require("./store");

const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dockterm-store-")), "sessions.json");

// 旧数据：无本机分组、本机会话无 folderId → load 时补分组并迁移
fs.writeFileSync(f, JSON.stringify({
  folders: [{ id: "a", name: "服务器" }],
  sessions: [{ id: "s1", kind: "local", shell: "ps", folderId: "" }, { id: "s2", host: "1.2.3.4", folderId: "" }],
}));
const d = store.load(f);
assert.strictEqual(d.folders[0].id, store.LOCAL_FOLDER.id);
assert.strictEqual(d.folders[0].name, "本机");
assert.strictEqual(d.sessions.find((s) => s.id === "s1").folderId, store.LOCAL_FOLDER.id);
assert.strictEqual(d.sessions.find((s) => s.id === "s2").folderId, "");   // 远程会话不动

// 已有本机分组不重复加；用户改过的归属不被覆盖
fs.writeFileSync(f, JSON.stringify(d));
const d2 = store.load(f);
assert.strictEqual(d2.folders.filter((x) => x.id === store.LOCAL_FOLDER.id).length, 1);

// 全新安装自带本机分组
fs.rmSync(f);
assert.strictEqual(store.load(f).folders[0].name, "本机");
fs.rmSync(path.dirname(f), { recursive: true, force: true });
console.log("store.test.js ok");
