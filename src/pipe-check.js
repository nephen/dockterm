const { spawnPipes } = require("./pty");

const out = [];
const child = spawnPipes({
  command: `"${process.execPath}" -e "process.stdout.write(Buffer.from([0x2a,0x2a,0x18,0x42,0x0a]))"`,
  onData(chunk) { out.push(Buffer.from(chunk)); },
  onExit() {
    const hex = Buffer.concat(out).toString("hex");
    console.log(hex);
    if (hex !== "2a2a18420a") process.exit(1);
    console.log("pipe-check ok");
    process.exit(0);
  },
});
setTimeout(() => {
  console.error("timeout", Buffer.concat(out).toString("hex"));
  child.close();
  process.exit(1);
}, 5000);
