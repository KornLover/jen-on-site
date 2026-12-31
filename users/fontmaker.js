(function () {
  "use strict";

  var Builder = window.JenWoffBuilder;
  if (!Builder) return;

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $("fmCanvas");
  if (!canvas) return;
  var ctx = canvas.getContext("2d");
  var W = canvas.width;
  var H = canvas.height;

  var CHARSETS = Builder.CHARSETS;
  var DRAFT_PREFIX = "jenHandwritingDraft:";
  var draftKey = DRAFT_PREFIX + "guest";

  var activeSet = "upper";
  var currentChar = "A";
  var glyphs = {};
  var who = { signedIn: false, user: "", uid: "", hasFont: false };
  var dirty = false;
  var activeStroke = null;
  var activePointerId = null;
  var buildTimer = null;
  var currentWoff = null;
  var previewFace = null;
  var previewFamily = "";
  var previewUrl = "";
  var previewCounter = 0;
  var saveInFlight = false;

  var els = {
    tabs: $("fmTabs"),
    chars: $("fmChars"),
    currentChar: $("fmCurrentChar"),
    pen: $("fmPen"),
    penOut: $("fmPenOut"),
    undo: $("fmUndo"),
    clear: $("fmClear"),
    clearAll: $("fmClearAll"),
    previewText: $("fmPreviewText"),
    preview: $("fmPreview"),
    status: $("fmStatus"),
    build: $("fmBuild"),
    save: $("fmSave"),
    download: $("fmDownload"),
    rcWrap: $("fmRcWrap"),
    rcBtn: $("fmRcBtn"),
    who: $("fmWho"),
    savedNote: $("fmSavedNote")
  };

  function setStatus(msg, kind) {
    if (!els.status) return;
    els.status.textContent = msg;
    els.status.classList.toggle("is-error", kind === "error");
    els.status.classList.toggle("is-ok", kind === "ok");
  }

  function hasInk(ch) {
    var g = glyphs[ch];
    if (!g || !Array.isArray(g.strokes)) return false;
    for (var i = 0; i < g.strokes.length; i++) {
      if (g.strokes[i] && Array.isArray(g.strokes[i].pts) && g.strokes[i].pts.length) return true;
    }
    return false;
  }

  function anyGlyphs() {
    for (var ch in glyphs) {
      if (Object.prototype.hasOwnProperty.call(glyphs, ch) && hasInk(ch)) return true;
    }
    return false;
  }

  function formatBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function sanitizeLoadedGlyphs(raw) {
    var out = {};
    if (!raw || typeof raw !== "object") return out;
    for (var ch in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, ch) || ch.length !== 1) continue;
      var g = raw[ch];
      if (!g || !Array.isArray(g.strokes)) continue;
      var strokes = [];
      for (var i = 0; i < g.strokes.length; i++) {
        var s = g.strokes[i];
        if (!s || !Array.isArray(s.pts)) continue;
        var pts = [];
        for (var p = 0; p < s.pts.length; p++) {
          var pt = s.pts[p];
          if (pt && isFinite(pt[0]) && isFinite(pt[1])) {
            pts.push([Math.max(0, Math.min(1, Number(pt[0]))), Math.max(0, Math.min(1, Number(pt[1])))]);
          }
        }
        if (pts.length) {
          var w = Number(s.w);
          if (!isFinite(w) || w < 4) w = 39.0625;
          strokes.push({ w: w, pts: pts });
        }
      }
      if (strokes.length) out[ch] = { strokes: strokes };
    }
    return out;
  }

  function loadDraft() {
    try {
      var raw = localStorage.getItem(draftKey);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.glyphs) glyphs = sanitizeLoadedGlyphs(parsed.glyphs);
    } catch (e) { /* ignore corrupt local draft */ }
  }

  function saveDraft() {
    try {
      var hasAny = anyGlyphs();
      if (hasAny) localStorage.setItem(draftKey, JSON.stringify({ v: 1, glyphs: glyphs }));
      else localStorage.removeItem(draftKey);
    } catch (e) { /* storage full / blocked */ }
  }

  function renderChars() {
    var list = CHARSETS[activeSet] || CHARSETS.upper;
    els.chars.innerHTML = "";
    for (var i = 0; i < list.length; i++) {
      var ch = list[i];
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fm-char";
      btn.setAttribute("data-char", ch);
      btn.textContent = ch;
      btn.title = "Draw '" + ch + "'";
      if (ch === currentChar) btn.classList.add("is-current");
      if (hasInk(ch)) btn.classList.add("has-glyph");
      else if (ch >= "a" && ch <= "z" && hasInk(ch.toUpperCase())) {
        btn.classList.add("inherited");
        btn.title = "Blank — will reuse uppercase " + ch.toUpperCase();
      }
      btn.addEventListener("click", function (ev) {
        selectChar(ev.currentTarget.getAttribute("data-char"));
      });
      els.chars.appendChild(btn);
    }
    updateCurrentLabel();
  }

  function updateChipStates() {
    var nodes = els.chars.querySelectorAll(".fm-char");
    for (var i = 0; i < nodes.length; i++) {
      var btn = nodes[i];
      var ch = btn.getAttribute("data-char");
      btn.classList.toggle("is-current", ch === currentChar);
      var ink = hasInk(ch);
      btn.classList.toggle("has-glyph", ink);
      var inherited = !ink && ch >= "a" && ch <= "z" && hasInk(ch.toUpperCase());
      btn.classList.toggle("inherited", inherited);
      btn.title = ink ? "Draw '" + ch + "' (has ink)" : (inherited ? "Blank — will reuse uppercase " + ch.toUpperCase() : "Draw '" + ch + "'");
    }
  }

  function updateCurrentLabel() {
    els.currentChar.textContent = currentChar === " " ? "space" : currentChar;
  }

  function selectChar(ch) {
    if (!ch) return;
    currentChar = ch;
    activeStroke = null;
    activePointerId = null;
    updateCurrentLabel();
    updateChipStates();
    drawCanvas();
  }

  function drawCanvas() {
    ctx.clearRect(0, 0, W, H);
    // paper subtle fill
    ctx.fillStyle = "#fffdf5";
    ctx.fillRect(0, 0, W, H);

    // guide lines mapped to font metrics (top=800, cap=650, x-height=400, baseline=800 norm)
    function guideY(fontY) {
      return ((Builder.ASCENDER - fontY) / Builder.UNITS_PER_EM) * H;
    }
    var capY = guideY(650);
    var xY = guideY(400);
    var baseY = guideY(0);

    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = "rgba(70, 100, 140, .28)";
    ctx.beginPath();
    ctx.moveTo(0, capY); ctx.lineTo(W, capY);
    ctx.moveTo(0, xY); ctx.lineTo(W, xY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(200, 80, 60, .5)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, baseY); ctx.lineTo(W, baseY);
    ctx.stroke();
    ctx.strokeStyle = "rgba(70, 100, 140, .18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H);
    ctx.stroke();
    ctx.fillStyle = "rgba(70, 90, 110, .55)";
    ctx.font = "15px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText("cap", W - 10, capY - 6);
    ctx.fillText("x-height", W - 10, xY - 6);
    ctx.fillText("baseline", W - 10, baseY - 6);
    ctx.restore();

    var g = glyphs[currentChar];
    if (!g || !Array.isArray(g.strokes)) return;
    ctx.save();
    ctx.fillStyle = "#1f1a2e";
    ctx.strokeStyle = "#1f1a2e";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (var s = 0; s < g.strokes.length; s++) {
      var stroke = g.strokes[s];
      if (!stroke || !Array.isArray(stroke.pts) || !stroke.pts.length) continue;
      var widthPx = Math.max(1, (Number(stroke.w) / 1000) * W);
      ctx.lineWidth = widthPx;
      if (stroke.pts.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke.pts[0][0] * W, stroke.pts[0][1] * H, widthPx / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(stroke.pts[0][0] * W, stroke.pts[0][1] * H);
        for (var p = 1; p < stroke.pts.length; p++) {
          ctx.lineTo(stroke.pts[p][0] * W, stroke.pts[p][1] * H);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function eventPoint(ev) {
    var rect = canvas.getBoundingClientRect();
    var x = (ev.clientX - rect.left) / Math.max(1, rect.width);
    var y = (ev.clientY - rect.top) / Math.max(1, rect.height);
    return [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))];
  }

  function penFontUnits() {
    var px = Number(els.pen.value);
    if (!isFinite(px)) px = 20;
    return Math.round((px / W) * 1000 * 100) / 100;
  }

  function scheduleBuild() {
    if (els.rcWrap) els.rcWrap.style.opacity = "0.6";
    if (els.rcBtn) els.rcBtn.disabled = true;
    if (buildTimer) clearTimeout(buildTimer);
    buildTimer = setTimeout(function () {
      buildTimer = null;
      buildNow(true);
    }, 260);
  }

  function updateButtons() {
    var hasAny = anyGlyphs();
    var hasWoff = !hasAny;
    if (els.build) els.build.disabled = !hasAny;
    if (els.save) els.save.disabled = !(who.signedIn && hasAny && currentWoff && !saveInFlight);
    if (els.download) els.download.disabled = !(hasAny && currentWoff);
    if (els.rcBtn) els.rcBtn.disabled = !(hasAny && currentWoff);
    if (els.rcWrap) els.rcWrap.style.opacity = hasAny && currentWoff ? "1" : "0.6";
    return hasWoff;
  }

  function teardownPreviewFont() {
    if (previewFace && document.fonts && document.fonts.has(previewFace)) {
      document.fonts.delete(previewFace);
    }
    previewFace = null;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = "";
    }
    if (els.preview) els.preview.style.fontFamily = "";
  }

  function buildNow(quiet) {
    if (buildTimer) {
      clearTimeout(buildTimer);
      buildTimer = null;
    }
    if (!anyGlyphs()) {
      currentWoff = null;
      teardownPreviewFont();
      if (els.preview) els.preview.textContent = els.previewText.value;
      setStatus(who.signedIn ? "Draw at least one character to build your font." : "Draw at least one character to build your font.", "");
      updateButtons();
      if (els.rcBtn) els.rcBtn.disabled = true;
      return;
    }
    try {
      var result = Builder.build(glyphs);
      if (!result) {
        currentWoff = null;
        teardownPreviewFont();
        updateButtons();
        return;
      }
      currentWoff = result;
      var url = URL.createObjectURL(result.blob);
      var family = "JenPreviewFace" + (++previewCounter);
      var face = new FontFace(family, "url(" + url + ")");
      var oldFace = previewFace;
      var oldUrl = previewUrl;
      previewFace = face;
      previewUrl = url;
      previewFamily = family;
      if (els.preview) {
        els.preview.style.fontFamily = "\"" + family + "\", system-ui, sans-serif";
        els.preview.textContent = els.previewText.value;
      }
      face.load().then(function (loaded) {
        if (previewFace !== face) return;
        document.fonts.add(loaded);
        if (oldFace && document.fonts.has(oldFace)) document.fonts.delete(oldFace);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        if (els.preview) els.preview.textContent = els.previewText.value;
      }).catch(function (err) {
        if (previewFace === face) {
          setStatus("Built a WOFF, but the browser rejected it while previewing: " + (err && err.message ? err.message : err), "error");
        }
      });
      if (!quiet) {
        setStatus("Built WOFF preview: " + result.drawnCount + " drawn glyph" + (result.drawnCount === 1 ? "" : "s") + " · " + formatBytes(result.size) + ".", "ok");
      } else {
        setStatus("Preview updated: " + result.drawnCount + " drawn glyph" + (result.drawnCount === 1 ? "" : "s") + " · " + formatBytes(result.size) + ".", "ok");
      }
      updateButtons();
    } catch (err) {
      currentWoff = null;
      updateButtons();
      setStatus("Could not build font: " + (err && err.message ? err.message : err), "error");
    }
  }

  function markChanged() {
    dirty = true;
    saveDraft();
    updateChipStates();
    scheduleBuild();
  }

  function finishStroke(ev) {
    if (!activeStroke) return;
    if (ev && activePointerId !== null && ev.pointerId !== activePointerId) return;
    activeStroke = null;
    activePointerId = null;
    var g = glyphs[currentChar];
    if (g && Array.isArray(g.strokes)) {
      g.strokes = g.strokes.filter(function (s) { return s && s.pts && s.pts.length; });
      if (!g.strokes.length) delete glyphs[currentChar];
    }
    markChanged();
  }

  canvas.addEventListener("pointerdown", function (ev) {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    ev.preventDefault();
    activePointerId = ev.pointerId;
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    var p = eventPoint(ev);
    var stroke = { w: penFontUnits(), pts: [p] };
    if (!glyphs[currentChar]) glyphs[currentChar] = { strokes: [] };
    glyphs[currentChar].strokes.push(stroke);
    activeStroke = stroke;
    dirty = true;
    updateChipStates();
    drawCanvas();
  });

  canvas.addEventListener("pointermove", function (ev) {
    if (!activeStroke || ev.pointerId !== activePointerId) return;
    ev.preventDefault();
    var p = eventPoint(ev);
    var last = activeStroke.pts[activeStroke.pts.length - 1];
    var dx = (p[0] - last[0]) * W;
    var dy = (p[1] - last[1]) * H;
    if (dx * dx + dy * dy >= 2.2 * 2.2) {
      activeStroke.pts.push(p);
      drawCanvas();
    }
  });

  canvas.addEventListener("pointerup", finishStroke);
  canvas.addEventListener("pointercancel", finishStroke);
  canvas.addEventListener("lostpointercapture", function (ev) {
    if (activeStroke && (activePointerId === null || ev.pointerId === activePointerId)) finishStroke(ev);
  });

  els.pen.addEventListener("input", function () {
    els.penOut.textContent = els.pen.value;
  });

  els.undo.addEventListener("click", function () {
    var g = glyphs[currentChar];
    if (!g || !Array.isArray(g.strokes) || !g.strokes.length) return;
    g.strokes.pop();
    if (!g.strokes.length) delete glyphs[currentChar];
    markChanged();
    drawCanvas();
  });

  els.clear.addEventListener("click", function () {
    if (!glyphs[currentChar]) return;
    delete glyphs[currentChar];
    markChanged();
    drawCanvas();
  });

  els.clearAll.addEventListener("click", function () {
    if (!anyGlyphs()) return;
    if (!window.confirm("Reset the entire font and clear all drawn glyphs? Your saved font on the server will stay until you save a new one.")) return;
    glyphs = {};
    if (buildTimer) { clearTimeout(buildTimer); buildTimer = null; }
    try { localStorage.removeItem(draftKey); } catch (e) { /* ignore */ }
    dirty = false;
    currentWoff = null;
    teardownPreviewFont();
    drawCanvas();
    renderChars();
    updateButtons();
    setStatus("Font reset. Draw a character to start again.", "");
  });

  els.build.addEventListener("click", function () {
    buildNow(false);
  });

  els.previewText.addEventListener("input", function () {
    if (els.preview) els.preview.textContent = els.previewText.value;
  });

  els.download.addEventListener("click", function () {
    if (buildTimer || !currentWoff) buildNow(true);
    if (!currentWoff) return;
    var url = URL.createObjectURL(currentWoff.blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "jen-on-handwriting.woff";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  function bytesToBase64(bytes) {
    var bin = "";
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function copyCurrentRocketCss() {
    if (buildTimer || !currentWoff) buildNow(true);
    if (!currentWoff) {
      setStatus("Draw something first to build your font.", "error");
      return;
    }
    var css;
    try {
      css = window.JenHandwriting && window.JenHandwriting.rocketCssFor
        ? window.JenHandwriting.rocketCssFor(bytesToBase64(currentWoff.bytes))
        : "";
    } catch (err) {
      setStatus("Could not prepare RocketChat CSS.", "error");
      return;
    }
    if (!css) {
      setStatus("Could not prepare RocketChat CSS.", "error");
      return;
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(css).then(function () {
        setStatus("RocketChat CSS copied! Paste it into RocketChat → Administration → Layout → Custom CSS.", "ok");
      }).catch(function () {
        if (window.JenHandwriting && window.JenHandwriting.showCssFallback) window.JenHandwriting.showCssFallback(css);
        setStatus("Select and copy the RocketChat CSS from the dialog.", "");
      });
    } else {
      if (window.JenHandwriting && window.JenHandwriting.showCssFallback) window.JenHandwriting.showCssFallback(css);
      setStatus("Select and copy the RocketChat CSS from the dialog.", "");
    }
  }

  if (els.rcBtn) els.rcBtn.addEventListener("click", copyCurrentRocketCss);

  els.save.addEventListener("click", function () {
    if (!who.signedIn) {
      setStatus("Sign in to save your font.", "error");
      return;
    }
    buildNow(true);
    if (!currentWoff) return;
    if (saveInFlight) return;
    saveInFlight = true;
    updateButtons();
    setStatus("Saving your WOFF font to your account…", "");
    var fd = new FormData();
    fd.append("file", currentWoff.blob, "handwriting.woff");
    fetch("/fonts.php", {
      method: "POST",
      body: fd,
      credentials: "same-origin",
      cache: "no-store"
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, data: j }; })
        .catch(function () { return { status: r.status, data: null }; });
    }).then(function (res) {
      saveInFlight = false;
      if (!res.data || !res.data.ok) {
        throw new Error((res.data && res.data.error) || ("Save failed (HTTP " + res.status + ")"));
      }
      var savedUrl = res.data.fontUrl || "";
      if (window.JenHandwriting) {
        var state = window.JenHandwriting.state();
        if (state.enabled) window.JenHandwriting.setFont(savedUrl, true);
      }
      setStatus("Saved! Your handwriting WOFF is stored on your account. Use the switch on the home page to turn it on across the site.", "ok");
      if (els.savedNote) els.savedNote.textContent = "Saved to your account";
      updateButtons();
    }).catch(function (err) {
      saveInFlight = false;
      updateButtons();
      setStatus(err && err.message ? err.message : "Could not save your font.", "error");
    });
  });

  document.addEventListener("keydown", function (ev) {
    if (!(ev.ctrlKey || ev.metaKey) || ev.key.toLowerCase() !== "z") return;
    var t = ev.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    ev.preventDefault();
    els.undo.click();
  });

  els.tabs.addEventListener("click", function (ev) {
    var btn = ev.target.closest ? ev.target.closest(".fm-tab") : null;
    if (!btn) return;
    var set = btn.getAttribute("data-set");
    if (!CHARSETS[set]) return;
    activeSet = set;
    var tabs = els.tabs.querySelectorAll(".fm-tab");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i] === btn;
      tabs[i].classList.toggle("is-active", on);
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    var list = CHARSETS[set];
    if (list.indexOf(currentChar) === -1) currentChar = list[0];
    renderChars();
    drawCanvas();
  });

  function initWho() {
    fetch("/fonts.php?action=whoami", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data.ok) throw new Error("Could not check sign-in.");
        who.signedIn = !!data.signedIn;
        who.user = data.user || "";
        who.uid = data.uid || "";
        who.hasFont = !!data.hasFont;
        if (who.signedIn) {
          els.who.textContent = "Signed in as " + who.user + " (id " + who.uid + ")";
          draftKey = DRAFT_PREFIX + who.user + ":" + who.uid;
          if (!dirty) {
            loadDraft();
            renderChars();
            drawCanvas();
            if (anyGlyphs()) buildNow(true);
            else updateButtons();
          }
          if (who.hasFont) {
            els.savedNote.textContent = "A saved font exists — saving will replace it.";
            if (!anyGlyphs()) {
              setStatus("You already have a saved font. Draw at least one character above and press Save to replace it.", "");
            }
          } else {
            els.savedNote.textContent = "No font saved yet";
            if (!anyGlyphs()) setStatus("Draw a character in the box to start building your font.", "");
          }
        } else {
          els.who.textContent = "Not signed in";
          if (els.savedNote) els.savedNote.textContent = "Sign in to save";
          setStatus("You need to be signed in to save a font. You can still try the canvas.", "");
        }
        updateButtons();
      })
      .catch(function (err) {
        who.signedIn = false;
        els.who.textContent = "Sign-in unknown";
        setStatus("Could not check sign-in: " + (err && err.message ? err.message : "network error") + ". Saving is disabled.", "error");
        updateButtons();
      });
  }

  renderChars();
  drawCanvas();
  updateButtons();
  initWho();
})();
