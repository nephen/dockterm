const fs = require("fs");

const EMPTY = {
  version: 1,
  folders: [],
  sessions: [],
  jumps: [],
  quickCommands: [
    { id: "qc-sudo-i", name: "sudo -i", text: "sudo -i" },
  ],
  settings: {
    fontFamily: "Cascadia Mono, Consolas, monospace",
    fontSize: 14,
    theme: "dark",
    downloadDir: "",
    updateCheck: true,
    scrollback: 5000,
  },
};

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      version: 1,
      folders: Array.isArray(data.folders) ? data.folders : [],
      sessions: Array.isArray(data.sessions) ? data.sessions : [],
      jumps: Array.isArray(data.jumps) ? data.jumps : [],
      quickCommands: Array.isArray(data.quickCommands) ? data.quickCommands : EMPTY.quickCommands,
      settings: { ...EMPTY.settings, ...(data.settings || {}) },
    };
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return structuredClone(EMPTY);
  }
}

function save(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { load, save, EMPTY };
