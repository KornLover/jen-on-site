/* ═══════════════════════════════════════════════════════════
   ScribeVG — app logic: book tree, editor, gallery, storage
   ═══════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const LS_KEY = "scribevg.book.v1";
  const $ = (s) => document.querySelector(s);

  /* ── data model ── */
  function blankPage(title) {
    return {
      id: uid(),
      title: title || "New Page",
      html: "<h1>" + (title || "New Page") + "</h1><p>Once upon a time…</p>",
      illustrations: [], // {id, name, svg}
    };
  }
  function blankEntry(title) { return { id: uid(), title: title || "Untitled", notes: "" }; }

  function uid() { return Math.random().toString(36).slice(2, 10); }

  let book = load() || {
    name: "Untitled Book",
    pages: [blankPage("Page 1")],
    characters: [],
    world: [],
  };

  let activePageId = book.pages[0].id;
  let activeIllId = null;
  let editorApi = null; // SVGEditor instance
  let saveTimer = null;

  /* ── persistence ── */
  function load() {
    try { return JSON.parse(localStorage.getItem(LS_KEY)); }
    catch (e) { return null; }
  }
  function saveNow() {
    book.name = $("#projectName").textContent.trim() || "Untitled Book";
    localStorage.setItem(LS_KEY, JSON.stringify(book));
    $("#saveDot").classList.remove("dirty");
    $("#lastSaved").textContent = "saved " + new Date().toLocaleTimeString();
  }
  function scheduleSave() {
    $("#saveDot").classList.add("dirty");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 700);
  }
  window.addEventListener("beforeunload", () => { if (saveTimer) saveNow(); });

  /* ── helpers ── */
  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    $("#toastHost").appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }

  function activePage() { return book.pages.find(p => p.id === activePageId) || book.pages[0]; }

  function countWords(html) {
    const d = document.createElement("div");
    d.innerHTML = html;
    const text = (d.textContent || "").trim();
    return text ? text.split(/\s+/).length : 0;
  }

  /* ══════════ Book tree ══════════ */
  function renderTree() {
    // pages
    const ul = $("#pageList");
    ul.innerHTML = "";
    book.pages.forEach((p, i) => {
      const li = document.createElement("li");
      if (p.id === activePageId) li.classList.add("active");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = p.title;
      name.title = "Double-click to rename";
      name.addEventListener("dblclick", () => beginRename(name, () => {
        p.title = name.textContent.trim() || "Page " + (i + 1);
        renderTree(); renderEditorChrome();
      }));
      name.addEventListener("click", () => { if (name.isContentEditable) return; switchPage(p.id); });
      li.appendChild(name);

      const del = document.createElement("button");
      del.className = "icon-btn"; del.textContent = "✕"; del.title = "Delete page";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if (book.pages.length === 1) return toast("The book needs at least one page.");
        if (!confirm(`Delete “${p.title}”? This cannot be undone.`)) return;
        book.pages = book.pages.filter(x => x.id !== p.id);
        if (activePageId === p.id) activePageId = book.pages[0].id;
        renderTree(); switchPage(activePageId);
      });
      li.appendChild(del);
      ul.appendChild(li);
    });

    renderSimpleList($("#charList"), book.characters, "Character");
    renderSimpleList($("#worldList"), book.world, "Place");

    $("#statsLine").textContent =
      `${book.pages.length} page${book.pages.length !== 1 ? "s" : ""} · ` +
      `${book.pages.reduce((a, p) => a + countWords(p.html), 0)} words`;
  }

  function renderSimpleList(ul, arr, label) {
    ul.innerHTML = "";
    arr.forEach((entry) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = entry.title;
      name.addEventListener("dblclick", () => beginRename(name, () => {
        entry.title = name.textContent.trim() || label;
        renderTree();
      }));
      li.appendChild(name);
      const del = document.createElement("button");
      del.className = "icon-btn"; del.textContent = "✕";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = arr.indexOf(entry);
        if (i > -1) { arr.splice(i, 1); renderTree(); }
      });
      li.appendChild(del);
      ul.appendChild(li);
    });
  }

  function beginRename(nameSpan, done) {
    nameSpan.contentEditable = "true";
    nameSpan.focus();
    const range = document.createRange();
    range.selectNodeContents(nameSpan);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    function finish() {
      nameSpan.contentEditable = "false";
      nameSpan.removeEventListener("blur", finish);
      nameSpan.removeEventListener("keydown", onKey);
      done();
    }
    function onKey(e) {
      if (e.key === "Enter") { e.preventDefault(); nameSpan.blur(); }
      if (e.key === "Escape") { nameSpan.removeEventListener("blur", finish); nameSpan.blur(); renderTree(); }
    }
    nameSpan.addEventListener("blur", finish);
    nameSpan.addEventListener("keydown", onKey);
  }

  function switchPage(id) {
    activePageId = id;
    activeIllId = null;
    editorApi = null;
    document.querySelector('[data-tab="gallery"]').click();
    renderTree();
    renderEditorChrome();
    renderEditor();
    renderGallery();
  }

  /* ══════════ Editor ══════════ */
  function renderEditorChrome() {
    const p = activePage();
    $("#pageTitle").textContent = p.title;
  }

  function renderEditor() {
    const ed = $("#editor");
    ed.innerHTML = activePage().html;
    updateMeta();
  }

  function updateMeta() {
    const html = $("#editor").innerHTML;
    const words = countWords(html);
    const chars = (new DOMParser().parseFromString(html, "text/html").body.textContent || "").length;
    $("#pageMeta").textContent = `${words} words · ${chars} chars`;
  }

  const editor = $("#editor");
  editor.addEventListener("input", () => {
    activePage().html = editor.innerHTML;
    updateMeta();
    scheduleSave();
  });

  // figure selection highlight
  editor.addEventListener("click", (e) => {
    const fig = e.target.closest("figure");
    editor.querySelectorAll("figure.selected").forEach(f => f.classList.remove("selected"));
    if (fig) fig.classList.add("selected");
  });

  /* ── formatting toolbar ── */
  $("#formatBar").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.id === "btnInsertSelected") return;
    editor.focus();
    if (btn.dataset.cmd) {
      document.execCommand(btn.dataset.cmd, false, null);
    } else if (btn.dataset.block) {
      document.execCommand("formatBlock", false, btn.dataset.block === "p" ? "<p>" : "<" + btn.dataset.block + ">");
    } else if (btn.dataset.align) {
      document.execCommand("justify" + btn.dataset.align.charAt(0).toUpperCase() + btn.dataset.align.slice(1), false, null);
    }
    activePage().html = editor.innerHTML;
    scheduleSave();
  });

  /* ══════════ Gallery ══════════ */
  function renderGallery() {
    const host = $("#illList");
    host.innerHTML = "";
    const page = activePage();

    if (!page.illustrations.length) {
      host.innerHTML = '<div class="ill-empty">No illustrations yet.<br>Click <strong>＋ Illustration</strong> to draw one.</div>';
      return;
    }

    page.illustrations.forEach(ill => {
      const card = document.createElement("div");
      card.className = "ill-card" + (ill.id === activeIllId ? " active" : "");
      card.dataset.illId = ill.id;

      const prev = document.createElement("div");
      prev.className = "ill-card__preview";
      if (ill.raster) {
        const img = document.createElement("img");
        img.src = ill.svg;
        img.alt = ill.name;
        prev.appendChild(img);
      } else {
        prev.innerHTML = ill.svg;
      }

      const meta = document.createElement("div");
      meta.className = "ill-card__meta";
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = ill.name;
      name.title = "Double-click to rename";
      name.addEventListener("dblclick", () => beginRename(name, () => {
        ill.name = name.textContent.trim() || "Illustration";
        scheduleSave();
      }));
      meta.appendChild(name);

      const editBtn = document.createElement("button");
      editBtn.className = "icon-btn"; editBtn.textContent = "✎"; editBtn.title = "Edit";
      editBtn.addEventListener("click", (e) => { e.stopPropagation(); openSVGEditor(ill.id); });
      meta.appendChild(editBtn);

      const delBtn = document.createElement("button");
      delBtn.className = "icon-btn"; delBtn.textContent = "✕"; delBtn.title = "Delete";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!confirm(`Delete illustration “${ill.name}”?`)) return;
        page.illustrations = page.illustrations.filter(x => x.id !== ill.id);
        if (activeIllId === ill.id) activeIllId = null;
        renderGallery(); scheduleSave();
      });
      meta.appendChild(delBtn);

      card.appendChild(prev);
      card.appendChild(meta);
      card.addEventListener("click", () => openSVGEditor(ill.id));
      host.appendChild(card);
    });
  }

  /* ══════════ SVG editor tab ══════════ */
  function openSVGEditor(illId) {
    const page = activePage();
    const ill = page.illustrations.find(x => x.id === illId);
    if (!ill) return;
    activeIllId = illId;

    // switch tab
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === "svg"));
    $("#tab-gallery").hidden = true;
    $("#tab-svg").hidden = false;
    $("#btnBackToGallery").hidden = false;

    editorApi = SVGEditor.mount($("#svgEditorMount"), {
      onChange: () => scheduleSave(),
      onApply: (svgString) => {
        ill.svg = svgString;
        scheduleSave();
        renderGallery();
        toast(`“${ill.name}” updated`);
      },
    });
    editorApi.setSVG(ill.svg || emptySVG());

    renderGallery();
  }

  function emptySVG() {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360"></svg>`;
  }

  function backToGallery() {
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === "gallery"));
    $("#tab-gallery").hidden = false;
    $("#tab-svg").hidden = true;
    $("#btnBackToGallery").hidden = true;
    editorApi = null;
    renderGallery();
  }

  $("#btnBackToGallery").addEventListener("click", backToGallery);

  /* ── tabs ── */
  document.querySelectorAll(".tab").forEach(tab => {
    tab.addEventListener("click", () => {
      if (tab.dataset.tab === "gallery") backToGallery();
      else {
        // entering the editor without an illustration: edit first or create one
        const page = activePage();
        if (!activeIllId) {
          if (page.illustrations.length) openSVGEditor(page.illustrations[0].id);
          else newIllustration();
        }
      }
    });
  });

  /* ── new illustration ── */
  function newIllustration() {
    const page = activePage();
    const n = page.illustrations.length + 1;
    const ill = { id: uid(), name: "Illustration " + n, svg: emptySVG() };
    page.illustrations.push(ill);
    scheduleSave();
    renderGallery();
    openSVGEditor(ill.id);
  }
  $("#btnNewIll").addEventListener("click", newIllustration);

  /* ── insert selected illustration into text ── */
  $("#btnInsertSelected").addEventListener("click", () => {
    const page = activePage();
    let ill = page.illustrations.find(x => x.id === activeIllId);
    if (!ill && page.illustrations.length) ill = page.illustrations[page.illustrations.length - 1];
    if (!ill) return toast("Create an illustration first.");

    editor.focus();
    const cap = document.createElement("figcaption");
    cap.textContent = ill.name;
    const figure = document.createElement("figure");
    figure.classList.add("svg-fig");
    figure.innerHTML = ill.svg;
    figure.appendChild(cap);

    const sel = getSelection();
    if (sel.rangeCount && editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(figure);
    } else {
      editor.appendChild(figure);
    }
    activePage().html = editor.innerHTML;
    updateMeta();
    scheduleSave();
    toast(`Inserted “${ill.name}”`);
  });

  // double-click a figure in text → edit it
  editor.addEventListener("dblclick", (e) => {
    const fig = e.target.closest("figure");
    if (!fig) return;
    // match by inner svg markup
    const svgHtml = fig.querySelector("svg") ? fig.querySelector("svg").outerHTML : null;
    if (!svgHtml) return;
    const page = activePage();
    const norm = (s) => s.replace(/\s+/g, " ").trim();
    const found = page.illustrations.find(x => norm(x.svg) === norm(svgHtml));
    if (found) openSVGEditor(found.id);
  });

  /* ══════════ Tree actions ══════════ */
  function addPage() {
    const p = blankPage("Page " + (book.pages.length + 1));
    book.pages.push(p);
    switchPage(p.id);
    scheduleSave();
    toast(`Added ${p.title}`);
  }
  $("#btnAddPage").addEventListener("click", addPage);
  $("#btnAddPage2").addEventListener("click", addPage);
  $("#btnAddChar").addEventListener("click", () => {
    book.characters.push(blankEntry("New Character"));
    renderTree(); scheduleSave();
  });
  $("#btnAddWorld").addEventListener("click", () => {
    book.world.push(blankEntry("New Place"));
    renderTree(); scheduleSave();
  });

  /* ══════════ Jraw embed + publishing ══════════ */
  const JRAW_URL_KEY = "scribevg.jrawUrl";
  const UPLOAD_BASE_KEY = "scribevg.uploadBase";
  let pendingJrawImg = null;

  function identity() {
    let user = localStorage.getItem("scribevg.user");
    let uid = localStorage.getItem("scribevg.uid");
    if (!uid) { uid = Math.random().toString(16).slice(2, 10); localStorage.setItem("scribevg.uid", uid); }
    return { user: user || "guest", uid };
  }

  const jrawUrl = () => localStorage.getItem(JRAW_URL_KEY) || "https://jen-on.top/jraw/?embed=1";
  const uploadBase = () => localStorage.getItem(UPLOAD_BASE_KEY) || "https://jen-on.top";

  function openJraw() {
    const modal = $("#jrawModal");
    const urlIn = $("#jrawUrl");
    urlIn.value = jrawUrl();
    const base = jrawUrl();
    const src = /[?&]embed=1/.test(base) ? base : base + (base.includes("?") ? "&embed=1" : "?embed=1");
    $("#jrawFrame").src = src;
    modal.hidden = false;
  }
  function closeJraw() {
    $("#jrawModal").hidden = true;
    $("#jrawFrame").src = "about:blank";
    pendingJrawImg = null;
    $("#btnJrawPlace").hidden = true;
  }
  $("#btnJraw").addEventListener("click", openJraw);
  $("#btnJrawClose").addEventListener("click", closeJraw);
  $("#jrawModal").addEventListener("click", (e) => { if (e.target === $("#jrawModal")) closeJraw(); });
  $("#jrawUrl").addEventListener("change", (e) => {
    localStorage.setItem(JRAW_URL_KEY, e.target.value.trim());
    openJraw(); // reload frame with new URL
  });

  // Jraw (iframe) hands us a PNG or animated GIF via postMessage
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "jraw:img" || !e.data.dataUrl) return;
    try {
      const originHost = new URL(e.origin).hostname;
      const allowed = originHost.endsWith("jen-on.top") || originHost === "localhost" || originHost === "127.0.0.1";
      if (!allowed) return;
    } catch (err) { return; }
    pendingJrawImg = e.data.dataUrl;
    $("#btnJrawPlace").hidden = false;
    toast("Drawing received — click ✓ Place drawing");
  });

  $("#btnJrawPlace").addEventListener("click", () => {
    if (!pendingJrawImg) return;
    const page = activePage();
    const ill = { id: uid(), name: "Drawing " + (page.illustrations.length + 1), svg: pendingJrawImg, raster: true };
    page.illustrations.push(ill);
    editor.focus();
    const figure = document.createElement("figure");
    figure.classList.add("svg-fig");
    const img = document.createElement("img");
    img.src = pendingJrawImg;
    figure.appendChild(img);
    const cap = document.createElement("figcaption");
    cap.textContent = ill.name;
    figure.appendChild(cap);
    const sel = getSelection();
    if (sel.rangeCount && editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(figure);
    } else {
      editor.appendChild(figure);
    }
    activePage().html = editor.innerHTML;
    updateMeta();
    scheduleSave();
    renderGallery();
    closeJraw();
    toast("Placed into page and gallery");
  });

  // Publish: upload the exported book HTML to /uploads/writings
  $("#btnPublish").addEventListener("click", async () => {
    saveNow();
    const html = exportHtmlString();
    try {
      const id = identity();
      const fd = new FormData();
      fd.append("dir", "writings");
      fd.append("user", id.user);
      fd.append("uid", id.uid);
      fd.append("name", book.name);
      fd.append("file", new Blob([html], { type: "text/html" }), slug(book.name) + ".html");
      const r = await fetch(uploadBase() + "/upload.php", { method: "POST", body: fd });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "Publish failed");
      if (!localStorage.getItem("scribevg.user")) {
        const who = prompt("Published! Save an artist name for future uploads:", id.user);
        if (who) localStorage.setItem("scribevg.user", who.trim().toLowerCase());
      }
      toast("Published → " + j.url);
      prompt("Shareable link:", uploadBase() + j.url);
    } catch (err) {
      toast("✗ " + err.message);
      const base = prompt("Upload endpoint unreachable. Enter the site base URL:", uploadBase());
      if (base) { localStorage.setItem(UPLOAD_BASE_KEY, base.trim()); toast("Upload base saved — try again"); }
    }
  });

  /* ══════════ Top bar ══════════ */
  $("#btnSave").addEventListener("click", () => { saveNow(); toast("Book saved"); });

  $("#btnExport").addEventListener("click", exportBook);

  function exportBook() {
    const blob = new Blob([exportHtmlString()], { type: "text/html" });
    download(blob, slug(book.name) + ".html");
    toast("Book exported as HTML");
  }

  function exportHtmlString() {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(book.name)}</title>
