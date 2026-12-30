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
  const catRequestBtn = $("#catRequestBtn");
  const catLoadError = $("#catLoadError");
  const catForm = $("#catForm");
  const catName = $("#catName");
  const catBtn = $("#catBtn");
  const catResult = $("#catResult");
  const voteBoard = $("#voteBoard");
  const votePending = $("#votePending");
  const voteBoardCount = $("#voteBoardCount");
  const voteLoginNote = $("#voteLoginNote");
  const catOwnerNote = $("#catOwnerNote");
  const feedSection = $("#feedSection");

  const VOTE_BOARD = "vote-creation";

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
    if (catForm) catForm.classList.toggle("hidden", !who.signedIn);
    if (voteLoginNote) voteLoginNote.classList.toggle("hidden", who.signedIn);
    const isOwner = who.signedIn && String(who.uid) === "1";
    if (catOwnerNote) catOwnerNote.classList.toggle("hidden", !isOwner);
    const onBoard = activeCategory === VOTE_BOARD;
    if (catRequestBtn) {
      catRequestBtn.textContent = isOwner ? "＋ Add category" : "＋ Request category";
      catRequestBtn.setAttribute("aria-pressed", String(onBoard));
      catRequestBtn.classList.toggle("btn--primary", onBoard);
    }
    if (!who.signedIn) return;
    if (catBtn) catBtn.textContent = isOwner ? "Add category" : "Propose";
    if (catName) catName.placeholder = isOwner ? "New category name (instant)…" : "Propose a category…";
  }

  function updateViewVisibility() {
    const onBoard = activeCategory === VOTE_BOARD;
    if (voteBoard) voteBoard.classList.toggle("hidden", !onBoard);
    if (feedSection) feedSection.classList.toggle("hidden", onBoard);
    if (composer) composer.classList.toggle("hidden", !who.signedIn || onBoard);
    if (loginNote) loginNote.classList.toggle("hidden", who.signedIn || onBoard);
    if (newPostBtn) newPostBtn.classList.toggle("hidden", onBoard);
    updateCatForm();
  }

  function setCategoryFilter(name) {
    activeCategory = name || "";
    renderCategoryControls();
    renderPosts();
  }

  function renderCategoryControls() {
    const official = (categories.official || []).filter((name) => name !== VOTE_BOARD);
    if (catSelect) {
      const prev = catSelect.value;
      catSelect.textContent = "";
      const options = official.length ? official : ["General"];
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

      const pendingCount = Array.isArray(categories.pending) ? categories.pending.length : 0;
      const boardBtn = document.createElement("button");
      boardBtn.type = "button";
      boardBtn.className = "cat-chip cat-chip--board" + (activeCategory === VOTE_BOARD ? " cat-chip--on" : "");
      boardBtn.setAttribute("aria-pressed", String(activeCategory === VOTE_BOARD));
      const boardLabel = document.createElement("span");
      boardLabel.textContent = VOTE_BOARD;
      boardBtn.appendChild(boardLabel);
      if (pendingCount > 0) {
        const badge = document.createElement("span");
        badge.className = "cat-chip__badge";
        badge.textContent = String(pendingCount);
        boardBtn.appendChild(badge);
      }
      boardBtn.addEventListener("click", () => setCategoryFilter(activeCategory === VOTE_BOARD ? "" : VOTE_BOARD));
      catFilter.appendChild(boardBtn);

      for (const name of official) {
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
    updateViewVisibility();
  }

  function renderPending() {
    if (!votePending) return;
    const pending = Array.isArray(categories.pending) ? categories.pending : [];
    if (voteBoardCount) voteBoardCount.textContent = `${pending.length} pending`;
    votePending.textContent = "";
    if (!pending.length) {
      const empty = document.createElement("div");
      empty.className = "vote-empty";
      empty.textContent = "No pending category proposals yet — be the first to propose one.";
      votePending.appendChild(empty);
      return;
    }

    for (const p of pending) {
      const card = document.createElement("article");
      card.className = "proposal-card";

      const score = Number(p.yes || 0) - Number(p.no || 0);
      const ownProposal = who.signedIn && String(p.by_uid) === String(who.uid);
      const canVote = who.signedIn && !ownProposal;

      const votes = document.createElement("div");
      votes.className = "proposal-card__votes";

      const makeVoteBtn = (choice, icon, count) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "proposal-vote proposal-vote--" + (choice === "yes" ? "like" : "dislike")
          + (p.my_vote === choice ? " proposal-vote--on" : "");
        btn.disabled = !canVote;
        btn.setAttribute("aria-pressed", String(p.my_vote === choice));
        btn.setAttribute("aria-label",
          `${choice === "yes" ? "Like" : "Dislike"} ${p.name} (${count})`);
        btn.title = !who.signedIn ? "Sign in to vote"
          : ownProposal ? "You cannot vote on your own proposal"
          : (choice === "yes" ? "Like — officialize this category" : "Dislike");
        const ic = document.createElement("span");
        ic.className = "proposal-vote__icon";
        ic.textContent = icon;
        const num = document.createElement("span");
        num.className = "proposal-vote__count";
        num.textContent = String(count);
        btn.append(ic, num);
        if (canVote) btn.addEventListener("click", () => voteCategory(p, choice, btn));
        return btn;
      };
      votes.append(makeVoteBtn("yes", "▲", Number(p.yes || 0)), makeVoteBtn("no", "▼", Number(p.no || 0)));

      const body = document.createElement("div");
      body.className = "proposal-card__body";

      const titleRow = document.createElement("div");
      titleRow.className = "proposal-card__title-row";
      const title = document.createElement("h3");
      title.className = "proposal-card__title";
      title.textContent = p.name;
      const status = document.createElement("span");
      status.className = "proposal-card__status";
      status.textContent = p.my_vote === "yes" ? "You liked this"
        : p.my_vote === "no" ? "You disliked this" : "Pending";
      titleRow.append(title, status);

      const meta = document.createElement("p");
      meta.className = "proposal-card__meta";
      meta.textContent = `proposed by @${p.by} #${p.by_uid} · ${fmtDate(p.created)} · score ${score >= 0 ? "+" : ""}${score}`;

      const total = Number(p.yes || 0) + Number(p.no || 0);
      const meter = document.createElement("div");
      meter.className = "proposal-meter";
      meter.setAttribute("aria-hidden", "true");
      const fill = document.createElement("div");
      fill.className = "proposal-meter__fill";
      fill.style.width = (total > 0 ? Math.round((Number(p.yes || 0) / total) * 100) : 0) + "%";
      meter.appendChild(fill);

      body.append(titleRow, meta, meter);
      if (!who.signedIn || ownProposal) {
        const note = document.createElement("p");
        note.className = "proposal-card__note";
        note.textContent = !who.signedIn
          ? "Sign in to like or dislike this proposal."
          : "Your proposal — waiting for other users' likes.";
        body.appendChild(note);
      }

      card.append(votes, body);
      votePending.appendChild(card);
    }
  }

  function applyCategories(j) {
    categories.official = Array.isArray(j.official) ? j.official : [];
    categories.pending = Array.isArray(j.pending) ? j.pending : [];
    if (activeCategory && activeCategory !== VOTE_BOARD && !categories.official.includes(activeCategory)) {
      activeCategory = "";
    }
    renderCategoryControls();
    renderPosts();
  }

  async function loadCategories() {
    try {
      const r = await fetch("/posts.php?action=categories", { cache: "no-store" });
      const { json: j, text } = await readJson(r);
      if (!r.ok || !j || !j.ok) throw new Error(apiErrorMessage(j, text, r.status));
      if (catLoadError) {
        catLoadError.textContent = "";
        catLoadError.classList.add("hidden");
      }
      applyCategories(j);
    } catch (err) {
      const msg = err && err.message ? err.message : "network error";
      setCatResult(`Could not load categories (${msg}).`, true);
      if (catLoadError) {
        catLoadError.textContent = `Could not load categories (${msg}).`;
        catLoadError.classList.remove("hidden");
      }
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
        setCatResult(`“${j.category}” got enough likes — it's now an official category!`, false);
      } else {
        setCatResult(`${vote === "yes" ? "Liked" : "Disliked"} “${proposal.name}”.`, false);
      }
    } catch (err) {
      setCatResult(err && err.message ? err.message : "Could not vote.", true);
      button.disabled = false;
    }
  }

  if (catRequestBtn) {
    catRequestBtn.addEventListener("click", () => {
      const opening = activeCategory !== VOTE_BOARD;
      setCategoryFilter(opening ? VOTE_BOARD : "");
      if (opening) {
        if (voteBoard) voteBoard.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if (who.signedIn && catName) catName.focus();
      }
    });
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
          setCatResult(`“${proposed}” proposed — other users can now like or dislike it.`, false);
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
    updateViewVisibility();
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
