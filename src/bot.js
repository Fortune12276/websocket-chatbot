"use strict";

// Ada, the chat room's bot. She's rule-based: each message is checked against
// a list of patterns and the first match decides the answer. No AI model and
// no external API, so she works offline and replies instantly.

const { evaluate, looksLikeMath } = require("./calc");

const BOT = Object.freeze({ id: "bot", name: "Ada", isBot: true });
const TIMEZONE = process.env.BOT_TIMEZONE || "Africa/Lagos";
const CREATOR = process.env.BOT_CREATOR || "Eze Favour";

const HELP_TEXT = [
  "Here's what I can do:",
  "• Mention me in the chat, e.g. \"@ada what is TCP?\" (everyone sees my answer)",
  "• /help: show this list",
  "• /users: see who's online",
  "• /time: the current date and time",
  "• /calc 12 * (3 + 4): do some maths",
  "• /joke: a networking joke",
  "• /roll [sides] and /flip: dice and coins",
  "• /nick NewName: change your display name",
  "• /about: what I am and how I work",
  "• /clear: clear your screen",
  "Replies to slash commands are private. Only you see them.",
].join("\n");

const ABOUT_TEXT =
  "I'm Ada, a rule-based chatbot that runs inside the chat server itself. " +
  "Your browser keeps one WebSocket connection open to the server, and that connection rides on a single TCP connection. " +
  "When you mention me or use a slash command, the server runs my rules and sends the answer back down the same connection. " +
  "There's no AI model behind me, just pattern matching.";

const JOKES = [
  "I'd tell you a UDP joke, but you might not get it.",
  "I tried telling a TCP joke. I kept repeating it until you acknowledged it.",
  "A WebSocket walks into a bar. The bartender says, \"You again? You never left.\"",
  "There are 10 kinds of people: those who understand binary and those who don't.",
  "What did the server say after the handshake? \"Let's keep this connection open.\"",
  "Why was the HTTP request so tired? It kept asking \"anything new?\" every second. Should have used WebSockets.",
];

// Networking topics. Order matters: the first matching pattern wins, so the
// more specific ones (like "tcp vs udp") come before the general ones.
const TOPICS = [
  {
    pattern: /\btcp\b.*\budp\b|\budp\b.*\btcp\b/i,
    answer:
      "TCP vs UDP in one breath: TCP sets up a connection first (three-way handshake), numbers every byte, " +
      "resends anything lost and delivers it in order. UDP skips all of that and just fires off datagrams, which is faster " +
      "but means packets can be lost, duplicated or arrive out of order. Chat needs every message in the right order, so this app uses TCP.",
  },
  {
    pattern: /\bhand ?shakes?\b/i,
    answer:
      "Two handshakes happen when you open this chat. First TCP does SYN, SYN-ACK, ACK to open the connection. " +
      "Then your browser sends a normal HTTP request with \"Upgrade: websocket\", the server replies \"101 Switching Protocols\", " +
      "and from then on the same TCP connection carries WebSocket frames in both directions.",
  },
  {
    pattern: /\bweb ?sockets?\b/i,
    answer:
      "A WebSocket is a long-lived, two-way connection between a browser and a server. It starts as an HTTP request that asks to upgrade, " +
      "the server answers 101 Switching Protocols, and after that either side can send a message whenever it wants. " +
      "No polling, no new request per message. That's how your messages show up on everyone's screen instantly.",
  },
  {
    pattern: /\btcp\b/i,
    answer:
      "TCP (Transmission Control Protocol) is connection-oriented. It opens with a three-way handshake, gives every byte a sequence number, " +
      "waits for acknowledgements, resends lost segments and slows down when the network is congested. " +
      "WebSockets run on top of TCP, which is why messages in this chat never arrive out of order.",
  },
  {
    pattern: /\budp\b/i,
    answer:
      "UDP (User Datagram Protocol) is connectionless. There's no handshake, no acknowledgements and no retransmission: each datagram is on its own. " +
      "That makes it light and fast, so it's used for DNS, online games, voice and video calls. A chat app on UDP would have to rebuild ordering and reliability itself.",
  },
  {
    pattern: /\b(polling|long[- ]polling|http)\b/i,
    answer:
      "With plain HTTP the browser has to keep asking the server \"anything new?\" (polling), and every request carries headers and often a new connection. " +
      "A WebSocket opens once and stays open, so the server can push a message the moment it arrives, with only a few bytes of framing per message.",
  },
  {
    pattern: /\bports?\b/i,
    answer:
      "A port is a 16-bit number (0 to 65535) that tells the operating system which program should get the data. " +
      "On the live server, Nginx listens on port 80 and forwards to the Node.js app on port 3000, and terminal clients connect straight to port 5000. Your side of the connection uses a random high \"ephemeral\" port.",
  },
  {
    pattern: /\bsockets?\b/i,
    answer:
      "A socket is one end of a network connection: an IP address plus a port. A TCP connection is identified by four values, " +
      "client IP, client port, server IP and server port, which is how one server port can talk to many users at the same time.",
  },
];

function pick(list, random = Math.random) {
  return list[Math.floor(random() * list.length) % list.length];
}

