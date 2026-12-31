/* ═══════════════════════════════════════════════════════════════════
   Jen-On presentation mode — admin/owner only, client-side only.
   When signed in as user #1, mounts a small dock that can turn on a
   fake showcase layer for screenshots/advertising: demo posts + art,
   fake archive games, a busy chat, and populated Jraw library/brush
   shelves. All data is generated in the browser and fake API responses
   intercept fetches; nothing is ever written to the server.
   ═══════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";
  if (window.__jenPresentationLoaded) return;
  window.__jenPresentationLoaded = true;

  const LS_ON = "jenPresentationMode";
  const LS_SEED = "jenPresentationSeed";
  const LS_HIDE = "jenPresentationDockHidden";
  const OWNER_UID = "1";
  const originalFetch = window.fetch ? window.fetch.bind(window) : null;
  let adminState = { admin: false, username: "" };
  let adminPromise = null;
  let chatCache = null;
  let jrawSeedStarted = false;

  /* ───────────────────────── tiny helpers ───────────────────────── */

  function lsGet(key, fallback) {
    try {
      const v = window.localStorage.getItem(key);
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, String(value)); } catch (e) {}
  }
  function modeEnabled() {
    return adminState.admin && lsGet(LS_ON, "0") === "1";
  }
  function getSeed() {
    let s = parseInt(lsGet(LS_SEED, ""), 10);
    if (!Number.isFinite(s) || s <= 0) {
      s = Math.floor(Math.random() * 900000) + 100000;
      lsSet(LS_SEED, s);
    }
    return s;
  }
  function jsonResponse(data, status) {
    return new Response(JSON.stringify(data), {
      status: status || 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  function rr(r, min, max) { return min + r() * (max - min); }
  function ri(r, min, max) { return Math.floor(rr(r, min, max + 1)); }
  function pick(r, arr) { return arr[Math.floor(r() * arr.length) % arr.length]; }
  function hashStr(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function xmlEsc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
    }[c]));
  }
  function hexPad(n, len) {
    return n.toString(16).padStart(len || 16, "0");
  }
  function fakeHex16(seed, i) {
    const h = hashStr("post-" + seed + "-" + i).toString(16).padStart(8, "0");
    const h2 = hashStr("post2-" + seed + "-" + i).toString(16).padStart(8, "0");
    return (h + h2).slice(0, 16);
  }
  function fakeObjectId(n) {
    return n.toString(16).padStart(24, "0");
  }

  /* ───────────────────────── SVG artwork generator ───────────────────────── */

  let svgUidCounter = 0;
  function svgUid(prefix) {
    svgUidCounter++;
    return (prefix || "g") + svgUidCounter;
  }
  function svgDataUrl(w, h, inner) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  const PALETTES = [
    { sky: ["#241144", "#6a3d9a", "#ff9ecb"], glow: "#ffe7a8", hills: ["#3c2a78", "#261a55", "#140d33"], accent: "#7df9ff", ground: "#1a123e" },
    { sky: ["#ff7e5f", "#feb47b", "#ffe29a"], glow: "#fff5c2", hills: ["#7a3b69", "#4d254f", "#2a153a"], accent: "#ff6bd6", ground: "#241233" },
    { sky: ["#0f2027", "#203a43", "#2c5364"], glow: "#a8ffef", hills: ["#173b4a", "#0d2530", "#07151c"], accent: "#ffd166", ground: "#081018" },
    { sky: ["#5b2c83", "#c75d9d", "#ffb86b"], glow: "#fff1b8", hills: ["#412066", "#2a1548", "#170c2c"], accent: "#8ef6ff", ground: "#1b0e32" },
    { sky: ["#b8f2e6", "#7fd8be", "#f9f7c8"], glow: "#fff8b0", hills: ["#4d9f8a", "#2f6f68", "#1d4947"], accent: "#ff8fa3", ground: "#173832" },
    { sky: ["#1c1b3a", "#4b2a6b", "#b24a8f"], glow: "#ffe28a", hills: ["#3a225f", "#241442", "#120a24"], accent: "#78f0ff", ground: "#140c29" },
  ];
  const BRIGHT = ["#ff8fab", "#8be9ff", "#ffe071", "#94f0b0", "#b9a4ff", "#ffb36b", "#7df9ff", "#ffa3d1"];
  const OUTLINE = "#1b1530";

  function starPath(cx, cy, outer, inner, points) {
    const p = points || 4;
    let d = "";
    for (let i = 0; i < p * 2; i++) {
      const a = (Math.PI * i) / p - Math.PI / 2;
      const rad = i % 2 === 0 ? outer : inner;
      const x = cx + Math.cos(a) * rad;
      const y = cy + Math.sin(a) * rad;
      d += (i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1) + " ";
    }
    return d + "Z";
  }

  function sprinkleDoodles(r, w, h, count) {
    let out = "";
    for (let i = 0; i < count; i++) {
      const x = rr(r, 0.04, 0.96) * w;
      const y = rr(r, 0.05, 0.92) * h;
      const size = rr(r, 0.012, 0.035) * Math.min(w, h);
      const col = pick(r, ["#ffffff", "#ffe8a3", "#ffd1ec", "#c8f7ff", "#d9ffcf"]);
      const kind = r();
      if (kind < 0.4) {
        out += `<path d="${starPath(x, y, size, size * 0.28, 4)}" fill="${col}" opacity="${rr(r, 0.5, 0.95).toFixed(2)}"/>`;
      } else if (kind < 0.7) {
        out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rr(r, 1.5, 4).toFixed(1)}" fill="${col}" opacity="${rr(r, 0.35, 0.8).toFixed(2)}"/>`;
      } else {
        out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(size * 0.55).toFixed(1)}" fill="none" stroke="${col}" stroke-width="${rr(r, 1.5, 3).toFixed(1)}" opacity="0.5"/>`;
      }
    }
    return out;
  }

  function creatureArt(w, h, seed, opts) {
    const o = opts || {};
    const r = rng(seed ^ 0x51ed);
    const pal = pick(r, PALETTES);
    const style = o.style || "generic";
    const gid = svgUid("cg");
    const bodyColors = {
      icecream: "#9be7ff", frog: "#82e06c", moth: "#c3a8ff",
      demon: "#b58cff", cat: "#ffb567", generic: pick(r, BRIGHT),
    };
    const body = bodyColors[style] || pick(r, BRIGHT);
    const useW = Math.min(w, h);
    const scale = useW / 430;
    const cx = w * 0.5;
    const cy = h * 0.54;
    const stars = sprinkleDoodles(r, w, h, style === "icecream" ? 16 : 20);

    let bg = `<rect width="${w}" height="${h}" fill="url(#${gid}sky)"/>`;
    bg += `<defs><linearGradient id="${gid}sky" x1="0" y1="0" x2="0.8" y2="1">` +
      `<stop offset="0" stop-color="${pal.sky[0]}"/><stop offset="0.55" stop-color="${pal.sky[1]}"/><stop offset="1" stop-color="${pal.sky[2]}"/>` +
      `</linearGradient><radialGradient id="${gid}glow"><stop offset="0" stop-color="${pal.glow}" stop-opacity="0.9"/><stop offset="1" stop-color="${pal.glow}" stop-opacity="0"/></radialGradient></defs>`;
    bg += `<circle cx="${(w * (style === "icecream" ? 0.78 : 0.74)).toFixed(0)}" cy="${(h * 0.22).toFixed(0)}" r="${(useW * 0.34).toFixed(0)}" fill="url(#${gid}glow)" opacity="0.6"/>`;
    bg += `<circle cx="${(w * 0.74).toFixed(0)}" cy="${(h * 0.22).toFixed(0)}" r="${(useW * 0.11).toFixed(0)}" fill="${pal.glow}" opacity="0.85"/>`;
    bg += stars;
    bg += `<ellipse cx="${cx.toFixed(0)}" cy="${(h * 0.93).toFixed(0)}" rx="${(w * 0.48).toFixed(0)}" ry="${(h * 0.18).toFixed(0)}" fill="${pal.ground}" opacity="0.85"/>`;

    let s = "";
    s += `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${scale.toFixed(3)})" stroke-linejoin="round" stroke-linecap="round">`;

    // background extras per style
    if (style === "frog") {
      s += `<ellipse cx="0" cy="145" rx="190" ry="42" fill="#2f7d4a" stroke="${OUTLINE}" stroke-width="9"/>`;
      s += `<ellipse cx="112" cy="160" rx="62" ry="20" fill="#47a866" opacity="0.8"/>`;
    }
    if (style === "moth") {
      s += `<circle cx="0" cy="20" r="155" fill="${pal.glow}" opacity="0.14"/>`;
    }

    // wings / extra body bits
    if (style === "moth") {
      s += `<ellipse cx="-112" cy="-18" rx="86" ry="68" transform="rotate(-18 -112 -18)" fill="#e6d4ff" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<ellipse cx="112" cy="-18" rx="86" ry="68" transform="rotate(18 112 -18)" fill="#e6d4ff" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<circle cx="-120" cy="-24" r="20" fill="#ff9ecb" opacity="0.75"/><circle cx="120" cy="-24" r="20" fill="#ff9ecb" opacity="0.75"/>`;
    }
    if (style === "demon") {
      s += `<path d="M -126 -82 Q -192 -146 -170 -58 Q -148 -76 -122 -44 Z" fill="#8f6ae0" stroke="${OUTLINE}" stroke-width="9"/>`;
      s += `<path d="M 126 -82 Q 192 -146 170 -58 Q 148 -76 122 -44 Z" fill="#8f6ae0" stroke="${OUTLINE}" stroke-width="9"/>`;
    }
    if (style === "cat") {
      s += `<path d="M -88 -108 L -102 -190 L -34 -144 Z" fill="${body}" stroke="${OUTLINE}" stroke-width="11"/>`;
      s += `<path d="M 88 -108 L 102 -190 L 34 -144 Z" fill="${body}" stroke="${OUTLINE}" stroke-width="11"/>`;
      s += `<path d="M -84 -132 L -90 -170 L -52 -146 Z" fill="#ffd7e0"/><path d="M 84 -132 L 90 -170 L 52 -146 Z" fill="#ffd7e0"/>`;
    }

    // feet
    s += `<ellipse cx="-58" cy="128" rx="42" ry="25" fill="${body}" stroke="${OUTLINE}" stroke-width="10"/>`;
    s += `<ellipse cx="58" cy="128" rx="42" ry="25" fill="${body}" stroke="${OUTLINE}" stroke-width="10"/>`;

    // body
    s += `<path d="M -103 22 C -116 -78 -62 -130 0 -130 C 66 -130 116 -78 103 22 C 96 92 54 126 0 126 C -54 126 -96 92 -103 22 Z" fill="${body}" stroke="${OUTLINE}" stroke-width="12"/>`;

    // belly / face patch
    if (style !== "frog") {
      s += `<ellipse cx="0" cy="46" rx="56" ry="44" fill="#ffffff" opacity="0.28"/>`;
    }

    // horns / antenna / accessory
    if (style === "frog") {
      s += `<circle cx="-47" cy="-124" r="41" fill="${body}" stroke="${OUTLINE}" stroke-width="11"/>`;
      s += `<circle cx="47" cy="-124" r="41" fill="${body}" stroke="${OUTLINE}" stroke-width="11"/>`;
      s += `<circle cx="-47" cy="-128" r="23" fill="#fff" stroke="${OUTLINE}" stroke-width="6"/>`;
      s += `<circle cx="47" cy="-128" r="23" fill="#fff" stroke="${OUTLINE}" stroke-width="6"/>`;
      s += `<circle cx="-44" cy="-126" r="9" fill="${OUTLINE}"/><circle cx="50" cy="-126" r="9" fill="${OUTLINE}"/>`;
      s += `<path d="M -56 24 Q 0 64 56 24" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
    } else if (style === "moth") {
      s += `<path d="M -34 -112 Q -74 -188 -104 -166" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
      s += `<path d="M 34 -112 Q 74 -188 104 -166" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
      s += `<circle cx="-106" cy="-168" r="15" fill="${BRIGHT[1]}" stroke="${OUTLINE}" stroke-width="7"/>`;
      s += `<circle cx="106" cy="-168" r="15" fill="${BRIGHT[1]}" stroke="${OUTLINE}" stroke-width="7"/>`;
    } else if (style === "demon") {
      s += `<path d="M -60 -118 L -70 -170 L -32 -132 Z" fill="#8f6ae0" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<path d="M 60 -118 L 70 -170 L 32 -132 Z" fill="#8f6ae0" stroke="${OUTLINE}" stroke-width="10"/>`;
    } else if (style === "icecream") {
      s += `<path d="M -34 -126 Q -5 -168 0 -138 Q 16 -166 36 -124" fill="none" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<circle cx="0" cy="-142" r="16" fill="#ff8fab" stroke="${OUTLINE}" stroke-width="7"/>`;
    } else if (style === "generic") {
      if (r() < 0.55) {
        s += `<path d="M -66 -112 L -40 -166 L 0 -126 L 40 -166 L 66 -112 Z" fill="#ffe071" stroke="${OUTLINE}" stroke-width="10"/>`;
      } else {
        s += `<path d="M -34 -124 Q -48 -184 -12 -150" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
        s += `<path d="M 34 -124 Q 48 -184 12 -150" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
        s += `<circle cx="-12" cy="-152" r="13" fill="${BRIGHT[0]}" stroke="${OUTLINE}" stroke-width="6"/>`;
        s += `<circle cx="12" cy="-152" r="13" fill="${BRIGHT[0]}" stroke="${OUTLINE}" stroke-width="6"/>`;
      }
    }

    // eyes
    if (style !== "frog") {
      const eyeY = -34;
      s += `<circle cx="-36" cy="${eyeY}" r="27" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/>`;
      s += `<circle cx="36" cy="${eyeY}" r="27" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/>`;
      if (style === "demon" && r() < 0.6) {
        s += `<path d="M -58 ${eyeY} Q -36 ${eyeY - 10} -14 ${eyeY}" fill="none" stroke="${OUTLINE}" stroke-width="7"/>`;
        s += `<path d="M 14 ${eyeY} Q 36 ${eyeY - 10} 58 ${eyeY}" fill="none" stroke="${OUTLINE}" stroke-width="7"/>`;
      }
      const px = style === "cat" ? 4 : rr(r, -6, 6);
      s += `<circle cx="${(-32 + px).toFixed(1)}" cy="${eyeY + 4}" r="12" fill="${OUTLINE}"/>`;
      s += `<circle cx="${(40 + px).toFixed(1)}" cy="${eyeY + 4}" r="12" fill="${OUTLINE}"/>`;
      s += `<circle cx="${(-27 + px).toFixed(1)}" cy="${eyeY - 1}" r="4" fill="#fff"/>`;
      s += `<circle cx="${(45 + px).toFixed(1)}" cy="${eyeY - 1}" r="4" fill="#fff"/>`;
    }

    // blush
    s += `<ellipse cx="-76" cy="6" rx="17" ry="10" fill="#ff86b3" opacity="0.5"/>`;
    s += `<ellipse cx="76" cy="6" rx="17" ry="10" fill="#ff86b3" opacity="0.5"/>`;

    // mouth
    if (style === "frog") {
      s += `<path d="M -72 18 Q 0 78 72 18" fill="none" stroke="${OUTLINE}" stroke-width="9"/>`;
    } else if (style === "cat") {
      s += `<path d="M -26 12 Q 0 34 26 12" fill="none" stroke="${OUTLINE}" stroke-width="8"/>`;
      s += `<path d="M -74 8 L -150 0 M -74 22 L -148 28 M 74 8 L 150 0 M 74 22 L 148 28" stroke="${OUTLINE}" stroke-width="6"/>`;
    } else if (style === "demon") {
      s += `<path d="M -24 18 Q 0 34 24 18" fill="none" stroke="${OUTLINE}" stroke-width="8"/>`;
      s += `<path d="M -16 24 L -12 36 M 16 24 L 12 36" stroke="#fff" stroke-width="6"/>`;
    } else if (style === "icecream") {
      s += `<path d="M -34 18 Q 0 50 34 18 Z" fill="#fff" stroke="${OUTLINE}" stroke-width="7"/>`;
      s += `<path d="M -10 20 Q 0 44 12 20 Z" fill="#ffcf6e" stroke="${OUTLINE}" stroke-width="5"/>`;
    } else {
      s += `<path d="M -28 16 Q 0 42 28 16" fill="none" stroke="${OUTLINE}" stroke-width="8"/>`;
    }

    // arms
    if (style === "icecream") {
      // left arm resting, right arm holding a spoon
      s += `<path d="M -98 16 Q -152 36 -142 82" fill="none" stroke="${OUTLINE}" stroke-width="26"/>`;
      s += `<path d="M -98 16 Q -152 36 -142 82" fill="none" stroke="${body}" stroke-width="15"/>`;
      s += `<path d="M 96 6 Q 150 -6 166 -54" fill="none" stroke="${OUTLINE}" stroke-width="26"/>`;
      s += `<path d="M 96 6 Q 150 -6 166 -54" fill="none" stroke="${body}" stroke-width="15"/>`;
      s += `<g transform="translate(166 -62) rotate(-18)">`;
      s += `<rect x="-7" y="-92" width="14" height="70" rx="6" fill="#d9e2ef" stroke="${OUTLINE}" stroke-width="7"/>`;
      s += `<ellipse cx="0" cy="-102" rx="26" ry="20" fill="#f3f7ff" stroke="${OUTLINE}" stroke-width="7"/>`;
      s += `<ellipse cx="0" cy="-104" rx="15" ry="10" fill="#ffd1e2"/>`;
      s += `</g>`;
      // empty tub beside him
      s += `<g transform="translate(188 108) rotate(4)">`;
      s += `<path d="M -86 -58 L 86 -58 L 70 72 Q 0 92 -70 72 Z" fill="#fff6fb" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<path d="M -78 -14 Q 0 12 78 -14" fill="none" stroke="#ff8fab" stroke-width="15"/>`;
      s += `<ellipse cx="0" cy="-58" rx="88" ry="28" fill="#3a2b4d" stroke="${OUTLINE}" stroke-width="10"/>`;
      s += `<ellipse cx="0" cy="-58" rx="68" ry="18" fill="#241b34"/>`;
      s += `<text x="0" y="40" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="800" fill="${OUTLINE}">ICE CREAM</text>`;
      s += `<text x="0" y="64" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="15" font-weight="700" fill="#a05b78">0% LEFT</text>`;
      s += `<g transform="translate(-102 -78) rotate(-22)">`;
      s += `<ellipse cx="0" cy="0" rx="38" ry="18" fill="#ffb3d1" stroke="${OUTLINE}" stroke-width="8"/>`;
      s += `</g></g>`;
    } else if (style === "frog" && o.prop === "sword") {
      s += `<path d="M 92 20 Q 136 8 168 28" fill="none" stroke="${OUTLINE}" stroke-width="22"/>`;
      s += `<g transform="translate(168 28) rotate(32)">`;
      s += `<rect x="-5" y="-92" width="10" height="92" rx="3" fill="#e9eef5" stroke="${OUTLINE}" stroke-width="6"/>`;
      s += `<rect x="-22" y="-88" width="44" height="8" rx="3" fill="#ffe071" stroke="${OUTLINE}" stroke-width="5"/>`;
      s += `<rect x="-10" y="4" width="20" height="8" rx="3" fill="#ffe071" stroke="${OUTLINE}" stroke-width="5"/>`;
      s += `</g>`;
    } else {
      s += `<path d="M -96 20 Q -154 34 -146 86" fill="none" stroke="${OUTLINE}" stroke-width="24"/>`;
      s += `<path d="M -96 20 Q -154 34 -146 86" fill="none" stroke="${body}" stroke-width="14"/>`;
      s += `<path d="M 96 20 Q 154 34 146 86" fill="none" stroke="${OUTLINE}" stroke-width="24"/>`;
      s += `<path d="M 96 20 Q 154 34 146 86" fill="none" stroke="${body}" stroke-width="14"/>`;
    }

    s += `</g>`;

    // Foreground extra doodles
    let fg = "";
    if (style === "icecream") {
      for (let i = 0; i < 10; i++) {
        const sx = rr(r, 0.05, 0.95) * w, sy = rr(r, 0.55, 0.95) * h;
        fg += `<rect x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="${rr(r, 5, 12).toFixed(1)}" height="${rr(r, 3, 7).toFixed(1)}" rx="2" transform="rotate(${rr(r,90,360).toFixed(0)} ${sx.toFixed(1)} ${sy.toFixed(1)})" fill="${pick(r, ["#ff8fab", "#8be9ff", "#ffe071", "#94f0b0", "#fff"])}" opacity="0.9"/>`;
      }
    }
    if (style === "demon") {
      fg += `<text x="${(w * 0.82).toFixed(0)}" y="${(h * 0.2).toFixed(0)}" font-family="Arial, Helvetica, sans-serif" font-size="${(useW * 0.08).toFixed(0)}" font-weight="800" fill="#fff" opacity="0.75">zZ</text>`;
    }
    if (style === "cat" && r() < 0.8) {
      fg += `<text x="${(w * 0.8).toFixed(0)}" y="${(h * 0.2).toFixed(0)}" font-family="Arial, Helvetica, sans-serif" font-size="${(useW * 0.085).toFixed(0)}" font-weight="800" fill="#fff" opacity="0.72">?</text>`;
    }
    return svgDataUrl(w, h, bg + s + fg);
  }

  function sceneArt(w, h, seed, opts) {
    const o = opts || {};
    const r = rng(seed ^ 0x9e37);
    const pal = o.palette || pick(r, PALETTES);
    const gid = svgUid("sg");
    let out = "";
    out += `<defs><linearGradient id="${gid}sky" x1="0" y1="0" x2="0.2" y2="1">`;
    out += `<stop offset="0" stop-color="${pal.sky[0]}"/><stop offset="0.5" stop-color="${pal.sky[1]}"/><stop offset="1" stop-color="${pal.sky[2]}"/>`;
    out += `</linearGradient><radialGradient id="${gid}glow"><stop offset="0" stop-color="${pal.glow}" stop-opacity="0.85"/><stop offset="1" stop-color="${pal.glow}" stop-opacity="0"/></radialGradient>`;
    out += `<linearGradient id="${gid}water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pal.accent}" stop-opacity="0.55"/><stop offset="1" stop-color="${pal.accent}" stop-opacity="0.05"/></linearGradient></defs>`;
    out += `<rect width="${w}" height="${h}" fill="url(#${gid}sky)"/>`;
    out += sprinkleDoodles(r, w, h, 24);
    const sunX = w * rr(r, 0.2, 0.8), sunY = h * rr(r, 0.16, 0.36);
    const sunR = Math.min(w, h) * rr(r, 0.075, 0.12);
    out += `<circle cx="${sunX.toFixed(0)}" cy="${sunY.toFixed(0)}" r="${(sunR * 3.4).toFixed(0)}" fill="url(#${gid}glow)" opacity="0.75"/>`;
    out += `<circle cx="${sunX.toFixed(0)}" cy="${sunY.toFixed(0)}" r="${sunR.toFixed(0)}" fill="${pal.glow}"/>`;
    if (o.moon) out += `<circle cx="${(sunX + sunR * 0.35).toFixed(0)}" cy="${(sunY - sunR * 0.2).toFixed(0)}" r="${(sunR * 0.82).toFixed(0)}" fill="${pal.sky[0]}" opacity="0.9"/>`;
    // birds / clouds
    for (let i = 0; i < 5; i++) {
      const bx = w * rr(r, 0.08, 0.92), by = h * rr(r, 0.12, 0.42), sz = Math.min(w, h) * rr(r, 0.02, 0.04);
      out += `<path d="M ${(bx - sz).toFixed(1)} ${by.toFixed(1)} Q ${(bx - sz / 2).toFixed(1)} ${(by - sz * 0.65).toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)} Q ${(bx + sz / 2).toFixed(1)} ${(by - sz * 0.65).toFixed(1)} ${(bx + sz).toFixed(1)} ${by.toFixed(1)}" fill="none" stroke="#ffffff" stroke-width="${rr(r, 2, 4).toFixed(1)}" opacity="0.5" stroke-linecap="round"/>`;
    }
    // layered hills / mountains
    for (let layer = 0; layer < 3; layer++) {
      const baseY = h * (0.56 + layer * 0.12);
      const amp = h * (0.17 - layer * 0.035);
      const seg = 8 + layer * 2;
      const points = [];
      for (let i = 0; i <= seg; i++) {
        const x = (w * i) / seg;
        const wave = Math.sin(i * rr(r, 0.7, 1.5) + r() * 3) * 0.42 + rr(r, -0.35, 0.45);
        points.push([x, baseY - amp * (0.55 + wave)]);
      }
      let d = `M 0 ${h} L 0 ${points[0][1].toFixed(1)}`;
      for (let i = 1; i < points.length; i++) {
        const [px, py] = points[i - 1], [nx, ny] = points[i];
        const mx = (px + nx) / 2;
        d += ` Q ${px.toFixed(1)} ${py.toFixed(1)} ${mx.toFixed(1)} ${((py + ny) / 2).toFixed(1)}`;
      }
      d += ` L ${w} ${points[points.length - 1][1].toFixed(1)} L ${w} ${h} Z`;
      out += `<path d="${d}" fill="${pal.hills[layer]}"/>`;
    }
    // winding river or road
    out += `<path d="M ${(w * 0.46).toFixed(0)} ${h} Q ${(w * 0.4).toFixed(0)} ${(h * 0.8).toFixed(0)} ${(w * 0.54).toFixed(0)} ${(h * 0.68).toFixed(0)} Q ${(w * 0.66).toFixed(0)} ${(h * 0.6).toFixed(0)} ${(w * 0.58).toFixed(0)} ${(h * 0.56).toFixed(0)}" fill="none" stroke="url(#${gid}water)" stroke-width="${(Math.min(w, h) * 0.09).toFixed(0)}" stroke-linecap="round" opacity="0.7"/>`;
    // little cabin + trees
    const houseX = w * rr(r, 0.16, 0.48), houseY = h * rr(r, 0.62, 0.7);
    const hs = Math.min(w, h) * rr(r, 0.06, 0.085);
    out += `<g transform="translate(${houseX.toFixed(1)} ${houseY.toFixed(1)})">`;
    out += `<rect x="${(-hs * 0.7).toFixed(1)}" y="${(-hs * 0.15).toFixed(1)}" width="${(hs * 1.4).toFixed(1)}" height="${(hs * 0.95).toFixed(1)}" fill="#2b2144" stroke="${OUTLINE}" stroke-width="${(hs * 0.09).toFixed(1)}"/>`;
    out += `<path d="M ${(-hs * 0.95).toFixed(1)} ${(-hs * 0.12).toFixed(1)} L 0 ${(-hs * 0.92).toFixed(1)} L ${(hs * 0.95).toFixed(1)} ${(-hs * 0.12).toFixed(1)} Z" fill="#4b2a52" stroke="${OUTLINE}" stroke-width="${(hs * 0.09).toFixed(1)}"/>`;
    out += `<rect x="${(-hs * 0.25).toFixed(1)}" y="${(hs * 0.14).toFixed(1)}" width="${(hs * 0.34).toFixed(1)}" height="${(hs * 0.34).toFixed(1)}" fill="#ffe28a"/>`;
    out += `<rect x="${(hs * 0.2).toFixed(1)}" y="${(-hs * 0.75).toFixed(1)}" width="${(hs * 0.2).toFixed(1)}" height="${(hs * 0.45).toFixed(1)}" fill="#3a2a52" stroke="${OUTLINE}" stroke-width="${(hs * 0.06).toFixed(1)}"/>`;
    out += `</g>`;
    for (let i = 0; i < 7; i++) {
      const tx = w * rr(r, 0.04, 0.96), ty = h * rr(r, 0.68, 0.9), ts = Math.min(w, h) * rr(r, 0.035, 0.065);
      out += `<g transform="translate(${tx.toFixed(1)} ${ty.toFixed(1)})">`;
      out += `<rect x="${(-ts * 0.1).toFixed(1)}" y="${(ts * 0.3).toFixed(1)}" width="${(ts * 0.2).toFixed(1)}" height="${(ts * 0.85).toFixed(1)}" fill="${pal.ground}"/>`;
      out += `<path d="M 0 ${(-ts * 1.2).toFixed(1)} L ${(ts * 0.72).toFixed(1)} ${(ts * 0.35).toFixed(1)} L ${(-ts * 0.72).toFixed(1)} ${(ts * 0.35).toFixed(1)} Z" fill="${pal.hills[1]}"/>`;
      out += `<path d="M 0 ${(-ts * 0.72).toFixed(1)} L ${(ts * 0.56).toFixed(1)} ${(ts * 0.55).toFixed(1)} L ${(-ts * 0.56).toFixed(1)} ${(ts * 0.55).toFixed(1)} Z" fill="${pal.hills[0]}"/>`;
      out += `</g>`;
    }
    if (o.moon) {
      out += `<g opacity="0.65">${sprinkleDoodles(r, w, h, 12)}</g>`;
    }
    return svgDataUrl(w, h, out);
  }

  function abstractArt(w, h, seed, opts) {
    const o = opts || {};
    const r = rng(seed ^ 0xa11ce);
    const gid = svgUid("ag");
    const dark = o.dark != null ? !!o.dark : r() < 0.42;
    const bg1 = dark ? pick(r, ["#17142b", "#22183d", "#13232e"]) : pick(r, ["#fff6e8", "#fdf2ff", "#eefaf6", "#fff9d9"]);
    const bg2 = dark ? pick(r, ["#302054", "#3e2258", "#1c3d4a"]) : pick(r, ["#ffe1ef", "#e2f1ff", "#fff0cf", "#e8ffe9"]);
    const ink = dark ? "#fff7fb" : OUTLINE;
    let out = `<defs><linearGradient id="${gid}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>`;
    out += `<rect width="${w}" height="${h}" fill="url(#${gid}bg)"/>`;

    // soft grid / notebook dots
    if (o.doodle) {
      for (let y = 30; y < h; y += 36) {
        out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="${dark ? "#ffffff" : "#6d5a8a"}" stroke-width="1.4" opacity="${dark ? 0.07 : 0.1}"/>`;
      }
      out += `<line x1="${w * 0.12}" y1="0" x2="${w * 0.12}" y2="${h}" stroke="#ff8fab" stroke-width="3" opacity="0.4"/>`;
    } else {
      for (let i = 0; i < 26; i++) {
        out += `<circle cx="${rr(r, 0, 1).toFixed(2) * w}" cy="${rr(r, 0, 1).toFixed(2) * h}" r="${rr(r, 2, 5).toFixed(1)}" fill="${ink}" opacity="0.12"/>`;
      }
    }

    // big central flower / starburst
    const cx = w * rr(r, 0.4, 0.6), cy = h * rr(r, 0.42, 0.56);
    const petals = ri(r, 5, 8);
    const petalLen = Math.min(w, h) * rr(r, 0.17, 0.24);
    const petalW = Math.min(w, h) * rr(r, 0.065, 0.095);
    const hueBase = pick(r, ["#ff8fab", "#8be9ff", "#ffe071", "#b9a4ff", "#94f0b0", "#ffb36b"]);
    let petalsSvg = "";
    for (let i = 0; i < petals; i++) {
      const ang = (360 / petals) * i + rr(r, -8, 8);
      const col = i % 3 === 0 ? "#ffffff" : hueBase;
      petalsSvg += `<ellipse cx="0" cy="${(-petalLen * 0.72).toFixed(1)}" rx="${petalW.toFixed(1)}" ry="${(petalLen * 0.68).toFixed(1)}" fill="${col}" stroke="${OUTLINE}" stroke-width="${Math.max(6, Math.min(w, h) * 0.016).toFixed(1)}" transform="rotate(${ang.toFixed(1)})"/>`;
    }
    out += `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)})">`;
    // messy squiggles behind
    for (let i = 0; i < 4; i++) {
      const rr1 = Math.min(w, h) * rr(r, 0.22, 0.4);
      const start = rr(r, 0, Math.PI * 2);
      let d = `M ${(Math.cos(start) * rr1).toFixed(1)} ${(Math.sin(start) * rr1).toFixed(1)}`;
      for (let k = 1; k <= 5; k++) {
        const a = start + k * rr(r, 0.45, 0.85);
        const rad = rr1 * (0.75 + r() * 0.45);
        d += ` Q ${(Math.cos(a - 0.25) * rad * 0.9).toFixed(1)} ${(Math.sin(a - 0.25) * rad * 0.9).toFixed(1)} ${(Math.cos(a) * rad).toFixed(1)} ${(Math.sin(a) * rad).toFixed(1)}`;
      }
      out += `<path d="${d}" fill="none" stroke="${pick(r, ["#ff8fab", "#8be9ff", "#ffe071", "#b9a4ff", "#94f0b0"])}" stroke-width="${rr(r, 5, 11).toFixed(1)}" stroke-linecap="round" opacity="${rr(r, 0.5, 0.9).toFixed(2)}"/>`;
    }
    out += petalsSvg;
    out += `<circle cx="0" cy="0" r="${(petalW * 0.78).toFixed(1)}" fill="#ffe071" stroke="${OUTLINE}" stroke-width="${Math.max(6, Math.min(w, h) * 0.015).toFixed(1)}"/>`;
    // cute face in flower center
    out += `<circle cx="${(-petalW * 0.25).toFixed(1)}" cy="${(-petalW * 0.06).toFixed(1)}" r="${(petalW * 0.09).toFixed(1)}" fill="${OUTLINE}"/>`;
    out += `<circle cx="${(petalW * 0.25).toFixed(1)}" cy="${(-petalW * 0.06).toFixed(1)}" r="${(petalW * 0.09).toFixed(1)}" fill="${OUTLINE}"/>`;
    out += `<path d="M ${(-petalW * 0.22).toFixed(1)} ${(petalW * 0.22).toFixed(1)} Q 0 ${(petalW * 0.38).toFixed(1)} ${(petalW * 0.22).toFixed(1)} ${(petalW * 0.22).toFixed(1)}" fill="none" stroke="${OUTLINE}" stroke-width="${Math.max(4, petalW * 0.08).toFixed(1)}" stroke-linecap="round"/>`;
    out += `</g>`;

    // orb blobs & doodle stickers around
    for (let i = 0; i < 6; i++) {
      const bx = rr(r, 0.08, 0.92) * w, by = rr(r, 0.1, 0.9) * h;
      const br = Math.min(w, h) * rr(r, 0.04, 0.1);
      const col = pick(r, BRIGHT);
      if (r() < 0.5) {
        out += `<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="${br.toFixed(1)}" fill="${col}" opacity="0.82" stroke="${OUTLINE}" stroke-width="${Math.max(3, br * 0.12).toFixed(1)}"/>`;
      } else {
        out += `<rect x="${(bx - br).toFixed(1)}" y="${(by - br).toFixed(1)}" width="${(br * 2).toFixed(1)}" height="${(br * 2).toFixed(1)}" rx="${(br * 0.45).toFixed(1)}" fill="${col}" opacity="0.82" stroke="${OUTLINE}" stroke-width="${Math.max(3, br * 0.12).toFixed(1)}" transform="rotate(${rr(r, -25, 25).toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)})"/>`;
      }
    }
    out += sprinkleDoodles(r, w, h, 22);
    // tiny handwritten-ish marks / crosses
    for (let i = 0; i < 5; i++) {
      const x = rr(r, 0.08, 0.92) * w, y = rr(r, 0.1, 0.9) * h, s = Math.min(w, h) * 0.018;
      out += `<path d="M ${(x - s).toFixed(1)} ${(y - s).toFixed(1)} L ${(x + s).toFixed(1)} ${(y + s).toFixed(1)} M ${(x + s).toFixed(1)} ${(y - s).toFixed(1)} L ${(x - s).toFixed(1)} ${(y + s).toFixed(1)}" stroke="${ink}" stroke-width="3" opacity="0.35" stroke-linecap="round"/>`;
    }
    return svgDataUrl(w, h, out);
  }

  function pixelArt(w, h, seed, opts) {
    const o = opts || {};
    const r = rng(seed ^ 0x7e1e);
    const cols = 64;
    const rows = Math.max(24, Math.round((cols * h) / w));
    const pal = o.palette || pick(r, [
      { sky: ["#1b1035", "#3b2a70", "#8a4f9e"], sun: "#ffe28a", far: "#3a2b68", near: "#24184a", ground: "#1a1238", accent: "#7df9ff" },
      { sky: ["#ff8f70", "#ffc36b", "#ffe7a3"], sun: "#fff6c8", far: "#a44b76", near: "#5c2a59", ground: "#3a173e", accent: "#7df9ff" },
      { sky: ["#102b3a", "#1c4d55", "#3c7d78"], sun: "#c7ffe6", far: "#255e63", near: "#143f43", ground: "#0d2a2d", accent: "#ffd166" },
    ]);
    const gid = svgUid("pg");
    let out = `<defs><linearGradient id="${gid}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pal.sky[0]}"/><stop offset="0.55" stop-color="${pal.sky[1]}"/><stop offset="1" stop-color="${pal.sky[2]}"/></linearGradient></defs>`;
    out += `<g shape-rendering="crispEdges"><rect width="${cols}" height="${rows}" fill="url(#${gid}sky)"/>`;
    // pixel stars
    for (let i = 0; i < 34; i++) {
      const sx = ri(r, 0, cols - 1), sy = ri(r, 0, Math.floor(rows * 0.55));
      out += `<rect x="${sx}" y="${sy}" width="${r() < 0.2 ? 2 : 1}" height="1" fill="${pick(r, ["#fff", "#ffe8a3", "#c8f7ff"])}" opacity="${rr(r, 0.4, 1).toFixed(2)}"/>`;
    }
    // big pixel moon/sun
    const mx = ri(r, 10, cols - 12), my = ri(r, 4, Math.max(5, Math.floor(rows * 0.26)));
    const mr = ri(r, 4, 6);
    out += `<circle cx="${mx}" cy="${my}" r="${mr + 2}" fill="${pal.sun}" opacity="0.15"/>`;
    out += `<circle cx="${mx}" cy="${my}" r="${mr}" fill="${pal.sun}"/>`;
    if (r() < 0.65) out += `<circle cx="${mx + 2}" cy="${my - 1}" r="${mr - 1}" fill="${pal.sky[0]}"/>`;
    // far pixel mountains / skyline
    const groundY = Math.round(rows * 0.72);
    for (let layer = 0; layer < 2; layer++) {
      const base = groundY - (1 - layer) * 5;
      const col = layer === 0 ? pal.far : pal.near;
      const step = layer === 0 ? 8 : 5;
      let px = 0;
      while (px < cols) {
        const bw = ri(r, step - 2, step + 3);
        const bh = ri(r, 2, layer === 0 ? 10 : 13);
        out += `<rect x="${px}" y="${base - bh}" width="${bw}" height="${bh + rows}" fill="${col}"/>`;
        if (layer === 1 && r() < 0.38) {
          out += `<rect x="${px + 1}" y="${base - bh + 2}" width="1" height="1" fill="${pal.sun}"/>`;
        }
        px += bw;
      }
    }
    // ground
    out += `<rect x="0" y="${groundY}" width="${cols}" height="${rows - groundY}" fill="${pal.ground}"/>`;
    for (let i = 0; i < 60; i++) {
      out += `<rect x="${ri(r, 0, cols - 1)}" y="${ri(r, groundY + 1, rows - 1)}" width="1" height="1" fill="${pal.accent}" opacity="${rr(r, 0.12, 0.4).toFixed(2)}"/>`;
    }
    // grass tufts/trees
    for (let i = 0; i < 6; i++) {
      const tx = ri(r, 2, cols - 4), th = ri(r, 3, 6);
      out += `<rect x="${tx}" y="${groundY - th}" width="1" height="${th}" fill="#3f8f5e"/><rect x="${tx - 1}" y="${groundY - th - 1}" width="3" height="2" fill="#63c680"/>`;
    }
    // tiny character sprite
    const cx = ri(r, 16, cols - 18);
    const cy = groundY - 2;
    const body = pick(r, ["#ff8fab", "#8be9ff", "#ffe071", "#b9a4ff", "#94f0b0"]);
    // outline silhouette
    out += `<rect x="${cx - 4}" y="${cy - 8}" width="9" height="7" fill="${OUTLINE}"/>`;
    out += `<rect x="${cx - 3}" y="${cy - 9}" width="7" height="9" fill="${body}"/>`;
    out += `<rect x="${cx - 4}" y="${cy - 6}" width="1" height="3" fill="${OUTLINE}"/><rect x="${cx + 4}" y="${cy - 6}" width="1" height="3" fill="${OUTLINE}"/>`;
    out += `<rect x="${cx - 2}" y="${cy - 6}" width="1" height="2" fill="${OUTLINE}"/><rect x="${cx + 2}" y="${cy - 6}" width="1" height="2" fill="${OUTLINE}"/>`;
    out += `<rect x="${cx - 3}" y="${cy - 1}" width="2" height="3" fill="${OUTLINE}"/><rect x="${cx + 2}" y="${cy - 1}" width="2" height="3" fill="${OUTLINE}"/>`;
    if (r() < 0.55) out += `<rect x="${cx + 5}" y="${cy - 8}" width="1" height="7" fill="${pal.sun}"/><rect x="${cx + 4}" y="${cy - 9}" width="3" height="1" fill="${pal.sun}"/>`;
    // floating motif (heart/star)
    out += `<rect x="${cx + 8}" y="${cy - 12}" width="2" height="1" fill="#fff"/><rect x="${cx + 11}" y="${cy - 12}" width="2" height="1" fill="#fff"/><rect x="${cx + 8}" y="${cy - 11}" width="5" height="1" fill="#fff"/><rect x="${cx + 9}" y="${cy - 10}" width="3" height="1" fill="#fff"/><rect x="${cx + 10}" y="${cy - 9}" width="1" height="1" fill="#fff"/>`;
    out += `</g>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${cols} ${rows}" preserveAspectRatio="none">${out}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function stickerArt(seed, kind) {
    const r = rng(seed ^ 0x57c);
    const bodyCol = {
      blob: pick(r, ["#8be9ff", "#ff8fab", "#ffe071", "#b9a4ff", "#94f0b0"]),
      frog: "#8fe36f", moth: "#c3a8ff", star: "#ffe071", mushroom: "#ff8fab", cloud: "#c9f3ff",
    }[kind] || pick(r, BRIGHT);
    let shapes = "";
    if (kind === "frog") {
      shapes += `<ellipse cx="256" cy="308" rx="132" ry="104" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16"/>`;
      shapes += `<circle cx="190" cy="196" r="58" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16"/><circle cx="322" cy="196" r="58" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16"/>`;
      shapes += `<circle cx="190" cy="196" r="34" fill="#fff" stroke="${OUTLINE}" stroke-width="9"/><circle cx="322" cy="196" r="34" fill="#fff" stroke="${OUTLINE}" stroke-width="9"/>`;
      shapes += `<circle cx="194" cy="200" r="13" fill="${OUTLINE}"/><circle cx="326" cy="200" r="13" fill="${OUTLINE}"/>`;
      shapes += `<path d="M 170 320 Q 256 376 342 320" fill="none" stroke="${OUTLINE}" stroke-width="12" stroke-linecap="round"/>`;
    } else if (kind === "star") {
      shapes += `<path d="${starPath(256, 262, 176, 82, 5)}" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16" stroke-linejoin="round"/>`;
      shapes += `<circle cx="212" cy="250" r="19" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/><circle cx="300" cy="250" r="19" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/>`;
      shapes += `<circle cx="215" cy="253" r="8" fill="${OUTLINE}"/><circle cx="303" cy="253" r="8" fill="${OUTLINE}"/>`;
      shapes += `<path d="M 232 286 Q 256 308 280 286" fill="none" stroke="${OUTLINE}" stroke-width="9" stroke-linecap="round"/>`;
    } else if (kind === "mushroom") {
      shapes += `<path d="M 198 310 Q 196 406 220 412 L 292 412 Q 316 406 314 310 Z" fill="#fff3df" stroke="${OUTLINE}" stroke-width="16"/>`;
      shapes += `<path d="M 112 314 Q 126 152 256 152 Q 386 152 400 314 Q 330 338 256 322 Q 182 338 112 314 Z" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16" stroke-linejoin="round"/>`;
      shapes += `<circle cx="186" cy="236" r="22" fill="#fff"/><circle cx="322" cy="250" r="28" fill="#fff"/><circle cx="264" cy="204" r="16" fill="#fff"/>`;
      shapes += `<circle cx="228" cy="356" r="14" fill="${OUTLINE}"/><circle cx="286" cy="356" r="14" fill="${OUTLINE}"/><path d="M 240 382 Q 257 396 274 382" fill="none" stroke="${OUTLINE}" stroke-width="8" stroke-linecap="round"/>`;
    } else if (kind === "cloud") {
      shapes += `<path d="M 112 344 Q 64 344 74 286 Q 84 232 148 236 Q 164 154 248 158 Q 328 158 348 238 Q 418 230 432 292 Q 442 344 386 344 Z" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16" stroke-linejoin="round"/>`;
      shapes += `<circle cx="212" cy="270" r="18" fill="${OUTLINE}"/><circle cx="304" cy="270" r="18" fill="${OUTLINE}"/>`;
      shapes += `<path d="M 232 306 Q 258 328 284 306" fill="none" stroke="${OUTLINE}" stroke-width="9" stroke-linecap="round"/>`;
    } else if (kind === "moth") {
      shapes += `<ellipse cx="152" cy="252" rx="102" ry="118" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16" transform="rotate(-18 152 252)"/>`;
      shapes += `<ellipse cx="360" cy="252" rx="102" ry="118" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16" transform="rotate(18 360 252)"/>`;
      shapes += `<circle cx="148" cy="252" r="30" fill="#ffb3d1"/><circle cx="364" cy="252" r="30" fill="#ffb3d1"/>`;
      shapes += `<ellipse cx="256" cy="300" rx="78" ry="116" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16"/>`;
      shapes += `<path d="M 216 188 Q 182 118 154 140 M 296 188 Q 330 118 358 140" fill="none" stroke="${OUTLINE}" stroke-width="12" stroke-linecap="round"/>`;
      shapes += `<circle cx="154" cy="140" r="16" fill="#8be9ff" stroke="${OUTLINE}" stroke-width="7"/><circle cx="358" cy="140" r="16" fill="#8be9ff" stroke="${OUTLINE}" stroke-width="7"/>`;
      shapes += `<circle cx="228" cy="266" r="26" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/><circle cx="284" cy="266" r="26" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/>`;
      shapes += `<circle cx="232" cy="270" r="11" fill="${OUTLINE}"/><circle cx="288" cy="270" r="11" fill="${OUTLINE}"/>`;
      shapes += `<path d="M 242 318 Q 256 330 270 318" fill="none" stroke="${OUTLINE}" stroke-width="8" stroke-linecap="round"/>`;
    } else {
      // blob
      shapes += `<path d="M 124 302 C 96 208 168 140 256 138 C 350 136 420 212 390 304 C 366 388 302 420 256 418 C 190 416 144 372 124 302 Z" fill="${bodyCol}" stroke="${OUTLINE}" stroke-width="16"/>`;
      shapes += `<circle cx="212" cy="262" r="24" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/><circle cx="302" cy="262" r="24" fill="#fff" stroke="${OUTLINE}" stroke-width="8"/>`;
      shapes += `<circle cx="216" cy="266" r="10" fill="${OUTLINE}"/><circle cx="306" cy="266" r="10" fill="${OUTLINE}"/>`;
      shapes += `<path d="M 230 314 Q 256 338 282 314" fill="none" stroke="${OUTLINE}" stroke-width="10" stroke-linecap="round"/>`;
      shapes += `<ellipse cx="166" cy="306" rx="22" ry="13" fill="#ff86b3" opacity="0.55"/><ellipse cx="346" cy="306" rx="22" ry="13" fill="#ff86b3" opacity="0.55"/>`;
    }
    // white die-cut sticker border behind colored shapes
    const border = `<g fill="#fff" stroke="#fff" stroke-width="54" stroke-linejoin="round" stroke-linecap="round">${shapes}</g>`;
    return svgDataUrl(512, 512, `<g>${border}${shapes}</g>`);
  }

  function renderPostArt(kind, seed) {
    const w = 720, h = 480;
    switch (kind) {
      case "icecream": return creatureArt(w, h, seed, { style: "icecream" });
      case "demon": return creatureArt(w, h, seed, { style: "demon" });
      case "frog": return creatureArt(w, h, seed, { style: "frog" });
      case "frogsleep": return creatureArt(w, h, seed, { style: "frog" });
      case "cat": return creatureArt(w, h, seed, { style: "cat" });
      case "moth": return creatureArt(w, h, seed, { style: "moth" });
      case "pixel": return pixelArt(w, h, seed, {});
      case "scene": return sceneArt(w, h, seed, {});
      case "night": return sceneArt(w, h, seed, { moon: true });
      case "abstract": return abstractArt(w, h, seed, {});
      case "doodle": return abstractArt(w, h, seed, { doodle: true });
      default: return abstractArt(w, h, seed, { doodle: true });
    }
  }
  function renderGameThumb(kind, seed) {
    const w = 640, h = 360;
    if (kind === "pixel") return pixelArt(w, h, seed, {});
    if (kind === "moth") return creatureArt(w, h, seed, { style: "moth" });
    if (kind === "cat") return creatureArt(w, h, seed, { style: "cat" });
    if (kind === "frog") return creatureArt(w, h, seed, { style: "frog", prop: "sword" });
    if (kind === "abstract") return abstractArt(w, h, seed, {});
    if (kind === "night") return sceneArt(w, h, seed, { moon: true });
    return sceneArt(w, h, seed, {});
  }
  function renderJrawSquare(kind, seed) {
    if (kind === "icecream") return creatureArt(512, 512, seed, { style: "icecream" });
    if (kind === "moth") return creatureArt(512, 512, seed, { style: "moth" });
    if (kind === "frog") return creatureArt(512, 512, seed, { style: "frog", prop: "sword" });
    if (kind === "demon") return creatureArt(512, 512, seed, { style: "demon" });
    if (kind === "cat") return creatureArt(512, 512, seed, { style: "cat" });
    if (kind === "pixel") return pixelArt(512, 512, seed, {});
    if (kind === "scene") return sceneArt(512, 512, seed, { moon: true });
    return abstractArt(512, 512, seed, { doodle: true });
  }

  /* ───────────────────────── posts demo data ───────────────────────── */

  const FAKE_POST_DEFS = [
    { owner: "chud", uid: "203", cat: "General", art: "icecream", mins: 5,
      text: "My chud brother ate the entire tub of ice cream" },
    { owner: "17andtired", uid: "218", cat: "General", mins: 12,
      text: "my english teacher said my essay had 'too much aura' and gave me a 62. i fear i am cooked." },
    { owner: "mothgoblin", uid: "204", cat: "Drawing Board", sub: "Sketchbook", art: "demon", mins: 24,
      text: "drew my sleep paralysis demon as a little guy. he's shy now. we're chill." },
    { owner: "pixelpigeon", uid: "211", cat: "Games", art: "pixel", mins: 43,
      text: "started making a game where you're a guy trying to finish homework before 2am" },
    { owner: "lampbug", uid: "227", cat: "General", art: "abstract", mins: 67,
      text: "POV: it's 2am and you're redesigning your entire personality around a fictional character" },
    { owner: "soupkid", uid: "233", cat: "General", mins: 92,
      text: "why does the school wifi work everywhere except the one room where we actually need it" },
    { owner: "ricecakes", uid: "241", cat: "Show & Tell", art: "scene", mins: 128,
      text: "started writing a book. chapter one is a guy walking. he's so real for that." },
    { owner: "breadbug", uid: "219", cat: "Drawing Board", sub: "OCs", art: "frog", mins: 166,
      text: "found out you can just draw a weird little creature and nobody can stop you. dangerous information." },
    { owner: "17andtired", uid: "218", cat: "General", mins: 205,
      text: "group project update: i did the slides, one guy did vibes, the third guy has entered the witness protection program" },
    { owner: "mothgoblin", uid: "204", cat: "Show & Tell", art: "doodle", mins: 255,
      text: "made a brush that looks like TV static and now everything looks like a lost episode. no regrets." },
    { owner: "cringecomp", uid: "252", cat: "Art", art: "cat", mins: 318,
      text: "my mom called my drawing 'interesting' which means she thinks it's cursed" },
    { owner: "pixelpigeon", uid: "211", cat: "Dev Logs", art: "night", mins: 388,
      text: "me and the boys at 3am making a website instead of sleeping. we are so back" },
    { owner: "lampbug", uid: "227", cat: "Drawing Board", sub: "Sketchbook", art: "frogsleep", mins: 462,
      text: "today's mood: a frog in bed at 3pm wondering why he's tired" },
    { owner: "soupkid", uid: "233", cat: "Art", art: "doodle", mins: 535,
      text: "my entire personality is a playlist and a half-finished drawing" },
    { owner: "deadpixel", uid: "266", cat: "General", mins: 604,
      text: "cafeteria mystery meat has more lore than the book we're reading in class" },
    { owner: "17andtired", uid: "218", cat: "Drawing Board", sub: "WIP", art: "abstract", mins: 688, editedMins: 120,
      text: "small win: i finally finished a drawing before midnight. character development." },
  ];

  const FAKE_CATEGORIES = ["General", "Drawing Board", "Art", "Games", "Dev Logs", "Show & Tell", "Feedback"];

  function buildFakePosts() {
    const seed = getSeed();
    const now = Math.floor(Date.now() / 1000);
    return FAKE_POST_DEFS.map((p, i) => {
      const created = now - p.mins * 60;
      const updated = p.editedMins ? now - p.editedMins * 60 : created;
      const image = p.art ? renderPostArt(p.art, seed + i * 7919 + 13) : null;
      return {
        id: fakeHex16(seed, i),
        owner: p.owner + ":" + p.uid,
        owner_name: p.owner,
        owner_id: p.uid,
        text: p.text,
        category: p.cat,
        subcategory: p.sub || null,
        image,
        created,
        updated,
      };
    });
  }

  function buildFakeCategories(isGuest) {
    const now = Math.floor(Date.now() / 1000);
    return {
      official: FAKE_CATEGORIES.slice(),
      pending: [
        { id: "cursed", name: "cursed", by: "mothgoblin", by_uid: "204", created: now - 5200, yes: 17, no: 2, my_vote: null, votes_total: 19 },
        { id: "homework-core", name: "homework-core", by: "17andtired", by_uid: "218", created: now - 9800, yes: 11, no: 3, my_vote: null, votes_total: 14 },
        { id: "2am-thoughts", name: "2am-thoughts", by: "lampbug", by_uid: "227", created: now - 18500, yes: 14, no: 1, my_vote: null, votes_total: 15 },
      ],
      board: "vote-creation",
      subcategories: {
        "drawing board": {
          category: "Drawing Board",
          official: ["Sketchbook", "OCs", "WIP", "Pixel Art"],
          pending: [
            { id: "a1b2c3d4e5f6", name: "Comics", by: "mothgoblin", by_uid: "204", created: now - 2600, yes: 9, no: 1, my_vote: null, votes_total: 10 },
            { id: "b2c3d4e5f6a1", name: "Character Design", by: "lampbug", by_uid: "227", created: now - 7400, yes: 7, no: 2, my_vote: null, votes_total: 9 },
          ],
        },
      },
      signedIn: !isGuest,
      uid: isGuest ? null : OWNER_UID,
      can_instant: !isGuest,
    };
  }

  /* ───────────────────────── archive demo data ───────────────────────── */

  const FAKE_GAME_DEFS = [
    { title: "My Chud Brother Simulator", folder: "my-chud-brother-simulator", owner: "breadbug", uid: "219", kind: "pixel", hours: 2,
      files: ["index.html", "game.js", "style.css", "assets/sprites.svg", "assets/icecream.png", "README.txt"] },
    { title: "3AM Bus Stop", folder: "3am-bus-stop", owner: "lampbug", uid: "227", kind: "night", hours: 7,
      files: ["index.html", "bus.js", "style.css", "assets/night-sky.svg"] },
    { title: "Homework Dungeon", folder: "homework-dungeon", owner: "17andtired", uid: "218", kind: "pixel", hours: 14,
      files: ["index.html", "dungeon.js", "style.css", "assets/tiles.svg", "assets/essay-of-doom.png"] },
    { title: "Cafeteria Final Boss", folder: "cafeteria-final-boss", owner: "soupkid", uid: "233", kind: "frog", hours: 23,
      files: ["index.html", "boss.js", "style.css", "assets/mystery-meat.png"] },
    { title: "Mothman's Part-Time Job", folder: "mothmans-part-time-job", owner: "mothgoblin", uid: "204", kind: "moth", hours: 31,
      files: ["index.html", "shift.js", "style.css", "assets/lamp.svg"] },
    { title: "Group Project Survival", folder: "group-project-survival", owner: "pixelpigeon", uid: "211", kind: "abstract", hours: 52,
      files: ["index.html", "project.js", "style.css", "assets/vibes.png", "assets/missing-teammate.txt"] },
    { title: "Brainrot Breakout", folder: "brainrot-breakout", owner: "cringecomp", uid: "252", kind: "pixel", hours: 76,
      files: ["index.html", "breakout.js", "style.css", "assets/ball.svg"] },
    { title: "The Lockdown Lofi Room", folder: "the-lockdown-lofi-room", owner: "17andtired", uid: "218", kind: "scene", hours: 104,
      files: ["index.html", "room.js", "style.css", "assets/rain.svg", "assets/lofi-loop.txt"] },
  ];

  function buildFakeGames() {
    const seed = getSeed();
    const now = Math.floor(Date.now() / 1000);
    return FAKE_GAME_DEFS.map((g, i) => {
      const updated = now - g.hours * 3600;
      const files = g.files.map((name, j) => ({
        name,
        path: name,
        size: 900 + Math.abs(hashStr(name + "-" + seed + "-" + i + "-" + j)) % 12000,
        url: "#",
      }));
      return {
        owner: g.owner + ":" + g.uid,
        owner_name: g.owner,
        owner_id: g.uid,
        folder: g.folder,
        title: g.title,
        thumbnail: renderGameThumb(g.kind, seed + i * 6151 + 101),
        updated,
        files,
        file_count: files.length,
      };
    });
  }

  /* ───────────────────────── chat demo data ───────────────────────── */

  const FAKE_CHAT_USERS = [
    { id: 204, username: "mothgoblin" },
    { id: 211, username: "pixelpigeon" },
    { id: 218, username: "17andtired" },
    { id: 227, username: "lampbug" },
    { id: 233, username: "soupkid" },
    { id: 252, username: "cringecomp" },
  ];

  const FAKE_CHAT_DEFS = [
    { name: "general", system: true, created_by: "system", messages: [
      ["pixelpigeon", 68, "ok who is still awake"],
      ["17andtired", 66, "it's 12:47 and i have a physics quiz in the morning. anyway"],
      ["mothgoblin", 63, "the ice cream post is still sending me. chud brother has no regrets"],
      ["lampbug", 61, "bro really ate the entire tub 😭"],
      ["17andtired", 58, "this site is the only place where my 2am brain feels normal"],
      ["soupkid", 47, "hi i just woke up from a nap and apparently missed the great ice cream incident"],
      ["pixelpigeon", 44, "you had to be there. the spoon was still in the tub"],
      ["cringecomp", 39, "my brother did the same thing last week and blamed the dog"],
      ["mothgoblin", 33, "the dog knows what he did"],
      ["17andtired", 27, "anyway someone pls tell me a reason to finish this essay"],
      ["lampbug", 24, "the reason is that your teacher will email your parents if you don't"],
      ["17andtired", 21, "ok that's a good reason unfortunately"],
      ["soupkid", 15, "just write the first sentence and let the rest happen"],
      ["pixelpigeon", 9, "the first sentence is always 'throughout history' and then you black out"],
      ["lampbug", 4, "real"],
    ] },
    { name: "art-block", system: false, created_by: "mothgoblin", messages: [
      ["mothgoblin", 144, "my hand refuses to draw anything except weird little blobs"],
      ["pixelpigeon", 139, "weird little blobs are literally the peak of art"],
      ["lampbug", 133, "the moth dust brush in jraw is so good for 2am texture"],
      ["17andtired", 121, "my canvas has been empty for 4 days. i opened it, looked at it, closed it."],
      ["mothgoblin", 117, "that's called creative rest or something. very artistic of you"],
      ["cringecomp", 96, "my mom called my drawing interesting. she meant haunted."],
      ["lampbug", 88, "haunted is a compliment actually"],
      ["soupkid", 64, "draw the ice cream tub. art heals"],
    ] },
    { name: "homework-hell", system: false, created_by: "17andtired", messages: [
      ["17andtired", 205, "why does the school wifi die in literally the one room where we need it"],
      ["soupkid", 199, "the router has beef with B block specifically"],
      ["pixelpigeon", 190, "i opened the essay doc and immediately started drawing a frog. naturally"],
      ["lampbug", 184, "the frog is more productive than me"],
      ["17andtired", 171, "group project update: i did slides, one guy did vibes, third guy is a ghost"],
      ["mothgoblin", 165, "group project lore is more interesting than the actual assignment"],
      ["soupkid", 150, "we should get graded on the dramatic plot twist instead"],
      ["cringecomp", 133, "my teacher said my essay had 'too much aura'. 62. devastating."],
      ["17andtired", 127, "too much aura is crazy. you're welcome in this channel."],
      ["pixelpigeon", 112, "never too much aura. never."],
    ] },
    { name: "3am-thoughts", system: false, created_by: "lampbug", messages: [
      ["lampbug", 281, "do fish know it's monday"],
      ["soupkid", 277, "no because that would be evil"],
      ["17andtired", 264, "is it normal to redesign your whole personality every two weeks or is that just being 16"],
      ["pixelpigeon", 259, "you're fine we've all been there"],
      ["mothgoblin", 252, "currently making a playlist for a version of me that doesn't exist yet"],
      ["lampbug", 246, "that's the most real thing anyone has ever said on this site"],
      ["cringecomp", 229, "i felt that in my bones"],
      ["soupkid", 218, "the moon is judging me but in a supportive way"],
      ["17andtired", 203, "the moon has seen what my tabs look like"],
      ["pixelpigeon", 194, "47 tabs and one of them is the homework"],
    ] },
    { name: "game-jam", system: false, created_by: "pixelpigeon", messages: [
      ["pixelpigeon", 396, "started a game where you're a guy trying to finish homework before 2am"],
      ["17andtired", 389, "what's the final boss"],
      ["pixelpigeon", 385, "a notification from the school app"],
      ["lampbug", 379, "i would lose immediately"],
      ["soupkid", 372, "title idea: Group Project Final Boss"],
      ["mothgoblin", 361, "the third teammate can be a hidden NPC you never find"],
      ["cringecomp", 344, "please add a cafeteria mystery meat side quest"],
      ["pixelpigeon", 332, "already on it. it has more lore than the actual assignment"],
    ] },
  ];

  function buildFakeChat(state) {
    if (chatCache) return chatCache;
    const now = Date.now();
    const userIds = {};
    for (const u of FAKE_CHAT_USERS) userIds[u.username] = u.id;
    let seq = 0x1000;
    const rooms = [];
    const messages = {};
    FAKE_CHAT_DEFS.forEach((def, i) => {
      const created = new Date(now - (def.messages[0][1] + 20) * 60000).toISOString();
      rooms.push({
        id: "room-" + (i + 1),
        name: def.name,
        created_by: def.created_by,
        created,
        system: !!def.system,
      });
      const list = def.messages.map((m) => ({
        room: def.name,
        user_id: userIds[m[0]] || 999,
        username: m[0],
        text: m[2],
        ts: now - m[1] * 60000,
      }));
      list.sort((a, b) => a.ts - b.ts);
      list.forEach((m) => {
        m.id = fakeObjectId(++seq);
        m.created = new Date(m.ts).toISOString();
      });
      messages[def.name] = list;
    });
    const online = FAKE_CHAT_USERS
      .filter((u) => u.username !== state.username)
      .concat([{ id: 1, username: state.username }])
      .sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
    chatCache = { rooms, messages, online, seq };
    return chatCache;
  }

  /* ───────────────────────── Jraw demo data ───────────────────────── */

  const FAKE_JRAW_DRAWINGS = [
    { name: "chud-brother-icecream.png", kind: "icecream" },
    { name: "moth-at-2am.png", kind: "moth" },
    { name: "frog-knight.png", kind: "frog" },
    { name: "sleep-paralysis-demon.png", kind: "demon" },
    { name: "my-cat-is-planning-something.png", kind: "cat" },
    { name: "homework-dungeon.png", kind: "pixel" },
    { name: "3am-bus-stop.png", kind: "scene" },
    { name: "brainrot-doodles.png", kind: "doodle" },
  ];
  const FAKE_JRAW_STICKERS = [
    { name: "little-guy-sticker.png", kind: "blob" },
    { name: "frog-sticker.png", kind: "frog" },
    { name: "moth-sticker.png", kind: "moth" },
    { name: "star-sticker.png", kind: "star" },
    { name: "mushroom-sticker.png", kind: "mushroom" },
    { name: "cloud-sticker.png", kind: "cloud" },
  ];

  function buildFakeLibrary(dir) {
    const seed = getSeed();
    const now = Math.floor(Date.now() / 1000);
    if (dir === "writings") return [];
    const defs = dir === "stickers" ? FAKE_JRAW_STICKERS : FAKE_JRAW_DRAWINGS;
    return defs.map((d, i) => {
      const url = dir === "stickers"
        ? stickerArt(seed + i * 4337 + 77, d.kind)
        : renderJrawSquare(d.kind, seed + i * 4337 + 77);
      return {
        name: d.name,
        url,
        size: Math.max(1024, url.length),
        time: now - (i + 1) * 4100,
      };
    });
  }

  function fx(type, values) {
    const base = {
      fuzz: { density: 24, size: 34, spread: 85, opacity: 55, tone: "mixed" },
      static: { density: 55, size: 3, spread: 92, opacity: 65, tone: "mixed" },
      lines: { density: 14, angle: 0, length: 80, width: 4, jitter: 12, spread: 90, opacity: 58, tone: "mixed" },
      grit: { density: 28, size: 6, spread: 85, opacity: 68, tone: "mixed" },
      swoops: { density: 8, length: 85, width: 4, spread: 78, curl: 45, opacity: 72, tone: "mixed" },
    }[type];
    return Object.assign({ type, enabled: true }, base, values || {});
  }

  const FAKE_BRUSH_DEFS = [
    { author: "mothgoblin", name: "Moth Dust", desc: "Soft 2am static fuzz with dusty edges",
      sizeMul: 2.8, spacingMul: 2.2, core: 28,
      effects: [fx("fuzz", { density: 26, size: 38, spread: 92, opacity: 55, tone: "mixed" }), fx("static", { density: 52, size: 3, spread: 96, opacity: 58, tone: "light" }), fx("swoops", { density: 5, length: 68, width: 3, spread: 80, curl: 55, opacity: 45, tone: "light" })] },
    { author: "breadbug", name: "Chud Chalk", desc: "Crumbly chalk with suspicious crumbs",
      sizeMul: 2.2, spacingMul: 2.6, core: 52,
      effects: [fx("grit", { density: 22, size: 7, spread: 82, opacity: 58, tone: "mixed" }), fx("static", { density: 36, size: 4, spread: 96, opacity: 48, tone: "light" })] },
    { author: "17andtired", name: "2AM Fuzz", desc: "For drawing little guys when you should be asleep",
      sizeMul: 3.0, spacingMul: 2.3, core: 22,
      effects: [fx("fuzz", { density: 34, size: 44, spread: 98, opacity: 62, tone: "mixed" }), fx("swoops", { density: 7, length: 92, width: 4, spread: 84, curl: 72, opacity: 58, tone: "light" })] },
    { author: "soupkid", name: "Cafeteria Static", desc: "TV-flavoured scratchy texture",
      sizeMul: 2.6, spacingMul: 1.9, core: 25,
      effects: [fx("lines", { density: 18, angle: 0, length: 84, width: 4, jitter: 18, spread: 92, opacity: 55, tone: "mixed" }), fx("static", { density: 62, size: 3, spread: 98, opacity: 58, tone: "mixed" })] },
    { author: "lampbug", name: "Sleepy Swirl", desc: "Wispy curls that look like a brain at 3am",
      sizeMul: 2.9, spacingMul: 2.8, core: 30,
      effects: [fx("swoops", { density: 12, length: 96, width: 5, spread: 88, curl: 90, opacity: 70, tone: "mixed" }), fx("fuzz", { density: 18, size: 32, spread: 86, opacity: 42, tone: "light" })] },
    { author: "pixelpigeon", name: "Homework Hatch", desc: "Fast hatching for pretending you're studying",
      sizeMul: 2.1, spacingMul: 2.0, core: 18,
      effects: [fx("lines", { density: 22, angle: 45, length: 78, width: 3, jitter: 42, spread: 94, opacity: 64, tone: "mixed" }), fx("grit", { density: 16, size: 5, spread: 82, opacity: 45, tone: "dark" })] },
    { author: "cringecomp", name: "Cursed Crunch", desc: "Crunchy embossed grit, mom said it's interesting",
      sizeMul: 2.5, spacingMul: 2.1, core: 36,
      effects: [fx("grit", { density: 34, size: 8, spread: 88, opacity: 68, tone: "mixed" }), fx("static", { density: 44, size: 4, spread: 96, opacity: 52, tone: "mixed" }), fx("lines", { density: 10, angle: 120, length: 72, width: 3, jitter: 30, spread: 88, opacity: 42, tone: "dark" })] },
    { author: "lampbug", name: "Pencil Panic", desc: "Scratchy last-minute sketch energy",
      sizeMul: 1.9, spacingMul: 2.4, core: 20,
      effects: [fx("swoops", { density: 9, length: 88, width: 3, spread: 76, curl: 35, opacity: 68, tone: "dark" }), fx("lines", { density: 12, angle: 15, length: 70, width: 2, jitter: 55, spread: 84, opacity: 48, tone: "mixed" })] },
  ];

  function makeBrushObject(def) {
    return {
      version: 1,
      name: def.name,
      description: def.desc,
      sizeMul: def.sizeMul,
      spacingMul: def.spacingMul,
      core: def.core,
      effects: def.effects,
    };
  }

  function buildFakeBrushes(state) {
    const now = Date.now();
    return FAKE_BRUSH_DEFS.map((b, i) => ({
      id: "demo:" + b.author + "/" + fakeObjectId(0x5000 + i),
      name: b.name,
      author: b.author,
      created: new Date(now - (i + 2) * 3700000).toISOString(),
      own: false,
      brush: makeBrushObject(b),
    }));
  }

  /* ───────────────────────── fetch interception ───────────────────────── */

  function parseUrlInfo(input) {
    let raw = "";
    if (typeof input === "string") raw = input;
    else if (input && typeof input.url === "string") raw = input.url;
    if (!raw) return null;
    let url;
    try { url = new URL(raw, window.location.href); } catch (e) { return null; }
    return url;
  }

  function isInterestedPath(path) {
    return path === "/posts.php" || path === "/games.php" ||
      path.startsWith("/api/chat/") ||
      path.endsWith("/upload.php") ||
      path.endsWith("/brushes.php");
  }

  function handlePosts(info, method, state) {
    if (method !== "GET" && method !== "HEAD") return null;
    const action = info.searchParams.get("action") || "";
    if (action === "whoami") {
      if (/(^|\/)guests\//.test(window.location.pathname)) {
        return jsonResponse({ ok: true, signedIn: false, user: null, uid: null });
      }
      return null;
    }
    if (action === "list") {
      return jsonResponse({ ok: true, posts: buildFakePosts() });
    }
    if (action === "categories") {
      const isGuest = /(^|\/)guests\//.test(window.location.pathname);
      return jsonResponse(Object.assign({ ok: true }, buildFakeCategories(isGuest)));
    }
    return null;
  }

  function handleGames(info, method) {
    if (method !== "GET" && method !== "HEAD") return null;
    const action = info.searchParams.get("action") || "";
    if (action === "list") {
      return jsonResponse({ ok: true, games: buildFakeGames() });
    }
    return null;
  }

  function handleChat(info, method, init, state) {
    const path = info.pathname;
    if (path === "/api/chat/bootstrap" && (method === "GET" || method === "HEAD")) {
      const chat = buildFakeChat(state);
      return jsonResponse({
        ok: true,
        user: { id: 1, username: state.username },
        rooms: chat.rooms,
        online: chat.online,
      });
    }
    if (path === "/api/chat/messages" && method === "GET") {
      const chat = buildFakeChat(state);
      const roomName = info.searchParams.get("room") || "general";
      const list = chat.messages[roomName];
      if (!list) return jsonResponse({ ok: false, error: "Channel not found." }, 404);
      const after = info.searchParams.get("after") || "";
      const msgs = after ? list.filter((m) => m.id > after) : list.slice();
      return jsonResponse({ ok: true, room: roomName, messages: msgs, online: chat.online });
    }
    if (path === "/api/chat/messages" && method === "POST") {
      const chat = buildFakeChat(state);
      let data = {};
      try {
        if (init && typeof init.body === "string") data = JSON.parse(init.body);
        else if (init && init.body instanceof FormData) {
          data = { room: init.body.get("room"), text: init.body.get("text") };
        }
      } catch (e) { data = {}; }
      const roomName = String(data.room || "general");
      const list = chat.messages[roomName];
      const text = String(data.text || "").trim().slice(0, 2000);
      if (!list) return jsonResponse({ ok: false, error: "Channel not found." }, 404);
      if (!text) return jsonResponse({ ok: false, error: "Message can't be empty." }, 400);
      const ts = Date.now();
      const msg = {
        id: fakeObjectId(++chat.seq),
        room: roomName,
        user_id: 1,
        username: state.username,
        text,
        ts,
        created: new Date(ts).toISOString(),
      };
      list.push(msg);
      return jsonResponse({ ok: true, message: msg, online: chat.online });
    }
    return null;
  }

  function handleUpload(info, method, state) {
    if (method !== "GET" && method !== "HEAD") return null;
    const action = info.searchParams.get("action") || "";
    if (action === "whoami") {
      return jsonResponse({ ok: true, user: state.username, uid: OWNER_UID, signedIn: true });
    }
    if (action === "list") {
      const dir = info.searchParams.get("dir") || "drawings";
      return jsonResponse({
        ok: true,
        files: buildFakeLibrary(dir),
        user: state.username + ":" + OWNER_UID,
      });
    }
    return null;
  }

  function handleBrushes(info, method, state) {
    if (method !== "GET" && method !== "HEAD") return null;
    const action = info.searchParams.get("action") || "";
    if (action === "whoami") {
      return jsonResponse({ ok: true, user: state.username, uid: OWNER_UID, signedIn: true });
    }
    if (action === "list") {
      return jsonResponse({
        ok: true,
        brushes: buildFakeBrushes(state),
        signedIn: true,
        user: state.username,
        uid: OWNER_UID,
      });
    }
    return null;
  }

  function handleFake(info, method, init, state) {
    const path = info.pathname;
    if (path === "/posts.php") return handlePosts(info, method, state);
    if (path === "/games.php") return handleGames(info, method);
    if (path.startsWith("/api/chat/")) return handleChat(info, method, init, state);
    if (path.endsWith("/upload.php")) return handleUpload(info, method, state);
    if (path.endsWith("/brushes.php")) return handleBrushes(info, method, state);
    return null;
  }

  /* ───────────────────────── admin check / mount / dock ───────────────────────── */

  async function checkAdmin() {
    if (!originalFetch) return { admin: false, username: "" };
    try {
      const r = await originalFetch("/api/me", {
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const j = await r.json().catch(() => null);
      const u = j && j.user;
      if (u && String(u.user_id) === OWNER_UID && u.username) {
        return { admin: true, username: String(u.username) };
      }
    } catch (e) {}
    return { admin: false, username: "" };
  }

  function markPresentationClass() {
    document.documentElement.classList.toggle("jen-presentation", modeEnabled());
  }

  let toastTimer = null;
  function presentationNotice(msg) {
    if (!document.body) return;
    let el = document.getElementById("jpmToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "jpmToast";
      el.className = "jpm-toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add("jpm-toast--show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("jpm-toast--show"), 2800);
  }

  // Belt-and-suspenders: stop native form submits too, not just fetch() mutations.
  window.addEventListener("submit", (e) => {
    if (!modeEnabled()) return;
    const f = e.target;
    if (!f || f.tagName !== "FORM") return;
    const method = String(f.getAttribute("method") || "get").toLowerCase();
    if (method === "dialog") return;
    let path = "";
    try {
      path = new URL(f.getAttribute("action") || window.location.href, window.location.href).pathname;
    } catch (err) { path = ""; }
    const blockedForm = f.id === "uploadForm" || f.id === "postForm" || f.id === "catForm";
    if (blockedForm || isInterestedPath(path) || path.endsWith("/fonts.php")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      presentationNotice("🎬 Presentation mode is on — that action was blocked so nothing changes on the server.");
    }
  }, true);

  function mountDock() {
    if (document.getElementById("jpmDock")) return;
    if (!document.body) {
      window.addEventListener("DOMContentLoaded", mountDock, { once: true });
      return;
    }
    const dock = document.createElement("div");
    dock.id = "jpmDock";
    dock.className = "jpm-dock";
    dock.setAttribute("role", "region");
    dock.setAttribute("aria-label", "Admin presentation mode");
    dock.innerHTML =
      '<div class="jpm-dock__head">' +
        '<div class="jpm-title">🎬 Presentation <span class="jpm-badge">ADMIN</span></div>' +
        '<label class="jpm-switch" title="Toggle fake client-side showcase content">' +
          '<input type="checkbox" id="jpmToggle" aria-label="Toggle presentation mode">' +
          '<span class="jpm-slider" aria-hidden="true"></span>' +
        '</label>' +
      '</div>' +
      '<p class="jpm-note" id="jpmNote"></p>' +
      '<div class="jpm-actions">' +
        '<button type="button" class="jpm-btn" id="jpmShuffle" title="Regenerate demo artwork and shuffle timestamps">🎲 Shuffle demo</button>' +
        '<button type="button" class="jpm-btn" id="jpmHide" title="Hide these controls for clean screenshots">👁 Hide controls</button>' +
      '</div>' +
      '<p class="jpm-tiny">Client-side only · nothing is posted or saved to the server · <kbd>Shift</kbd>+<kbd>P</kbd> shows hidden controls</p>';
    document.body.appendChild(dock);

    const toggle = dock.querySelector("#jpmToggle");
    const note = dock.querySelector("#jpmNote");
    const shuffle = dock.querySelector("#jpmShuffle");
    const hide = dock.querySelector("#jpmHide");
    const update = () => {
      const on = modeEnabled();
      toggle.checked = on;
      shuffle.disabled = !on;
      note.textContent = on
        ? "On — fake posts, drawings, chat, games and Jraw brushes are shown in this browser only."
        : "Off — showing the real site. Turn on to populate Posts, Archive, Chat and Jraw with demo content.";
      dock.classList.toggle("jpm-dock--on", on);
      markPresentationClass();
    };
    const setHidden = (hidden) => {
      lsSet(LS_HIDE, hidden ? "1" : "0");
      dock.classList.toggle("jpm-dock--hidden", hidden);
    };
    update();
    if (lsGet(LS_HIDE, "0") === "1") dock.classList.add("jpm-dock--hidden");

    toggle.addEventListener("change", () => {
      lsSet(LS_ON, toggle.checked ? "1" : "0");
      window.location.reload();
    });
    shuffle.addEventListener("click", () => {
      if (!modeEnabled()) return;
      lsSet(LS_SEED, Math.floor(Math.random() * 900000) + 100000);
      window.location.reload();
    });
    hide.addEventListener("click", () => setHidden(true));

    window.addEventListener("keydown", (e) => {
      if (!adminState.admin) return;
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== "P" && e.key !== "p") return;
      const t = e.target;
      if (t && t.closest && t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
      e.preventDefault();
      setHidden(!dock.classList.contains("jpm-dock--hidden"));
    });
  }

  function maybeSeedJraw() {
    if (jrawSeedStarted) return;
    if (!/(^|\/)jraw(\/|$)/.test(window.location.pathname)) return;
    jrawSeedStarted = true;
    let tries = 0;
    const tick = () => {
      const J = window.Jraw;
      if (J && typeof J.loadPresentationArt === "function") {
        const seed = getSeed();
        const url = renderJrawSquare("moth", seed + 8881);
        Promise.resolve(J.loadPresentationArt(url, "Moth at 2am")).catch(() => {});
        return;
      }
      if (tries++ < 70 && modeEnabled()) setTimeout(tick, 100);
    };
    tick();
  }

  /* ───────────────────────── boot + fetch wrapper ───────────────────────── */

  window.JenPresentation = {
    isAdmin: () => !!(adminState && adminState.admin),
    isEnabled: () => modeEnabled(),
    ownerUid: OWNER_UID,
  };

  adminPromise = checkAdmin().then((state) => {
    adminState = state;
    if (state.admin) {
      markPresentationClass();
      mountDock();
      markPresentationClass();
      if (modeEnabled()) maybeSeedJraw();
    }
    return state;
  });

  if (originalFetch) {
    window.fetch = function (input, init) {
      let info = null;
      try { info = parseUrlInfo(input); } catch (e) { info = null; }
      if (!info || !isInterestedPath(info.pathname)) {
        return originalFetch(input, init);
      }
      const sameHost = info.origin === window.location.origin || /(^|\.)jen-on\.top$/i.test(info.hostname);
      if (!sameHost) return originalFetch(input, init);
      const method = String(
        (init && init.method) || (input && typeof input === "object" && input.method) || "GET"
      ).toUpperCase();

      return adminPromise.then((state) => {
        if (!state.admin || !modeEnabled()) return originalFetch(input, init);
        const fake = handleFake(info, method, init, state);
        if (fake) return fake;
        if (method !== "GET" && method !== "HEAD") {
          return jsonResponse({
            ok: false,
            error: "🎬 Presentation mode is on — changes are client-side only and were not sent to the server.",
          }, 403);
        }
        return originalFetch(input, init);
      });
    };
  }
})();
