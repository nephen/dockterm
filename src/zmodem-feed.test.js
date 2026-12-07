const assert = require("assert");
const Zmodem = require("zmodem.js");
const { feedZmodem } = require("./zmodem-feed");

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

const stripped = Buffer.from(header.filter((b) => b !== 0x18));
const restored = capture(Buffer.concat([Buffer.from("sz access.conf\r\n"), stripped, Buffer.from("next")]));
assert.strictEqual(restored.detected && restored.detected.type, "receive");
assert.ok(restored.sent.length > 8);

const replacement = Buffer.concat([Buffer.from([0xef, 0xbf, 0xbd]), stripped.subarray(1)]);
const replaced = capture(Buffer.concat([Buffer.from("sz\r\n"), replacement, Buffer.from("next")]));
assert.strictEqual(replaced.detected && replaced.detected.type, "receive");
assert.ok(replaced.sent.length > 8);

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

console.log("zmodem-feed.test.js ok");