<style>
body{font-family:Georgia,serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.7;color:#243044}
h1{font-family:system-ui,sans-serif;border-bottom:2px solid #e8998d;padding-bottom:8px}
h2{font-family:system-ui,sans-serif;margin-top:2.2em}
figure{margin:2em auto;text-align:center}
figure svg{max-width:100%;background:#fff;border:1px solid #eef1f6;border-radius:12px;padding:8px;box-sizing:border-box}
figcaption{font-size:13px;color:#6b7a90;margin-top:6px}
blockquote{border-left:3px solid #e8998d;padding:8px 16px;background:#fdeae6;border-radius:0 8px 8px 0;font-style:italic}
.page{margin-bottom:4em}
</style>
</head>
<body>
<h1>${esc(book.name)}</h1>
${book.pages.map(p => `<div class="page"><h2>${esc(p.title)}</h2>${p.html}</div>`).join("\n<hr>\n")}
</body></html>`;
    return html;
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "book"; }
  function download(blob, filename) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ── project name ── */
  const pn = $("#projectName");
  pn.textContent = book.name;
  pn.addEventListener("input", scheduleSave);
  pn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pn.blur(); } });

  /* ══════════ Keyboard shortcuts ══════════ */
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === "s") { e.preventDefault(); saveNow(); toast("Book saved"); }
    if (k === "i" && !e.shiftKey && document.activeElement === editor) {
      // let Ctrl+I be italic; use Ctrl+Shift+I for illustration
      return;
    }
    if (k === "i" && e.shiftKey) { e.preventDefault(); newIllustration(); }
  });

  /* ══════════ Resizable panes ══════════ */
  document.querySelectorAll(".gutter").forEach(g => {
    g.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      g.classList.add("active");
      g.setPointerCapture(e.pointerId);
      const left = g.dataset.gutter === "left";
      const pane = left ? $("#paneTree") : $("#paneInspector");
      const startX = e.clientX, startW = pane.getBoundingClientRect().width;

      function move(ev) {
        const dx = ev.clientX - startX;
        const w = left ? startW + dx : startW - dx;
        pane.style.flex = `0 0 ${Math.max(150, Math.min(500, w))}px`;
      }
      function up() {
        g.classList.remove("active");
        g.removeEventListener("pointermove", move);
        g.removeEventListener("pointerup", up);
      }
      g.addEventListener("pointermove", move);
      g.addEventListener("pointerup", up);
    });
  });

  /* ══════════ Boot ══════════ */
  if (!load()) saveNow(); // seed first run
  renderTree();
  renderEditorChrome();
  renderEditor();
  renderGallery();
})();
