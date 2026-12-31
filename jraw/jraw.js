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
    grass:   { hard: 0,   alphaMul: 1.0,  sizeMul: 3.0, custom: "grass", spaceMul: 4.0 },
    fern:    { hard: 0,   alphaMul: 1.0,  sizeMul: 2.6, custom: "fern",  spaceMul: 4.5 },
    bloom:   { hard: 0,   alphaMul: 1.0,  sizeMul: 3.0, custom: "bloom", spaceMul: 4.5 },
    stucco:  { hard: 0,   alphaMul: 1.0,  sizeMul: 2.4, custom: "stucco", spaceMul: 2.2 },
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

  /* ── painterly nature brushes ──
     Each clump is stamped from the pointer (the base) and grows upward.
     Blades are tapered ribbons filled with vertical gradients so the
     green fades through lime into pale, painterly white tips. */
  const GREENS = {
    deep:  ["#1d4a2a", "#245a32", "#2e6a39", "#377843"],
    mid:   ["#3f8a49", "#4b9951", "#58a65b", "#66b466"],
    light: ["#7fc275", "#95d084", "#abe095", "#c4eba8"],
    pale:  "#edf8dc",
    white: "#ffffff",
  };

  const GRASS = {
    dark:  ["#1d3823", "#25472a", "#2e552f", "#386334", "#426f3a"],
    light: ["#708f3d", "#86a648", "#9cb853", "#b2c862", "#c8d577"],
    pale:  "#dde5a6",
    white: "#fffdf4",
    beige: ["#e9d8b3", "#ddc79d", "#f1e4c7", "#d6be93"],
  };

  function rand(min, max) { return min + Math.random() * (max - min); }
  function pick(list) { return list[(Math.random() * list.length) | 0]; }
  function mixHex(a, b, t) {
    const ca = hexRgb(a), cb = hexRgb(b);
    const c = ca.map((v, i) => Math.round(v + (cb[i] - v) * t));
    return "#" + c.map(x => x.toString(16).padStart(2, "0")).join("");
  }
  function rgbaHex(hex, a) {
    const [r, g, b] = hexRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  }
  function quadPoint(p0, p1, p2, t) {
    const m = 1 - t;
    return {
      x: m * m * p0.x + 2 * m * t * p1.x + t * t * p2.x,
      y: m * m * p0.y + 2 * m * t * p1.y + t * t * p2.y,
      dx: 2 * m * (p1.x - p0.x) + 2 * t * (p2.x - p1.x),
      dy: 2 * m * (p1.y - p0.y) + 2 * t * (p2.y - p1.y),
    };
  }

  // A curved, tapered blade from (x0,y0) to (x1,y1) with a quad control point.
  function curvedBlade(ctx, x0, y0, cx, cy, x1, y1, width, stops, alpha) {
    const N = 11;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N, m = 1 - t;
      const x = m * m * x0 + 2 * m * t * cx + t * t * x1;
      const y = m * m * y0 + 2 * m * t * cy + t * t * y1;
      const dx = 2 * m * (cx - x0) + 2 * t * (x1 - cx);
      const dy = 2 * m * (cy - y0) + 2 * t * (y1 - cy);
      const len = Math.hypot(dx, dy) || 1;
      const w = Math.max(0.15, width * Math.pow(1 - t, 0.72));
      pts.push({ x: x + (-dy / len) * w, y: y + (dx / len) * w,
                 rx: x - (-dy / len) * w, ry: y - (dx / len) * w });
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i].rx, pts[i].ry);
    ctx.closePath();
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [stop, color] of stops) g.addColorStop(stop, color);
    ctx.fillStyle = g;
    ctx.globalAlpha = alpha;
    ctx.fill();
  }

  function strokeQuad(ctx, p0, p1, p2, width, stops, alpha) {
    const N = 14;
    ctx.lineCap = "round";
    for (let i = 0; i < N; i++) {
      const a = quadPoint(p0, p1, p2, i / N);
      const b = quadPoint(p0, p1, p2, (i + 1) / N);
      const g = ctx.createLinearGradient(p0.x, p0.y, p2.x, p2.y);
      for (const [stop, color] of stops) g.addColorStop(stop, color);
      ctx.strokeStyle = g;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = Math.max(0.6, width * (1 - i / N * 0.8));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  function pencilSwoop(ctx, x0, y0, cx, cy, x1, y1, color, width, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(cx, cy, x1, y1);
    ctx.stroke();
    ctx.restore();
  }

  function paintGrass(ctx, x, y, r, alpha) {
    const H = r * 4.0;
    const baseY = y + r * 0.08;

    // 0) Soft dark feather fan underneath for a lush painted body.
    for (let i = 0; i < 6; i++) {
      const x0 = x + rand(-r * 0.22, r * 0.22);
      const len = H * rand(0.34, 0.72);
      const lean = rand(-1.0, 1.0);
      curvedBlade(ctx, x0, baseY,
                  x0 + lean * r * 0.28, baseY - len * rand(0.45, 0.6),
                  x0 + lean * r * 0.65, baseY - len,
                  Math.max(1.8, r * rand(0.24, 0.34)),
                  [[0, pick(GRASS.dark)], [0.62, pick(GRASS.dark)], [1, pick(GRASS.dark)]],
                  alpha * rand(0.3, 0.46));
    }

    // 1) Dark green feather layer: broad soft under-blades give depth.
    const darkBlades = 12 + ((Math.random() * 5) | 0);
    for (let i = 0; i < darkBlades; i++) {
      const x0 = x + rand(-r * 0.32, r * 0.32);
      const len = H * rand(0.42, 0.94);
      const lean = rand(-1.08, 1.08);
      const tipX = x0 + lean * r * 0.62;
      const tipY = baseY - len;
      const ctrlX = x0 + lean * r * 0.22 + rand(-r * 0.27, r * 0.27);
      const ctrlY = baseY - len * rand(0.42, 0.62);
      const w = Math.max(1.5, r * rand(0.17, 0.29));
      const base = pick(GRASS.dark);
      const tip = pick(GRASS.dark);
      curvedBlade(ctx, x0, baseY, ctrlX, ctrlY, tipX, tipY, w, [
        [0, base],
        [0.42, pick(GRASS.dark)],
        [0.78, tip],
        [1, tip],
      ], alpha * rand(0.54, 0.82));
    }

    // 2) Light green feather layer: overlapping olive/lime blades on top.
    const lightBlades = 14 + ((Math.random() * 6) | 0);
    for (let i = 0; i < lightBlades; i++) {
      const x0 = x + rand(-r * 0.31, r * 0.31);
      const len = H * rand(0.36, 1.0);
      const lean = rand(-1.15, 1.15);
      const tipX = x0 + lean * r * 0.6;
      const tipY = baseY - len;
      const ctrlX = x0 + lean * r * 0.2 + rand(-r * 0.3, r * 0.3);
      const ctrlY = baseY - len * rand(0.4, 0.63);
      const w = Math.max(1.2, r * rand(0.12, 0.23));
      const baseGreen = pick(GRASS.dark);
      const mid = pick(GRASS.light);
      const tip = pick(GRASS.light);
      curvedBlade(ctx, x0, baseY, ctrlX, ctrlY, tipX, tipY, w, [
        [0, baseGreen],
        [0.26, mid],
        [0.7, pick(GRASS.light)],
        [0.92, GRASS.pale],
        [1, Math.random() < 0.35 ? GRASS.beige[2] : GRASS.pale],
      ], alpha * rand(0.46, 0.73));
    }

    // A few finer green feather barbs break up the two soft layers.
    const barbs = 6 + ((Math.random() * 4) | 0);
    for (let i = 0; i < barbs; i++) {
      const x0 = x + rand(-r * 0.28, r * 0.28);
      const len = H * rand(0.3, 0.86);
      const lean = rand(-1.1, 1.1);
      const dark = Math.random() < 0.45;
      curvedBlade(ctx, x0, baseY - len * 0.12,
                  x0 + lean * r * 0.18 + rand(-r * 0.22, r * 0.22),
                  baseY - len * 0.55,
                  x0 + lean * r * 0.55, baseY - len,
                  Math.max(0.6, r * rand(0.03, 0.055)),
                  [[0, dark ? pick(GRASS.dark) : pick(GRASS.light)],
                   [0.65, dark ? pick(GRASS.dark) : pick(GRASS.light)],
                   [1, dark ? pick(GRASS.dark) : GRASS.pale]],
                  alpha * rand(0.45, 0.72));
    }

    // 3) Crisp 2px white and beige pencil swoops over the feather layers.
    const swoops = 12 + ((Math.random() * 4) | 0);
    for (let i = 0; i < swoops; i++) {
      const hero = i < 6;
      const x0 = x + rand(-r * 0.33, r * 0.33);
      const start = hero ? 0 : H * rand(0.05, 0.22);
      const y0 = baseY - start;
      let len = H * (hero ? rand(0.82, 1.08) : rand(0.48, 0.94));
      if (y0 - len < baseY - H * 1.15) len = y0 - (baseY - H * 1.15);
      if (len < H * 0.18) continue;
      const lean = rand(-1.28, 1.28);
      const tipX = x0 + lean * r * 0.62;
      const tipY = y0 - len;
      const ctrlX = x0 + lean * r * 0.22 + rand(-r * 0.34, r * 0.34);
      const ctrlY = y0 - len * rand(0.4, 0.66);
      const useWhite = Math.random() < 0.54;
      const tone = useWhite ? GRASS.white : pick(GRASS.beige);
      pencilSwoop(ctx, x0, y0, ctrlX, ctrlY, tipX, tipY,
                  tone, 2, alpha * rand(0.78, 1.0));
    }
    ctx.globalAlpha = 1;
  }

  function paintFern(ctx, x, y, r, alpha) {
    const H = r * 3.5;
    const dir = Math.random() < 0.5 ? -1 : 1;
    const p0 = { x, y: y + r * 0.08 };
    const p1 = { x: x + dir * r * 0.12, y: y - H * 0.58 };
    const p2 = { x: x + dir * r * rand(0.75, 1.15), y: y - H * rand(0.9, 1.03) };

    // Arching stem / rachis
    strokeQuad(ctx, p0, p1, p2, Math.max(1.1, r * 0.055), [
      [0, pick(GREENS.deep)], [0.55, pick(GREENS.mid)],
      [0.88, pick(GREENS.light)], [1, GREENS.pale],
    ], alpha * 0.9);

    // Paired leaflets shrinking toward the tip, painted in layered greens.
    const pairs = 13;
    for (let i = 1; i <= pairs; i++) {
      const t = i / (pairs + 1);
      const pt = quadPoint(p0, p1, p2, t);
      const len0 = Math.hypot(pt.dx, pt.dy) || 1;
      const tx = pt.dx / len0, ty = pt.dy / len0;
      const nx = -ty, ny = tx;
      const leafLen = r * (0.62 * Math.pow(1 - t, 0.72) + 0.09) * rand(0.82, 1.12);
      const leafW = Math.max(0.7, leafLen * rand(0.16, 0.24));
      for (const side of [-1, 1]) {
        // Alternate sides slightly so the frond feels hand-painted.
        if (side === 1 && i % 3 === 0) continue;
        const angleUp = rand(-0.35, 0.15);
        const dx = (nx * side + tx * angleUp) * leafLen;
        const dy = (ny * side + ty * angleUp) * leafLen;
        const baseX = pt.x, baseY = pt.y;
        const tipX = baseX + dx, tipY = baseY + dy;
        const ctrlX = baseX + dx * 0.65 - side * ny * leafLen * 0.22;
        const ctrlY = baseY + dy * 0.65 + side * nx * leafLen * 0.22;
        curvedBlade(ctx, baseX, baseY, ctrlX, ctrlY, tipX, tipY, leafW, [
          [0, pick(GREENS.deep)],
          [0.38, pick(GREENS.mid)],
          [0.8, pick(GREENS.light)],
          [1, Math.random() < 0.45 ? GREENS.pale : pick(GREENS.light)],
        ], alpha * rand(0.55, 0.82));
      }
    }

    // Soft central tip sprout
    curvedBlade(ctx, p2.x, p2.y, p2.x + dir * r * 0.12, p2.y - r * 0.26,
                p2.x + dir * r * 0.22, p2.y - r * 0.42,
                Math.max(0.6, r * 0.045),
                [[0, pick(GREENS.mid)], [0.6, pick(GREENS.light)], [1, GREENS.white]],
                alpha * 0.8);
    ctx.globalAlpha = 1;
  }

  function petalGradient(ctx, cx, cy, r, inner, outer) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.04, cx, cy, r);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    return g;
  }

  function paintFlower(ctx, cx, cy, radius, color, alpha) {
    const petals = 5 + ((Math.random() * 2) | 0);
    const petalLen = Math.max(1.3, radius);
    const petalW = Math.max(0.75, petalLen * rand(0.38, 0.5));
    const light = mixHex(color, "#ffffff", 0.62);
    const mid = mixHex(color, "#ffffff", 0.24);
    const deep = mixHex(color, "#4a2438", 0.16);
    const rot = rand(0, Math.PI * 2);
    for (let i = 0; i < petals; i++) {
      const a = rot + (i / petals) * Math.PI * 2 + rand(-0.06, 0.06);
      ctx.save();
      ctx.translate(cx + Math.cos(a) * petalLen * 0.42, cy + Math.sin(a) * petalLen * 0.42);
      ctx.rotate(a);
      ctx.beginPath();
      ctx.ellipse(0, 0, petalLen * 0.52, petalW, 0, 0, Math.PI * 2);
      ctx.fillStyle = petalGradient(ctx, 0, 0, petalLen * 0.58, light, mid);
      ctx.globalAlpha = alpha * rand(0.72, 0.92);
      ctx.fill();
      // Pale painted tip highlight
      ctx.beginPath();
      ctx.ellipse(petalLen * 0.14, 0, petalLen * 0.23, petalW * 0.48, 0, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.globalAlpha = alpha * 0.55;
      ctx.fill();
      ctx.restore();
    }
    // Warm center
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(0.8, radius * 0.28), 0, Math.PI * 2);
    ctx.fillStyle = "#f3cc63";
    ctx.globalAlpha = alpha * 0.95;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx - radius * 0.07, cy - radius * 0.07, Math.max(0.4, radius * 0.11), 0, Math.PI * 2);
    ctx.fillStyle = "#fff3bd";
    ctx.globalAlpha = alpha * 0.9;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function paintBloom(ctx, x, y, r, alpha, color) {
    const H = r * 3.0;
    const stems = 3 + ((Math.random() * 3) | 0);
    const stemBaseY = y + r * 0.08;
    for (let i = 0; i < stems; i++) {
      const bx = x + rand(-r * 0.22, r * 0.22);
      const lean = rand(-1.0, 1.0);
      const len = H * rand(0.58, 1.0);
      const tx = x + bx - x + lean * r * 0.55;
      const tipY = stemBaseY - len;
      const ctrlX = bx + lean * r * 0.16 + rand(-r * 0.14, r * 0.14);
      const ctrlY = stemBaseY - len * rand(0.45, 0.62);
      curvedBlade(ctx, bx, stemBaseY, ctrlX, ctrlY, tx, tipY,
                  Math.max(0.65, r * 0.035),
                  [[0, pick(GREENS.deep)], [0.52, pick(GREENS.mid)],
                   [0.9, pick(GREENS.light)], [1, GREENS.pale]],
                  alpha * rand(0.78, 0.95));

      // Small paired leaves on the lower stem
      for (let l = 0; l < 2; l++) {
        const t = rand(0.2, 0.52);
        const p = quadPoint({ x: bx, y: stemBaseY }, { x: ctrlX, y: ctrlY },
                            { x: tx, y: tipY }, t);
        const side = Math.random() < 0.5 ? -1 : 1;
        const leafLen = r * rand(0.25, 0.42);
        curvedBlade(ctx, p.x, p.y,
                    p.x + side * leafLen * 0.55, p.y - leafLen * 0.22,
                    p.x + side * leafLen, p.y - leafLen * 0.42,
                    Math.max(0.55, leafLen * 0.17),
                    [[0, pick(GREENS.deep)], [0.45, pick(GREENS.mid)],
                     [1, pick(GREENS.light)]],
                    alpha * rand(0.6, 0.82));
      }

      // Main blossom plus occasionally a side bud
      const headR = r * rand(0.22, 0.36);
      paintFlower(ctx, tx, tipY, headR, color, alpha * rand(0.82, 1));
      if (Math.random() < 0.35) {
        const p = quadPoint({ x: bx, y: stemBaseY }, { x: ctrlX, y: ctrlY },
                            { x: tx, y: tipY }, rand(0.62, 0.78));
        paintFlower(ctx, p.x + rand(-r * 0.18, r * 0.18), p.y - r * 0.12,
                    headR * rand(0.55, 0.75), color, alpha * 0.85);
      }
    }
    ctx.globalAlpha = 1;
  }

  function paintStucco(ctx, x, y, r, alpha, color) {
    const light = mixHex(color, "#ffffff", 0.5);
    const midLight = mixHex(color, "#ffffff", 0.24);
    const shade = mixHex(color, "#2c2438", 0.26);
    const deepShade = mixHex(color, "#1d1726", 0.42);
    const sparkle = mixHex(color, "#ffffff", 0.8);

    // 1) Fuzz base — soft, overlapping tonal clouds give the plaster body.
    ctx.globalAlpha = alpha;
    const fuzz = 24;
    for (let i = 0; i < fuzz; i++) {
      const a = rand(0, Math.PI * 2);
      const d = Math.sqrt(Math.random()) * r * 0.72;
      const bx = x + Math.cos(a) * d;
      const by = y + Math.sin(a) * d;
      const br = Math.max(0.8, r * rand(0.16, 0.44) * (1 - d / (r * 1.9)));
      const tone = Math.random() < 0.55 ? light : midLight;
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
      g.addColorStop(0, rgbaHex(tone, rand(0.18, 0.34)));
      g.addColorStop(0.55, rgbaHex(tone, rand(0.06, 0.13)));
      g.addColorStop(1, rgbaHex(tone, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
      if (i % 5 === 0) {
        // subtle darker undertone patch
        const sg = ctx.createRadialGradient(bx + br * 0.15, by + br * 0.2, 0,
                                            bx + br * 0.15, by + br * 0.2, br * 0.8);
        sg.addColorStop(0, rgbaHex(shade, 0.12));
        sg.addColorStop(1, rgbaHex(shade, 0));
        ctx.fillStyle = sg;
        ctx.beginPath(); ctx.arc(bx + br * 0.15, by + br * 0.2, br * 0.8, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 2) Static grain — scattered pinpoint speckles like broadcast static.
    const specks = 54;
    for (let i = 0; i < specks; i++) {
      const a = rand(0, Math.PI * 2);
      const d = Math.sqrt(Math.random()) * r * 0.92;
      const sx = x + Math.cos(a) * d;
      const sy = y + Math.sin(a) * d;
      const sr = Math.max(0.45, r * rand(0.009, 0.024));
      const tone = Math.random() < 0.55 ? sparkle : deepShade;
      ctx.fillStyle = rgbaHex(tone, alpha * rand(0.35, 0.75));
      ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
    }

    // 3) Stucco bumps — tiny embossed grains with shadow + light facets.
    const bumps = 34;
    for (let i = 0; i < bumps; i++) {
      const a = rand(0, Math.PI * 2);
      const d = Math.sqrt(Math.random()) * r * 0.82;
      const bx = x + Math.cos(a) * d;
      const by = y + Math.sin(a) * d;
      const br = Math.max(0.55, r * rand(0.022, 0.07));
      const rot = rand(0, Math.PI * 2);
      // shadow side
      ctx.fillStyle = rgbaHex(deepShade, alpha * rand(0.32, 0.58));
      ctx.beginPath();
      ctx.ellipse(bx + br * 0.32, by + br * 0.42, br, br * rand(0.6, 0.92), rot, 0, Math.PI * 2);
      ctx.fill();
      // lit face
      ctx.fillStyle = rgbaHex(Math.random() < 0.4 ? sparkle : light, alpha * rand(0.38, 0.7));
      ctx.beginPath();
      ctx.ellipse(bx - br * 0.12, by - br * 0.16, br * 0.78, br * rand(0.48, 0.78), rot, 0, Math.PI * 2);
      ctx.fill();
      // occasional dark pit / grit
      if (i % 4 === 0) {
        ctx.fillStyle = rgbaHex(shade, alpha * 0.55);
        ctx.beginPath();
        ctx.arc(bx + rand(-br, br), by + rand(-br, br), Math.max(0.35, br * 0.32), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4) Short trowel drags — painterly ridges breaking up the static pattern.
    const drags = 11;
    for (let i = 0; i < drags; i++) {
      const a = rand(0, Math.PI * 2);
      const d = Math.sqrt(Math.random()) * r * 0.66;
      const cx = x + Math.cos(a) * d;
      const cy = y + Math.sin(a) * d;
      const len = r * rand(0.1, 0.26);
      const nx = cx + rand(-len, len), ny = cy + rand(-len, len);
      const tone = Math.random() < 0.55 ? light : shade;
      ctx.strokeStyle = rgbaHex(tone, alpha * rand(0.22, 0.46));
      ctx.lineWidth = Math.max(0.5, r * rand(0.016, 0.034));
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(cx + rand(-len, len), cy + rand(-len, len), nx, ny);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function paintStamp(ctx, x, y, r, color, alpha, hardness, erase, cfg) {
    if (cfg && cfg.custom) {
      ctx.save();
      ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
      if (cfg.custom === "grass") paintGrass(ctx, x, y, r, alpha);
      else if (cfg.custom === "fern") paintFern(ctx, x, y, r, alpha);
      else if (cfg.custom === "bloom") paintBloom(ctx, x, y, r, alpha, color);
      else if (cfg.custom === "stucco") paintStucco(ctx, x, y, r, alpha, color);
      ctx.restore();
      return;
    }
    stamp(ctx, x, y, r, color, alpha, hardness, erase);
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

  function stampLine(ctx, from, to, radius, color, alpha, hardness, erase, spacing, cfg) {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.floor(dist / spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      for (const sp of symmetryPoints(p)) {
        paintStamp(ctx, sp.x, sp.y, radius, color, alpha, hardness, erase, cfg);
      }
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
    for (const sp of symmetryPoints(p)) {
      paintStamp(l.ctx, sp.x, sp.y, r, stroke.color,
                 settings.alpha * cfg.alphaMul, hardnessOf(cfg), stroke.erase, cfg);
    }
    render();
  });

  view.addEventListener("pointermove", (e) => {
    const p = canvasPt(e);
    $("#posInfo").textContent = `${Math.round(p.x)}, ${Math.round(p.y)}`;
    if (!stroke) return;

    const speed = Math.hypot(p.x - stroke.last.x, p.y - stroke.last.y);
    stroke.pressure = realPressure(e) ?? simPressure(speed);
    const r = effectiveRadius(stroke.pressure);
    const step = Math.max(1, r * 2 * settings.spacing * (stroke.cfg.spaceMul || 1));

    stroke.carry += speed;
    if (stroke.carry < step) return;
    const consumed = stampLine(stroke.l.ctx, stroke.last, p, r, stroke.color,
                               settings.alpha * stroke.cfg.alphaMul,
                               hardnessOf(stroke.cfg), stroke.erase, step,
                               stroke.cfg);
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
