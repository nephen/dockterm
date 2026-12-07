const assert = require("assert");
const { classifyPrompt, shellPrompt, FillController, consumeTypedSecret, stripAnsi } = require("./prompt");

assert.strictEqual(shellPrompt("root@h:~# "), true);
assert.strictEqual(shellPrompt("user@h's password:"), false);
assert.strictEqual(classifyPrompt("root@h:~# "), null);
assert.strictEqual(classifyPrompt("user@10.0.0.8's password:"), "login");
assert.strictEqual(classifyPrompt("Password: "), "login");
assert.strictEqual(classifyPrompt("[sudo] password for root:"), "sudo");
assert.strictEqual(classifyPrompt("[sudo] password for root："), "sudo");
assert.strictEqual(classifyPrompt("Are you sure you want to continue connecting (yes/no/[fingerprint])?"), null);
assert.strictEqual(stripAnsi("\x1b[31mPassword:\x1b[0m"), "Password:");

const fill = new FillController();
assert.deepStrictEqual(fill.push("user@h's password:"), [{ type: "prompt", kind: "login" }]);
fill.markSent("login");
assert.deepStrictEqual(fill.push(""), []);
const rejected = fill.push("\r\nPermission denied, please try again.\r\nuser@h's password:");
assert.strictEqual(rejected[0].type, "reject");
assert.strictEqual(rejected[1].type, "capture");
assert.deepStrictEqual(fill.push("\r\nroot@h:~# "), []);
assert.strictEqual(fill.currentKind(), null);
assert.deepStrictEqual(fill.push("[sudo] password for root:"), [{ type: "prompt", kind: "sudo" }]);

let typed = consumeTypedSecret({ buf: "" }, "ab");
assert.strictEqual(typed.done, false);
assert.strictEqual(typed.buf, "ab");
typed = consumeTypedSecret(typed, "\b");
assert.strictEqual(typed.buf, "a");
typed = consumeTypedSecret(typed, "c\r");
assert.strictEqual(typed.done, true);
assert.strictEqual(typed.secret, "ac");

console.log("prompt.test.js ok");
