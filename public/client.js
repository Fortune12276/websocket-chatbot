"use strict";

// Browser side of the chat. It opens one WebSocket to the server, sends JSON
// messages, and draws whatever the server pushes back.

(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    joinScreen: $("join-screen"),
    joinForm: $("join-form"),
    joinButton: $("join-button"),
    nameInput: $("name-input"),
    joinError: $("join-error"),
    chatScreen: $("chat-screen"),
    status: $("status"),
    messages: $("messages"),
    typing: $("typing"),
    composer: $("composer"),
    input: $("message-input"),
    userList: $("user-list"),
    userCount: $("user-count"),
    sidebar: $("sidebar"),
    usersToggle: $("users-toggle"),
    endpoint: $("conn-endpoint"),
    since: $("conn-since"),
    framesIn: $("frames-in"),
    framesOut: $("frames-out"),
  };

  // ws:// on plain http, wss:// (encrypted) when the page itself is on https.
  // Browsers block ws:// from an https page, so this has to match.
  const WS_URL = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

  const state = {
    socket: null,
    me: null,
    wantedName: "",
    hasJoined: false,
    retries: 0,
    reconnectTimer: null,
    typingUsers: new Map(),
    typingStopTimer: null,
    amTyping: false,
    framesIn: 0,
    framesOut: 0,
  };

  // sessionStorage can throw in some privacy modes, so wrap it.
  const saveName = (name) => { try { sessionStorage.setItem("chat-name", name); } catch { /* ignore */ } };
  const loadName = () => { try { return sessionStorage.getItem("chat-name") || ""; } catch { return ""; } };

  // ---- connection -------------------------------------------------------------

  function connect() {
    clearTimeout(state.reconnectTimer);
    setStatus("connecting", state.retries ? "Reconnecting…" : "Connecting…");

    const socket = new WebSocket(WS_URL);
    state.socket = socket;
    el.endpoint.textContent = WS_URL;

    socket.addEventListener("open", () => {
      state.retries = 0;
      setStatus("online", "Connected");
      el.since.textContent = new Date().toLocaleTimeString();
      send({ type: "join", name: state.wantedName });
    });

    socket.addEventListener("message", (event) => {
      state.framesIn++;
      updateCounters();
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      handle(data);
    });

    socket.addEventListener("close", () => {
      if (state.socket !== socket) return;
      state.typingUsers.clear();
      renderTyping();

      if (!state.hasJoined) {
        el.joinButton.disabled = false;
        el.joinError.textContent = "Couldn't reach the chat server. Check that it's running and try again.";
        return;
      }

      // Back off 1s, 2s, 4s... up to 15s so a dead server isn't hammered.
      const delay = Math.min(1000 * 2 ** state.retries, 15000);
      state.retries++;
      setStatus("offline", `Disconnected. Retrying in ${Math.round(delay / 1000)}s…`);
      state.reconnectTimer = setTimeout(connect, delay);
    });
  }

  function send(payload) {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) return false;
    state.socket.send(JSON.stringify(payload));
    state.framesOut++;
    updateCounters();
    return true;
  }

  // ---- messages from the server ---------------------------------------------

  function handle(data) {
    switch (data.type) {
      case "welcome":
        onWelcome(data);
        break;
      case "join_error":
        el.joinButton.disabled = false;
        el.joinError.textContent = data.message;
        el.nameInput.focus();
        break;
      case "message":
        addMessage(data);
        break;
      case "system":
        addSystem(data.text);
        break;
      case "users":
        renderUsers(data.users);
        break;
      case "typing":
        setTyping(data.user, data.isTyping);
        break;
      case "renamed":
        state.me = data.you;
        state.wantedName = data.you.name;
        saveName(data.you.name);
        break;
      case "error":
        addSystem(data.message, true);
        break;
      default:
        break;
    }
  }

  function onWelcome(data) {
    const reconnecting = state.hasJoined;
    state.hasJoined = true;
    state.me = data.you;
    state.wantedName = data.you.name;
    saveName(data.you.name);

    el.joinScreen.hidden = true;
    el.chatScreen.hidden = false;
    el.input.maxLength = data.maxLength || 500;

    el.messages.replaceChildren();
    data.history.forEach(addMessage);
    if (reconnecting) addSystem("Reconnected to the server");
    renderUsers(data.users);
    el.input.focus();
  }

  // ---- rendering --------------------------------------------------------------

  function colourFor(name) {
    let hash = 0;
    for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return `hsl(${hash % 360} 55% 42%)`;
  }

  function avatar(user) {
    const div = document.createElement("div");
    div.className = "avatar";
    div.textContent = user.name.charAt(0).toUpperCase();
    div.style.background = user.isBot ? "#7e22ce" : colourFor(user.name);
    return div;
  }

  // Builds the bubble text with @mentions highlighted. Every piece is set
  // with textContent, never innerHTML, so nobody can inject HTML or scripts.
  function textWithMentions(text) {
    const fragment = document.createDocumentFragment();
    for (const part of text.split(/(@[\p{L}\p{N}_]+)/u)) {
      if (!part) continue;
      if (part.startsWith("@")) {
        const span = document.createElement("span");
        span.className = "mention";
        span.textContent = part;
        fragment.append(span);
      } else {
        fragment.append(document.createTextNode(part));
      }
    }
    return fragment;
  }

  function isNearBottom() {
    const m = el.messages;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 120;
  }

  function appendAndScroll(node) {
    const stick = isNearBottom();
    el.messages.append(node);
    if (stick) el.messages.scrollTop = el.messages.scrollHeight;
  }

  function addMessage(msg) {
    const mine = state.me && msg.from.id === state.me.id;
    const li = document.createElement("li");
    li.className = "msg";
    if (mine) li.classList.add("msg--mine");
    if (msg.from.isBot) li.classList.add("msg--bot");
    if (msg.private) li.classList.add("msg--private");

    const body = document.createElement("div");
    body.className = "msg-body";

    const meta = document.createElement("div");
    meta.className = "meta";
    const who = document.createElement("strong");
    who.textContent = mine ? "You" : msg.from.name;
    meta.append(who);
    if (msg.from.isBot) meta.append(tag("BOT"));
    if (msg.private) meta.append(tag("only you", "tag--private"));
    const time = document.createElement("time");
    time.dateTime = new Date(msg.ts).toISOString();
    time.textContent = new Date(msg.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    meta.append(time);

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.append(textWithMentions(msg.text));

    body.append(meta, bubble);
    li.append(avatar(msg.from), body);
    appendAndScroll(li);
  }

  function tag(text, extra = "") {
    const span = document.createElement("span");
    span.className = `tag ${extra}`.trim();
    span.textContent = text;
    return span;
  }

  function addSystem(text, isError = false) {
    const li = document.createElement("li");
    li.className = isError ? "system system--error" : "system";
    li.textContent = text;
    appendAndScroll(li);
  }

  function renderUsers(users) {
    el.userList.replaceChildren();
    for (const user of users) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = user.name;
      li.append(avatar(user), name);
      if (user.isBot) li.append(tag("BOT"));
      if (state.me && user.id === state.me.id) {
        const you = document.createElement("span");
        you.className = "you";
        you.textContent = "(you)";
        li.append(you);
      }
      el.userList.append(li);
    }
    el.userCount.textContent = String(users.length);
  }

  function setTyping(user, isTyping) {
    if (state.me && user.id === state.me.id) return;
    if (isTyping) state.typingUsers.set(user.id, user.name);
    else state.typingUsers.delete(user.id);
    renderTyping();
  }

  function renderTyping() {
    const names = [...state.typingUsers.values()];
    if (names.length === 0) el.typing.textContent = "";
    else if (names.length === 1) el.typing.textContent = `${names[0]} is typing…`;
    else if (names.length === 2) el.typing.textContent = `${names[0]} and ${names[1]} are typing…`;
    else el.typing.textContent = "Several people are typing…";
  }

  function setStatus(kind, text) {
    el.status.className = `status status--${kind}`;
    el.status.textContent = text;
  }

  function updateCounters() {
    el.framesIn.textContent = String(state.framesIn);
    el.framesOut.textContent = String(state.framesOut);
  }

  // ---- user input -------------------------------------------------------------

  el.joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = el.nameInput.value.trim();
    if (!name) return;
    state.wantedName = name;
    el.joinError.textContent = "";
    el.joinButton.disabled = true;
    // If the socket is already open (e.g. the last name was rejected), reuse it.
    if (!send({ type: "join", name })) connect();
  });

  el.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = el.input.value.trim();
    if (!text) return;

    if (text.toLowerCase() === "/clear") {
      el.messages.replaceChildren();
      addSystem("Screen cleared (only for you)");
    } else if (!send({ type: "message", text })) {
      addSystem("You're offline. Your message wasn't sent.", true);
      return;
    }
    el.input.value = "";
    stopTyping();
  });

  // Tell others we're typing, then say we've stopped after 2.5s of no keys.
  el.input.addEventListener("input", () => {
    if (!el.input.value.trim()) return stopTyping();
    if (!state.amTyping) {
      state.amTyping = true;
      send({ type: "typing", isTyping: true });
    }
    clearTimeout(state.typingStopTimer);
    state.typingStopTimer = setTimeout(stopTyping, 2500);
  });

  function stopTyping() {
    clearTimeout(state.typingStopTimer);
    if (state.amTyping) {
      state.amTyping = false;
      send({ type: "typing", isTyping: false });
    }
  }

  document.querySelectorAll("[data-fill]").forEach((button) => {
    button.addEventListener("click", () => {
      el.input.value = button.dataset.fill;
      el.input.focus();
    });
  });

  el.usersToggle.addEventListener("click", () => {
    const open = el.sidebar.classList.toggle("open");
    el.usersToggle.setAttribute("aria-expanded", String(open));
  });

  el.nameInput.value = loadName();
})();
