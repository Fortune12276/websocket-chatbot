"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { LineDecoder, FrameTooLargeError, encodeFrame } = require("../src/framing");

test("one message split across three reads comes out once, whole", () => {
  const decoder = new LineDecoder();
  const frame = Buffer.from(encodeFrame({ type: "message", text: "hello" }));
  assert.deepEqual(decoder.push(frame.subarray(0, 5)), []);
  assert.deepEqual(decoder.push(frame.subarray(5, 20)), []);
  assert.equal(decoder.bufferedBytes, 20);
  assert.deepEqual(decoder.push(frame.subarray(20)), ['{"type":"message","text":"hello"}']);
  assert.equal(decoder.bufferedBytes, 0);
});

test("two messages combined in one read come out as two", () => {
  const decoder = new LineDecoder();
  const chunk = Buffer.from(encodeFrame({ n: 1 }) + encodeFrame({ n: 2 }));
  assert.deepEqual(decoder.push(chunk), ['{"n":1}', '{"n":2}']);
});

test("a read can end one message and start the next", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push(Buffer.from('{"n":1}\n{"n"')), ['{"n":1}']);
  assert.deepEqual(decoder.push(Buffer.from(':2}\n')), ['{"n":2}']);
});

test("a multi-byte UTF-8 character split between reads is rebuilt correctly", () => {
  const decoder = new LineDecoder();
  const bytes = Buffer.from(encodeFrame({ text: "₦500 Ẹ káàbọ̀" }), "utf8");
  const cut = bytes.indexOf(Buffer.from("₦")) + 1; // inside the 3-byte ₦
  assert.deepEqual(decoder.push(bytes.subarray(0, cut)), []);
  const [line] = decoder.push(bytes.subarray(cut));
  assert.equal(JSON.parse(line).text, "₦500 Ẹ káàbọ̀");
});

test("byte-by-byte delivery still gives exactly one message", () => {
  const decoder = new LineDecoder();
  const bytes = Buffer.from(encodeFrame({ type: "message", text: "slow network" }));
  const out = [];
  for (const byte of bytes) out.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(out, ['{"type":"message","text":"slow network"}']);
});

test("newlines inside the text don't break framing because JSON escapes them", () => {
  const decoder = new LineDecoder();
  const frame = encodeFrame({ text: "line one\nline two" });
  assert.equal(frame.split("\n").length, 2); // only the terminating newline is real
  const [line] = decoder.push(Buffer.from(frame));
  assert.equal(JSON.parse(line).text, "line one\nline two");
});

test("CRLF line endings and blank lines are tolerated", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push(Buffer.from('{"n":1}\r\n\r\n{"n":2}\n')), ['{"n":1}', '{"n":2}']);
});

test("a line longer than the limit is refused", () => {
  const decoder = new LineDecoder({ maxLineBytes: 100 });
  assert.throws(() => decoder.push(Buffer.from("x".repeat(150))), FrameTooLargeError);
  const decoder2 = new LineDecoder({ maxLineBytes: 100 });
  assert.throws(() => decoder2.push(Buffer.from(`${"y".repeat(150)}\n`)), FrameTooLargeError);
});
