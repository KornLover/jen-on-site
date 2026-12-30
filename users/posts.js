(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);

  const whoEl = $("#postsWho");
  const composer = $("#composer");
  const form = $("#postForm");
  const textInput = $("#postText");
  const countEl = $("#postCount");
  const imageInput = $("#postImage");
  const preview = $("#postPreview");
  const postBtn = $("#postBtn");
  const result = $("#postResult");
  const feed = $("#feed");
  const loginNote = $("#loginNote");
  const newPostBtn = $("#newPostBtn");

  let who = { signedIn: false, user: null, uid: null };
  let posts = [];
  let chosenImage = null;
  let previewUrl = null;

  const MAX_CHARS = 4000;

  function fmtDate(sec) {
    const d = new Date((Number(sec) || 0) * 1000);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  }

  function setResult(message, bad) {
    result.textContent = message || "";
    result.classList.toggle("posts-result--ok", Boolean(message) && !bad);
    result.classList.toggle("posts-result--bad", Boolean(bad));
  }

  async function readJson(response) {
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    return { json, text };
  }

  function apiErrorMessage(json, text, status) {
    if (json && json.error) return json.error;
    if (/^\s*<\?php/i.test(text || "")) {
      return "Posts API is not running — PHP is not enabled on the server.";
    }
    return `HTTP ${status}`;
  }

  /* ───────── linkify plain text safely ───────── */

  function appendLinkedText(parent, text) {
    const re = /(https?:\/\/[^\s<>"']+)/gi;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      const a = document.createElement("a");
      a.href = m[0];
      a.textContent = m[0];
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow";
      parent.appendChild(a);
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  /* ───────── identity ───────── */

  function renderWho() {
    whoEl.textContent = "";
    whoEl.classList.toggle("posts-who--in", who.signedIn);
    whoEl.classList.toggle("posts-who--out", !who.signedIn);
    if (who.signedIn) {
      const dot = document.createElement("span");
      dot.className = "status-dot";
      const text = document.createElement("span");
      text.append("Posting as ");
      const strong = document.createElement("strong");
      strong.textContent = who.user;
      text.append(strong, ` (#${who.uid})`);
      whoEl.append(dot, text);
    } else {
      whoEl.textContent = "Not signed in — log in to post";
    }
    composer.classList.toggle("hidden", !who.signedIn);
    loginNote.classList.toggle("hidden", who.signedIn);
  }

  async function refreshWho() {
    try {
      const r = await fetch("/posts.php?action=whoami", { cache: "no-store" });
      const { json, text } = await readJson(r);
      if (r.ok && json && json.ok && json.signedIn && json.user) {
        who = { signedIn: true, user: json.user, uid: json.uid };
        renderWho();
        return;
      }
      if (!r.ok || !json || !json.ok) {
        whoEl.textContent = apiErrorMessage(json, text, r.status);
        whoEl.classList.add("posts-who--out");
        composer.classList.add("hidden");
        loginNote.classList.add("hidden");
        return;
      }
      who = { signedIn: false, user: null, uid: null };
      renderWho();
    } catch (err) {
      whoEl.textContent = "Sign-in status unavailable";
      whoEl.classList.add("posts-who--out");
      composer.classList.add("hidden");
    }
  }

  /* ───────── composer ───────── */

  function updateCount() {
    const n = textInput.value.length;
    countEl.textContent = `${n} / ${MAX_CHARS}`;
    if (n > MAX_CHARS) textInput.value = textInput.value.slice(0, MAX_CHARS);
  }

  textInput.addEventListener("input", updateCount);

  imageInput.addEventListener("change", () => {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    chosenImage = null;
    preview.textContent = "";
    preview.classList.remove("on");
    const picked = imageInput.files && imageInput.files[0] ? imageInput.files[0] : null;
    if (!picked) return;
    if (!picked.type.startsWith("image/")) {
      setResult("That is not an image file.", true);
      imageInput.value = "";
      return;
    }
    chosenImage = picked;
    previewUrl = URL.createObjectURL(picked);
    const img = document.createElement("img");
    img.src = previewUrl;
    img.alt = "Image preview";
    preview.appendChild(img);
    preview.classList.add("on");
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!who.signedIn) { setResult("Please log in to post.", true); return; }
    const text = textInput.value.trim();
    if (!text && !chosenImage) { setResult("Write something or attach an image.", true); textInput.focus(); return; }

    const fd = new FormData();
    fd.append("text", text);
    if (chosenImage) fd.append("image", chosenImage, chosenImage.name);

    postBtn.disabled = true;
    postBtn.textContent = "Posting…";
    setResult("", false);

    try {
      const r = await fetch("/posts.php", { method: "POST", body: fd });
      const { json: j, text: bodyText } = await readJson(r);
      if (!r.ok || !j || !j.ok) {
        throw new Error(apiErrorMessage(j, bodyText, r.status));
      }
      setResult("Posted!", false);
      form.reset();
      chosenImage = null;
      if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
      preview.textContent = "";
      preview.classList.remove("on");
      updateCount();
      await loadPosts();
    } catch (err) {
      setResult(err && err.message ? err.message : "Could not post.", true);
    } finally {
      postBtn.disabled = false;
      postBtn.textContent = "Post";
    }
  });

  /* ───────── feed ───────── */

  function postCard(p) {
    const card = document.createElement("article");
    card.className = "post-card";

    const head = document.createElement("div");
    head.className = "post-card__head";
    const author = document.createElement("span");
    author.className = "post-card__author";
    author.textContent = `@${p.owner_name} #${p.owner_id}`;
    const time = document.createElement("span");
    time.className = "post-card__time";
    time.textContent = fmtDate(p.created);
    head.append(author, time);

    const body = document.createElement("p");
    body.className = "post-card__text";
    appendLinkedText(body, p.text || "");

    card.append(head, body);

    if (p.image) {
      const img = document.createElement("img");
      img.className = "post-card__img";
      img.src = p.image;
      img.alt = "Post image";
      img.loading = "lazy";
      card.appendChild(img);
    }

    if (who.signedIn && p.owner === `${who.user}:${who.uid}`) {
      const actions = document.createElement("div");
      actions.className = "post-card__actions";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn--small";
      del.textContent = "Delete";
      del.addEventListener("click", async () => {
        if (!confirm("Delete this post?")) return;
        del.disabled = true;
        try {
          const fd = new FormData();
          fd.append("id", p.id);
          const r = await fetch("/posts.php?action=delete", { method: "POST", body: fd });
          const { json: j, text } = await readJson(r);
          if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
          await loadPosts();
        } catch (err) {
          alert(err && err.message ? err.message : "Could not delete.");
          del.disabled = false;
        }
      });
      actions.appendChild(del);
      card.appendChild(actions);
    }

    return card;
  }

  function renderPosts() {
    feed.textContent = "";
    if (!posts.length) {
      const p = document.createElement("p");
      p.className = "posts-empty";
      p.textContent = "No posts yet — be the first!";
      feed.appendChild(p);
      return;
    }
    for (const p of posts) feed.appendChild(postCard(p));
  }

  async function loadPosts() {
    try {
      const r = await fetch("/posts.php?action=list", { cache: "no-store" });
      const { json: j, text } = await readJson(r);
      if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
      posts = Array.isArray(j.posts) ? j.posts : [];
      renderPosts();
    } catch (err) {
      feed.textContent = "";
      const p = document.createElement("p");
      p.className = "posts-empty posts-empty--bad";
      const msg = err && err.message ? err.message : "network error";
      p.textContent = msg.includes("PHP is not enabled") ? msg : `Could not load posts (${msg}).`;
      feed.appendChild(p);
    }
  }

  newPostBtn.addEventListener("click", (event) => {
    if (!who.signedIn) {
      event.preventDefault();
      window.location.href = "/users/login.html";
      return;
    }
    event.preventDefault();
    composer.classList.remove("hidden");
    composer.scrollIntoView({ behavior: "smooth", block: "center" });
    textInput.focus();
  });

  /* ───────── boot ───────── */
  updateCount();
  refreshWho().then(loadPosts);
})();
