"use strict";

// Message framing for the raw TCP interface.
//
// TCP delivers a stream of bytes, not messages. One `data` event can hold
// half a message, exactly one message, or several messages at once, and a
// multi-byte UTF-8 character can even be cut in two between reads. So the
// protocol needs a rule for where each message ends.
//
// The rule here is newline-delimited JSON (NDJSON): every message is one
// JSON object followed by "\n". JSON.stringify never puts a raw newline
// inside its output (a newline in a string becomes the two characters \n),
// so the only real newline is the one that ends the message.
//
// LineDecoder keeps the bytes that haven't formed a complete line yet and
// hands back only finished lines.

const { StringDecoder } = require("string_decoder");

class FrameTooLargeError extends Error {
  constructor(limit) {
    super(`Message is bigger than ${limit} bytes without a newline.`);
    this.name = "FrameTooLargeError";
  }
}

class LineDecoder {
  constructor({ maxLineBytes = 4096 } = {}) {
    this.maxLineBytes = maxLineBytes;
    this.utf8 = new StringDecoder("utf8"); // holds back half-received characters
    this.pending = ""; // text after the last newline seen so far
  }

  // Feed in one chunk exactly as it came from socket.on("data").
  // Returns the complete lines it finished (possibly none, possibly several).
  push(chunk) {
    this.pending += typeof chunk === "string" ? chunk : this.utf8.write(chunk);

    const lines = [];
    let newline = this.pending.indexOf("\n");
    while (newline !== -1) {
      const line = this.pending.slice(0, newline).replace(/\r$/, ""); // tolerate \r\n from telnet/netcat
      this.pending = this.pending.slice(newline + 1);
      if (Buffer.byteLength(line) > this.maxLineBytes) throw new FrameTooLargeError(this.maxLineBytes);
      if (line.trim() !== "") lines.push(line);
      newline = this.pending.indexOf("\n");
    }

    if (Buffer.byteLength(this.pending) > this.maxLineBytes) throw new FrameTooLargeError(this.maxLineBytes);
    return lines;
  }

  // Bytes still waiting for their newline (useful for debugging and tests).
  get bufferedBytes() {
    return Buffer.byteLength(this.pending);
  }
}

// Turns an object into one frame: JSON text plus the terminating newline.
function encodeFrame(message) {
  return `${typeof message === "string" ? message : JSON.stringify(message)}\n`;
}

module.exports = { LineDecoder, FrameTooLargeError, encodeFrame };
