const fs = require("fs");

// 内置「本机」分组：本机终端会话默认落这里，不可删（load 时保证存在）
const LOCAL_FOLDER = { id: "folder-local", name: "本机" };

const EMPTY = {
  version: 1,
  folders: [{ ...LOCAL_FOLDER }],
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
    const folders = Array.isArray(data.folders) ? data.folders : [];
    if (!folders.some((f) => f.id === LOCAL_FOLDER.id)) folders.unshift({ ...LOCAL_FOLDER });
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    for (const s of sessions) if (s.kind === "local" && !s.folderId) s.folderId = LOCAL_FOLDER.id;
    return {
      version: 1,
      folders,
      sessions,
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

module.exports = { load, save, EMPTY, LOCAL_FOLDER };
