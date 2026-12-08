const koffi = require("koffi");

const kernel32 = koffi.load("kernel32.dll");
const COORD = koffi.struct("COORD", { X: "int16", Y: "int16" });
const STARTUPINFOW = koffi.struct("STARTUPINFOW", {
  cb: "uint32",
  lpReserved: "void *",
  lpDesktop: "void *",
  lpTitle: "void *",
  dwX: "uint32",
  dwY: "uint32",
  dwXSize: "uint32",
  dwYSize: "uint32",
  dwXCountChars: "uint32",
  dwYCountChars: "uint32",
  dwFillAttribute: "uint32",
  dwFlags: "uint32",
  wShowWindow: "uint16",
  cbReserved2: "uint16",
  lpReserved2: "void *",
  hStdInput: "void *",
  hStdOutput: "void *",
  hStdError: "void *",
});
const STARTUPINFOEXW = koffi.struct("STARTUPINFOEXW", {
  StartupInfo: STARTUPINFOW,
  lpAttributeList: "void *",
});
const PROCESS_INFORMATION = koffi.struct("PROCESS_INFORMATION", {
  hProcess: "void *",
  hThread: "void *",
  dwProcessId: "uint32",
  dwThreadId: "uint32",
});

const CreatePseudoConsole = kernel32.func(
  "int __stdcall CreatePseudoConsole(COORD size, void *hInput, void *hOutput, uint32 flags, _Out_ void **phpc)"
);
const ResizePseudoConsole = kernel32.func("int __stdcall ResizePseudoConsole(void *hpc, COORD size)");
const ClosePseudoConsole = kernel32.func("void __stdcall ClosePseudoConsole(void *hpc)");
const CreatePipe = kernel32.func(
  "bool __stdcall CreatePipe(_Out_ void **hRead, _Out_ void **hWrite, void *sa, uint32 size)"
);
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(void *h)");
const SetHandleInformation = kernel32.func("bool __stdcall SetHandleInformation(void *h, uint32 mask, uint32 flags)");
const InitializeProcThreadAttributeList = kernel32.func(
  "bool __stdcall InitializeProcThreadAttributeList(void *list, uint32 count, uint32 flags, _Inout_ uintptr *bytes)"
);
const UpdateProcThreadAttribute = kernel32.func(
  "bool __stdcall UpdateProcThreadAttribute(void *list, uint32 flags, uintptr attr, void *value, uintptr size, void *prev, void *ret)"
);
const DeleteProcThreadAttributeList = kernel32.func("void __stdcall DeleteProcThreadAttributeList(void *list)");
const CreateProcessW = kernel32.func(
  "bool __stdcall CreateProcessW(void *app, void *cmd, void *pa, void *ta, bool inherit, uint32 flags, void *env, void *cwd, STARTUPINFOEXW *si, PROCESS_INFORMATION *pi)"
);
const ReadFile = kernel32.func(
  "bool __stdcall ReadFile(void *h, uint8 *buf, uint32 len, _Out_ uint32 *read, void *ov)"
);
const WriteFile = kernel32.func(
  "bool __stdcall WriteFile(void *h, uint8 *buf, uint32 len, _Out_ uint32 *written, void *ov)"
);
const PeekNamedPipe = kernel32.func(
  "bool __stdcall PeekNamedPipe(void *h, uint8 *buf, uint32 len, _Out_ uint32 *read, _Out_ uint32 *avail, _Out_ uint32 *left)"
);
const GetExitCodeProcess = kernel32.func("bool __stdcall GetExitCodeProcess(void *h, _Out_ uint32 *code)");
const GetLastError = kernel32.func("uint32 __stdcall GetLastError()");

const HANDLE_FLAG_INHERIT = 1;
const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016;
const EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
const STARTF_USESTDHANDLES = 0x100;
const CREATE_UNICODE_ENVIRONMENT = 0x400;
const STILL_ACTIVE = 259;

function fail(what) {
  throw new Error(what + " failed, win32 " + GetLastError());
}
function hr(code, what) {
  if (code < 0) throw new Error(what + " failed, hresult 0x" + (code >>> 0).toString(16));
}
const CreateNamedPipeW = kernel32.func(
  "void * __stdcall CreateNamedPipeW(str16 name, uint32 openMode, uint32 pipeMode, uint32 maxInstances, uint32 outSize, uint32 inSize, uint32 timeout, void *sa)"
);
const CreateFileW = kernel32.func(
  "void * __stdcall CreateFileW(str16 name, uint32 access, uint32 share, void *sa, uint32 disposition, uint32 flags, void *template)"
);
const PIPE_ACCESS_INBOUND = 1;
const PIPE_ACCESS_OUTBOUND = 2;
const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
const PIPE_TYPE_BYTE = 0;
const PIPE_WAIT = 0;
const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const OPEN_EXISTING = 3;
let pipeSerial = 0;

