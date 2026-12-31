/**
 * Site-wide personal handwriting switch/loader.
 *
 * The generated WOFF lives under /uploads/fonts/<username>:<uid>/. The
 * switch itself is a per-browser preference (localStorage), and every page
 * that includes this script applies the saved font to all text and text
 * inputs when it is enabled. /users/home.html also renders the switch.
 */
(function () {
  "use strict";

  var FAMILY = "JenOnHandwriting";
  var URL_KEY = "jenHandwritingUrl";
  var ON_KEY = "jenHandwritingEnabled";
  var STYLE_ID = "jen-handwriting-style";

  var FONT_CSS = [
    "html.jen-handwriting,",
    "html.jen-handwriting body,",
    "html.jen-handwriting body *:not(script):not(style):not(iframe):not(canvas):not(svg) {",
    "  font-family: \"" + FAMILY + "\", var(--font-body, system-ui, -apple-system, \"Segoe UI\", sans-serif) !important;",
    "}"
  ].join("\n");

  function safeUrl(url) {
    if (typeof url !== "string" || !url) return "";
    // Only accept the site's own saved-font location.
    return /^\/uploads\/fonts\/[A-Za-z0-9_-]+:[A-Za-z0-9_-]+\/handwriting\.woff(\?[A-Za-z0-9_=&.-]*)?$/.test(url)
      ? url
      : "";
  }

  function applyFont(url) {
    url = safeUrl(url);
    if (!url) return false;
    var style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }
    var face = "@font-face{font-family:\"" + FAMILY + "\";src:url(\"" + url + "\") format(\"woff\");font-display:swap;}";
    style.textContent = face + "\n" + FONT_CSS;
    document.documentElement.classList.add("jen-handwriting");
    return true;
  }

  function disableFont() {
    document.documentElement.classList.remove("jen-handwriting");
    var style = document.getElementById(STYLE_ID);
    if (style) style.textContent = "";
  }

  function setFont(url, enabled) {
    url = safeUrl(url);
    try {
      if (url) localStorage.setItem(URL_KEY, url);
      else localStorage.removeItem(URL_KEY);
      localStorage.setItem(ON_KEY, enabled ? "1" : "0");
    } catch (e) { /* private mode / blocked storage */ }
    if (enabled && url) {
      applyFont(url);
      return true;
    }
    disableFont();
    return false;
  }

  function currentState() {
    var url = "";
    var enabled = false;
    try {
      url = safeUrl(localStorage.getItem(URL_KEY) || "");
      enabled = localStorage.getItem(ON_KEY) === "1";
    } catch (e) { /* ignore */ }
    return { url: url, enabled: enabled };
  }

  // Apply the cached preference immediately on every page (before body paint
  // when this script is loaded in <head>).
  var initial = currentState();
  if (initial.enabled && initial.url) {
    applyFont(initial.url);
  }

  function bytesToBase64(bytes) {
    var bin = "";
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function rocketCssFor(woffBase64) {
    return [
      "@font-face {",
      "  font-family: \"JenOnHandwriting\";",
      "  src: url(\"data:font/woff;base64," + woffBase64 + "\") format(\"woff\");",
      "  font-display: swap;",
      "}",
      "html, body,",
      "body *:not(script):not(style):not(i):not([class*=\"icon\"]),",
      "input, textarea, select, button, [contenteditable=\"true\"] {",
      "  font-family: \"JenOnHandwriting\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif !important;",
      "}"
    ].join("\n");
  }

  function showCssFallback(css) {
    var old = document.getElementById("jen-hw-css-modal");
    if (old) old.remove();
    var overlay = document.createElement("div");
    overlay.id = "jen-hw-css-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:20px;";
    var box = document.createElement("div");
    box.style.cssText = "background:#fffdf5;color:#2a2220;border:2px solid #2a2220;border-radius:14px;padding:16px;max-width:820px;width:100%;max-height:85vh;display:flex;flex-direction:column;gap:10px;box-shadow:0 10px 40px rgba(0,0,0,.4);";
    var title = document.createElement("strong");
    title.textContent = "RocketChat custom CSS — select all and copy";
    var ta = document.createElement("textarea");
    ta.value = css;
    ta.style.cssText = "width:100%;min-height:280px;flex:1;font-family:monospace;font-size:12px;padding:8px;border:1px solid #aaa;border-radius:8px;";
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    var close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.style.cssText = "padding:8px 14px;border-radius:999px;border:1px solid #2a2220;background:#f1f1b2;cursor:pointer;";
    close.addEventListener("click", function () { overlay.remove(); });
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) overlay.remove(); });
    row.appendChild(close);
    box.appendChild(title);
    box.appendChild(ta);
    box.appendChild(row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    ta.focus();
    ta.select();
  }

  function copyRocketCss(fontUrl, statusEl) {
    if (!fontUrl) return;
    var setStatus = function (msg) { if (statusEl) statusEl.textContent = msg; };
    setStatus("Preparing RocketChat CSS…");
    var copiedMsg = "RocketChat CSS copied! Paste it into RocketChat → Administration → Layout → Custom CSS.";
    fetch(fontUrl, { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("Could not fetch the saved font.");
        return r.arrayBuffer();
      })
      .then(function (buf) {
        var css = rocketCssFor(bytesToBase64(new Uint8Array(buf)));
        var fallback = function () {
          showCssFallback(css);
          setStatus("RocketChat CSS ready — select and copy it from the dialog.");
        };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(css).then(function () {
            setStatus(copiedMsg);
          }).catch(fallback);
        } else {
          fallback();
        }
      })
      .catch(function (err) {
        setStatus("Could not prepare RocketChat CSS: " + (err && err.message ? err.message : "unknown error"));
      });
  }

  function initHomePanel() {
    var toggle = document.getElementById("hwToggle");
    var status = document.getElementById("hwStatus");
    var edit = document.getElementById("hwEdit");
    var rcBtn = document.getElementById("hwRcCopy");
    if (!toggle || !status) return;

    var savedUrl = "";

    var setStatus = function (msg, isError) {
      status.textContent = msg;
      status.classList.toggle("hw-status--error", !!isError);
    };

    fetch("/fonts.php?action=whoami", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data.ok) throw new Error("Could not check your saved font.");
        if (!data.signedIn) {
          toggle.disabled = true;
          toggle.checked = false;
          disableFont();
          if (edit) edit.textContent = "Open font maker";
          if (rcBtn) rcBtn.hidden = true;
          setStatus("Sign in to save and use your handwriting.", false);
          return;
        }
        if (data.hasFont && data.fontUrl) {
          savedUrl = safeUrl(data.fontUrl);
          var state = currentState();
          // Keep the user's on/off switch, but always point at the latest
          // saved version of their font.
          var wasOn = state.enabled;
          setFont(savedUrl, wasOn);
          toggle.disabled = false;
          toggle.checked = wasOn;
          if (edit) edit.textContent = "Edit my font";
          if (rcBtn) rcBtn.hidden = false;
          setStatus(wasOn ? "Your handwriting is on for this browser." : "Your saved font is ready.", false);
        } else {
          savedUrl = "";
          toggle.disabled = true;
          toggle.checked = false;
          setFont("", false);
          if (edit) edit.textContent = "Make my font";
          if (rcBtn) rcBtn.hidden = true;
          setStatus("No font saved yet — open the Font maker to draw your letters.", false);
        }
      })
      .catch(function (err) {
        toggle.disabled = true;
        setStatus(err && err.message ? err.message : "Could not check your saved font.", true);
      });

    toggle.addEventListener("change", function () {
      if (!savedUrl) {
        toggle.checked = false;
        return;
      }
      var on = toggle.checked;
      setFont(savedUrl, on);
      setStatus(on ? "Your handwriting is on for this browser." : "Your handwriting is off for this browser.", false);
    });

    if (rcBtn) {
      rcBtn.addEventListener("click", function () {
        copyRocketCss(savedUrl, status);
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initHomePanel);
  } else {
    initHomePanel();
  }

  window.JenHandwriting = {
    family: FAMILY,
    setFont: setFont,
    disable: disableFont,
    applyFont: applyFont,
    state: currentState,
    rocketCssFor: rocketCssFor,
    showCssFallback: showCssFallback
  };
})();
