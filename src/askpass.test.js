const assert = require("assert");
const { execFileSync } = require("child_process");
const path = require("path");

// askpass：单密码直传；多跳 map 按提示文本里的主机名分发，避免把目标机密码喂给跳板机
const run = (env, prompt) => execFileSync(process.execPath, [path.join(__dirname, "askpass.js"), prompt], { env: { ...process.env, ...env }, encoding: "utf8" }).replace(/\r?\n$/, "");

assert.strictEqual(run({ DOCKTERM_SSH_PASS: "single" }, "root@1.2.3.4's password:"), "single");
assert.strictEqual(run({}, "x"), "");
const map = JSON.stringify([{ match: "jump.example", pass: "JPASS" }, { match: "10.0.0.9", pass: "TPASS" }]);
assert.strictEqual(run({ DOCKTERM_SSH_PASS_MAP: map }, "root@jump.example's password:"), "JPASS");
assert.strictEqual(run({ DOCKTERM_SSH_PASS_MAP: map }, "root@10.0.0.9 password:"), "TPASS");
assert.strictEqual(run({ DOCKTERM_SSH_PASS_MAP: map }, "unknown host prompt"), "");
assert.strictEqual(run({ DOCKTERM_SSH_PASS_MAP: JSON.stringify([{ match: "x", pass: "only" }]) }, "anything"), "only");
assert.strictEqual(run({ DOCKTERM_SSH_PASS_MAP: "broken json" }, "x"), "");
// map 优先于单密码（-J 场景两个都设时不能串）
assert.strictEqual(run({ DOCKTERM_SSH_PASS: "wrong", DOCKTERM_SSH_PASS_MAP: map }, "root@10.0.0.9's password:"), "TPASS");
console.log("askpass.test.js ok");