function namedPipe(serverMode, clientAccess) {
  const name = `\\\\.\\pipe\\dockterm-${process.pid}-${pipeSerial++}`;
  const server = CreateNamedPipeW(
    name,
    serverMode | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_TYPE_BYTE | PIPE_WAIT,
    1,
    64 * 1024,
    64 * 1024,
    0,
    null
  );
  if (!server) fail("CreateNamedPipeW");
  const client = CreateFileW(name, clientAccess, 0, null, OPEN_EXISTING, 0, null);
  if (!client) fail("CreateFileW");
  return { server, client };
}

function makeAnonPipe() {
  const read = [null];
  const write = [null];
  if (!CreatePipe(read, write, null, 0)) fail("CreatePipe");
  return { read: read[0], write: write[0] };
}

function makePipe() {
  const input = namedPipe(PIPE_ACCESS_INBOUND, GENERIC_WRITE);
  const output = namedPipe(PIPE_ACCESS_OUTBOUND, GENERIC_READ);
  return {
    inputRead: input.server,
    inputWrite: input.client,
    outputRead: output.client,
    outputWrite: output.server,
  };
}
function writeHandle(handle, data) {
  const buf = Buffer.from(data);
  let off = 0;
  while (off < buf.length) {
    const written = [0];
    if (!WriteFile(handle, buf.subarray(off), buf.length - off, written, null)) fail("WriteFile");
    if (!written[0]) break;
    off += written[0];
  }
}

