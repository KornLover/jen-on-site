/* ═══════════════════════════════════════════════════════════
   Jraw — original frame-based drawing engine (GPLv3)
   Stamp brushes with stylus pressure (or velocity simulation),
   soft airbrush, marker, blender, eraser, symmetry, layers with
   blend modes, frame timeline with onion skin + GIF89a encoder
   for animated transparent stickers. No code from any other
   project is used.
   ═══════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const EMBED = new URLSearchParams(location.search).has("embed");

  /* ── document model: frames × layers ── */
  const doc = { w: 512, h: 512, frames: [], activeFrame: 0, fps: 12 };
  const view = $("#view");
  const vctx = view.getContext("2d");

  function newLayer(name) {
    const cv = document.createElement("canvas");
    cv.width = doc.w; cv.height = doc.h;
    return { cv, ctx: cv.getContext("2d"), name: name || "Layer 1", visible: true, opacity: 1, blend: "source-over" };
  }
  function newFrame(name) {
    return { name: name || "Frame " + (doc.frames.length + 1), layers: [newLayer()], active: 0 };
  }
  function frame() { return doc.frames[doc.activeFrame]; }
  function layer() { const f = frame(); return f.layers[f.active]; }

  function init(w, h) {
    doc.w = w; doc.h = h;
    doc.frames = [newFrame("Frame 1")];
    doc.activeFrame = 0;
    view.width = w; view.height = h;
    render(); renderLayers(); renderFrames(); updateDocInfo();
  }

  function updateDocInfo() {
    $("#docInfo").textContent = `${doc.w} × ${doc.h} · ${doc.frames.length} frame${doc.frames.length !== 1 ? "s" : ""} · ${frame().layers.length} layer${frame().layers.length !== 1 ? "s" : ""}`;
  }

  /* ── compositing ── */
  let renderQueued = false;
  function render() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      vctx.clearRect(0, 0, doc.w, doc.h);
      // onion skin: ghost of previous frame
      if (onion && !playing && doc.frames.length > 1) {
        const prev = doc.frames[(doc.activeFrame - 1 + doc.frames.length) % doc.frames.length];
        vctx.globalAlpha = 0.22;
        for (const l of prev.layers) {
          if (!l.visible) continue;
          vctx.globalCompositeOperation = l.blend;
          vctx.drawImage(l.cv, 0, 0);
        }
        vctx.globalAlpha = 1;
        vctx.globalCompositeOperation = "source-over";
      }
      for (const l of frame().layers) {
        if (!l.visible || l.opacity === 0) continue;
        vctx.globalAlpha = l.opacity;
        vctx.globalCompositeOperation = l.blend;
        vctx.drawImage(l.cv, 0, 0);
      }
      vctx.globalAlpha = 1;
      vctx.globalCompositeOperation = "source-over";
    });
  }

  /* ── settings ── */
  const settings = {
    tool: "pen", color: "#e8998d", alpha: 1,
    get size() { return +$("#pSize").value; },
    get softness() { return +$("#pSoft").value / 100; },
    get spacing() { return +$("#pSpace").value / 100; },
    get symmetry() { return $("#pSym").value; },
  };
  let onion = true;
  let playing = false;
  const recents = [];

  ["pSize", "pOpacity", "pSoft", "pSpace"].forEach(id => {
    $("#" + id).addEventListener("input", () => {
      $("#vSize").textContent = $("#pSize").value;
      $("#vOpacity").textContent = $("#pOpacity").value;
      $("#vSoft").textContent = $("#pSoft").value;
      $("#vSpace").textContent = $("#pSpace").value;
      settings.alpha = +$("#pOpacity").value / 100;
    });
  });
  settings.alpha = 1;

  $("#colorIn").addEventListener("input", (e) => { settings.color = e.target.value; pushRecent(e.target.value); });
  $("#toolGrid").addEventListener("click", (e) => {
    const b = e.target.closest(".tool");
    if (!b) return;
    settings.tool = b.dataset.tool;
    document.querySelectorAll("#toolGrid .tool").forEach(t => t.classList.toggle("on", t === b));
  });
  function pushRecent(c) {
    const i = recents.indexOf(c);
    if (i > -1) recents.splice(i, 1);
    recents.unshift(c);
    if (recents.length > 12) recents.pop();
    renderSwatches();
  }
  function renderSwatches() {
    const host = $("#swatches");
    host.innerHTML = "";
    for (const c of recents) {
      const s = document.createElement("button");
      s.className = "swatch"; s.style.background = c; s.title = c;
      s.addEventListener("click", () => { settings.color = c; $("#colorIn").value = c; });
      host.appendChild(s);
    }
  }
  ["#243044", "#e8998d", "#f7d488", "#8fb8f0", "#7ac9a3", "#c9a3e0",
   "#ffffff", "#a5b2c4", "#5b6ee1", "#d97c6d", "#3f7d5a", "#1d1d2b"].forEach(pushRecent);

  /* ── brush engine ── */
  const BRUSH = {
    pen:     { hard: 0,   alphaMul: 1.0,  sizeMul: 1.0 },
    soft:    { hard: 1,   alphaMul: 0.12, sizeMul: 1.6 },
    marker:  { hard: 0,   alphaMul: 0.45, sizeMul: 1.2 },
    blender: { hard: 1,   alphaMul: 0.25, sizeMul: 1.4 },
    eraser:  { hard: 0.3, alphaMul: 0.9,  sizeMul: 1.0 },
  };

  let stroke = null;

  function canvasPt(e) {
    const r = view.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (doc.w / r.width), y: (e.clientY - r.top) * (doc.h / r.height) };
  }
  function realPressure(e) { return (e.pointerType === "pen" && e.pressure > 0) ? e.pressure : null; }
  function simPressure(speed) { return Math.max(0.2, Math.min(1, 1 - speed / 40)); }

  function stamp(ctx, x, y, r, color, alpha, hardness, erase) {
    if (r < 0.4) r = 0.4;
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    if (hardness >= 0.99) {
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    } else {
      const g = ctx.createRadialGradient(x, y, r * hardness * 0.85, x, y, r);
      const [rr, gg, bb] = hexRgb(color);
      g.addColorStop(0, `rgba(${rr},${gg},${bb},${alpha})`);
      g.addColorStop(1, `rgba(${rr},${gg},${bb},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  function hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function sampledColorAt(x, y, r) {
    const s = Math.max(2, Math.round(r));
    const d = vctx.getImageData(Math.max(0, x - s), Math.max(0, y - s), s * 2, s * 2).data;
    let rr = 0, gg = 0, bb = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) {
      if (d[i + 3] < 10) continue;
      rr += d[i]; gg += d[i + 1]; bb += d[i + 2]; n++;
    }
    if (!n) return null;
    return "#" + [rr, gg, bb].map(c => Math.round(c / n).toString(16).padStart(2, "0")).join("");
  }

  function symmetryPoints(p) {
    const pts = [p];
    if (settings.symmetry === "v" || settings.symmetry === "both") pts.push({ x: doc.w - p.x, y: p.y });
    if (settings.symmetry === "h" || settings.symmetry === "both") pts.push({ x: p.x, y: doc.h - p.y });
    if (settings.symmetry === "both") pts.push({ x: doc.w - p.x, y: doc.h - p.y });
    return pts;
  }

  function stampLine(ctx, from, to, radius, color, alpha, hardness, erase, spacing) {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.floor(dist / spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      for (const sp of symmetryPoints(p)) stamp(ctx, sp.x, sp.y, radius, color, alpha, hardness, erase);
    }
    return steps * spacing;
  }

  /* ── pointer handling ── */
  view.addEventListener("pointerdown", (e) => {
    const p = canvasPt(e);
    view.setPointerCapture(e.pointerId);

    if (settings.tool === "picker" || e.altKey) {
      const d = vctx.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data;
      if (d[3] > 0) {
        const hex = "#" + [d[0], d[1], d[2]].map(c => c.toString(16).padStart(2, "0")).join("");
        settings.color = hex; $("#colorIn").value = hex; pushRecent(hex);
        toast("Picked " + hex);
      }
      return;
    }

    const l = layer();
    pushUndo();
    const cfg = BRUSH[settings.tool];
    stroke = {
      l, cfg, erase: settings.tool === "eraser",
      last: p, carry: 0, pressure: realPressure(e) ?? 1,
      color: settings.tool === "blender" ? (sampledColorAt(p.x, p.y, settings.size) || settings.color) : settings.color,
    };
    const r = effectiveRadius(stroke.pressure);
    for (const sp of symmetryPoints(p)) stamp(l.ctx, sp.x, sp.y, r, stroke.color, settings.alpha * cfg.alphaMul, hardnessOf(cfg), stroke.erase);
    render();
  });

  view.addEventListener("pointermove", (e) => {
    const p = canvasPt(e);
    $("#posInfo").textContent = `${Math.round(p.x)}, ${Math.round(p.y)}`;
    if (!stroke) return;

    const speed = Math.hypot(p.x - stroke.last.x, p.y - stroke.last.y);
    stroke.pressure = realPressure(e) ?? simPressure(speed);
    const r = effectiveRadius(stroke.pressure);
    const step = Math.max(1, r * 2 * settings.spacing);

    stroke.carry += speed;
    if (stroke.carry < step) return;
    const consumed = stampLine(stroke.l.ctx, stroke.last, p, r, stroke.color, settings.alpha * stroke.cfg.alphaMul, hardnessOf(stroke.cfg), stroke.erase, step);
    stroke.carry -= consumed || step;
    stroke.last = p;

    if (settings.tool === "blender") {
      const c = sampledColorAt(p.x, p.y, r);
      if (c) stroke.color = c;
    }
    render();
  });

  function effectiveRadius(pressure) {
    return Math.max(0.5, settings.size * BRUSH[settings.tool].sizeMul * (0.35 + 0.65 * pressure) / 2);
  }
  function hardnessOf(cfg) {
    return Math.max(settings.tool === "soft" ? 0.05 : 0, Math.min(1, 1 - cfg.hard - (1 - cfg.hard) * settings.softness));
  }

  view.addEventListener("pointerup", () => { if (stroke) { stroke = null; renderFrames(); } });
  view.addEventListener("pointerleave", () => { $("#posInfo").textContent = "—"; });
  view.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });

  /* ── undo / redo (per frame+layer) ── */
  const undoStack = [], redoStack = [];
  function pushUndo() {
    const f = frame(), l = f.layers[f.active];
    undoStack.push({ fi: doc.activeFrame, li: f.active, data: l.ctx.getImageData(0, 0, doc.w, doc.h) });
    if (undoStack.length > 25) undoStack.shift();
    redoStack.length = 0;
  }
  function undo() {
    const u = undoStack.pop();
    if (!u) return toast("Nothing to undo");
    const l = doc.frames[u.fi].layers[u.li];
    redoStack.push({ fi: u.fi, li: u.li, data: l.ctx.getImageData(0, 0, doc.w, doc.h) });
    l.ctx.putImageData(u.data, 0, 0);
    render(); renderLayers(); renderFrames();
  }
  function redo() {
    const r = redoStack.pop();
    if (!r) return toast("Nothing to redo");
    const l = doc.frames[r.fi].layers[r.li];
    undoStack.push({ fi: r.fi, li: r.li, data: l.ctx.getImageData(0, 0, doc.w, doc.h) });
    l.ctx.putImageData(r.data, 0, 0);
    render(); renderLayers(); renderFrames();
  }
  $("#btnUndo").addEventListener("click", undo);
  $("#btnRedo").addEventListener("click", redo);

  /* ── layers UI (per frame) ── */
  function renderLayers() {
    const f = frame();
    const host = $("#layerList");
    host.innerHTML = "";
    [...f.layers].reverse().forEach((l) => {
      const idx = f.layers.indexOf(l);
      const row = document.createElement("div");
      row.className = "layer" + (idx === f.active ? " active" : "");

      const th = document.createElement("canvas");
      th.className = "thumb"; th.width = 30; th.height = 30;
      th.getContext("2d").drawImage(l.cv, 0, 0, 30, 30);
      row.appendChild(th);

      const name = document.createElement("span");
      name.className = "lname"; name.textContent = l.name; name.title = l.name;
      row.appendChild(name);

      const blend = document.createElement("select");
      blend.className = "blend";
      for (const m of ["source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "difference"]) {
        const o = document.createElement("option"); o.value = m; o.textContent = m.replace("source-over", "normal"); blend.appendChild(o);
      }
      blend.value = l.blend;
      blend.addEventListener("change", () => { l.blend = blend.value; render(); });
      blend.addEventListener("click", (e) => e.stopPropagation());
      row.appendChild(blend);

      const vis = document.createElement("button");
      vis.className = "icon-btn"; vis.textContent = l.visible ? "👁" : "⃰";
      vis.title = "Toggle visibility";
      vis.addEventListener("click", (e) => { e.stopPropagation(); l.visible = !l.visible; render(); renderLayers(); });
      row.appendChild(vis);

      const del = document.createElement("button");
      del.className = "icon-btn"; del.textContent = "✕"; del.title = "Delete layer";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if (f.layers.length === 1) return toast("The frame needs one layer");
        if (!confirm(`Delete “${l.name}”?`)) return;
        f.layers.splice(idx, 1);
        f.active = Math.min(f.active, f.layers.length - 1);
        render(); renderLayers();
      });
      row.appendChild(del);

      row.addEventListener("click", () => { f.active = idx; renderLayers(); });
      host.appendChild(row);
    });
  }
  $("#btnAddLayer").addEventListener("click", () => {
    const f = frame();
    f.layers.splice(f.active + 1, 0, newLayer("Layer " + (f.layers.length + 1)));
    f.active++;
    render(); renderLayers(); updateDocInfo();
  });

  /* ── frames timeline ── */
  function renderFrames() {
    const host = $("#frameStrip");
    host.innerHTML = "";
    doc.frames.forEach((f, i) => {
      const cell = document.createElement("div");
      cell.className = "frame-cell" + (i === doc.activeFrame ? " active" : "");
      const th = document.createElement("canvas");
      th.width = 44; th.height = 44;
      const tc = th.getContext("2d");
      for (const l of f.layers) {
        if (!l.visible) continue;
        tc.globalAlpha = l.opacity;
        tc.drawImage(l.cv, 0, 0, 44, 44);
      }
      cell.appendChild(th);
      const cap = document.createElement("span");
      cap.textContent = i + 1;
      cell.appendChild(cap);
      cell.addEventListener("click", () => {
        if (playing) return;
        doc.activeFrame = i;
        render(); renderLayers(); renderFrames();
      });
      host.appendChild(cell);
    });
    updateDocInfo();
  }
  $("#btnAddFrame").addEventListener("click", () => {
    doc.frames.splice(doc.activeFrame + 1, 0, newFrame());
    doc.activeFrame++;
    render(); renderLayers(); renderFrames();
    toast("Added frame " + (doc.activeFrame + 1));
  });
  $("#btnDupFrame").addEventListener("click", () => {
    const src = frame();
    const copy = newFrame();
    copy.layers = src.layers.map(l => {
      const nl = newLayer(l.name);
      nl.ctx.drawImage(l.cv, 0, 0);
      nl.visible = l.visible; nl.opacity = l.opacity; nl.blend = l.blend;
      return nl;
    });
    doc.frames.splice(doc.activeFrame + 1, 0, copy);
    doc.activeFrame++;
    render(); renderLayers(); renderFrames();
    toast("Duplicated frame");
  });
  $("#btnDelFrame").addEventListener("click", () => {
    if (doc.frames.length === 1) return toast("Need at least one frame");
    if (!confirm(`Delete ${frame().name}?`)) return;
    doc.frames.splice(doc.activeFrame, 1);
    doc.activeFrame = Math.min(doc.activeFrame, doc.frames.length - 1);
    render(); renderLayers(); renderFrames();
  });

  /* ── playback ── */
  let playTimer = null;
  $("#btnPlay").addEventListener("click", () => {
    playing = !playing;
    $("#btnPlay").textContent = playing ? "⏸" : "▶";
    if (playing) {
      doc.fps = Math.max(1, +$("#pFps").value || 12);
      playTimer = setInterval(() => {
        doc.activeFrame = (doc.activeFrame + 1) % doc.frames.length;
        render(); renderFrames();
      }, 1000 / doc.fps);
    } else {
      clearInterval(playTimer);
    }
  });
  $("#btnOnion").addEventListener("click", () => {
    onion = !onion;
    $("#btnOnion").classList.toggle("on", onion);
    render();
  });

  /* ── export ── */
  function flatten() {
    const out = document.createElement("canvas");
    out.width = doc.w; out.height = doc.h;
    const c = out.getContext("2d");
    for (const l of frame().layers) {
      if (!l.visible) continue;
      c.globalAlpha = l.opacity;
      c.globalCompositeOperation = l.blend;
      c.drawImage(l.cv, 0, 0);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    return out;
  }

  function flattenFrame(f) {
    const out = document.createElement("canvas");
    out.width = doc.w; out.height = doc.h;
    const c = out.getContext("2d");
    for (const l of f.layers) {
      if (!l.visible) continue;
      c.globalAlpha = l.opacity;
      c.globalCompositeOperation = l.blend;
      c.drawImage(l.cv, 0, 0);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    return out;
  }

  function download(canvasOrBlob, name) {
    const a = document.createElement("a");
    if (canvasOrBlob instanceof Blob) {
      a.href = URL.createObjectURL(canvasOrBlob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } else {
      a.href = canvasOrBlob.toDataURL("image/png");
      a.download = name;
      a.click();
    }
  }

  $("#btnExport").addEventListener("click", () => {
    download(flatten(), (name() || "drawing") + ".png");
    toast("PNG downloaded");
  });

  function sticker512(source) {
    const out = document.createElement("canvas");
    out.width = 512; out.height = 512;
    const c = out.getContext("2d");
    c.drawImage(source, 0, 0, doc.w, doc.h, 0, 0, 512, 512);
    return out;
  }

  $("#btnSticker").addEventListener("click", () => {
    download(sticker512(flatten()), (name() || "sticker") + "-512.png");
    toast("512×512 sticker downloaded");
  });

  $("#btnGif").addEventListener("click", () => {
    if (doc.frames.length < 2) return toast("Add frames first — GIF needs 2+");
    try {
      const frames = doc.frames.map(flattenFrame);
      const blobs = encodeGif(frames, Math.min(512, doc.w), Math.round(100 / doc.fps));
      download(new Blob([blobs], { type: "image/gif" }), (name() || "sticker") + ".gif");
      toast(`Animated GIF: ${frames.length} frames @ ${doc.fps}fps`);
    } catch (err) {
      toast("GIF encoding failed: " + err.message);
    }
  });

  function name() {
    return ($("#uploadName").value || "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+$/g, "");
  }

  /* ── identity: session first (sign-in at jen-on.top), else local artist id ── */
  function identity() {
    let user = localStorage.getItem("jraw.user");
    let uid = localStorage.getItem("jraw.uid");
    if (!uid) { uid = Math.random().toString(16).slice(2, 10); localStorage.setItem("jraw.uid", uid); }
    return { user: user || "guest", uid };
  }
  (async () => {
    try {
      const r = await fetch("upload.php?action=whoami");
      const j = await r.json();
      if (j.ok) {
        const el = $("#whoami");
        el.textContent = j.signedIn ? `· 👤 ${j.user}` : "· guest";
        if (j.signedIn) {
          const inp = $("#uploadUser");
          inp.value = j.user;
          inp.disabled = true;
          inp.title = "Signed in — uploads are filed under your account";
        }
      }
    } catch (e) { /* no PHP on this host — guest identity still works */ }
  })();

  /* ── upload ── */
  $("#btnUpload").addEventListener("click", () => {
    $("#uploadResult").textContent = "";
    $("#uploadResult").className = "result";
    $("#uploadUser").value = localStorage.getItem("jraw.user") || "";
    $("#dlgUpload").showModal();
  });
  $("#uploadCancel").addEventListener("click", () => $("#dlgUpload").close());

  $("#uploadForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const dir = $("#uploadDir").value;
    const animated = dir === "stickers" && doc.frames.length > 1;
    let blob;
    if (animated) {
      const frames = doc.frames.map(flattenFrame);
      blob = new Blob([encodeGif(frames, Math.min(512, doc.w), Math.round(100 / doc.fps))], { type: "image/gif" });
    } else if (dir === "stickers") {
      blob = await new Promise(res => sticker512(flatten()).toBlob(res, "image/png"));
    } else {
      blob = await new Promise(res => flatten().toBlob(res, "image/png"));
    }
    const res = $("#uploadResult");
    res.textContent = "Uploading…"; res.className = "result";
    try {
      const id = identity();
      const fd = new FormData();
      fd.append("dir", dir);
      fd.append("user", id.user);
      fd.append("uid", id.uid);
      fd.append("name", name());
      fd.append("file", blob, animated ? "sticker.gif" : "art.png");
      const r = await fetch("upload.php", { method: "POST", body: fd });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "Upload failed");
      res.className = "result ok";
      res.innerHTML = `✓ <a href="${j.url}" target="_blank" rel="noopener">${j.url}</a>`;
      toast(animated ? "Animated sticker uploaded!" : "Uploaded for " + j.user);
    } catch (err) {
      res.className = "result err";
      res.textContent = "✗ " + err.message;
    }
  });

  $("#uploadUser").addEventListener("input", (e) => {
    localStorage.setItem("jraw.user", e.target.value.trim().toLowerCase());
  });

  /* ── library (browse uploads) ── */
  let libDir = "drawings";
  $("#btnLibrary").addEventListener("click", () => { $("#dlgLibrary").showModal(); loadLib(); });
  $("#libClose").addEventListener("click", () => $("#dlgLibrary").close());
  document.querySelectorAll(".lib-tabs .tab").forEach(t => t.addEventListener("click", () => {
    libDir = t.dataset.lib;
    document.querySelectorAll(".lib-tabs .tab").forEach(x => x.classList.toggle("on", x === t));
    loadLib();
  }));
  async function loadLib() {
    const grid = $("#libGrid");
    grid.innerHTML = "<p class='hint'>Loading…</p>";
    try {
      const id = identity();
      const r = await fetch(`upload.php?action=list&dir=${libDir}&user=${encodeURIComponent(id.user)}&uid=${id.uid}`);
      const j = await r.json();
      grid.innerHTML = "";
      if (!j.files.length) { grid.innerHTML = "<p class='hint'>Nothing uploaded yet.</p>"; return; }
      for (const f of j.files) {
        const item = document.createElement("div");
        item.className = "lib-item";
        const img = document.createElement("img");
        img.loading = "lazy"; img.src = f.url; img.alt = f.name;
        const cap = document.createElement("div");
        cap.className = "cap"; cap.textContent = f.name;
        item.appendChild(img); item.appendChild(cap);
        item.addEventListener("click", () => {
          const l = newLayer("lib-" + f.name.slice(0, 12));
          const im = new Image();
          im.onload = () => {
            const k = Math.min(doc.w / im.width, doc.h / im.height);
            l.ctx.drawImage(im, (doc.w - im.width * k) / 2, (doc.h - im.height * k) / 2, im.width * k, im.height * k);
            frame().layers.splice(frame().active + 1, 0, l);
            frame().active++;
            render(); renderLayers(); renderFrames();
            $("#dlgLibrary").close();
            toast("Placed into new layer");
          };
          im.src = f.url;
        });
        grid.appendChild(item);
      }
    } catch (e) {
      grid.innerHTML = "<p class='hint'>Library needs upload.php on this host.</p>";
    }
  }

  /* ── KLIPY GIFs & stickers (client-side, per KLIPY requirements) ──
     Get a free API key at https://partner.klipy.com/ → API Keys and
     paste it below. While the key is in Testing mode it is limited to
     100 requests/hour; request Production access for unlimited use.
     Media is loaded straight from KLIPY's URLs and never proxied or
     re-hosted. GIFs and stickers live in their own picker dialog. */
  const KLIPY_APP_KEY = ""; // e.g. "abc123..." from partner.klipy.com
  const KLIPY_BASE = "https://api.klipy.com/api/v1";
  let klipyKind = "gifs";      // "gifs" | "stickers"
  let klipyQuery = "";
  let klipyPage = 1;
  let klipyHasNext = false;
  let klipyBusy = false;

  function klipyCustomerId() {
    let cid = localStorage.getItem("jraw.customer_id");
    if (!cid) {
      cid = (crypto.randomUUID && crypto.randomUUID()) ||
        (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
      localStorage.setItem("jraw.customer_id", cid);
    }
    return cid;
  }

  function klipyMediaUrl(item) {
    // Prefer a compact animated format; keep the KLIPY URL verbatim.
    const f = item && item.file;
    if (!f) return "";
    const sizes = ["md", "sm", "hd", "xs"];
    for (const s of sizes) {
      const sz = f[s];
      if (!sz) continue;
      if (klipyKind === "stickers") {
        const pick = sz.webp || sz.png || sz.gif || sz.webm;
        if (pick && pick.url) return pick.url;
      } else {
        const pick = sz.webp || sz.gif || sz.mp4 || sz.webm;
        if (pick && pick.url) return pick.url;
      }
    }
    return "";
  }

  async function klipyFetch(page) {
    const q = klipyQuery.trim();
    const endpoint = q ? "search" : "trending";
    const url = new URL(`${KLIPY_BASE}/${encodeURIComponent(KLIPY_APP_KEY)}/${klipyKind}/${endpoint}`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", "24");
    url.searchParams.set("customer_id", klipyCustomerId());
    url.searchParams.set("locale", "en_US");
    url.searchParams.set("content_filter", "medium");
    if (q) url.searchParams.set("q", q);
    const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || !json.result) {
      const msg = (json && json.errors && (json.errors.message || json.errors.error)) || `HTTP ${res.status}`;
      throw new Error(Array.isArray(msg) ? msg.join(", ") : String(msg));
    }
    const body = json.data || {};
    return { items: Array.isArray(body.data) ? body.data : [], hasNext: !!body.has_next };
  }

  function klipyRender(items, append) {
    const grid = $("#klipyGrid");
    if (!append) grid.innerHTML = "";
    for (const item of items) {
      if (item.type === "ad") continue; // site ads are Google AdSense; skip KLIPY ads here
      const url = klipyMediaUrl(item);
      if (!url) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "klipy-item";
      btn.title = item.title || "KLIPY";
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = url;                       // direct KLIPY URL, untouched
      img.alt = item.title || (klipyKind === "stickers" ? "Sticker" : "GIF");
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        btn.disabled = true;
        klipyPlace(item, url, btn);
      });
      grid.appendChild(btn);
    }
  }

  function klipyPlace(item, url, btn) {
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => {
      const l = newLayer("klipy-" + String(item.title || item.id || "gif").slice(0, 12));
      const k = Math.min(doc.w / im.width, doc.h / im.height);
      const w = im.width * k, h = im.height * k;
      l.ctx.drawImage(im, (doc.w - w) / 2, (doc.h - h) / 2, w, h);
      frame().layers.splice(frame().active + 1, 0, l);
      frame().active++;
      render(); renderLayers(); renderFrames();
      $("#dlgKlipy").close();
      toast("Added from KLIPY");
    };
    im.onerror = () => {
      if (btn) btn.disabled = false;
      toast("Couldn't load that GIF");
    };
    im.src = url;
  }

  async function klipyLoad(page, append) {
    const grid = $("#klipyGrid");
    const status = $("#klipyStatus");
    if (klipyBusy) return;
    if (!KLIPY_APP_KEY) {
      status.textContent = "Add your KLIPY API key in jraw.js (KLIPY_APP_KEY) — get one free at partner.klipy.com.";
      grid.innerHTML = "";
      $("#klipyMore").hidden = true;
      return;
    }
    klipyBusy = true;
    if (!append) { grid.innerHTML = "<p class='hint'>Loading…</p>"; }
    status.textContent = klipyQuery.trim()
      ? `Results for “${klipyQuery.trim()}” on KLIPY`
      : `Trending ${klipyKind === "stickers" ? "stickers" : "GIFs"} on KLIPY`;
    try {
      const { items, hasNext } = await klipyFetch(page);
      klipyPage = page;
      klipyHasNext = hasNext;
      if (!append) grid.innerHTML = "";
      if (!items.length && !append) {
        grid.innerHTML = "<p class='hint'>Nothing found on KLIPY for that search.</p>";
      } else {
        klipyRender(items, append);
      }
      $("#klipyMore").hidden = !klipyHasNext;
    } catch (err) {
      if (!append) grid.innerHTML = "";
      status.textContent = "KLIPY: " + err.message;
      $("#klipyMore").hidden = true;
    } finally {
      klipyBusy = false;
    }
  }

  $("#btnKlipy").addEventListener("click", () => {
    $("#dlgKlipy").showModal();
    klipyLoad(1, false);
  });
  $("#klipyClose").addEventListener("click", () => $("#dlgKlipy").close());
  document.querySelectorAll(".klipy-tabs .tab").forEach((t) => t.addEventListener("click", () => {
    klipyKind = t.dataset.klipy;
    document.querySelectorAll(".klipy-tabs .tab").forEach((x) => x.classList.toggle("on", x === t));
    klipyLoad(1, false);
  }));
  $("#klipyForm").addEventListener("submit", (e) => {
    e.preventDefault();
    klipyQuery = $("#klipyQ").value;
    klipyLoad(1, false);
  });
  $("#klipyMore").addEventListener("click", () => { if (klipyHasNext) klipyLoad(klipyPage + 1, true); });

  /* ═══════════════════════════════════════════════════════
     GIF89a encoder — original implementation.
     Per-frame local color tables (web-safe 6×6×6 + 1 transparent
     index), disposal method 2 (restore to background) so every
     frame keeps true transparency — sticker/emoji friendly.
     ═══════════════════════════════════════════════════════ */
  function encodeGif(frameCanvases, size, delayCs) {
    const w = size, h = size;
    const buf = [];

    const str = (s) => { for (let i = 0; i < s.length; i++) buf.push(s.charCodeAt(i)); };
    const int16 = (n) => buf.push(n & 255, (n >> 8) & 255);

    str("GIF89a");
    int16(w); int16(h);
    buf.push(0x00, 0x00, 0x00); // no global color table

    // loop forever
    str("\x21\xFF\x0BNETSCAPE2.0\x03\x01\x00\x00\x00");

    const TRANS = 216; // transparent palette index

    for (const src of frameCanvases) {
      // scale frame to w×h
      const fc = document.createElement("canvas");
      fc.width = w; fc.height = h;
      fc.getContext("2d").drawImage(src, 0, 0, w, h);
      const d = fc.getContext("2d").getImageData(0, 0, w, h).data;

      // quantize: nearest web-safe color, alpha<128 → transparent
      const idx = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        if (d[i + 3] < 128) { idx[p] = TRANS; continue; }
        const r = Math.round(d[i] / 51), g = Math.round(d[i + 1] / 51), b = Math.round(d[i + 2] / 51);
        idx[p] = r * 36 + g * 6 + b;
      }

      // graphic control extension: disposal 2, transparency on
      buf.push(0x21, 0xF9, 4, 0x09);
      int16(delayCs);
      buf.push(TRANS, 0);

      // image descriptor + local color table (256 entries)
      buf.push(0x2C);
      int16(0); int16(0); int16(w); int16(h);
      buf.push(0x87); // local color table, 256 entries
      for (let i = 0; i < 256; i++) {
        if (i < 216) buf.push(Math.floor(i / 36) * 51, Math.floor((i % 36) / 6) * 51, (i % 6) * 51);
        else buf.push(0, 0, 0);
      }

      lzwCompress(idx, 8, buf);
    }

    buf.push(0x3B); // trailer
    return new Uint8Array(buf);
  }

  function lzwCompress(indices, minCodeSize, out) {
    const CLEAR = 1 << minCodeSize, EOI = CLEAR + 1;
    let codeSize = minCodeSize + 1;
    let maxcode = (1 << codeSize) - 1;
    let next = EOI + 1;
    let dict = new Map();

    const raw = []; // LZW bitstream before sub-block packaging
    let cur = 0, curBits = 0;
    const emit = (code) => {
      cur |= code << curBits;
      curBits += codeSize;
      while (curBits >= 8) { raw.push(cur & 255); cur >>= 8; curBits -= 8; }
    };

    emit(CLEAR);
    let wk = indices[0];
    const key = (a, b) => a * 4096 + b;

    for (let i = 1; i < indices.length; i++) {
      const c = indices[i];
      const k = key(wk, c);
      if (dict.has(k)) { wk = dict.get(k); continue; }
      emit(wk);
      if (next <= 4095) {
        dict.set(k, next++);
        if (next > maxcode && codeSize < 12) { codeSize++; maxcode = (1 << codeSize) - 1; }
      } else {
        emit(CLEAR);
        dict = new Map();
        codeSize = minCodeSize + 1;
        maxcode = (1 << codeSize) - 1;
        next = EOI + 1;
      }
      wk = c;
    }
    emit(wk);
    emit(EOI);
    if (curBits > 0) raw.push(cur & 255);

    // package as GIF data sub-blocks: min-code-size byte, ≤255-byte chunks, terminator
    out.push(minCodeSize);
    for (let i = 0; i < raw.length; i += 255) {
      const ch = raw.slice(i, i + 255);
      out.push(ch.length);
      for (const b of ch) out.push(b);
    }
    out.push(0);
  }

  /* ── embed protocol (ScribeVG handoff) ── */
  if (EMBED) {
    $("#btnSendEmbed").classList.remove("hidden");
    // inside ScribeVG's iframe the site links would navigate the frame away
    $("#btnSite")?.classList.add("hidden");
    $("#btnWrite")?.classList.add("hidden");
  }
  $("#btnSendEmbed").addEventListener("click", () => {
    if (window.parent === window) return toast("Not embedded");
    const animated = doc.frames.length > 1;
    let dataUrl;
    if (animated) {
      const frames = doc.frames.map(flattenFrame);
      const u8 = encodeGif(frames, Math.min(512, doc.w), Math.round(100 / doc.fps));
      let bin = "";
      for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
      dataUrl = "data:image/gif;base64," + btoa(bin);
    } else {
      dataUrl = flatten().toDataURL("image/png");
    }
    window.parent.postMessage({ type: "jraw:img", dataUrl, animated }, "*");
    toast(animated ? "Animated drawing sent" : "Drawing sent");
  });

  /* ── keyboard ── */
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, select, textarea")) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) { e.preventDefault(); redo(); }
    else if (e.key === "[") { $("#pSize").value = Math.max(1, settings.size - 4); $("#pSize").dispatchEvent(new Event("input")); }
    else if (e.key === "]") { $("#pSize").value = Math.min(200, settings.size + 4); $("#pSize").dispatchEvent(new Event("input")); }
    else if (e.key.toLowerCase() === "e") { document.querySelector('[data-tool="eraser"]').click(); }
    else if (e.key.toLowerCase() === "b") { document.querySelector('[data-tool="pen"]').click(); }
    else if (e.key === ",") { $("#btnAddFrame").click(); }
  });

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    $("#toastHost").appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }

  /* test hook (also used by automated checks) */
  window.Jraw = { encodeGif };

  /* ── boot ── */
  init(512, 512);
})();
