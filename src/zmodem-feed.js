const Zmodem = require("zmodem.js");
const ZFIN = Buffer.from(Zmodem.Header.build("ZFIN").to_hex()).subarray(0, 18);
const HEADER = Buffer.from([0x2a, 0x2a, 0x18, 0x42]); // **<CAN>B
const PREFIX = [0x2a, 0x2a];

function heldSuffix(bytes) {
  const n = Math.min(PREFIX.length, bytes.length);
  for (let k = n; k >= 1; k--) {
    let ok = true;
    for (let i = 0; i < k; i++) if (bytes[bytes.length - k + i] !== PREFIX[i]) ok = false;
    if (ok) return k;
  }
  return 0;
}

function headerEnd(bytes, at) {
  const limit = Math.min(bytes.length, at + 24);
  for (let i = at + 4; i < limit; i++) {
    if (bytes[i] === 0x0a || bytes[i] === 0x8a) {
      let next = i + 1;
      if (bytes[next] === 0x11) next++;
      return next;
    }
  }
  return -1;
}

// zmodem.js only accepts a session when the chunk ends on the hex header.
// sz often delivers that header with the echoed command or the next packet.
// ZMODEM 只跑在 ssh 命名管道上（字节保真），流里出现裸 `**B` 是二进制 payload 本身，
// 绝不能按 ConPTY 损坏去「修复」——曾因此往 payload 里插 0x18，大文件必 CRC 损坏、ZEOF offset mismatch。
function feedZmodem(sentry, chunk, state) {
  const bytes = state.tail?.length ? Buffer.concat([state.tail, chunk]) : Buffer.from(chunk);
  state.tail = Buffer.alloc(0);
  let off = 0;
  while (off < bytes.length) {
    const session = sentry.get_confirmed_session();
    if (session) {
      const rest = bytes.subarray(off);
      const zfinAt = rest.indexOf(ZFIN);
      if (zfinAt >= 0) {
        let end = -1;
        for (let i = zfinAt + ZFIN.length; i < Math.min(rest.length, zfinAt + ZFIN.length + 4); i++) {
          if (rest[i] === 0x0a || rest[i] === 0x8a) { end = i + 1; break; }
        }
        const tail = end < 0 ? Buffer.alloc(0) : rest.subarray(end);
        if (!(tail[0] === 79 && tail[1] === 79)) {
          sentry.consume(Uint8Array.from(end < 0 ? rest : rest.subarray(0, end)));
          const live = sentry.get_confirmed_session();
          if (live && live._got_ZFIN) {
            live._bytes_after_OO = Array.from(tail);
            live._on_session_end();
            sentry._zsession = null;
          }
          if (tail.length) sentry.consume(Uint8Array.from(tail));
          return;
        }
      }
      sentry.consume(Uint8Array.from(rest));
      return;
    }
    const at = bytes.indexOf(HEADER, off);
    if (at < 0) {
      const hold = heldSuffix(bytes.subarray(off));
      const end = bytes.length - hold;
      if (end > off) sentry.consume(Uint8Array.from(bytes.subarray(off, end)));
      if (hold) state.tail = Buffer.from(bytes.subarray(end));
      return;
    }
    if (at > off) sentry.consume(Uint8Array.from(bytes.subarray(off, at)));
    const next = headerEnd(bytes, at);
    if (next < 0) {
      state.tail = Buffer.from(bytes.subarray(at));
      return;
    }
    const header = Buffer.from(bytes.subarray(at, next));
    for (let i = 0; i < header.length; i++) if (header[i] === 0x0a) header[i] = 0x8a;
    sentry.consume(Array.from(header));
    if (!sentry.get_confirmed_session()) {
      state.tail = Buffer.from(bytes.subarray(at));
      return;
    }
    off = next;
  }
}

module.exports = { feedZmodem };
