const koffi = require("koffi");
const { spawnPty, STARTUPINFOW, STARTUPINFOEXW } = require("./pty");

const si = koffi.sizeof(STARTUPINFOW);
const ex = koffi.sizeof(STARTUPINFOEXW);
if (si !== 104 || ex !== 112) {
  console.error("unexpected struct size", si, ex);
  process.exit(1);
}

let out = Buffer.alloc(0);
let done = false;
const pty = spawnPty({
  command: "C:\\Windows\\System32\\cmd.exe /d /c echo dockterm-pty-ok",
  cols: 80,
  rows: 24,
  onData(chunk) { out = Buffer.concat([out, chunk]); },
  onExit() {
    if (done) return;
    done = true;
    const text = out.toString("utf8");
    if (!text.includes("dockterm-pty-ok")) {
      console.error("missing marker", JSON.stringify(text));
      process.exit(1);
    }
    console.log("pty-check ok");
    process.exit(0);
  },
});

setTimeout(() => {
  if (done) return;
  console.error("timeout", JSON.stringify(out.toString("utf8")));
  pty.close();
  process.exit(1);
}, 8000);
