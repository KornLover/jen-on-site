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
  const catSelect = $("#postCategory");
  const catFilter = $("#catFilter");
  const catForm = $("#catForm");
  const catName = $("#catName");
  const catBtn = $("#catBtn");
  const catResult = $("#catResult");
  const catPending = $("#catPending");

  let who = { signedIn: false, user: null, uid: null };
  let posts = [];
  let categories = { official: [], pending: [] };
  let activeCategory = "";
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

  function setCatResult(message, bad) {
    if (!catResult) return;
    catResult.textContent = message || "";
    catResult.classList.toggle("posts-result--ok", Boolean(message) && !bad);
    catResult.classList.toggle("posts-result--bad", Boolean(bad));
  }

  /* ───────── categories ───────── */

  function updateCatForm() {
    if (!catForm) return;
    catForm.classList.toggle("hidden", !who.signedIn);
    if (!who.signedIn) return;
    const instant = String(who.uid) === "1";
    catBtn.textContent = instant ? "Add category" : "Propose";
    catName.placeholder = instant ? "New category name (instant)…" : "Propose a category…";
  }

  function setCategoryFilter(name) {
    activeCategory = name || "";
    renderCategoryControls();
    renderPosts();
  }

  function renderCategoryControls() {
    if (catSelect) {
      const prev = catSelect.value;
      catSelect.textContent = "";
      const options = categories.official.length ? categories.official : ["General"];
      for (const name of options) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        catSelect.appendChild(opt);
      }
      if (options.includes(prev)) catSelect.value = prev;
      else if (activeCategory && options.includes(activeCategory)) catSelect.value = activeCategory;
    }

    if (catFilter) {
      catFilter.textContent = "";
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "cat-chip" + (!activeCategory ? " cat-chip--on" : "");
      allBtn.textContent = "All";
      allBtn.setAttribute("aria-pressed", String(!activeCategory));
      allBtn.addEventListener("click", () => setCategoryFilter(""));
      catFilter.appendChild(allBtn);
      for (const name of categories.official) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cat-chip" + (activeCategory === name ? " cat-chip--on" : "");
        btn.textContent = name;
        btn.setAttribute("aria-pressed", String(activeCategory === name));
        btn.addEventListener("click", () => setCategoryFilter(activeCategory === name ? "" : name));
        catFilter.appendChild(btn);
      }
    }

    renderPending();
    updateCatForm();
  }

  function renderPending() {
    if (!catPending) return;
    const pending = Array.isArray(categories.pending) ? categories.pending : [];
    catPending.textContent = "";
    if (!pending.length) {
      catPending.classList.add("hidden");
      return;
    }
    catPending.classList.remove("hidden");
    for (const p of pending) {
      const row = document.createElement("div");
      row.className = "cat-vote";

      const info = document.createElement("div");
      info.className = "cat-vote__info";
      const name = document.createElement("strong");
      name.textContent = p.name;
      const meta = document.createElement("span");
      meta.className = "cat-vote__meta";
      meta.textContent = `proposed by @${p.by} #${p.by_uid} · ${p.yes} yes / ${p.no} no`;
      info.append(name, meta);
      row.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "cat-vote__actions";
      if (!who.signedIn) {
        const note = document.createElement("span");
        note.className = "cat-vote__note";
        note.textContent = "Sign in to vote";
        actions.appendChild(note);
      } else if (String(p.by_uid) === String(who.uid)) {
        const note = document.createElement("span");
        note.className = "cat-vote__note";
        note.textContent = "Your proposal — waiting for other users' votes";
        actions.appendChild(note);
      } else {
        for (const choice of ["yes", "no"]) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn--small" + (p.my_vote === choice ? " btn--primary" : "");
          btn.textContent = `${choice === "yes" ? "Officialize" : "No"} (${choice === "yes" ? p.yes : p.no})`;
          btn.addEventListener("click", () => voteCategory(p, choice, btn));
          actions.appendChild(btn);
        }
      }
      row.appendChild(actions);
      catPending.appendChild(row);
    }
  }

  function applyCategories(j) {
    categories.official = Array.isArray(j.official) ? j.official : [];
    categories.pending = Array.isArray(j.pending) ? j.pending : [];
    if (activeCategory && !categories.official.includes(activeCategory)) activeCategory = "";
    renderCategoryControls();
    renderPosts();
  }

  async function loadCategories() {
    try {
      const r = await fetch("/posts.php?action=categories", { cache: "no-store" });
      const { json: j, text } = await readJson(r);
      if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
      applyCategories(j);
    } catch (err) {
      const msg = err && err.message ? err.message : "network error";
      setCatResult(`Could not load categories (${msg}).`, true);
    }
  }

  async function voteCategory(proposal, vote, button) {
    button.disabled = true;
    setCatResult("", false);
    try {
      const fd = new FormData();
      fd.append("id", proposal.id);
      fd.append("vote", vote);
      const r = await fetch("/posts.php?action=vote-category", { method: "POST", body: fd });
      const { json: j, text } = await readJson(r);
      if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
      applyCategories(j);
      if (j.officialized) {
        setCatResult(`“${j.category}” is now an official category!`, false);
      } else {
        setCatResult(`Vote recorded for “${proposal.name}”.`, false);
      }
    } catch (err) {
      setCatResult(err && err.message ? err.message : "Could not vote.", true);
      button.disabled = false;
    }
  }

  if (catForm) {
    catForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!who.signedIn) {
        setCatResult("Sign in to create or propose a category.", true);
        return;
      }
      const name = catName.value.trim();
      if (!name) {
        setCatResult("Type a category name.", true);
        catName.focus();
        return;
      }
      catBtn.disabled = true;
      catBtn.textContent = "Saving…";
      setCatResult("", false);
      try {
        const fd = new FormData();
        fd.append("name", name);
        const r = await fetch("/posts.php?action=category", { method: "POST", body: fd });
        const { json: j, text } = await readJson(r);
        if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
        catName.value = "";
        applyCategories(j);
        if (j.instant) {
          setCatResult(`“${j.category}” added as an official category instantly.`, false);
          if (catSelect) catSelect.value = j.category;
        } else {
          const proposed = j.proposal && j.proposal.name ? j.proposal.name : name;
          setCatResult(`“${proposed}” proposed — other users can now vote to officialize it.`, false);
        }
      } catch (err) {
        setCatResult(err && err.message ? err.message : "Could not save category.", true);
      } finally {
        catBtn.disabled = false;
        updateCatForm();
      }
    });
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
    updateCatForm();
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
    fd.append("category", catSelect && catSelect.value ? catSelect.value : "General");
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
    const meta = document.createElement("div");
    meta.className = "post-card__meta";
    const author = document.createElement("span");
    author.className = "post-card__author";
    author.textContent = `@${p.owner_name} #${p.owner_id}`;
    const catBadge = document.createElement("span");
    catBadge.className = "post-card__cat";
    catBadge.textContent = p.category || "General";
    meta.append(author, catBadge);
    const time = document.createElement("span");
    time.className = "post-card__time";
    time.textContent = fmtDate(p.created);
    head.append(meta, time);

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
    const visible = activeCategory
      ? posts.filter((p) => (p.category || "General") === activeCategory)
      : posts;
    if (!visible.length) {
      const p = document.createElement("p");
      p.className = "posts-empty";
      p.textContent = activeCategory
        ? `No posts in “${activeCategory}” yet.`
        : "No posts yet — be the first!";
      feed.appendChild(p);
      return;
    }
    for (const p of visible) feed.appendChild(postCard(p));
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
  refreshWho().then(() => Promise.all([loadCategories(), loadPosts()]));
})();
