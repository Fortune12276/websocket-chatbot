"use strict";

// A small calculator for the bot. It parses the expression itself instead of
// calling eval(), so a user can't sneak JavaScript into the server.
//
// Grammar (lowest to highest precedence):
//   expression := term (("+" | "-") term)*
//   term       := unary (("*" | "/" | "%") unary)*
//   unary      := ("-" | "+") unary | power
//   power      := primary ("^" unary)?
//   primary    := number | "(" expression ")"

const MAX_EXPRESSION_LENGTH = 120;

const OPERATORS = {
  "+": "+", "-": "-", "*": "*", x: "*", "×": "*",
  "/": "/", "÷": "/", "%": "%", "^": "^", "(": "(", ")": ")",
};

function tokenize(input) {
  const tokens = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j])) j++;
      const text = input.slice(i, j);
      if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) throw new Error(`"${text}" isn't a valid number.`);
      tokens.push({ type: "num", value: Number(text) });
      i = j;
      continue;
    }

    const op = OPERATORS[ch.toLowerCase()];
    if (!op) throw new Error(`I don't understand "${ch}" in that sum.`);
    tokens.push({ type: "op", value: op });
    i++;
  }

  return tokens;
}

function evaluate(input) {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("Give me something to calculate, like 12 * (3 + 4).");
  }
  if (input.length > MAX_EXPRESSION_LENGTH) throw new Error("That expression is too long for me.");

  const tokens = tokenize(input);
  let pos = 0;

  const peek = () => tokens[pos];
  const isOp = (value) => peek() !== undefined && peek().type === "op" && peek().value === value;

  function parseExpression() {
    let value = parseTerm();
    while (isOp("+") || isOp("-")) {
      const op = tokens[pos++].value;
      const right = parseTerm();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  function parseTerm() {
    let value = parseUnary();
    while (isOp("*") || isOp("/") || isOp("%")) {
      const op = tokens[pos++].value;
      const right = parseUnary();
      if ((op === "/" || op === "%") && right === 0) throw new Error("You can't divide by zero.");
      if (op === "*") value *= right;
      else if (op === "/") value /= right;
      else value %= right;
    }
    return value;
  }

  function parseUnary() {
    if (isOp("-")) {
      pos++;
      return -parseUnary();
    }
    if (isOp("+")) {
      pos++;
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (isOp("^")) {
      pos++;
      return Math.pow(base, parseUnary());
    }
    return base;
  }

  function parsePrimary() {
    const token = peek();
    if (!token) throw new Error("That expression ends too early.");
    if (token.type === "num") {
      pos++;
      return token.value;
    }
    if (token.value === "(") {
      pos++;
      const value = parseExpression();
      if (!isOp(")")) throw new Error("You're missing a closing bracket.");
      pos++;
      return value;
    }
    throw new Error(`I didn't expect "${token.value}" there.`);
  }

  const result = parseExpression();
  if (pos < tokens.length) throw new Error(`I didn't expect "${tokens[pos].value}" there.`);
  if (!Number.isFinite(result)) throw new Error("That number is too big for me to show.");

  // toPrecision trims floating-point noise, so 0.1 + 0.2 shows as 0.3
  return Number(result.toPrecision(12));
}

// True when the text is only numbers, brackets and operators, with at least
// one digit and one operator, e.g. "12 * (3 + 4)".
function looksLikeMath(text) {
  const t = String(text).trim();
  return /^[\d\s.+\-*/x×÷%^()]+$/i.test(t) && /\d/.test(t) && /[+\-*/x×÷%^]/i.test(t);
}

module.exports = { evaluate, looksLikeMath };
