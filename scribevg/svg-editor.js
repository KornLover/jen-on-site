/* ═══════════════════════════════════════════════════════════
   ScribeVG SVG Editor — a compact vector illustration editor
   Tools: select, rect, ellipse, line, pen, freehand, text.
   Exposes: SVGEditor.mount(container, { onChange, getSVG, setSVG })
   ═══════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const W = 480, H = 360; // logical canvas size

  const TOOLS = [
    { id: "select", label: "⬉", title: "Select / move" },
    { id: "brush", label: "🖌", title: "Live brush — stylus pressure (or velocity) drives width and shading" },
    { id: "blend", label: "☁", title: "Blend / shade — soft airbrush that picks up the colors beneath it" },
    { id: "rect", label: "▭", title: "Rectangle" },
    { id: "ellipse", label: "◯", title: "Ellipse" },
    { id: "line", label: "╱", title: "Line" },
    { id: "pen", label: "✎", title: "Pen path (click points, double-click to close)" },
    { id: "free", label: "〰", title: "Freehand" },
    { id: "text", label: "T", title: "Text" },
    { id: "erase", label: "⌫", title: "Delete selected shape" },
  ];

  function el(tag, attrs, parent) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  function svgEl(tag, attrs, parent) {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  /**
   * Create an editor instance. One instance drives one illustration.
   */
  function mount(container, opts) {
    opts = opts || {};
    const state = {
      tool: "select",
      fill: "#f2b8a0",
      stroke: "#4a5568",
      strokeWidth: 3,
      opacity: 1,
      tone: 0,
      drawing: null,   // in-progress element data
      selected: null,  // selected <g> element
      dirty: false,
    };

    /* ── DOM scaffold ── */
    container.innerHTML = "";
    const root = el("div", { class: "svged" }, container);

    const toolsRow = el("div", { class: "svged__tools" }, root);
    const toolButtons = {};
    TOOLS.forEach(t => {
      const b = el("button", { class: "tool", title: t.title }, toolsRow);
      b.textContent = t.label;
      toolButtons[t.id] = b;
      b.addEventListener("click", () => setTool(t.id));
    });

    const canvasWrap = el("div", { class: "svged__canvas" }, root);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, xmlns: SVG_NS }, canvasWrap);
    const defs = svgEl("defs", null, svg);
    const softFilt = svgEl("filter", { id: "softBrush", x: "-40%", y: "-40%", width: "180%", height: "180%" }, defs);
    svgEl("feGaussianBlur", { stdDeviation: "3.2" }, softFilt);
    const layer = svgEl("g", { id: "shapes" }, svg);

    // props grid
    const props = el("div", { class: "svged__props" }, root);
    el("span", null, props).textContent = "Fill";
    const fillIn = el("input", { type: "color", value: state.fill }, props);
    el("span", null, props).textContent = "Stroke";
    const strokeIn = el("input", { type: "color", value: state.stroke }, props);
    el("span", null, props).textContent = "Width";
    const widthIn = el("input", { type: "range", min: "0", max: "20", value: state.strokeWidth }, props);
    el("span", null, props).textContent = "Opacity";
    const opacIn = el("input", { type: "range", min: "10", max: "100", value: "100" }, props);
    el("span", null, props).textContent = "Shade";
    const toneIn = el("input", { type: "range", min: "-100", max: "100", value: "0", title: "Darken (positive) or lighten (negative) brush strokes" }, props);
    el("span", null, props).textContent = "Text";
    const textIn = el("input", { type: "text", placeholder: "text label…" }, props);

    const actions = el("div", { class: "svged__actions" }, root);
    const btnClear = el("button", { class: "btn btn--ghost", title: "Clear canvas" }, actions);
    btnClear.textContent = "Clear";
    const btnApply = el("button", { class: "btn btn--primary" }, actions);
    btnApply.textContent = "✓ Apply to page";

    // XML tab
    const xml = el("textarea", { class: "xml", spellcheck: "false", placeholder: "<!-- SVG source -->" }, root);
    const xmlRow = el("div", { class: "svged__actions" }, root);
    const btnXmlLoad = el("button", { class: "btn btn--ghost" }, xmlRow);
    btnXmlLoad.textContent = "⤓ Load XML";

    /* ── helpers ── */
    function setTool(id) {
      state.tool = id;
      for (const k in toolButtons) toolButtons[k].classList.toggle("on", k === id);
      svg.style.cursor = id === "select" ? "default" : "crosshair";
      if (id === "erase") { deleteSelected(); setTool("select"); }
    }

    function select(g) {
      if (state.selected) state.selected.removeAttribute("filter");
      state.selected = g || null;
      if (g) {
        // simple selection halo
        const halo = svgEl("rect", {
          x: -6, y: -6, width: 12, height: 12, fill: "none",
          stroke: "#8fb8f0", "stroke-width": 1.5, "stroke-dasharray": "4 3", rx: 3,
        });
        // position halo around bbox
        try {
          const bb = g.getBBox();
          halo.setAttribute("x", bb.x - 5);
          halo.setAttribute("y", bb.y - 5);
          halo.setAttribute("width", bb.width + 10);
          halo.setAttribute("height", bb.height + 10);
        } catch (e) { /* not rendered yet */ }
        g.appendChild(halo);
        g._halo = halo;
        if (g._shape === "text" && g._text) textIn.value = g._text;
      }
    }

    function deleteSelected() {
      if (!state.selected) return;
      state.selected.remove();
      state.selected = null;
      markDirty();
    }

    function shapeDefaults(extra) {
      return Object.assign({
        fill: state.fill,
        stroke: state.strokeWidth > 0 ? state.stroke : "none",
        "stroke-width": state.strokeWidth,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        opacity: state.opacity,
      }, extra);
    }

    function finishShape(g, meta) {
      g._shape = meta;
      layer.appendChild(g);
      markDirty();
    }

    function pt(evt) {
      const r = svg.getBoundingClientRect();
      return {
        x: Math.round(((evt.clientX - r.left) / r.width) * W),
        y: Math.round(((evt.clientY - r.top) / r.height) * H),
      };
    }

    /* ── brush engine (original code, GPLv3) ──
       Width comes from a real stylus when the browser reports pressure,
       otherwise it is simulated from stroke velocity: slow = thick,
       fast = thin, like a loaded brush. The blend tool paints a soft,
       low-opacity fog in a color sampled from the shapes beneath it. */
    let stroke = null; // active live stroke

    function realPressure(e) {
      return (e.pointerType === "pen" && e.pressure > 0) ? e.pressure : null;
    }
    function simPressure(speed) {
      return Math.max(0.18, Math.min(1, 1 - speed / 42));
    }
    function shadeColor(hex, amt) { // amt -1 (toward white) .. 1 (toward black)
      const n = parseInt(hex.slice(1), 16);
      let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
      if (amt >= 0) { r *= 1 - amt; g *= 1 - amt; b *= 1 - amt; }
      else { const f = 1 + amt; r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
      const c = v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
      return "#" + c(r) + c(g) + c(b);
    }
    function beginStroke(color, baseW, opacity, soft) {
      const g = svgEl("g");
      g._shape = "brush";
      layer.appendChild(g);
      stroke = { g, color, baseW, opacity, soft, lastP: null, lastMid: null };
    }
    function strokeMove(p, width) {
      if (!stroke) return;
      if (!stroke.lastP) { stroke.lastP = p; return; }
      const mid = { x: (stroke.lastP.x + p.x) / 2, y: (stroke.lastP.y + p.y) / 2 };
      if (stroke.lastMid) {
        const d = `M ${stroke.lastMid.x} ${stroke.lastMid.y} Q ${stroke.lastP.x} ${stroke.lastP.y} ${mid.x} ${mid.y}`;
        const a = {
          d, fill: "none", stroke: stroke.color,
          "stroke-width": Math.max(0.6, width),
          "stroke-linecap": "round", "stroke-linejoin": "round",
          opacity: stroke.opacity,
        };
        if (stroke.soft) a.filter = "url(#softBrush)";
        svgEl("path", a, stroke.g);
      }
      stroke.lastMid = mid;
      stroke.lastP = p;
    }
    function endStroke() {
      if (!stroke) return;
      if (!stroke.g.childElementCount) stroke.g.remove();
      stroke = null;
      markDirty();
    }
    function sampleColorAt(e) {
      // pick the topmost drawn shape under the cursor and read its paint
      const stack = document.elementsFromPoint(e.clientX, e.clientY) || [];
      for (const n of stack) {
        let anc = n;
        while (anc && anc.parentNode !== layer) anc = anc.parentNode;
        if (!anc || anc === svg || anc.parentNode !== layer) continue;
        const parts = anc.tagName === "text" ? [anc] : anc.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon,text");
        for (const part of parts) {
          const f = part.getAttribute("fill"), s = part.getAttribute("stroke");
          if (f && f !== "none") return f;
          if (s && s !== "none") return s;
        }
      }
      return null;
    }

    function markDirty() {
      state.dirty = true;
      if (opts.onChange) opts.onChange(serialize());
    }

    /* ── drawing interactions ── */
    let drag = null; // {x0,y0,el}
    let freePts = null;
    let penPts = null;
    let penPreview = null;

    svg.addEventListener("pointerdown", (e) => {
      const p = pt(e);
      svg.setPointerCapture(e.pointerId);

      if (state.tool === "select") {
        // hit test: nearest shape group under cursor
        let target = e.target;
        while (target && target !== svg && target.parentNode !== layer) target = target.parentNode;
        select(target && target !== svg && target.parentNode === layer ? target : null);
        if (state.selected) {
          try {
            const bb = state.selected.getBBox();
            drag = { x0: p.x, y0: p.y, bx: bb.x, by: bb.y };
          } catch (err) { drag = null; }
        }
        return;
      }

      if (state.tool === "rect" || state.tool === "ellipse" || state.tool === "line") {
        drag = { x0: p.x, y0: p.y, el: null };
        return;
      }

      if (state.tool === "free") {
        freePts = [p];
        return;
      }

      if (state.tool === "pen") {
        if (!penPts) {
          penPts = [p];
          penPreview = svgEl("polyline", {
            points: `${p.x},${p.y}`, fill: "none",
            stroke: state.stroke, "stroke-width": 2, "stroke-dasharray": "5 4",
          });
          svg.appendChild(penPreview);
        } else {
          penPts.push(p);
          penPreview.setAttribute("points", penPts.map(q => `${q.x},${q.y}`).join(" "));
        }
        return;
      }

      if (state.tool === "brush") {
        const color = shadeColor(state.fill, state.tone / 100);
        const base = Math.max(2, state.strokeWidth) * 3.2;
        beginStroke(color, base, Math.min(1, state.opacity * 0.85), false);
        strokeMove(p, base);
        return;
      }

      if (state.tool === "blend") {
        const sampled = sampleColorAt(e) || shadeColor(state.fill, state.tone / 100);
        const color = shadeColor(sampled, state.tone / 150);
        const base = Math.max(6, state.strokeWidth) * 6.5;
        beginStroke(color, base, 0.16 + state.opacity * 0.08, true);
        strokeMove(p, base);
        return;
      }

      if (state.tool === "text") {
        const txt = (textIn.value || "").trim() || "Text";
        const g = svgEl("g");
        const t = svgEl("text", {
          x: p.x, y: p.y, fill: state.fill,
          "font-family": "Georgia, serif", "font-size": 24,
        }, g);
        t.textContent = txt;
        finishShape(g, "text");
        g._text = txt;
        select(g);
        setTool("select");
        return;
      }
    });

    svg.addEventListener("pointermove", (e) => {
      const p = pt(e);

      if (stroke && (state.tool === "brush" || state.tool === "blend")) {
        const speed = stroke.lastP ? Math.hypot(p.x - stroke.lastP.x, p.y - stroke.lastP.y) : 0;
        const pres = realPressure(e) ?? simPressure(speed);
        strokeMove(p, stroke.baseW * (0.3 + 0.7 * pres));
        return;
      }

      if (state.tool === "select" && drag && state.selected) {
        const dx = p.x - drag.x0, dy = p.y - drag.y0;
        state.selected.setAttribute("transform", `translate(${dx},${dy})`);
        return;
      }

      if (drag && (state.tool === "rect" || state.tool === "ellipse" || state.tool === "line")) {
        const x = Math.min(drag.x0, p.x), y = Math.min(drag.y0, p.y);
        const w = Math.abs(p.x - drag.x0), h = Math.abs(p.y - drag.y0);
        if (!drag.el) {
          if (state.tool === "rect") {
            drag.el = svgEl("rect", shapeDefaults({ x, y, width: w, height: h, rx: 6 }));
          } else if (state.tool === "ellipse") {
            drag.el = svgEl("ellipse", shapeDefaults({ cx: drag.x0 + w / 2, cy: drag.y0 + h / 2, rx: w / 2, ry: h / 2 }));
          } else {
            drag.el = svgEl("line", shapeDefaults({ x1: drag.x0, y1: drag.y0, x2: p.x, y2: p.y, fill: "none" }));
          }
          layer.appendChild(drag.el);
        } else {
          if (state.tool === "rect") {
            drag.el.setAttribute("x", x); drag.el.setAttribute("y", y);
            drag.el.setAttribute("width", w); drag.el.setAttribute("height", h);
          } else if (state.tool === "ellipse") {
            drag.el.setAttribute("cx", drag.x0 + w / 2); drag.el.setAttribute("cy", drag.y0 + h / 2);
            drag.el.setAttribute("rx", w / 2); drag.el.setAttribute("ry", h / 2);
          } else {
            drag.el.setAttribute("x2", p.x); drag.el.setAttribute("y2", p.y);
          }
        }
        return;
      }

      if (freePts) {
        freePts.push(p);
        if (drag && drag.el) {
          drag.el.setAttribute("d", pathFrom(freePts));
        } else {
          drag = { el: svgEl("path", shapeDefaults({ d: pathFrom(freePts), fill: "none" })) };
          layer.appendChild(drag.el);
        }
      }
    });

    svg.addEventListener("pointerup", () => {
      if (stroke) { endStroke(); return; }
      if (state.tool === "select") { drag = null; markDirty(); return; }
      if (drag && drag.el) {
        // discard zero-size shapes
        try {
          const bb = drag.el.getBBox();
          if (bb.width < 2 && bb.height < 2) { drag.el.remove(); }
          else { select(drag.el); setTool("select"); }
        } catch (e) { /* keep */ }
        drag = null;
        markDirty();
      }
      freePts = null;
    });

    svg.addEventListener("dblclick", () => {
      if (state.tool === "pen" && penPts && penPts.length >= 2) {
        const d = penPts.map((q, i) => (i ? "L" : "M") + q.x + " " + q.y).join(" ") + " Z";
        const g = svgEl("g");
        svgEl("path", shapeDefaults({ d }), g);
        finishShape(g, "path");
        penPts = null;
        if (penPreview) { penPreview.remove(); penPreview = null; }
        select(g);
        setTool("select");
      }
    });

    function pathFrom(pts) {
      if (!pts.length) return "";
      let d = `M ${pts[0].x} ${pts[0].y}`;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        d += ` Q ${a.x} ${a.y} ${(a.x + b.x) / 2} ${(a.y + b.y) / 2}`;
      }
      return d;
    }

    /* ── property wiring ── */
    function applyProps() {
      state.fill = fillIn.value;
      state.stroke = strokeIn.value;
      state.strokeWidth = +widthIn.value;
      state.opacity = +opacIn.value / 100;
      state.tone = +toneIn.value;
      if (state.selected) {
        for (const k of state.selected.children) {
          if (k.tagName === "text") { k.setAttribute("fill", state.fill); continue; }
          if (k.getAttribute("fill") !== "none") k.setAttribute("fill", state.fill);
          k.setAttribute("stroke", state.strokeWidth > 0 ? state.stroke : "none");
          k.setAttribute("stroke-width", state.strokeWidth);
        }
        markDirty();
      }
    }
    [fillIn, strokeIn, widthIn, opacIn, toneIn].forEach(i => i.addEventListener("input", applyProps));

    textIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && state.selected && state.selected._shape === "text") {
        const t = state.selected.querySelector("text");
        if (t) { t.textContent = textIn.value; state.selected._text = textIn.value; markDirty(); }
      }
    });

    btnClear.addEventListener("click", () => {
      if (layer.childElementCount === 0) return;
      if (!confirm("Clear all shapes on this illustration?")) return;
      layer.innerHTML = "";
      select(null);
      markDirty();
    });

    btnXmlLoad.addEventListener("click", () => {
      try {
        const doc = new DOMParser().parseFromString(xml.value, "image/svg+xml");
        if (doc.querySelector("parsererror")) throw new Error("Invalid XML");
        const inner = doc.documentElement;
        layer.innerHTML = "";
        while (inner.firstChild) layer.appendChild(document.importNode(inner.firstChild, true));
        select(null);
        markDirty();
        toast("XML loaded");
      } catch (err) {
        alert("Could not parse SVG XML: " + err.message);
      }
    });

    /* ── serialization ── */
    function serialize() {
      const clone = svg.cloneNode(true);
      clone.setAttribute("xmlns", SVG_NS);
      clone.setAttribute("viewBox", `0 0 ${W} ${H}`);
      // strip halos
      clone.querySelectorAll("rect[stroke-dasharray]").forEach(n => n.remove());
      return new XMLSerializer().serializeToString(clone);
    }

    function loadSVGString(s) {
      try {
        const doc = new DOMParser().parseFromString(s, "image/svg+xml");
        if (doc.querySelector("parsererror")) return false;
        layer.innerHTML = "";
        const src = doc.documentElement;
        // import children, adapting viewBox coordinates when possible
        const vb = (src.getAttribute("viewBox") || "0 0 480 360").split(/[\s,]+/).map(Number);
        const sx = vb[2] ? W / vb[2] : 1, sy = vb[3] ? H / vb[3] : 1;
        const inner = svgEl("g", { transform: `scale(${sx} ${sy})` });
        while (src.firstChild) inner.appendChild(document.importNode(src.firstChild, true));
        layer.appendChild(inner);
        xml.value = s;
        state.dirty = false;
        return true;
      } catch (e) { return false; }
    }

    function toast(msg) {
      const host = document.getElementById("toastHost");
      if (!host) return;
      const t = el("div", { class: "toast" }, host);
      t.textContent = msg;
      setTimeout(() => t.remove(), 1800);
    }

    btnApply.addEventListener("click", () => {
      if (opts.onApply) opts.onApply(serialize());
    });

    /* ── public API ── */
    setTool("select");
    return {
      getSVG: serialize,
      setSVG: loadSVGString,
      isDirty: () => state.dirty,
      focus: () => svg.focus && svg.focus(),
    };
  }

  window.SVGEditor = { mount };
})();
