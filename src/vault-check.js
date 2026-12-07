const os = require("os");
const path = require("path");
const fs = require("fs");
const vault = require("./vault");

async function main() {
  const file = path.join(os.tmpdir(), "dockterm-vault-check.json");
  fs.rmSync(file, { force: true });
  const secret = "p@ss 密码";
  await vault.set(file, "login", "10.1.2.3", 22, "root", secret);
  const got = await vault.get(file, "login", "10.1.2.3", 22, "root");
  if (got !== secret) {
    console.error("vault mismatch", JSON.stringify(got));
    process.exit(1);
  }
  await vault.set(file, "login", "10.1.2.3", 22, "root", "");
  if (await vault.get(file, "login", "10.1.2.3", 22, "root")) {
    console.error("vault delete failed");
    process.exit(1);
  }
  fs.rmSync(file, { force: true });
  console.log("vault-check ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
