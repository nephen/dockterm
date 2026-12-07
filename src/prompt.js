// Login/sudo prompt detection for autofill. The tail is untrusted terminal text.

function stripAnsi(s) {
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/\x1b./g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function lastLine(text) {
  const lines = text.split("\n");
  return lines[lines.length - 1] || "";
}

function shellPrompt(tail) {
  return /[#$>]\s*$/.test(lastLine(tail));
}

function classifyPrompt(tail) {
  const line = lastLine(tail).trimEnd();
  if (!line) return null;
  if (/(?:\[sudo\]|\bsudo\b)[^\n]{0,80}(?:password|密码)/i.test(line) && /[:：]\s*$/.test(line)) return "sudo";
  if (/(?:password|密码)\s*[:：]\s*$/i.test(line)) return "login";
  return null;
}

class FillController {
  constructor() {
    this.tail = "";
    this.sent = null;
    this.hold = false;
  }

  currentKind() {
    if (this.hold) return null;
    return classifyPrompt(this.tail);
  }

  push(chunk) {
    this.tail = (this.tail + stripAnsi(chunk)).slice(-800);
    const actions = [];
    const rejected = /permission denied|sorry, try again/i.test(this.tail);
    if (rejected && this.sent) {
      const kind = this.sent;
      this.sent = null;
      this.hold = true;
      this.tail = this.tail
        .replace(/permission denied[^\n]*/gi, "")
        .replace(/sorry, try again\.?/gi, "");
      actions.push({ type: "reject", kind });
    }
    const kind = classifyPrompt(this.tail);
    if (!kind) {
      this.hold = false;
      this.sent = null;
      return actions;
    }
    if (this.hold) {
      actions.push({ type: "capture", kind });
      return actions;
    }
    if (this.sent === kind) return actions;
    actions.push({ type: "prompt", kind });
    return actions;
  }

  markSent(kind) {
    this.sent = kind;
  }
}

function consumeTypedSecret(state, data) {
  let buf = state.buf;
  for (const ch of data) {
    if (ch === "\r" || ch === "\n") {
      const secret = buf;
      return { done: true, secret, buf: "", abort: false };
    }
    if (ch === "\u007f" || ch === "\b") {
      buf = buf.slice(0, -1);
      continue;
    }
    if (ch === "\u0003") return { done: true, secret: "", buf: "", abort: true };
    if (ch < " " || ch === "\u001b") return { done: true, secret: "", buf: "", abort: true };
    buf += ch;
  }
  return { done: false, secret: "", buf, abort: false };
}

module.exports = { stripAnsi, classifyPrompt, shellPrompt, FillController, consumeTypedSecret };