function timeReply(ctx = {}) {
  const now = ctx.now ? ctx.now() : new Date();
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
  return `It's ${formatted} (${TIMEZONE}).`;
}

function calcReply(expression) {
  try {
    return `${expression.trim()} = ${evaluate(expression)}`;
  } catch (err) {
    return err.message;
  }
}

function usersReply(ctx = {}) {
  const names = ctx.users || [];
  if (names.length === 0) return "Nobody else is here yet.";
  return `Online now (${names.length}): ${names.join(", ")}, plus me.`;
}

// Small talk, checked after the networking topics.
const SMALL_TALK = [
  { pattern: /\b(help|what can you do|commands?)\b/i, answer: () => HELP_TEXT },
  { pattern: /\bwho (made|built|created|programmed) you\b/i, answer: () => `${CREATOR} built me for a WebSocket networking assignment.` },
  { pattern: /\b(who|what) are you\b|\byour name\b/i, answer: () => ABOUT_TEXT },
  { pattern: /\b(time|date|what day)\b/i, answer: timeReply },
  { pattern: /\b(joke|funny|make me laugh)\b/i, answer: (ctx) => pick(JOKES, ctx.random) },
  { pattern: /\bwho('s| is) (online|here)\b/i, answer: usersReply },
  { pattern: /\bweather\b/i, answer: () => "I can't check the weather. I don't have internet access, only this chat room." },
  { pattern: /\bhow far\b/i, answer: (ctx) => `I dey o, ${ctx.userName || "my friend"}! Wetin you wan know?` },
  { pattern: /\bhow are you\b|\bhow('s| is) it going\b/i, answer: (ctx) => `I'm running fine, ${ctx.userName || "friend"}. Zero dropped packets today. How can I help?` },
  { pattern: /^(hi|hello|hey|hiya|howdy|yo|good (morning|afternoon|evening))\b/i, answer: (ctx) => `Hello ${ctx.userName || "there"}! Ask me about TCP, UDP, ports or WebSockets, or type /help.` },
  { pattern: /\b(thanks|thank you|thx|nice one)\b/i, answer: () => "Anytime!" },
  { pattern: /\b(bye|goodbye|see you|later)\b/i, answer: (ctx) => `Bye ${ctx.userName || ""}! Your connection will close cleanly when you leave.`.replace(" !", "!") },
];

const MENTION = /(^|\s)@(ada|bot)\b/i;

function isMentioned(text) {
  return MENTION.test(text);
}

function stripMention(text) {
  return text.replace(/(^|\s)@(ada|bot)\b[,:]?/gi, " ").trim();
}

// Reply to a message that mentioned the bot.
function reply(rawText, ctx = {}) {
  const text = stripMention(rawText);
  if (!text) return `Yes, ${ctx.userName || "there"}? Ask me something, or type /help.`;

  const question = text.match(/^(?:what(?:'s| is)|calculate|calc|compute|solve)\s+(.+?)\s*\??$/i);
  if (question && looksLikeMath(question[1])) return calcReply(question[1]);
  if (looksLikeMath(text.replace(/\?$/, ""))) return calcReply(text.replace(/\?$/, ""));

  for (const topic of TOPICS) {
    if (topic.pattern.test(text)) return topic.answer;
  }
  for (const rule of SMALL_TALK) {
    if (rule.pattern.test(text)) return rule.answer(ctx);
  }

  return (
    "I'm not sure about that one. I know about TCP, UDP, ports, sockets, handshakes and WebSockets, " +
    "and I can do maths and tell jokes. Try \"@ada what is a socket?\" or type /help."
  );
}

// Handle a slash command. Returns either { reply } or an { action } that the
// chat room has to carry out (like renaming a user).
function command(rawText, ctx = {}) {
  const [name = "", ...rest] = rawText.trim().slice(1).split(/\s+/);
  const arg = rest.join(" ").trim();
  const random = ctx.random || Math.random;

  switch (name.toLowerCase()) {
    case "help":
      return { reply: HELP_TEXT };
    case "about":
      return { reply: ABOUT_TEXT };
    case "users":
    case "who":
      return { reply: usersReply(ctx) };
    case "time":
    case "date":
      return { reply: timeReply(ctx) };
    case "calc":
      return { reply: arg ? calcReply(arg) : "Usage: /calc 12 * (3 + 4)" };
    case "joke":
      return { reply: pick(JOKES, random) };
    case "roll": {
      const sides = arg ? Number(arg) : 6;
      if (!Number.isInteger(sides) || sides < 2 || sides > 1000) {
        return { reply: "Give me a number of sides from 2 to 1000, like /roll 20." };
      }
      return { reply: `🎲 You rolled a ${1 + Math.floor(random() * sides)} (1 to ${sides}).` };
    }
    case "flip":
      return { reply: random() < 0.5 ? "🪙 Heads." : "🪙 Tails." };
    case "nick":
      return arg ? { action: "nick", name: arg } : { reply: "Usage: /nick NewName" };
    case "clear":
      return { action: "clear" };
    default:
      return { reply: `I don't know the command "/${name.slice(0, 20)}". Type /help to see the list.` };
  }
}

module.exports = { BOT, HELP_TEXT, isMentioned, stripMention, reply, command };
