// SSH_ASKPASS 会把提示文本作为参数传进来（如 "root@1.2.3.4's password:"）。
// 单密码：DOCKTERM_SSH_PASS；多跳（-J）时两段密码不同：DOCKTERM_SSH_PASS_MAP=[{match:host,pass}]，
// 按提示里的主机名选对应密码，避免把目标机密码喂给跳板机。
const map = process.env.DOCKTERM_SSH_PASS_MAP;
let pass = process.env.DOCKTERM_SSH_PASS || "";
if (map) {
  pass = "";
  try {
    const list = JSON.parse(map);
    const prompt = process.argv.slice(2).join(" ");
    const hit = list.find((e) => e.match && prompt.includes(e.match)) || (list.length === 1 ? list[0] : null);
    if (hit) pass = hit.pass || "";
  } catch { /* 坏 map 就当没密码 */ }
}
process.stdout.write(pass);
process.stdout.write("\n");
