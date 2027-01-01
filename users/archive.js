(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);

  const form = $("#uploadForm");
  const fields = $("#uploadFields");
  const gameName = $("#gameName");
  const filesInput = $("#gameFiles");
  const folderInput = $("#gameFolder");
  const chooseFolderBtn = $("#chooseFolderBtn");
  const thumbInput = $("#gameThumb");
  const thumbPreview = $("#thumbPreview");
  const fileSummary = $("#fileSummary");
  const fileList = $("#fileList");
  const uploadBtn = $("#uploadBtn");
  const uploadResult = $("#uploadResult");
  const whoamiEl = $("#whoami");
  const loginNote = $("#loginNote");
  const destPreview = $("#destPreview");
  const gamesGrid = $("#gamesGrid");
  const gameCount = $("#gameCount");
  const searchInput = $("#search");
  const uploadPanel = $("#uploadPanel");
  const uploadTarget = $("#uploadTarget");
  const uploadTargetText = $("#uploadTargetText");
  const clearTargetBtn = $("#clearTargetBtn");
  const archiveNotice = $("#archiveNotice");

  let who = { signedIn: false, user: null, uid: null };
  let games = [];
  let chosenFiles = [];   // [{ file, path }]
  let chosenThumb = null;
  let thumbObjectUrl = null;
  let editTarget = null;  // { owner, folder, title } for updating an existing repo

  /* ───────── formatting helpers ───────── */

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function fmtDate(sec) {
    const d = new Date((Number(sec) || 0) * 1000);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  // Mirrors the server's folder sanitizer closely enough for a live preview.
  function slugPreview(name) {
    let s = String(name || "");
    try {
      s = s.replace(/[^\p{L}\p{N} _.-]+/gu, "");
    } catch (e) {
      s = s.replace(/[^A-Za-z0-9 _.-]+/g, "");
    }
    s = s.replace(/\s+/gu, " ").replace(/\.{2,}/g, ".").trim().replace(/^[ .]+|[ .]+$/g, "");
    return s;
  }

  function setResult(message, bad) {
    uploadResult.textContent = message || "";
    uploadResult.classList.toggle("result--ok", Boolean(message) && !bad);
    uploadResult.classList.toggle("result--bad", Boolean(bad));
  }

  function setNotice(message, bad) {
    archiveNotice.textContent = message || "";
    archiveNotice.classList.toggle("result--ok", Boolean(message) && !bad);
    archiveNotice.classList.toggle("result--bad", Boolean(bad));
  }

  function collabNames(g) {
    return Array.isArray(g && g.collaborators)
      ? g.collaborators
          .map((c) => (typeof c === "string" ? c : c && c.username ? c.username : ""))
          .filter(Boolean)
      : [];
  }

  function isOwnerOf(g) {
    return Boolean(who.signedIn && g && g.owner === `${who.user}:${who.uid}`);
  }

  function isCollaboratorOn(g) {
    if (!who.signedIn || !g) return false;
    const me = String(who.user || "").toLowerCase();
    return collabNames(g).some((name) => String(name).toLowerCase() === me);
  }

  function canEditGame(g) {
    return isOwnerOf(g) || isCollaboratorOn(g);
  }

  async function readJson(response) {
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    return { json, text };
  }

  function apiErrorMessage(json, text, status) {
    if (json && json.error) return json.error;
    if (/^\s*<\?php/i.test(text || "")) {
      return "Archive API is not running — PHP is not enabled on the server.";
    }
    return `HTTP ${status}`;
  }

  /* ───────── identity ───────── */

  function renderWhoami() {
    whoamiEl.textContent = "";
    whoamiEl.classList.toggle("archive-user--in", who.signedIn);
    whoamiEl.classList.toggle("archive-user--out", !who.signedIn);

    if (who.signedIn) {
      const dot = document.createElement("span");
      dot.className = "status-dot";
      const text = document.createElement("span");
      text.append("Signed in as ");
      const strong = document.createElement("strong");
      strong.textContent = who.user;
      text.append(strong, ` (#${who.uid})`);
      whoamiEl.append(dot, text);
    } else {
      whoamiEl.textContent = "Not signed in — log in to upload";
    }

    fields.disabled = !who.signedIn;
    loginNote.classList.toggle("hidden", who.signedIn);
    updateDest();
    if (games.length) renderGames();
  }

  async function refreshWhoami() {
    const showUnavailable = (message) => {
      who = { signedIn: false, user: null, uid: null };
      whoamiEl.textContent = message;
      whoamiEl.classList.remove("archive-user--in");
      whoamiEl.classList.add("archive-user--out");
      fields.disabled = true;
      loginNote.classList.add("hidden");
      updateDest();
    };

    try {
      const r = await fetch("/games.php?action=whoami", { cache: "no-store" });
      const { json, text } = await readJson(r);
      if (r.ok && json && json.ok && json.signedIn && json.user) {
        who = { signedIn: true, user: json.user, uid: json.uid };
        renderWhoami();
        return;
      }
      if (!r.ok || !json || !json.ok) {
        showUnavailable(apiErrorMessage(json, text, r.status));
        return;
      }
      who = { signedIn: false, user: null, uid: null };
      renderWhoami();
    } catch (err) {
      showUnavailable("Sign-in status unavailable");
    }
  }

  function updateDest() {
    if (editTarget) {
      destPreview.textContent = `uploads/games/${editTarget.owner}/${editTarget.folder}/files`;
      return;
    }
    const title = gameName.value.trim();
    const folder = slugPreview(title) || "<game name>";
    const owner = who.signedIn ? `${who.user}:${who.uid}` : "<username>:<userid>";
    destPreview.textContent = `uploads/games/${owner}/${folder}/files`;
  }

  function setEditTarget(g) {
    editTarget = g ? { owner: g.owner, folder: g.folder, title: g.title } : null;
    if (editTarget) {
      uploadTarget.classList.remove("hidden");
      uploadTargetText.textContent = `Updating “${editTarget.title}” · ${editTarget.owner}/${editTarget.folder}`;
      gameName.value = editTarget.title;
      gameName.readOnly = true;
      uploadBtn.textContent = "Update files";
    } else {
      uploadTarget.classList.add("hidden");
      uploadTargetText.textContent = "";
      gameName.readOnly = false;
      uploadBtn.textContent = "Upload game";
    }
    updateDest();
  }

  clearTargetBtn.addEventListener("click", () => {
    setEditTarget(null);
    gameName.value = "";
    updateDest();
    gameName.focus();
  });

  /* ───────── file picking ───────── */

  function renderFileSummary() {
    fileList.textContent = "";
    if (!chosenFiles.length) {
      fileSummary.textContent = "No files selected yet.";
      return;
    }
    const total = chosenFiles.reduce((sum, item) => sum + (item.file.size || 0), 0);
    const label = `${chosenFiles.length} file${chosenFiles.length === 1 ? "" : "s"} · ${fmtSize(total)}`;
    fileSummary.textContent = label;

    const shown = chosenFiles.slice(0, 8);
    for (const item of shown) {
      const row = document.createElement("div");
      row.className = "file-list__row";
      const name = document.createElement("span");
      name.className = "file-list__name";
      name.textContent = item.path;
      const size = document.createElement("span");
      size.className = "file-list__size";
      size.textContent = fmtSize(item.file.size);
      row.append(name, size);
      fileList.appendChild(row);
    }
    if (chosenFiles.length > shown.length) {
      const more = document.createElement("div");
      more.className = "file-list__row";
      more.textContent = `…and ${chosenFiles.length - shown.length} more`;
      fileList.appendChild(more);
    }
  }

  filesInput.addEventListener("change", () => {
    folderInput.value = "";
    chosenFiles = Array.from(filesInput.files || []).map((file) => ({
      file,
      path: file.name,
    }));
    renderFileSummary();
  });

  folderInput.addEventListener("change", () => {
    filesInput.value = "";
    chosenFiles = Array.from(folderInput.files || []).map((file) => {
      const rel = (file.webkitRelativePath || file.name).replace(/\\/g, "/");
      const parts = rel.split("/");
      // webkitRelativePath starts with the chosen folder itself — strip it so
      // the game's contents sit directly inside ".../<game name>/files/".
      const stripped = parts.length > 1 ? parts.slice(1).join("/") : file.name;
      return { file, path: stripped || file.name };
    });
    renderFileSummary();
  });

  chooseFolderBtn.addEventListener("click", () => folderInput.click());

  thumbInput.addEventListener("change", () => {
    const picked = thumbInput.files && thumbInput.files[0] ? thumbInput.files[0] : null;
    if (thumbObjectUrl) {
      URL.revokeObjectURL(thumbObjectUrl);
      thumbObjectUrl = null;
    }
    chosenThumb = null;
    thumbPreview.textContent = "";
    if (!picked) {
      thumbPreview.textContent = "No thumbnail yet";
      return;
    }
    if (!picked.type.startsWith("image/")) {
      thumbPreview.textContent = "That is not an image file.";
      thumbInput.value = "";
      return;
    }
    chosenThumb = picked;
    thumbObjectUrl = URL.createObjectURL(picked);
    const img = document.createElement("img");
    img.src = thumbObjectUrl;
    img.alt = "Thumbnail preview";
    thumbPreview.appendChild(img);
  });

  gameName.addEventListener("input", updateDest);

  /* ───────── upload ───────── */

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!who.signedIn) {
      setResult("Please log in to upload a game.", true);
      return;
    }
    const title = gameName.value.trim();
    if (!editTarget && !title) {
      setResult("Give your game a name first.", true);
      gameName.focus();
      return;
    }
    const folder = editTarget ? editTarget.folder : slugPreview(title);
    const ownExisting = !editTarget && folder && games.some(
      (g) => g.owner === `${who.user}:${who.uid}` && g.folder === folder
    );
    const targetExisting = editTarget
      ? games.find((g) => g.owner === editTarget.owner && g.folder === editTarget.folder)
      : null;
    const canThumbOnly = Boolean(chosenThumb && (
      ownExisting || (targetExisting && targetExisting.file_count > 0)
    ));
    if (chosenFiles.length === 0 && !canThumbOnly) {
      setResult("Choose at least one game file to upload.", true);
      return;
    }
    if (chosenFiles.length > 64) {
      setResult("Too many files in one upload (max 64).", true);
      return;
    }

    const fd = new FormData();
    if (editTarget) {
      fd.append("target_owner", editTarget.owner);
      fd.append("target_folder", editTarget.folder);
      fd.append("game", editTarget.title || title);
    } else {
      fd.append("game", title);
    }
    if (chosenThumb) fd.append("thumbnail", chosenThumb, chosenThumb.name);
    for (const item of chosenFiles) {
      fd.append("files[]", item.file, item.file.name);
      fd.append("paths[]", item.path);
    }

    uploadBtn.disabled = true;
    uploadBtn.textContent = "Uploading…";
    setResult("", false);

    try {
      const r = await fetch("/games.php", { method: "POST", body: fd });
      const { json: j, text } = await readJson(r);
      if (!j) {
        throw new Error(apiErrorMessage(null, text, r.status));
      }
      if (!r.ok || !j.ok) {
        throw new Error(apiErrorMessage(j, text, r.status));
      }
      const name = j.game && j.game.title ? j.game.title : (editTarget ? editTarget.title : title);
      const scanned = Number(j.scanned_python) || 0;
      const exempt = Number(j.exempt_python) || 0;
      const scannedOnly = Math.max(0, scanned - exempt);
      const scanNote = scannedOnly
        ? ` ${scannedOnly} Python file${scannedOnly === 1 ? "" : "s"} checked by the RCE scan.`
        : "";
      const exemptNote = exempt
        ? ` ${exempt} Python file${exempt === 1 ? "" : "s"} exempt from the RCE scan.`
        : "";
      const warnings = Array.isArray(j.warnings) ? j.warnings : [];
      const warnNote = warnings.length ? ` ⚠ ${warnings.join(" ")}` : "";
      const verb = editTarget ? "updated" : "is in the archive!";
      setResult(`“${name}” ${verb}${scanNote}${exemptNote}${warnNote}`, false);
      const wasTarget = editTarget ? { ...editTarget } : null;
      form.reset();
      chosenFiles = [];
      chosenThumb = null;
      if (thumbObjectUrl) {
        URL.revokeObjectURL(thumbObjectUrl);
        thumbObjectUrl = null;
      }
      thumbPreview.textContent = "No thumbnail yet";
      renderFileSummary();
      if (wasTarget) {
        setEditTarget(wasTarget);
      } else {
        gameName.value = "";
        updateDest();
      }
      await loadGames();
    } catch (err) {
      setResult(err && err.message ? err.message : "Upload failed.", true);
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = editTarget ? "Update files" : "Upload game";
    }
  });

  /* ───────── archive grid ───────── */

  function placeholderThumb(title) {
    const box = document.createElement("div");
    box.className = "game-card__placeholder";
    const initial = (String(title || "").trim().charAt(0) || "?").toUpperCase();
    box.textContent = initial;
    return box;
  }

  async function collabRequest(action, g, username) {
    const fd = new FormData();
    fd.append("action", action);
    fd.append("game", g.folder);
    if (typeof username === "string") fd.append("username", username);
    const r = await fetch("/games.php", { method: "POST", body: fd, credentials: "same-origin" });
    const { json, text } = await readJson(r);
    if (!r.ok || !json || !json.ok) {
      throw new Error(apiErrorMessage(json, text, r.status));
    }
    if (json.game) {
      games = games.map((x) => (
        x.owner === json.game.owner && x.folder === json.game.folder ? json.game : x
      ));
    }
    return json;
  }

  function gameCard(g) {
    const card = document.createElement("article");
    card.className = "game-card";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "game-card__thumb";
    if (g.thumbnail) {
      const img = document.createElement("img");
      img.src = g.thumbnail;
      img.alt = `Thumbnail for ${g.title}`;
      img.loading = "lazy";
      img.addEventListener("error", () => {
        thumbWrap.textContent = "";
        thumbWrap.appendChild(placeholderThumb(g.title));
      });
      thumbWrap.appendChild(img);
    } else {
      thumbWrap.appendChild(placeholderThumb(g.title));
    }

    const body = document.createElement("div");
    body.className = "game-card__body";

    const title = document.createElement("h3");
    title.className = "game-card__title";
    title.textContent = g.title;
    const isOwn = isOwnerOf(g);
    const isCollab = !isOwn && isCollaboratorOn(g);
    if (isOwn) {
      const badge = document.createElement("span");
      badge.className = "game-card__badge";
      badge.textContent = "yours";
      title.appendChild(badge);
    } else if (isCollab) {
      const badge = document.createElement("span");
      badge.className = "game-card__badge game-card__badge--collab";
      badge.textContent = "collaborator";
      title.appendChild(badge);
    }
    if (g.python_scan && (g.python_scan.status === "passed" || g.python_scan.status === "warned")) {
      const scanBadge = document.createElement("span");
      const warned = g.python_scan.status === "warned";
      scanBadge.className = "game-card__badge " + (warned ? "game-card__badge--warn" : "game-card__badge--scan");
      const pyCount = Number(g.python_scan.files) || 0;
      const warnCount = Number(g.python_scan.warnings) || 0;
      scanBadge.textContent = warned
        ? `py warning${warnCount ? " ×" + warnCount : ""}`
        : `py scanned${pyCount ? " ×" + pyCount : ""}`;
      const dbv = g.python_scan.db_version != null ? ` (db v${g.python_scan.db_version})` : "";
      scanBadge.title = warned
        ? `Python scan flagged ${warnCount} suspicious line${warnCount === 1 ? "" : "s"} — review before running${dbv}`
        : `Staged Python files passed the RCE scanner${dbv}`;
      title.appendChild(scanBadge);
    }

    const meta = document.createElement("p");
    meta.className = "game-card__meta";
    const owner = document.createElement("span");
    owner.className = "game-card__owner";
    owner.textContent = `@${g.owner_name} #${g.owner_id}`;
    const count = document.createElement("span");
    count.textContent = `${g.file_count} file${g.file_count === 1 ? "" : "s"}`;
    const date = document.createElement("span");
    date.textContent = fmtDate(g.updated);
    meta.append(owner, " · ", count, " · ", date);

    body.append(title, meta);

    const collabs = collabNames(g);
    if (collabs.length) {
      const collabLine = document.createElement("p");
      collabLine.className = "game-card__collabs";
      collabLine.textContent = "Collaborators: " + collabs.map((name) => "@" + name).join(", ");
      body.appendChild(collabLine);
    }

    if (canEditGame(g)) {
      const actions = document.createElement("div");
      actions.className = "game-card__actions";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn btn--small";
      editBtn.textContent = isOwn ? "Update / add files" : "Update as collaborator";
      editBtn.title = "Upload files into this game repository";
      editBtn.addEventListener("click", () => {
        setEditTarget(g);
        uploadPanel.scrollIntoView({ behavior: "smooth", block: "start" });
        gameName.focus();
      });
      actions.appendChild(editBtn);
      body.appendChild(actions);
    }

    if (isOwn) {
      const details = document.createElement("details");
      details.className = "game-collab";
      const summary = document.createElement("summary");
      summary.textContent = `Manage collaborators (${collabs.length})`;
      details.appendChild(summary);

      const status = document.createElement("p");
      status.className = "game-collab__status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");

      const list = document.createElement("ul");
      list.className = "game-collab__list";
      for (const name of collabs) {
        const li = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = "@" + name;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "btn btn--small";
        removeBtn.textContent = "Remove";
        removeBtn.setAttribute("aria-label", `Remove collaborator ${name}`);
        removeBtn.addEventListener("click", async () => {
          removeBtn.disabled = true;
          status.textContent = "Removing…";
          status.classList.remove("result--bad");
          try {
            const res = await collabRequest("remove_collaborator", g, name);
            setNotice(res.message || `Removed @${name}.`, false);
            renderGames();
          } catch (err) {
            status.textContent = err && err.message ? err.message : "Could not remove collaborator.";
            status.classList.add("result--bad");
            removeBtn.disabled = false;
          }
        });
        li.append(label, removeBtn);
        list.appendChild(li);
      }
      if (collabs.length) details.appendChild(list);

      const form = document.createElement("form");
      form.className = "game-collab__form";
      const input = document.createElement("input");
      input.type = "text";
      input.name = "username";
      input.maxLength = 32;
      input.placeholder = "GitHub-style username";
      input.autocomplete = "off";
      input.setAttribute("aria-label", `Add collaborator to ${g.title}`);
      const addBtn = document.createElement("button");
      addBtn.type = "submit";
      addBtn.className = "btn btn--small";
      addBtn.textContent = "Add collaborator";
      form.append(input, addBtn);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const username = input.value.trim();
        if (!username) {
          status.textContent = "Enter a username to add.";
          status.classList.add("result--bad");
          input.focus();
          return;
        }
        addBtn.disabled = true;
        status.textContent = "Adding…";
        status.classList.remove("result--bad");
        try {
          const res = await collabRequest("add_collaborator", g, username);
          setNotice(res.message || `Added @${username}.`, false);
          renderGames();
        } catch (err) {
          status.textContent = err && err.message ? err.message : "Could not add collaborator.";
          status.classList.add("result--bad");
          addBtn.disabled = false;
        }
      });
      details.appendChild(form);

      if (collabs.length) {
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn btn--small game-collab__clear";
        clearBtn.textContent = "Clear all collaborators";
        clearBtn.addEventListener("click", async () => {
          if (!window.confirm(`Remove all collaborators from “${g.title}”?`)) return;
          clearBtn.disabled = true;
          status.textContent = "Clearing…";
          status.classList.remove("result--bad");
          try {
            const res = await collabRequest("clear_collaborators", g);
            setNotice(res.message || "Collaborators cleared.", false);
            renderGames();
          } catch (err) {
            status.textContent = err && err.message ? err.message : "Could not clear collaborators.";
            status.classList.add("result--bad");
            clearBtn.disabled = false;
          }
        });
        details.appendChild(clearBtn);
      }

      details.appendChild(status);
      body.appendChild(details);
    }

    if (Array.isArray(g.files) && g.files.length) {
      const details = document.createElement("details");
      details.className = "game-files";
      const summary = document.createElement("summary");
      summary.textContent = `Files (${g.file_count})`;
      details.appendChild(summary);
      const ul = document.createElement("ul");
      for (const f of g.files) {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = f.url;
        link.textContent = f.path || f.name;
        link.title = `Download ${f.name}`;
        const size = document.createElement("span");
        size.className = "file-size";
        size.textContent = fmtSize(f.size);
        li.append(link, size);
        ul.appendChild(li);
      }
      details.appendChild(ul);
      body.appendChild(details);
    }

    card.append(thumbWrap, body);
    return card;
  }

  function renderGames() {
    const query = (searchInput.value || "").trim().toLowerCase();
    const filtered = games.filter((g) => {
      if (!query) return true;
      const hay = [
        g.title,
        g.folder,
        g.owner,
        g.owner_name,
        ...collabNames(g),
        ...(Array.isArray(g.files) ? g.files.map((f) => f.path || f.name) : []),
      ].join(" ").toLowerCase();
      return hay.includes(query);
    });

    gameCount.textContent = filtered.length === games.length
      ? `${games.length} game${games.length === 1 ? "" : "s"}`
      : `${filtered.length} / ${games.length} games`;

    gamesGrid.textContent = "";
    if (!games.length) {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = "No games archived yet — upload the first one!";
      gamesGrid.appendChild(p);
      return;
    }
    if (!filtered.length) {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = `No games match “${searchInput.value.trim()}”.`;
      gamesGrid.appendChild(p);
      return;
    }
    for (const g of filtered) {
      gamesGrid.appendChild(gameCard(g));
    }
  }

  async function loadGames() {
    try {
      const r = await fetch("/games.php?action=list", { cache: "no-store" });
      const { json: j, text } = await readJson(r);
      if (!r.ok || !j || !j.ok) {
        throw new Error(apiErrorMessage(j, text, r.status));
      }
      games = Array.isArray(j.games) ? j.games : [];
      renderGames();
    } catch (err) {
      gamesGrid.textContent = "";
      const p = document.createElement("p");
      p.className = "empty empty--bad";
      const msg = err && err.message ? err.message : "network error";
      p.textContent = msg.includes("PHP is not enabled")
        ? msg
        : `Could not load the archive (${msg}).`;
      gamesGrid.appendChild(p);
    }
  }

  searchInput.addEventListener("input", renderGames);

  /* ───────── boot ───────── */
  renderFileSummary();
  updateDest();
  refreshWhoami();
  loadGames();
})();
