"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate, looksLikeMath } = require("../src/calc");
const bot = require("../src/bot");

const ctx = { userName: "Favour", users: ["Favour", "Tobi"], random: () => 0 };

test("calculator follows normal operator precedence", () => {
  assert.equal(evaluate("2 + 3 * 4"), 14);
  assert.equal(evaluate("(2 + 3) * 4"), 20);
  assert.equal(evaluate("-2^2"), -4);
  assert.equal(evaluate("2^3^2"), 512);
  assert.equal(evaluate("2^-1"), 0.5);
  assert.equal(evaluate("0.1 + 0.2"), 0.3);
  assert.equal(evaluate("12 x 3"), 36);
  assert.equal(evaluate("10 % 4"), 2);
});

test("calculator rejects bad input instead of running it", () => {
  assert.throws(() => evaluate("1 / 0"), /divide by zero/);
  assert.throws(() => evaluate("2 +"), /ends too early/);
  assert.throws(() => evaluate("(1 + 2"), /closing bracket/);
  assert.throws(() => evaluate("process.exit()"), /don't understand/);
  assert.throws(() => evaluate("1..2"), /valid number/);
});

test("looksLikeMath only accepts arithmetic", () => {
  assert.equal(looksLikeMath("12 * (3 + 4)"), true);
  assert.equal(looksLikeMath("42"), false);
  assert.equal(looksLikeMath("what is tcp"), false);
});

test("bot notices @ada and @bot mentions", () => {
  assert.equal(bot.isMentioned("@ada hello"), true);
  assert.equal(bot.isMentioned("hey @Bot what's up"), true);
  assert.equal(bot.isMentioned("email me at me@ada.com"), false);
  assert.equal(bot.isMentioned("just chatting"), false);
});

test("bot answers networking questions", () => {
  assert.match(bot.reply("@ada what is TCP?", ctx), /three-way handshake/);
  assert.match(bot.reply("@ada TCP vs UDP", ctx), /TCP vs UDP/);
  assert.match(bot.reply("@ada explain websockets", ctx), /101 Switching Protocols/);
  assert.match(bot.reply("@ada what happens in the handshake", ctx), /SYN, SYN-ACK, ACK/);
  assert.match(bot.reply("@ada what is a port", ctx), /16-bit/);
  assert.match(bot.reply("@ada what is a socket", ctx), /four values/);
});

test("bot does maths from plain questions", () => {
  assert.equal(bot.reply("@ada what is 6 * 7?", ctx), "6 * 7 = 42");
  assert.equal(bot.reply("@ada 100 / 8", ctx), "100 / 8 = 12.5");
  assert.equal(bot.reply("@ada what is 5 / 0", ctx), "You can't divide by zero.");
});

test("bot handles small talk and unknown questions", () => {
  assert.match(bot.reply("@ada hello", ctx), /Hello Favour/);
  assert.match(bot.reply("@ada how far", ctx), /I dey o, Favour/);
  assert.match(bot.reply("@ada", ctx), /Ask me something/);
  assert.match(bot.reply("@ada who is online", ctx), /Online now \(2\): Favour, Tobi/);
  assert.match(bot.reply("@ada what is the capital of Peru", ctx), /not sure/);
});

test("slash commands", () => {
  assert.match(bot.command("/help", ctx).reply, /\/calc/);
  assert.equal(bot.command("/calc 2 + 2", ctx).reply, "2 + 2 = 4");
  assert.match(bot.command("/roll", ctx).reply, /rolled a 1 \(1 to 6\)/);
  assert.match(bot.command("/roll 1", ctx).reply, /from 2 to 1000/);
  assert.equal(bot.command("/flip", ctx).reply, "🪙 Heads.");
  assert.deepEqual(bot.command("/nick  Tobi Ade ", ctx), { action: "nick", name: "Tobi Ade" });
  assert.match(bot.command("/time", ctx).reply, /Africa\/Lagos/);
  assert.match(bot.command("/dance", ctx).reply, /don't know the command "\/dance"/);
});
