"use strict";

// Validation for everything a browser sends us. Every WebSocket frame from a
// client is untrusted input, so nothing reaches the chat room until it passes
// through here.

const MAX_TEXT_LENGTH = 500;
const NAME_MIN = 2;
const NAME_MAX = 20;
const RESERVED_NAMES = new Set(["ada", "bot", "system", "server", "admin"]);

function parseClientMessage(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: "Message must be valid JSON." };
  }

  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { error: "Message must be a JSON object." };
  }

  switch (data.type) {
    case "join":
      if (typeof data.name !== "string") return { error: "A join message needs a name." };
      return { value: { type: "join", name: data.name } };

    case "message": {
      if (typeof data.text !== "string") return { error: "A chat message needs text." };
      const text = data.text.trim();
      if (!text) return { error: "Message is empty." };
      if (text.length > MAX_TEXT_LENGTH) {
        return { error: `Message is longer than ${MAX_TEXT_LENGTH} characters.` };
      }
      return { value: { type: "message", text } };
    }

    case "typing":
      return { value: { type: "typing", isTyping: data.isTyping === true } };

    default:
      return { error: `Unknown message type: ${String(data.type).slice(0, 30)}` };
  }
}

function validateName(raw) {
  if (typeof raw !== "string") return { error: "Name must be text." };
  const name = raw.trim().replace(/\s+/g, " ");

  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return { error: `Name must be ${NAME_MIN} to ${NAME_MAX} characters long.` };
  }
  if (!/^[\p{L}\p{N} _.'-]+$/u.test(name)) {
    return { error: "Name can only contain letters, numbers, spaces and . _ ' -" };
  }
  if (RESERVED_NAMES.has(name.toLowerCase())) {
    return { error: "That name is reserved. Pick another one." };
  }
  return { value: name };
}

module.exports = { parseClientMessage, validateName, MAX_TEXT_LENGTH };