function spawnPty({ command, cwd, cols, rows, env, onData, onExit }) {
  const input = makeAnonPipe();
  const output = makeAnonPipe();
  if (!SetHandleInformation(input.read, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) fail("SetHandleInformation");
  if (!SetHandleInformation(output.write, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) fail("SetHandleInformation");
  SetHandleInformation(input.write, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(output.read, HANDLE_FLAG_INHERIT, 0);

  const hpc = [null];
  hr(CreatePseudoConsole({ X: cols || 80, Y: rows || 24 }, input.read, output.write, 0, hpc), "CreatePseudoConsole");
  CloseHandle(input.read);
  CloseHandle(output.write);

  const bytes = [0];
  InitializeProcThreadAttributeList(null, 1, 0, bytes);
  const attr = Buffer.alloc(Number(bytes[0]));
  if (!InitializeProcThreadAttributeList(attr, 1, 0, bytes)) fail("InitializeProcThreadAttributeList");
  if (!UpdateProcThreadAttribute(attr, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hpc[0], 8, null, null)) {
    const err = GetLastError();
    DeleteProcThreadAttributeList(attr);
    throw new Error("UpdateProcThreadAttribute failed, win32 " + err);
  }

  const si = {
    StartupInfo: {
      cb: koffi.sizeof(STARTUPINFOEXW),
      dwFlags: STARTF_USESTDHANDLES,
      hStdInput: null,
      hStdOutput: null,
      hStdError: null,
    },
    lpAttributeList: attr,
  };
  const piBuf = Buffer.alloc(koffi.sizeof(PROCESS_INFORMATION));
  const ok = CreateProcessW(
    null,
    Buffer.from(command + "\0", "utf16le"),
    null,
    null,
    false,
    EXTENDED_STARTUPINFO_PRESENT | (env ? CREATE_UNICODE_ENVIRONMENT : 0),
    env ? Buffer.from(env.join("\0") + "\0\0", "utf16le") : null,
    cwd ? Buffer.from(cwd + "\0", "utf16le") : null,
    si,
    piBuf
  );
  DeleteProcThreadAttributeList(attr);
  if (!ok) {
    const err = GetLastError();
    ClosePseudoConsole(hpc[0]);
    CloseHandle(input.write);
    CloseHandle(output.read);
    throw new Error("CreateProcessW failed, win32 " + err);
  }
  const pi = koffi.decode(piBuf, PROCESS_INFORMATION);
  CloseHandle(pi.hThread);

  const scratch = Buffer.alloc(65536);
  let finished = false;
  function finish(code) {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    try { CloseHandle(output.read); } catch { /* already closed */ }
    try { CloseHandle(pi.hProcess); } catch { /* already closed */ }
    if (onExit) onExit(code);
  }
  function close() {
    try { ClosePseudoConsole(hpc[0]); } catch { /* already closed */ }
    try { CloseHandle(input.write); } catch { /* already closed */ }
  }
  function drain() {
    while (true) {
      const avail = [0];
      const ignored = [0];
      if (!PeekNamedPipe(output.read, scratch, 0, ignored, avail, ignored) || !avail[0]) break;
      const n = [0];
      const size = Math.min(avail[0], scratch.length);
      if (!ReadFile(output.read, scratch, size, n, null) || !n[0]) break;
      onData(Buffer.from(scratch.subarray(0, n[0])));
    }
  }
  function pump() {
    if (finished) return;
    drain();
    const code = [STILL_ACTIVE];
    if (GetExitCodeProcess(pi.hProcess, code) && code[0] !== STILL_ACTIVE) {
      drain();
      close();
      finish(code[0]);
    }
  }
  const timer = setInterval(pump, 15);

  return {
    pid: pi.dwProcessId,
    write(data) { if (!finished) writeHandle(input.write, data); },
    resize(nextCols, nextRows) {
      if (!finished) hr(ResizePseudoConsole(hpc[0], { X: nextCols, Y: nextRows }), "ResizePseudoConsole");
    },
    close() { close(); finish(0); },
  };
}

const CreateProcessWSimple = kernel32.func(
  "bool __stdcall CreateProcessW(void *app, void *cmd, void *pa, void *ta, bool inherit, uint32 flags, void *env, void *cwd, STARTUPINFOW *si, PROCESS_INFORMATION *pi)"
);
const CREATE_NO_WINDOW = 0x08000000;

function envBlock(extra) {
  const env = { ...process.env, ...extra };
  return Buffer.from(Object.entries(env).map(([key, value]) => key + "=" + value).join("\0") + "\0\0", "utf16le");
}

function spawnPipes({ command, cwd, env, onData, onExit }) {
  const io = makePipe();
  const err = makePipe();
  for (const handle of [io.inputRead, io.outputWrite, err.outputWrite]) {
    if (!SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) fail("SetHandleInformation");
  }
  for (const handle of [io.inputWrite, io.outputRead, err.outputRead]) SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);

  const si = {
    cb: koffi.sizeof(STARTUPINFOW),
    dwFlags: STARTF_USESTDHANDLES,
    hStdInput: io.inputRead,
    hStdOutput: io.outputWrite,
    hStdError: err.outputWrite,
  };
  const piBuf = Buffer.alloc(koffi.sizeof(PROCESS_INFORMATION));
  const ok = CreateProcessWSimple(
    null,
    Buffer.from(command + "\0", "utf16le"),
    null,
    null,
    true,
    CREATE_NO_WINDOW | (env ? CREATE_UNICODE_ENVIRONMENT : 0),
    env ? envBlock(env) : null,
    cwd ? Buffer.from(cwd + "\0", "utf16le") : null,
    si,
    piBuf
  );
  CloseHandle(io.inputRead);
  CloseHandle(io.outputWrite);
  CloseHandle(err.inputRead);
  CloseHandle(err.outputWrite);
  CloseHandle(err.inputWrite);
  if (!ok) {
    const winerr = GetLastError();
    CloseHandle(io.inputWrite);
    CloseHandle(io.outputRead);
    CloseHandle(err.outputRead);
    throw new Error("CreateProcessW failed, win32 " + winerr);
  }
  const pi = koffi.decode(piBuf, PROCESS_INFORMATION);
  CloseHandle(pi.hThread);

  const scratch = Buffer.alloc(65536);
  let finished = false;
  function drain(handle) {
    while (true) {
      const avail = [0];
      const ignored = [0];
      if (!PeekNamedPipe(handle, scratch, 0, ignored, avail, ignored) || !avail[0]) break;
      const n = [0];
      const size = Math.min(avail[0], scratch.length);
      if (!ReadFile(handle, scratch, size, n, null) || !n[0]) break;
      onData(Buffer.from(scratch.subarray(0, n[0])));
    }
  }
  function finish(code) {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    for (const handle of [io.outputRead, err.outputRead, io.inputWrite, pi.hProcess]) {
      try { CloseHandle(handle); } catch { /* already closed */ }
    }
    if (onExit) onExit(code);
  }
  function pump() {
    if (finished) return;
    drain(io.outputRead);
    drain(err.outputRead);
    const code = [STILL_ACTIVE];
    if (GetExitCodeProcess(pi.hProcess, code) && code[0] !== STILL_ACTIVE) finish(code[0]);
  }
  const timer = setInterval(pump, 15);
  return {
    pid: pi.dwProcessId,
    write(data) { if (!finished) writeHandle(io.inputWrite, data); },
    resize() {},
    close() { finish(0); },
  };
}

module.exports = { spawnPty, spawnPipes, STARTUPINFOW, STARTUPINFOEXW };
