const assert = require("assert");
const Zmodem = require("zmodem.js");
const { feedZmodem, toleratePingZRPOS } = require("./zmodem-feed");

function capture(chunk) {
  const sent = [];
  let detected = null;
  const sentry = new Zmodem.Sentry({
    to_terminal() {},
    sender(octets) { sent.push(...octets); },
    on_detect(detection) {
      detected = detection.confirm();
      detected.start();
    },
    on_retract() {},
  });
  const state = { tail: Buffer.alloc(0) };
  feedZmodem(sentry, chunk, state);
  return { sent, detected, tail: state.tail };
}

const header = Buffer.from(Zmodem.Header.build("ZRQINIT").to_hex());
const together = Buffer.concat([Buffer.from("sz access.conf\r\n"), header, Buffer.from("next")]);
const hit = capture(together);
assert.strictEqual(hit.detected && hit.detected.type, "receive");
assert.ok(hit.sent.length > 8);

const split = { tail: Buffer.alloc(0) };
let saw = null;
const sentry = new Zmodem.Sentry({
  to_terminal() {},
  sender() {},
  on_detect(detection) { saw = detection.confirm(); saw.start(); },
  on_retract() {},
});
feedZmodem(sentry, header.subarray(0, 8), split);
assert.strictEqual(saw, null);
assert.ok(split.tail.length > 0);
feedZmodem(sentry, Buffer.concat([header.subarray(8), Buffer.from("next")]), split);
assert.strictEqual(saw && saw.type, "receive");

const plain = capture(Buffer.from("root@nas:~# "));
assert.strictEqual(plain.detected, null);
assert.strictEqual(plain.tail.length, 0);

const ZFIN = Buffer.from(Zmodem.Header.build("ZFIN").to_hex());
const prompt = Buffer.from("\x1b[?2004hroot@nas:~# ");
let ended = false;
const finishing = new Zmodem.Sentry({
  to_terminal() {},
  sender() {},
  on_detect(detection) {
    const zsession = detection.confirm();
    zsession.on("session_end", () => { ended = true; });
    zsession.start();
  },
  on_retract() {},
});
const finishState = { tail: Buffer.alloc(0) };
feedZmodem(finishing, Buffer.concat([header, ZFIN, prompt]), finishState);
assert.strictEqual(ended, true);
assert.strictEqual(finishing.get_confirmed_session(), null);

// toleratePingZRPOS：未注册处理器的 ZRPOS ping 要忽略（含 handler 为 null 的选文件弹窗阶段），
// 其它未注册 header 照抛，已注册 ZRPOS 的（首个=接受文件、传输中=re-arm）走原处理器不吞。
{
  const mkFake = (handler) => ({
    _next_header_handler: handler,
    _consume_header(hdr) {
      const h = this._next_header_handler && this._next_header_handler[hdr.NAME];
      if (!h) throw new Error("Unhandled header: " + hdr.NAME);
      h.call(this, hdr);
    },
  });
  const seen = [];
  const waiting = mkFake({ ZRINIT() { seen.push("ZRINIT"); } });
  toleratePingZRPOS(waiting);
  waiting._consume_header({ NAME: "ZRPOS" });
  assert.deepStrictEqual(seen, [], "ping ZRPOS 不应触发任何处理器");
  waiting._consume_header({ NAME: "ZRINIT" });
  assert.deepStrictEqual(seen, ["ZRINIT"], "正常 header 要照常处理");
  assert.throws(() => waiting._consume_header({ NAME: "ZSKIP" }), /Unhandled/, "其它未注册 header 照抛");
  const nullState = mkFake(null);
  toleratePingZRPOS(nullState);
  nullState._consume_header({ NAME: "ZRPOS" }); // 弹窗阶段 handler=null，也不能抛
  const registered = mkFake({ ZRPOS() { seen.push("ZRPOS"); } });
  toleratePingZRPOS(registered);
  registered._consume_header({ NAME: "ZRPOS" });
  assert.deepStrictEqual(seen, ["ZRINIT", "ZRPOS"], "已注册的 ZRPOS 必须走原处理器");
}

// 端到端回归：大文件 payload 里天然含裸 `**B`(2a 2a 42) 时，管道流不得被改写。
// 曾有 ConPTY 修复逻辑往 payload 插 0x18，导致 CRC 损坏、接收端少计数，最后 ZEOF offset mismatch。
const e2e = async () => {
  const SIZE = 4 * 1024 * 1024;
  const payload = Buffer.alloc(SIZE);
  for (let i = 0; i < SIZE; i++) payload[i] = (i * 7 + 13) & 0xff;
  for (const at of [1 << 20, 2 << 20, 3 << 20]) payload.set(Buffer.from([0x2a, 0x2a, 0x42]), at);

  let received = 0, err = null, ended = false;
  const toSenderQ = [], toReceiverQ = [];
  let sendSession = null;
  const e2eState = { tail: Buffer.alloc(0) };
  const e2eSentry = new Zmodem.Sentry({
    to_terminal() {},
    sender(octets) { toSenderQ.push(Buffer.from(octets)); },
    on_retract() {},
    on_detect(detection) {
      const zs = detection.confirm();
      zs.on("offer", (offer) => { offer.accept({ on_input: (oct) => { received += oct.length; } }); });
      zs.on("session_end", () => { ended = true; });
      zs.start();
    },
  });
  const pump = async () => {
    for (let i = 0; i < 100000; i++) {
      let work = false;
      while (toReceiverQ.length) {
        work = true;
        try { feedZmodem(e2eSentry, toReceiverQ.shift(), e2eState); } catch (e) { if (!err) err = e; }
      }
      while (toSenderQ.length) {
        work = true;
        try { sendSession.consume([...toSenderQ.shift()]); } catch (e) { if (!err) err = e; }
      }
      if (!work) return;
      await new Promise((r) => setImmediate(r));
    }
  };
  feedZmodem(e2eSentry, Buffer.from(Zmodem.Header.build("ZRQINIT").to_hex()), e2eState);
  sendSession = Zmodem.Session.parse([...toSenderQ.shift()]);
  sendSession.set_sender((octets) => toReceiverQ.push(Buffer.from(octets)));
  await pump();
  const offerP = sendSession.send_offer({ name: "big.bin", size: SIZE, mode: 0o644, files_remaining: 1, bytes_remaining: SIZE });
  await pump();
  const xfer = await offerP;
  for (let off = 0; off < SIZE; off += 64 * 1024) {
    xfer.send(payload.subarray(off, Math.min(SIZE, off + 64 * 1024)));
    await pump();
  }
  xfer.end();
  await pump();
  sendSession.close();
  await pump();
  assert.strictEqual(err, null, "传输不应出错: " + (err && (err.message || err)));
  assert.strictEqual(received, SIZE, "接收端计数必须等于文件大小");
  assert.strictEqual(ended, true, "会话应正常结束");
};

// 挂死保护：promise 不落定时事件循环排空会让进程静默退出 0，断言根本没跑
const watchdog = setTimeout(() => { console.error("e2e 超时未完成"); process.exit(1); }, 60000);
e2e().then(
  () => { clearTimeout(watchdog); console.log("zmodem-feed.test.js ok"); },
  (e) => { console.error(e); process.exit(1); }
);
