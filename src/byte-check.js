const { spawn } = require("child_process");
const { spawnPipes } = require("./pty");

const node = process.execPath;
const script = "process.stdout.write(Buffer.from([0x2a,0x2a,0x18,0x42,0x30,0x0d,0x0a]));";

function done(label, buf) {
  console.log(label, Buffer.from(buf).toString("hex"));
}

const pipe = spawn(node, ["-e", script], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
const pipeOut = [];
pipe.stdout.on("data", (b) => pipeOut.push(b));
pipe.on("exit", () => {
  done("pipe", Buffer.concat(pipeOut));
  const ptyOut = [];
  const pty = spawnPipes({
    command: `"${node}" -e "${script.replace(/"/g, '\\"')}"`,
    onData(b) { ptyOut.push(Buffer.from(b)); },
    onExit() {
      const hex = Buffer.concat(ptyOut).toString("hex");
      done("pipes", Buffer.from(hex, "hex"));
      if (!hex.includes("2a2a1842")) {
        console.error("pipes missing 0x18");
        process.exit(1);
      }
      console.log("byte-check ok");
      process.exit(0);
    },
  });
  setTimeout(() => { pty.close(); process.exit(1); }, 5000);
});
