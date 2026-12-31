(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    shell: $("chatShell"),
    dot: $("chatBrandDot"),
    conn: $("chatConn"),
    rooms: $("chatRooms"),
    online: $("chatOnline"),
    onlineCount: $("chatOnlineCount"),
    meAvatar: $("chatMeAvatar"),
    meName: $("chatMeName"),
    roomTitle: $("chatRoomTitle"),
    roomMeta: $("chatRoomMeta"),
    roomInfo: $("chatRoomInfo"),
    scrollBottom: $("chatScrollBottom"),
    messages: $("chatMessages"),
    newPill: $("chatNewPill"),
    error: $("chatError"),
    composer: $("chatComposer"),
    input: $("chatInput"),
    counter: $("chatCounter"),
    send: $("chatSend"),
    addRoom: $("chatAddRoom"),
    roomDialog: $("chatRoomDialog"),
    roomForm: $("chatRoomForm"),
    roomName: $("chatRoomName"),
    roomError: $("chatRoomError"),
    roomCancel: $("chatRoomCancel"),
    roomCreate: $("chatRoomCreate")
  };
  if (!els.shell) return;

  var AVATAR_COLORS = [
    "#f2d0ad", "#f6c6dc", "#d8a3ee", "#add0f2", "#adf2ad",
    "#f1f1b2", "#f1c396", "#bbbbec", "#c4f4dc", "#f0afd0", "#f9e4e4"
  ];
  var POLL_MS = 1700;
  var GROUP_WINDOW_MS = 5 * 60 * 1000;
  var BASE_TITLE = "Chat — jen-on.top";
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var state = {
    user: null,
    rooms: [],
    online: [],
    currentRoom: "general",
    messages: [],
    ids: {},
    lastId: null,
    lastAuthor: null,
    lastTs: 0,
    lastDay: null,
    pollTimer: null,
    pollInFlight: false,
    pollFailures: 0,
    requestSeq: 0,
    sending: false,
    unread: 0
  };

  /* ── small helpers ────────────────────────────────────────────── */

  function avatarColor(name) {
    var str = String(name || "?");
    var h = 0;
    for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }

  function initialOf(name) {
    var s = String(name || "?").trim();
    return s ? s.charAt(0).toUpperCase() : "?";
  }

  function makeAvatar(name, extraClass) {
    var span = document.createElement("span");
    span.className = "chat-avatar" + (extraClass ? " " + extraClass : "");
    span.textContent = initialOf(name);
    span.style.background = avatarColor(name);
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  function api(url, options) {
    var init = Object.assign({ credentials: "same-origin", cache: "no-store" }, options || {});
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || ("Request failed (HTTP " + res.status + ")"));
          err.status = res.status;
          throw err;
        }
        return data || {};
      });
    });
  }

  function setConnection(ok, label) {
    if (!els.dot || !els.conn) return;
    els.dot.classList.toggle("is-offline", !ok);
    els.conn.textContent = label || (ok ? "Live" : "Reconnecting…");
  }

  function showError(msg) {
    if (!els.error) return;
    if (!msg) {
      els.error.hidden = true;
      els.error.textContent = "";
      return;
    }
    els.error.textContent = msg;
    els.error.hidden = false;
  }

  function messageDate(msg) {
    var ms = Number(msg && msg.ts);
    if (!ms) ms = Date.parse((msg && msg.created) || "") || Date.now();
    return new Date(ms);
  }

  function dateKey(d) {
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  function dayLabel(d) {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var that = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var diff = Math.round((today - that) / 86400000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    var opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString([], opts);
  }

  function formatTime(d) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  /* ── message text / links (DOM nodes only, no innerHTML) ──────── */

  function appendRichText(el, text) {
    var str = String(text == null ? "" : text);
    var re = /https?:\/\/[^\s<]+/g;
    var last = 0;
    var match;
    while ((match = re.exec(str))) {
      var raw = match[0];
      var url = raw;
      var trail = "";
      while (url.length && /[.,!?;:)\]}'"]/.test(url.charAt(url.length - 1))) {
        trail = url.charAt(url.length - 1) + trail;
        url = url.slice(0, -1);
      }
      if (match.index > last) el.appendChild(document.createTextNode(str.slice(last, match.index)));
      if (url.length > 8) {
        var a = document.createElement("a");
        a.href = url;
        a.textContent = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        el.appendChild(a);
      } else {
        el.appendChild(document.createTextNode(url));
      }
      if (trail) el.appendChild(document.createTextNode(trail));
      last = match.index + raw.length;
    }
    if (last < str.length) el.appendChild(document.createTextNode(str.slice(last)));
  }

  /* ── scroll / unread state ────────────────────────────────────── */

  function isNearBottom() {
    var el = els.messages;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  function scrollToBottom(smooth) {
    var el = els.messages;
    if (smooth && !reducedMotion && el.scrollTo) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    resetUnread();
  }

  function updateJumpButton() {
    if (!els.scrollBottom) return;
    els.scrollBottom.hidden = state.messages.length === 0 || isNearBottom();
  }

  function resetUnread() {
    state.unread = 0;
    if (els.newPill) {
      els.newPill.hidden = true;
      els.newPill.textContent = "↓ New messages";
    }
    document.title = BASE_TITLE;
  }

  function showNewPill(count) {
    state.unread += count;
    if (els.newPill) {
      els.newPill.hidden = false;
      els.newPill.textContent = "↓ " + state.unread + " new message" + (state.unread === 1 ? "" : "s");
    }
    document.title = "(" + state.unread + ") " + BASE_TITLE;
  }

  /* ── rendering ────────────────────────────────────────────────── */

  function removeState() {
    var n = els.messages.querySelector(".chat-state");
    if (n) n.remove();
  }

  function showMessageState(emoji, title, text, linkHref, linkText) {
    removeState();
    var wrap = document.createElement("div");
    wrap.className = "chat-state";
    if (emoji) {
      var e = document.createElement("div");
      e.className = "chat-state__emoji";
      e.setAttribute("aria-hidden", "true");
      e.textContent = emoji;
      wrap.appendChild(e);
    }
    if (title) {
      var strong = document.createElement("strong");
      strong.textContent = title;
      wrap.appendChild(strong);
    }
    if (text) {
      var p = document.createElement("div");
      p.textContent = text;
      wrap.appendChild(p);
    }
    if (linkHref && linkText) {
      var a = document.createElement("a");
      a.href = linkHref;
      a.textContent = linkText;
      wrap.appendChild(a);
    }
    els.messages.appendChild(wrap);
  }

  function addDayDivider(d) {
    var div = document.createElement("div");
    div.className = "chat-day";
    div.textContent = dayLabel(d);
    els.messages.appendChild(div);
  }

  function appendMessage(msg) {
    if (!msg || !msg.id || state.ids[msg.id]) return false;
    var d = messageDate(msg);
    var day = dateKey(d);
    var isMine = !!state.user && msg.user_id === state.user.id;
    var prevDay = state.lastDay;
    var hadMessages = state.messages.length > 0;

    if (!hadMessages || day !== prevDay) {
      addDayDivider(d);
      state.lastAuthor = null;
      state.lastTs = 0;
    }
    var continuation = hadMessages && day === prevDay &&
      state.lastAuthor === msg.user_id &&
      (d.getTime() - state.lastTs) < GROUP_WINDOW_MS;

    removeState();

    var wrap = document.createElement("div");
    wrap.className = "chat-msg" + (isMine ? " is-mine" : "") + (continuation ? " is-continuation" : "");
    wrap.setAttribute("data-id", msg.id);

    var avatar = makeAvatar(msg.username);
    avatar.classList.add("chat-msg__avatar");
    wrap.appendChild(avatar);

    var body = document.createElement("div");
    body.className = "chat-msg__body";

    var meta = document.createElement("div");
    meta.className = "chat-msg__meta";
    var name = document.createElement("span");
    name.className = "chat-msg__name";
    name.textContent = isMine ? "You" : (msg.username || "Unknown");
    var time = document.createElement("time");
    time.className = "chat-msg__time";
    time.dateTime = msg.created || d.toISOString();
    time.textContent = formatTime(d);
    time.title = d.toLocaleString();
    meta.appendChild(name);
    meta.appendChild(time);
    body.appendChild(meta);

    var bubble = document.createElement("div");
    bubble.className = "chat-msg__bubble";
    appendRichText(bubble, msg.text);
    body.appendChild(bubble);
    wrap.appendChild(body);
    els.messages.appendChild(wrap);

    state.messages.push(msg);
    state.ids[msg.id] = true;
    state.lastAuthor = msg.user_id;
    state.lastTs = d.getTime();
    state.lastDay = day;
    if (!state.lastId || msg.id > state.lastId) state.lastId = msg.id;
    return true;
  }

  function clearMessages() {
    els.messages.innerHTML = "";
    state.messages = [];
    state.ids = {};
    state.lastId = null;
    state.lastAuthor = null;
    state.lastTs = 0;
    state.lastDay = null;
    resetUnread();
    updateJumpButton();
  }

  function renderMe() {
    if (!state.user) return;
    els.meName.textContent = state.user.username;
    els.meAvatar.textContent = initialOf(state.user.username);
    els.meAvatar.style.background = avatarColor(state.user.username);
  }

  function sortRooms() {
    state.rooms.sort(function (a, b) {
      if (!!a.system !== !!b.system) return a.system ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  function renderRooms() {
    els.rooms.innerHTML = "";
    state.rooms.forEach(function (room) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-room-btn" + (room.name === state.currentRoom ? " is-active" : "");
      btn.setAttribute("data-room", room.name);
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", room.name === state.currentRoom ? "true" : "false");
      btn.title = "#" + room.name;
      var hash = document.createElement("span");
      hash.className = "chat-room-btn__hash";
      hash.setAttribute("aria-hidden", "true");
      hash.textContent = "#";
      var name = document.createElement("span");
      name.className = "chat-room-btn__name";
      name.textContent = room.name;
      btn.appendChild(hash);
      btn.appendChild(name);
      btn.addEventListener("click", function () { loadRoom(room.name); });
      els.rooms.appendChild(btn);
    });
  }

  function updateRoomMeta() {
    if (els.roomMeta) {
      var bits = ["Public channel"];
      if (state.online.length) bits.push(state.online.length + " online");
      els.roomMeta.textContent = bits.join(" · ");
    }
    if (els.roomInfo) {
      var n = state.messages.length;
      els.roomInfo.textContent = n ? (n + " message" + (n === 1 ? "" : "s") + " loaded") : "";
    }
  }

  function renderOnline() {
    els.online.innerHTML = "";
    if (els.onlineCount) els.onlineCount.textContent = String(state.online.length);
    if (!state.online.length) {
      var empty = document.createElement("div");
      empty.className = "chat-online__empty";
      empty.textContent = "No one else is around right now.";
      els.online.appendChild(empty);
    } else {
      state.online.forEach(function (u) {
        var row = document.createElement("div");
        row.className = "chat-online__user";
        row.appendChild(makeAvatar(u.username, "chat-avatar--sm"));
        var name = document.createElement("span");
        name.className = "chat-online__name";
        name.textContent = u.username;
        row.appendChild(name);
        if (state.user && u.id === state.user.id) {
          var me = document.createElement("span");
          me.className = "chat-online__me";
          me.textContent = "(you)";
          row.appendChild(me);
        }
        els.online.appendChild(row);
      });
    }
    updateRoomMeta();
  }

  /* ── composer ─────────────────────────────────────────────────── */

  function autoResize() {
    var ta = els.input;
    ta.style.height = "auto";
    var next = Math.min(ta.scrollHeight, 132);
    ta.style.height = Math.max(42, next) + "px";
  }

  function updateComposer() {
    var len = els.input.value.length;
    els.counter.textContent = len > 1500 ? (len + " / 2000") : "";
    els.send.disabled = state.sending || !state.user || !els.input.value.trim();
  }

  function sendMessage() {
    var text = els.input.value.trim();
    if (!text || state.sending || !state.user) return;
    var room = state.currentRoom;
    var draft = els.input.value;
    state.sending = true;
    updateComposer();
    showError("");
    els.input.value = "";
    autoResize();
    updateComposer();
    api("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room: room, text: text })
    }).then(function (data) {
      state.sending = false;
      if (Array.isArray(data.online)) {
        state.online = data.online;
        renderOnline();
      }
      if (state.currentRoom === room && data.message) {
        if (appendMessage(data.message)) {
          scrollToBottom(false);
          updateJumpButton();
        }
        updateRoomMeta();
      }
      updateComposer();
      els.input.focus();
    }).catch(function (err) {
      state.sending = false;
      els.input.value = draft;
      autoResize();
      updateComposer();
      if (err && err.status === 401) {
        showSignedOut();
        return;
      }
      showError((err && err.message) || "Could not send message.");
      els.input.focus();
    });
  }

  /* ── polling ──────────────────────────────────────────────────── */

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function schedulePoll(delay) {
    stopPolling();
    state.pollTimer = setTimeout(pollMessages, delay == null ? POLL_MS : delay);
  }

  function pollMessages() {
    state.pollTimer = null;
    if (!state.user || !state.currentRoom) return;
    if (state.pollInFlight) {
      schedulePoll(700);
      return;
    }
    var seq = state.requestSeq;
    var room = state.currentRoom;
    state.pollInFlight = true;
    var url = "/api/chat/messages?room=" + encodeURIComponent(room);
    if (state.lastId) url += "&after=" + encodeURIComponent(state.lastId);

    api(url).then(function (data) {
      if (seq !== state.requestSeq) return;
      state.pollFailures = 0;
      setConnection(true, "Live");
      showError("");
      if (Array.isArray(data.online)) {
        state.online = data.online;
        renderOnline();
      }
      var msgs = data.messages || [];
      if (msgs.length) {
        var wasNear = isNearBottom();
        var added = 0;
        var own = false;
        msgs.forEach(function (m) {
          if (appendMessage(m)) added++;
          if (state.user && m.user_id === state.user.id) own = true;
        });
        if (added) {
          if (wasNear || own) {
            scrollToBottom(false);
          } else {
            showNewPill(added);
          }
          updateJumpButton();
          updateRoomMeta();
        }
      }
    }).catch(function (err) {
      if (seq !== state.requestSeq) return;
      if (err && err.status === 401) {
        showSignedOut();
        return;
      }
      state.pollFailures++;
      setConnection(false, "Reconnecting…");
      if (state.pollFailures === 1) showError("Connection lost — retrying…");
    }).finally(function () {
      state.pollInFlight = false;
      if (seq === state.requestSeq && state.user && state.user.id) {
        var delay = state.pollFailures ? Math.min(6000, 1200 * state.pollFailures + 800) : POLL_MS;
        schedulePoll(delay);
      }
    });
  }

  /* ── rooms / loading ──────────────────────────────────────────── */

  function showSignedOut() {
    stopPolling();
    state.user = null;
    setConnection(false, "Signed out");
    clearMessages();
    els.meName.textContent = "Signed out";
    els.meAvatar.textContent = "?";
    els.input.disabled = true;
    els.addRoom.disabled = true;
    updateComposer();
    showMessageState("🔑", "Sign in to join the chat", "Your session ended or you're not logged in.", "/users/login.html", "Go to log in");
    document.title = BASE_TITLE;
  }

  function loadRoom(name) {
    var room = null;
    for (var i = 0; i < state.rooms.length; i++) {
      if (state.rooms[i].name === name) { room = state.rooms[i]; break; }
    }
    if (!room) return Promise.resolve();
    var seq = ++state.requestSeq;
    stopPolling();
    state.currentRoom = room.name;
    try { localStorage.setItem("jenChatRoom", room.name); } catch (e) { /* ignore */ }
    if (window.history && history.replaceState) {
      try { history.replaceState(null, "", "#" + encodeURIComponent(room.name)); } catch (e) { /* ignore */ }
    }
    els.roomTitle.textContent = room.name;
    els.input.placeholder = "Message #" + room.name;
    renderRooms();
    clearMessages();
    showMessageState("", "", "Loading messages…");
    return api("/api/chat/messages?room=" + encodeURIComponent(room.name)).then(function (data) {
      if (seq !== state.requestSeq) return;
      if (Array.isArray(data.online)) {
        state.online = data.online;
        renderOnline();
      }
      var msgs = data.messages || [];
      if (msgs.length) {
        removeState();
        msgs.forEach(appendMessage);
        scrollToBottom(false);
      } else {
        showMessageState("🫧", "It's quiet in #" + room.name, "No messages yet — say something nice to get it started.");
      }
      setConnection(true, "Live");
      showError("");
      updateRoomMeta();
      updateJumpButton();
      schedulePoll();
    }).catch(function (err) {
      if (seq !== state.requestSeq) return;
      if (err && err.status === 401) {
        showSignedOut();
        return;
      }
      setConnection(false, "Reconnecting…");
      showMessageState("⚠️", "Couldn't load messages", (err && err.message) || "Trying again shortly…");
      updateRoomMeta();
      schedulePoll(3000);
    });
  }

  function openRoomDialog() {
    els.roomName.value = "";
    els.roomError.hidden = true;
    els.roomError.textContent = "";
    els.roomCreate.disabled = false;
    if (els.roomDialog && typeof els.roomDialog.showModal === "function") {
      els.roomDialog.showModal();
    } else if (els.roomDialog) {
      els.roomDialog.setAttribute("open", "");
    }
    setTimeout(function () { els.roomName.focus(); }, 30);
  }

  function closeRoomDialog() {
    if (els.roomDialog && typeof els.roomDialog.close === "function") els.roomDialog.close();
    else if (els.roomDialog) els.roomDialog.removeAttribute("open");
  }

  function normalizeRoomInput(raw) {
    return String(raw || "").trim().toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9_-]+/g, "")
      .slice(0, 24);
  }

  function initEvents() {
    els.composer.addEventListener("submit", function (ev) {
      ev.preventDefault();
      sendMessage();
    });
    els.input.addEventListener("input", function () {
      autoResize();
      updateComposer();
    });
    els.input.addEventListener("keydown", function (ev) {
      if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      if (!els.send.disabled) sendMessage();
    });
    els.messages.addEventListener("scroll", function () {
      updateJumpButton();
      if (isNearBottom()) resetUnread();
    }, { passive: true });
    if (els.scrollBottom) {
      els.scrollBottom.addEventListener("click", function () {
        scrollToBottom(true);
        updateJumpButton();
      });
    }
    if (els.newPill) {
      els.newPill.addEventListener("click", function () {
        scrollToBottom(true);
        updateJumpButton();
      });
    }
    els.addRoom.addEventListener("click", openRoomDialog);
    els.roomCancel.addEventListener("click", closeRoomDialog);
    els.roomDialog.addEventListener("click", function (ev) {
      if (ev.target === els.roomDialog) closeRoomDialog();
    });
    els.roomName.addEventListener("input", function () {
      els.roomError.hidden = true;
    });
    els.roomForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var name = normalizeRoomInput(els.roomName.value);
      if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(name)) {
        els.roomError.textContent = "Use 2–24 letters, numbers, _ or - (starting with a letter or number).";
        els.roomError.hidden = false;
        return;
      }
      els.roomCreate.disabled = true;
      els.roomError.hidden = true;
      api("/api/chat/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name })
      }).then(function (data) {
        els.roomCreate.disabled = false;
        if (!data.room) throw new Error("Could not create the channel.");
        var exists = state.rooms.some(function (r) { return r.name === data.room.name; });
        if (!exists) {
          state.rooms.push(data.room);
          sortRooms();
        }
        if (Array.isArray(data.online)) {
          state.online = data.online;
          renderOnline();
        }
        closeRoomDialog();
        renderRooms();
        return loadRoom(data.room.name);
      }).catch(function (err) {
        els.roomCreate.disabled = false;
        if (err && err.status === 401) {
          closeRoomDialog();
          showSignedOut();
          return;
        }
        els.roomError.textContent = (err && err.message) || "Could not create the channel.";
        els.roomError.hidden = false;
      });
    });
    window.addEventListener("hashchange", function () {
      var name = "";
      try { name = decodeURIComponent((location.hash || "").replace(/^#/, "")); } catch (e) { name = ""; }
      if (name && name !== state.currentRoom && state.rooms.some(function (r) { return r.name === name; })) {
        loadRoom(name);
      }
    });
  }

  function init() {
    initEvents();
    els.input.disabled = true;
    els.addRoom.disabled = true;
    updateComposer();
    setConnection(true, "Connecting…");

    api("/api/chat/bootstrap").then(function (data) {
      if (!data.user) {
        showSignedOut();
        return;
      }
      state.user = data.user;
      state.rooms = data.rooms || [];
      sortRooms();
      state.online = data.online || [];
      renderMe();
      renderRooms();
      renderOnline();
      els.input.disabled = false;
      els.addRoom.disabled = false;
      updateComposer();
      autoResize();

      var hashName = "";
      try { hashName = decodeURIComponent((location.hash || "").replace(/^#/, "")); } catch (e) { hashName = ""; }
      var stored = "";
      try { stored = localStorage.getItem("jenChatRoom") || ""; } catch (e) { stored = ""; }
      var wanted = hashName || stored || "general";
      var room = state.rooms.find(function (r) { return r.name === wanted; }) ||
        state.rooms.find(function (r) { return r.name === "general"; }) ||
        state.rooms[0];
      if (!room) {
        showMessageState("😶", "No channels yet", "Something went wrong setting up the chat rooms.");
        return;
      }
      loadRoom(room.name);
    }).catch(function (err) {
      if (err && err.status === 401) {
        showSignedOut();
        return;
      }
      setConnection(false, "Offline");
      showMessageState("⚠️", "Couldn't reach chat", (err && err.message) || "Try refreshing the page.");
    });
  }

  init();
})();
