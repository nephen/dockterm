// Windows 手工自检：完整走一遍密码闸门验证链，打印身份、环境与每步错误码。
// 用法：node src\pass-gate-check.js —— 域机正确密码被判「密码不对」时，把输出发回来即可定位。
const os = require("os");
const vault = require("./vault.js");

// 纯函数自检：域机判定
const origUD = process.env.USERDOMAIN, origCN = process.env.COMPUTERNAME;
for (const [ud, cn, want] of [["CORP", "PC1", "CORP"], ["PC1", "PC1", ""], ["WORKGROUP", "PC1", ""], ["", "PC1", ""]]) {
  process.env.USERDOMAIN = ud; process.env.COMPUTERNAME = cn;
  const got = vault.logonDomain();
  console.assert(got === want, `logonDomain(USERDOMAIN=${ud}, COMPUTERNAME=${cn}) => "${got}", want "${want}"`);
}
// env 赋 undefined 会变成字符串 "undefined"，必须 delete 恢复
if (origUD === undefined) delete process.env.USERDOMAIN; else process.env.USERDOMAIN = origUD;
if (origCN === undefined) delete process.env.COMPUTERNAME; else process.env.COMPUTERNAME = origCN;

// 不回显读密码。shortcut: 逐字符解码，cmd 里中文输入法分块多字节可能错位——闸门日常不验含中文登录密码，够用
function askHidden(q) {
  return new Promise((res) => {
    process.stdout.write(q);
    const inp = process.stdin;
    inp.setRawMode(true); inp.resume();
    let s = "";
    const onData = (d) => {
      for (const ch of d.toString("utf8")) {
        if (ch === "\r" || ch === "\n") { done(s); return; }
        if (ch === "\u0003") { done(null); return; }
        if (ch === "\b") { s = s.slice(0, -1); continue; }
        if (ch >= " ") s += ch;
      }
    };
    const done = (v) => {
      inp.setRawMode(false); inp.pause(); inp.removeListener("data", onData);
      process.stdout.write("\n"); res(v);
    };
    inp.on("data", onData);
  });
}

(async () => {
  console.log("机器名:", process.env.COMPUTERNAME || os.hostname(),
    " USERDOMAIN:", process.env.USERDOMAIN || "(无)",
    " USERDNSDOMAIN:", process.env.USERDNSDOMAIN || "(无)");
  console.log("SAM 名:", os.userInfo().username, " UPN:", vault.tryUpn() || "(拿不到，走 SAM)");
  const pw = await askHidden("输入当前 Windows 登录密码（不回显，Ctrl+C 放弃）: ");
  if (pw === null) process.exit(130);
  console.log(JSON.stringify(await vault.verifyWindowsPassword(pw), null, 1));
  process.exit(0);
})().catch((err) => { console.error("自检异常:", err); process.exit(1); });
