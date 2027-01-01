/* ═══════════════════════════════════════════════════════════════════
   JEN-ON CODE — multi-language IDE logic
   Browser draft lives in localStorage; cloud projects are saved through
   code.php into uploads/code/<username>:<userid>/<project> and loaded back
   only for the signed-in owner. Preview runs in a sandboxed iframe.
   ═══════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = "jenIdeProjectV1";
  const UI_KEY = "jenIdeUiV1";
  const THEME_KEY = "jenIdeThemeV1";
  const CODE_PROJECT_KEY = "jenIdeCodeProjectV1";
  const THEMES = ["pink", "light", "dark"];
  const THEME_LABELS = { pink: "Pink Lemonade", light: "Regular", dark: "Dark" };
  const MAX_FILE_CHARS = 300000;
  const MAX_CODE_FILES = 128;
  const PYODIDE_VERSION = "0.27.2";
  const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

  /* ── small helpers ───────────────────────────────────────────── */

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function escAttr(s) {
    return escHtml(s).replace(/`/g, "&#96;");
  }
  function escapeScriptClose(s) {
    return String(s).replace(/<\/script/gi, "<\\/script");
  }
  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }
  function debounce(fn, ms) {
    let t = null;
    return (...args) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => { t = null; fn(...args); }, ms);
    };
  }

  /* ── language definitions + syntax highlighting ──────────────── */

  const JS_KEYWORDS = "const|let|var|function|return|if|else|for|while|do|switch|case|default|break|continue|new|class|extends|super|this|import|export|from|as|async|await|try|catch|finally|throw|typeof|instanceof|in|of|delete|void|yield|static|get|set|true|false|null|undefined|NaN|Infinity";
  const TS_KEYWORDS = JS_KEYWORDS + "|interface|type|enum|implements|public|private|protected|readonly|namespace|declare|abstract|any|number|string|boolean|unknown|never|keyof|satisfies";
  const PY_KEYWORDS = "False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|match|case";
  const PHP_KEYWORDS = "abstract|and|array|as|break|callable|case|catch|class|clone|const|continue|declare|default|do|echo|else|elseif|empty|enddeclare|endfor|endforeach|endif|endswitch|endwhile|eval|exit|extends|final|finally|fn|for|foreach|function|global|goto|if|implements|include|include_once|instanceof|insteadof|interface|isset|list|match|namespace|new|or|print|private|protected|public|readonly|require|require_once|return|static|switch|throw|trait|try|unset|use|var|while|xor|yield|true|false|null";
  const SQL_KEYWORDS = "SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|AND|OR|NOT|NULL|IS|IN|LIKE|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|DISTINCT|COUNT|SUM|AVG|MIN|MAX|PRIMARY|KEY|FOREIGN|REFERENCES|UNIQUE|DEFAULT|INDEX|VIEW|UNION|ALL|CASE|WHEN|THEN|ELSE|END|ASC|DESC|EXISTS|BETWEEN";

  const STR_D = '"(?:\\\\.|[^"\\\\])*"';
  const STR_S = "'(?:\\\\.|[^'\\\\])*'";
  const STR_T = '`(?:\\\\.|[^`\\\\])*`';
  const NUM = '\\b(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b';
  const JS_COMMENT = '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  const OP = '=>|===|!==|==|!=|<=|>=|\\+\\+|--|&&|\\|\\||\\?\\?|\\+=|-=|\\*=|\\/=|[+\\-*/%=<>!&|^~?:]';
  const PUNCT = '[{}()\\[\\];,.]';

  const LANGUAGES = {
    html: {
      label: "HTML", ext: "html", color: "orange",
      rules: [
        ["comment", '<!--[\\s\\S]*?-->'],
        ["keyword", '<!DOCTYPE[^>]*>'],
        ["tag", '<\\/?[A-Za-z][\\w:-]*'],
        ["tag", '\\/?>'],
        ["attr", '\\b[A-Za-z_:][\\w:.-]*(?=\\s*=)'],
        ["string", STR_D + "|" + STR_S],
        ["op", '='],
        ["entity", '&[A-Za-z0-9#]+;'],
      ],
    },
    css: {
      label: "CSS", ext: "css", color: "blue",
      rules: [
        ["comment", '\\/\\*[\\s\\S]*?\\*\\/'],
        ["string", STR_D + "|" + STR_S],
        ["keyword", '@[\\w-]+'],
        ["prop", '[-A-Za-z]+(?=\\s*:)'],
        ["number", '#[0-9a-fA-F]{3,8}\\b|-?\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|pt|ex)?'],
        ["func", '[A-Za-z-]+(?=\\()'],
        ["keyword", '!important|\\b(?:inherit|initial|unset|none|auto|block|inline-block|inline|flex|grid|absolute|relative|fixed|sticky|bold|normal|solid|dashed|dotted|center|left|right|top|bottom|hidden|visible|pointer|transparent|currentColor|nowrap|wrap|column|row)\\b'],
        ["punct", '[{}();:,>+~.*#\\[\\]=]'],
      ],
    },
    javascript: {
      label: "JavaScript", ext: "js", color: "yellow",
      rules: [
        ["comment", JS_COMMENT],
        ["string", STR_D + "|" + STR_S + "|" + STR_T],
        ["number", NUM],
        ["keyword", '\\b(?:' + JS_KEYWORDS + ')\\b'],
        ["func", '\\b[A-Za-z_$][\\w$]*(?=\\s*\\()'],
        ["prop", '\\.[A-Za-z_$][\\w$]*'],
        ["op", OP],
        ["punct", PUNCT],
      ],
    },
    typescript: {
      label: "TypeScript", ext: "ts", color: "blue",
      rules: [
        ["comment", JS_COMMENT],
        ["string", STR_D + "|" + STR_S + "|" + STR_T],
        ["number", NUM],
        ["keyword", '\\b(?:' + TS_KEYWORDS + ')\\b'],
        ["func", '\\b[A-Za-z_$][\\w$]*(?=\\s*[<(])'],
        ["prop", '\\.[A-Za-z_$][\\w$]*'],
        ["op", OP],
        ["punct", PUNCT],
      ],
    },
    json: {
      label: "JSON", ext: "json", color: "green",
      rules: [
        ["comment", JS_COMMENT],
        ["key", STR_D + '(?=\\s*:)'],
        ["string", STR_D],
        ["number", '-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?'],
        ["keyword", '\\b(?:true|false|null)\\b'],
        ["punct", '[{}\\[\\]:,]'],
      ],
    },
    python: {
      label: "Python", ext: "py", color: "cyan",
      rules: [
        ["comment", '#[^\\n]*'],
        ["string", '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|' + STR_D + "|" + STR_S],
        ["number", NUM],
        ["keyword", '\\b(?:' + PY_KEYWORDS + ')\\b'],
        ["func", '\\b(?:print|len|range|str|int|float|list|dict|set|tuple|open|enumerate|zip|map|filter|sum|min|max|sorted|input|type|isinstance|super|self)\\b|\\b[A-Za-z_]\\w*(?=\\s*\\()'],
        ["op", '\\*\\*|\\/\\/|==|!=|<=|>=|->|:=|[-+*/%=<>!&|^~]'],
        ["punct", PUNCT],
      ],
    },
    php: {
      label: "PHP", ext: "php", color: "purple",
      rules: [
        ["keyword", '<\\?php|<\\?>'],
        ["comment", '\\/\\/[^\\n]*|#[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'],
        ["string", STR_D + "|" + STR_S],
        ["variable", '\\$[A-Za-z_]\\w*'],
        ["number", NUM],
        ["keyword", '\\b(?:' + PHP_KEYWORDS + ')\\b'],
        ["func", '\\b[A-Za-z_]\\w*(?=\\s*\\()'],
        ["op", OP],
        ["punct", PUNCT],
      ],
    },
    sql: {
      label: "SQL", ext: "sql", color: "red", flags: "i",
      rules: [
        ["comment", '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'],
        ["string", "'(?:''|\\\\.|[^'\\\\])*'"],
        ["number", NUM],
        ["keyword", '\\b(?:' + SQL_KEYWORDS + ')\\b'],
        ["func", '\\b[A-Za-z_]\\w*(?=\\s*\\()'],
        ["op", '<>|!=|<=|>=|[=<>+\\-*/%]'],
        ["punct", PUNCT],
      ],
    },
    markdown: {
      label: "Markdown", ext: "md", color: "muted", flags: "m",
      rules: [
        ["code", '```[\\s\\S]*?```'],
        ["heading", '^#{1,6}[^\\n]*'],
        ["quote", '^>[^\\n]*'],
        ["list", '^\\s*(?:[-*+]|\\d+\\.)\\s'],
        ["code", '`[^`\\n]+`'],
        ["link", '\\[[^\\]\\n]+\\]\\([^)]*\\)'],
        ["bold", '\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__'],
        ["italic", '\\*[^*\\n]+\\*|_[^_\\n]+_'],
      ],
    },
    plaintext: {
      label: "Plain text", ext: "txt", color: "muted",
      rules: [],
    },
  };

  const EXT_TO_LANG = {
    html: "html", htm: "html", css: "css", js: "javascript", mjs: "javascript",
    cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
    json: "json", py: "python", php: "php", md: "markdown", markdown: "markdown",
    sql: "sql", txt: "plaintext", text: "plaintext",
  };

  function langMeta(lang) {
    return LANGUAGES[lang] || LANGUAGES.plaintext;
  }
  function languageLabel(lang) {
    return langMeta(lang).label;
  }
  function detectLanguage(name) {
    const ext = String(name).split(".").pop().toLowerCase();
    return EXT_TO_LANG[ext] || "plaintext";
  }

  const compiledCache = new Map();
  function compiledLanguage(lang) {
    if (compiledCache.has(lang)) return compiledCache.get(lang);
    const meta = langMeta(lang);
    const rules = meta.rules || [];
    if (!rules.length) {
      const empty = { rules, regex: null };
      compiledCache.set(lang, empty);
      return empty;
    }
    const parts = rules.map(([, pat], i) => `(?<g${i}>${pat})`);
    let flags = "g";
    if (!(meta.flags || "").includes("s")) flags += "s";
    flags += meta.flags || "";
    let regex;
    try {
      regex = new RegExp(parts.join("|"), flags);
    } catch (err) {
      console.warn("IDE highlighter pattern error", lang, err);
      regex = null;
    }
    const compiled = { rules, regex };
    compiledCache.set(lang, compiled);
    return compiled;
  }

  function highlightCode(code, lang) {
    const { rules, regex } = compiledLanguage(lang);
    if (!regex) return escHtml(code);
    let out = "";
    let last = 0;
    let m;
    regex.lastIndex = 0;
    while ((m = regex.exec(code))) {
      if (m[0].length === 0) {
        regex.lastIndex++;
        continue;
      }
      out += escHtml(code.slice(last, m.index));
      let cls = "plain";
      for (let i = 0; i < rules.length; i++) {
        if (m.groups && m.groups["g" + i] !== undefined) {
          cls = rules[i][0];
          break;
        }
      }
      out += `<span class="ide-tok ide-tok--${cls}">${escHtml(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    out += escHtml(code.slice(last));
    return out;
  }

  /* ── starter project ─────────────────────────────────────────── */

  function starterFiles() {
    const t = Date.now();
    return [
      {
        id: 1, name: "index.html", language: "html", content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width">
  <title>Jen-On Code Demo</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main class="demo-card">
    <p class="demo-kicker">JEN-ON CODE</p>
    <h1>Hello from the IDE 👋</h1>
    <p id="message">Edit index.html, style.css or app.js and press Run.</p>
    <button id="runBtn" type="button">Click me</button>
  </main>
  <script src="app.js"><\/script>
</body>
</html>`,
      },
      {
        id: 2, name: "style.css", language: "css", content: `:root {
  color-scheme: dark;
  font-family: system-ui, sans-serif;
}
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at top, #25305c, #0c1020 70%);
  color: #eef2ff;
}
.demo-card {
  width: min(420px, calc(100vw - 48px));
  padding: 28px;
  border-radius: 18px;
  border: 1px solid #3c4b78;
  background: rgba(20, 27, 48, 0.85);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.35);
  text-align: center;
}
.demo-kicker {
  margin: 0 0 8px;
  letter-spacing: 0.14em;
  font-size: 11px;
  font-weight: 800;
  color: #8fb0ff;
}
h1 { margin: 0 0 10px; font-size: 25px; }
#message { color: #b7c4e6; line-height: 1.5; }
button {
  margin-top: 14px;
  padding: 9px 16px;
  border: 0;
  border-radius: 999px;
  background: #7aa2f7;
  color: #071021;
  font-weight: 800;
  cursor: pointer;
}
button:hover { background: #a4bfff; }`,
      },
      {
        id: 3, name: "app.js", language: "javascript", content: `const button = document.querySelector("#runBtn");
const message = document.querySelector("#message");
let clicks = 0;

button.addEventListener("click", () => {
  clicks += 1;
  message.textContent = \`You clicked \${clicks} time\${clicks === 1 ? "" : "s"}.\`;
  console.log("Button clicked:", clicks);
});

console.log("app.js loaded");`,
      },
      {
        id: 4, name: "main.py", language: "python", content: `def greet(name):
    return f"Hello, {name}!"

for n in ["Jen-On", "coder", "world"]:
    print(greet(n))

print("2 + 2 =", 2 + 2)`,
      },
      {
        id: 5, name: "data.json", language: "json", content: `{
  "project": "jen-on-code",
  "languages": ["html", "css", "javascript", "python", "php", "sql", "json", "markdown"],
  "clientSide": true
}`,
      },
      {
        id: 6, name: "notes.md", language: "markdown", content: `# Notes

Welcome to **Jen-On Code**.

- Edit any file in the explorer.
- Press **Run** (or Ctrl+Enter) to preview HTML/CSS/JS.
- Python runs in the browser with Pyodide on demand.
- Everything is saved locally in your browser.

> Style the divisions by editing \`ide.css\`.
`,
      },
      {
        id: 7, name: "queries.sql", language: "sql", content: `-- Example schema notes
CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

SELECT id, title FROM posts ORDER BY created_at DESC LIMIT 10;`,
      },
    ].map((f) => ({ ...f, updated: t }));
  }

  /* ── state + DOM refs ────────────────────────────────────────── */

  const app = $("ideApp");
  const workspace = $("ideWorkspace");
  const filesEl = $("ideFiles");
  const fileCountEl = $("ideFileCount");
  const tabsEl = $("ideTabs");
  const input = $("ideInput");
  const highlight = $("ideHighlight");
  const highlightCodeEl = $("ideHighlightCode");
  const gutterInner = $("ideGutterInner");
  const consoleOutput = $("ideConsoleOutput");
  const previewFrame = $("idePreviewFrame");
  const previewLabel = $("idePreviewLabel");
  const statusFile = $("ideStatusFile");
  const statusLanguage = $("ideStatusLanguage");
  const statusPos = $("ideStatusPos");
  const statusSize = $("ideStatusSize");
  const statusSaved = $("ideStatusSaved");
  const runBtn = $("ideRun");
  const uploadGameBtn = $("ideUploadGame");
  const saveCodeBtn = $("ideSaveCode");
  const openCodeBtn = $("ideOpenCode");
  const togglePreviewBtn = $("ideTogglePreview");
  const toggleConsoleBtn = $("ideToggleConsole");
  const topbar = $("ideTopbar");
  const sidebarToggleBtn = $("ideSidebarToggle");
  const explorerToggleBtn = $("ideExplorerToggle");
  const explorerBody = $("ideExplorerBody");
  const themeSelect = $("ideThemeSelect");
  const menuToggleBtn = $("ideMenuToggle");
  const topbarActions = $("ideTopbarActions");
  const consolePane = $("ideConsole");
  const consoleCollapseBtn = $("ideConsoleCollapse");
  const consoleForm = $("ideConsoleForm");
  const consoleInput = $("ideConsoleInput");
  const consoleLang = $("ideConsoleLang");
  const consoleRunBtn = $("ideConsoleRun");

  const state = {
    files: [],
    openTabs: [],
    activeId: null,
    nextId: 1,
    ui: {
      preview: true,
      console: true,
      consoleCollapsed: false,
      sidebarOpen: true,
      explorer: false,
      theme: "pink",
    },
    savedTimer: null,
    pyodide: null,
    pyodideLoading: null,
  };

  function activeFile() {
    return state.files.find((f) => f.id === state.activeId) || null;
  }
  function fileByName(name) {
    return state.files.find((f) => f.name === name) || null;
  }
  function fileById(id) {
    return state.files.find((f) => f.id === id) || null;
  }

  /* ── persistence ─────────────────────────────────────────────── */

  function saveProject(silent) {
    try {
      const data = {
        version: 1,
        files: state.files,
        openTabs: state.openTabs,
        activeId: state.activeId,
        nextId: state.nextId,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      if (!silent) {
        statusSaved.textContent = "Saved locally";
        statusSaved.classList.remove("is-error");
      }
      return true;
    } catch (err) {
      statusSaved.textContent = "Save failed";
      statusSaved.classList.add("is-error");
      return false;
    }
  }
  function scheduleSave() {
    statusSaved.textContent = "Saving…";
    statusSaved.classList.remove("is-error");
    if (state.savedTimer) clearTimeout(state.savedTimer);
    state.savedTimer = setTimeout(() => { state.savedTimer = null; saveProject(false); }, 350);
  }

  function saveUi() {
    try { localStorage.setItem(UI_KEY, JSON.stringify(state.ui)); } catch (err) {}
    try { localStorage.setItem(THEME_KEY, state.ui.theme); } catch (err) {}
  }
  function loadUi() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      if (raw) {
        const j = JSON.parse(raw);
        if (j && typeof j === "object") {
          if (typeof j.preview === "boolean") state.ui.preview = j.preview;
          if (typeof j.console === "boolean") state.ui.console = j.console;
          if (typeof j.consoleCollapsed === "boolean") state.ui.consoleCollapsed = j.consoleCollapsed;
          if (typeof j.sidebarOpen === "boolean") state.ui.sidebarOpen = j.sidebarOpen;
          if (typeof j.explorer === "boolean") state.ui.explorer = j.explorer;
          if (typeof j.theme === "string" && THEMES.includes(j.theme)) state.ui.theme = j.theme;
          if (Number.isFinite(j.sidebarWidth)) state.ui.sidebarWidth = j.sidebarWidth;
          if (Number.isFinite(j.previewWidth)) state.ui.previewWidth = j.previewWidth;
          if (Number.isFinite(j.consoleHeight)) state.ui.consoleHeight = j.consoleHeight;
        }
      }
      const savedTheme = localStorage.getItem(THEME_KEY);
      if (savedTheme && THEMES.includes(savedTheme)) state.ui.theme = savedTheme;
    } catch (err) {}
  }

  function applyUi() {
    const theme = THEMES.includes(state.ui.theme) ? state.ui.theme : "pink";
    state.ui.theme = theme;
    app.dataset.theme = theme;
    document.documentElement.dataset.ideTheme = theme;
    if (themeSelect) themeSelect.value = theme;

    app.classList.toggle("ide-app--no-preview", !state.ui.preview);
    app.classList.toggle("ide-app--no-console", !state.ui.console);
    app.classList.toggle("ide-app--no-sidebar", state.ui.sidebarOpen === false);
    app.classList.toggle("ide-app--console-collapsed", !!state.ui.consoleCollapsed);
    togglePreviewBtn.setAttribute("aria-pressed", String(state.ui.preview));
    toggleConsoleBtn.setAttribute("aria-pressed", String(state.ui.console));
    if (sidebarToggleBtn) {
      sidebarToggleBtn.setAttribute("aria-pressed", String(state.ui.sidebarOpen !== false));
      sidebarToggleBtn.title = state.ui.sidebarOpen === false ? "Show file pane" : "Hide file pane";
    }
    if (explorerToggleBtn && explorerBody) {
      const open = !!state.ui.explorer;
      explorerToggleBtn.setAttribute("aria-expanded", String(open));
      explorerToggleBtn.title = open ? "Hide explorer" : "Show explorer";
      explorerBody.hidden = !open;
    }
    if (consolePane) consolePane.classList.toggle("ide-console--collapsed", !!state.ui.consoleCollapsed);
    if (consoleCollapseBtn) {
      consoleCollapseBtn.setAttribute("aria-expanded", String(!state.ui.consoleCollapsed));
      consoleCollapseBtn.textContent = state.ui.consoleCollapsed ? "▸" : "▾";
      consoleCollapseBtn.title = state.ui.consoleCollapsed ? "Expand console" : "Collapse console";
    }
    if (Number.isFinite(state.ui.sidebarWidth)) {
      app.style.setProperty("--ide-sidebar-width", state.ui.sidebarWidth + "px");
    }
    if (Number.isFinite(state.ui.previewWidth)) {
      app.style.setProperty("--ide-preview-width", state.ui.previewWidth + "px");
    }
    if (Number.isFinite(state.ui.consoleHeight)) {
      app.style.setProperty("--ide-console-height", state.ui.consoleHeight + "px");
    }
  }

  function setExplorerOpen(open, persist = true) {
    state.ui.explorer = !!open;
    applyUi();
    if (persist) saveUi();
  }

  function loadProject() {
    let loaded = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) loaded = JSON.parse(raw);
    } catch (err) { loaded = null; }

    if (loaded && Array.isArray(loaded.files) && loaded.files.length) {
      const seenIds = new Set();
      const seenNames = new Set();
      const files = [];
      for (const f of loaded.files) {
        if (!f || typeof f.name !== "string" || typeof f.content !== "string") continue;
        let id = Number.isInteger(f.id) ? f.id : null;
        if (id === null || seenIds.has(id)) id = files.length + 1;
        if (seenNames.has(f.name)) continue;
        seenIds.add(id);
        seenNames.add(f.name);
        files.push({
          id,
          name: f.name.slice(0, 80) || "untitled.txt",
          language: LANGUAGES[f.language] ? f.language : detectLanguage(f.name),
          content: f.content.slice(0, MAX_FILE_CHARS),
        });
      }
      if (files.length) {
        state.files = files;
        state.nextId = Math.max(Number(loaded.nextId) || 1, ...files.map((f) => f.id + 1));
        state.openTabs = Array.isArray(loaded.openTabs)
          ? loaded.openTabs.filter((id) => files.some((f) => f.id === id))
          : [];
        state.activeId = files.some((f) => f.id === loaded.activeId) ? loaded.activeId : null;
        if (!state.activeId) state.activeId = state.openTabs[0] || files[0].id;
        if (!state.openTabs.includes(state.activeId)) state.openTabs.push(state.activeId);
        return;
      }
    }
    resetToStarter(false);
  }

  function resetToStarter(persist) {
    state.files = starterFiles();
    state.nextId = Math.max(...state.files.map((f) => f.id)) + 1;
    const index = state.files.find((f) => f.name === "index.html") || state.files[0];
    state.activeId = index.id;
    state.openTabs = [index.id];
    if (persist) {
      saveProject(false);
      selectFile(index.id);
      renderPreview();
      appendConsole("system", "Starter project restored.");
    }
  }

  /* ── file explorer + tabs ────────────────────────────────────── */

  function renderFiles() {
    filesEl.textContent = "";
    fileCountEl.textContent = `${state.files.length} file${state.files.length === 1 ? "" : "s"}`;
    for (const f of state.files) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "ide-file" + (f.id === state.activeId ? " ide-file--active" : "");
      row.dataset.id = String(f.id);
      row.dataset.language = f.language;
      row.title = `${f.name} — ${languageLabel(f.language)}`;
      row.setAttribute("aria-current", f.id === state.activeId ? "true" : "false");

      const dot = document.createElement("span");
      dot.className = "ide-file__dot";
      dot.dataset.language = f.language;
      dot.setAttribute("aria-hidden", "true");

      const name = document.createElement("span");
      name.className = "ide-file__name";
      name.textContent = f.name;

      const lang = document.createElement("span");
      lang.className = "ide-file__lang";
      lang.textContent = langMeta(f.language).ext;

      const del = document.createElement("button");
      del.type = "button";
      del.className = "ide-file__delete";
      del.title = `Delete ${f.name}`;
      del.setAttribute("aria-label", `Delete ${f.name}`);
      del.textContent = "×";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteFile(f.id);
      });

      row.append(dot, name, lang, del);
      row.addEventListener("click", () => selectFile(f.id));
      row.addEventListener("dblclick", () => renameFile(f.id));
      filesEl.appendChild(row);
    }
  }

  function renderTabs() {
    tabsEl.textContent = "";
    for (const id of state.openTabs) {
      const f = fileById(id);
      if (!f) continue;
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "ide-tab" + (id === state.activeId ? " ide-tab--active" : "");
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", id === state.activeId ? "true" : "false");
      tab.dataset.id = String(id);
      tab._fileId = id;

      const name = document.createElement("span");
      name.className = "ide-tab__name";
      name.textContent = f.name;

      const close = document.createElement("span");
      close.className = "ide-tab__close";
      close.setAttribute("role", "button");
      close.setAttribute("aria-label", `Close ${f.name}`);
      close.title = "Close tab";
      close.textContent = "×";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        closeTab(id);
      });

      tab.append(name, close);
      tab.addEventListener("click", () => selectFile(id));
      tabsEl.appendChild(tab);
    }
  }

  function selectFile(id) {
    const f = fileById(id);
    if (!f) return;
    state.activeId = id;
    if (!state.openTabs.includes(id)) state.openTabs.push(id);
    input.disabled = false;
    input.value = f.content;
    input.scrollTop = 0;
    input.scrollLeft = 0;
    input.setSelectionRange(0, 0);
    renderFiles();
    renderTabs();
    renderEditorDecorations();
    updateStatus();
    syncConsoleLanguage(f);
    renderPreviewForActive();
    saveProject(true);
    input.focus();
  }

  function closeTab(id) {
    state.openTabs = state.openTabs.filter((t) => t !== id);
    if (state.activeId === id) {
      const nextId = state.openTabs[state.openTabs.length - 1] || (state.files[0] && state.files[0].id) || null;
      if (nextId) {
        if (!state.openTabs.includes(nextId)) state.openTabs.push(nextId);
        selectFile(nextId);
        return;
      }
      state.activeId = null;
      input.value = "";
      input.disabled = true;
    }
    renderFiles();
    renderTabs();
    renderEditorDecorations();
    updateStatus();
    saveProject(true);
  }

  function uniqueFileName(name) {
    if (!fileByName(name)) return name;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let i = 2;
    while (fileByName(`${stem}-${i}${ext}`)) i++;
    return `${stem}-${i}${ext}`;
  }

  function sanitizeFileName(raw) {
    let name = String(raw || "").trim().split(/[\\/]/).pop() || "";
    name = name.replace(/[^A-Za-z0-9._ -]+/g, "-").replace(/\s+/g, " ").trim();
    name = name.replace(/^\.+/, "");
    if (!name) return "";
    if (name.length > 80) name = name.slice(0, 80);
    return name;
  }

  function addFile(name, language, content, open) {
    const f = {
      id: state.nextId++,
      name,
      language: language || detectLanguage(name),
      content: String(content || "").slice(0, MAX_FILE_CHARS),
    };
    state.files.push(f);
    if (open !== false) selectFile(f.id);
    else { renderFiles(); saveProject(true); }
    return f;
  }

  function createNewFile() {
    const raw = window.prompt("New file name (include extension)", "untitled.js");
    if (raw === null) return;
    const clean = sanitizeFileName(raw);
    if (!clean) { appendConsole("error", "Invalid file name."); return; }
    const name = uniqueFileName(clean);
    const f = addFile(name, detectLanguage(name), "", true);
    setExplorerOpen(true);
    appendConsole("system", `Created ${f.name}`);
    input.focus();
  }

  function renameFile(id) {
    const f = fileById(id);
    if (!f) return;
    const raw = window.prompt("Rename file", f.name);
    if (raw === null) return;
    const clean = sanitizeFileName(raw);
    if (!clean) return;
    let name = clean;
    if (name !== f.name && fileByName(name)) name = uniqueFileName(name);
    const old = f.name;
    f.name = name;
    f.language = detectLanguage(name);
    renderFiles();
    renderTabs();
    updateStatus();
    saveProject(true);
    appendConsole("system", `Renamed ${old} to ${name}`);
  }

  function deleteFile(id) {
    const f = fileById(id);
    if (!f) return;
    if (!window.confirm(`Delete ${f.name}?`)) return;
    state.files = state.files.filter((x) => x.id !== id);
    state.openTabs = state.openTabs.filter((t) => t !== id);
    if (state.activeId === id) {
      const next = state.openTabs[state.openTabs.length - 1] || (state.files[0] && state.files[0].id) || null;
      state.activeId = null;
      if (next) {
        selectFile(next);
        appendConsole("system", `Deleted ${f.name}`);
        return;
      }
      input.value = "";
      input.disabled = true;
    }
    renderFiles();
    renderTabs();
    renderEditorDecorations();
    updateStatus();
    saveProject(true);
    appendConsole("system", `Deleted ${f.name}`);
  }

  /* ── editor rendering / status ───────────────────────────────── */

  function renderEditorDecorations() {
    const f = activeFile();
    const code = f ? input.value : "";
    const lang = f ? f.language : "plaintext";
    highlightCodeEl.innerHTML = highlightCode(code, lang) + (code.endsWith("\n") ? "\n" : "");
    const lineCount = Math.max(1, code.split("\n").length);
    const lines = [];
    for (let i = 1; i <= lineCount; i++) lines.push(i);
    gutterInner.textContent = lines.join("\n");
    syncScroll();
  }

  function syncScroll() {
    highlight.scrollTop = input.scrollTop;
    highlight.scrollLeft = input.scrollLeft;
    gutterInner.style.transform = `translateY(${-input.scrollTop}px)`;
  }

  function updateCursor() {
    const val = input.value;
    const pos = typeof input.selectionStart === "number" ? input.selectionStart : 0;
    const before = val.slice(0, pos);
    const lines = before.split("\n");
    statusPos.textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
  }

  function updateStatus() {
    const f = activeFile();
    if (!f) {
      statusFile.textContent = "No file";
      statusLanguage.textContent = "Plain text";
      statusSize.textContent = "0 chars";
      statusPos.textContent = "Ln 1, Col 1";
      return;
    }
    statusFile.textContent = f.name;
    statusLanguage.textContent = languageLabel(f.language);
    statusSize.textContent = `${input.value.length.toLocaleString()} chars`;
    updateCursor();
  }

  /* ── preview + console ───────────────────────────────────────── */

  const MAX_CONSOLE_LINES = 400;
  function appendConsole(level, text) {
    const line = document.createElement("div");
    line.className = "ide-console__line ide-console__line--" + (level || "log");
    line.textContent = String(text);
    consoleOutput.appendChild(line);
    while (consoleOutput.children.length > MAX_CONSOLE_LINES) {
      consoleOutput.removeChild(consoleOutput.firstElementChild);
    }
    consoleOutput.scrollTop = consoleOutput.scrollHeight;
  }
  function clearConsole() {
    consoleOutput.textContent = "";
  }

  const CONSOLE_BRIDGE = `<script>
(function(){
  function send(level, args) {
    try {
      var text = Array.prototype.map.call(args, function (a) {
        if (typeof a === "string") return a;
        try { return JSON.stringify(a); } catch (e) { return String(a); }
      }).join(" ");
      parent.postMessage({ source: "jen-ide-preview", level: level, text: text }, "*");
    } catch (e) {}
  }
  ["log", "info", "warn", "error"].forEach(function (level) {
    var orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      send(level, arguments);
      orig.apply(console, arguments);
    };
  });
  window.addEventListener("error", function (e) {
    send("error", [e.message + (e.lineno ? " (line " + e.lineno + ")" : "")]);
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    send("error", ["Unhandled rejection: " + (r && r.message ? r.message : r)]);
  });
})();
<\/script>`;

  function resolveAssetName(path) {
    let p = String(path || "").trim();
    p = p.replace(/^\.\//, "").replace(/^\/+/, "");
    return p.split("?")[0].split("#")[0];
  }

  function buildPreviewDocument(file) {
    let html = "";
    if (file && file.language === "html") {
      html = file.content;
    } else {
      const index = fileByName("index.html");
      if (index) html = index.content;
      else html = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>';
    }

    // Inline project CSS linked from the HTML.
    html = html.replace(/<link\b[^>]*>/gi, (tag) => {
      const m = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (!m) return tag;
      const target = fileByName(resolveAssetName(m[1]));
      if (!target || target.language !== "css") return tag;
      return `<style data-source="${escAttr(target.name)}">\n${target.content}\n</style>`;
    });

    // Inline project JS referenced by src.
    html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/script>/gi, (tag, src) => {
      const target = fileByName(resolveAssetName(src));
      if (!target || !["javascript", "typescript"].includes(target.language)) return tag;
      return `<script data-source="${escAttr(target.name)}">\n${escapeScriptClose(target.content)}\n</script>`;
    });

    // If the active CSS/JS file isn't referenced in the HTML, append it so
    // the preview still reflects what you're editing.
    if (file && file.language === "css" && !html.includes(file.name)) {
      const style = `<style data-source="${escAttr(file.name)}">\n${file.content}\n</style>`;
      html = /<\/head>/i.test(html)
        ? html.replace(/<\/head>/i, style + "\n</head>")
        : style + "\n" + html;
    }
    if (file && ["javascript", "typescript"].includes(file.language) && !html.includes(file.name)) {
      const script = `<script data-source="${escAttr(file.name)}">\n${escapeScriptClose(file.content)}\n</script>`;
      html = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, script + "\n</body>")
        : html + "\n" + script;
    }

    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => m + "\n" + CONSOLE_BRIDGE);
    } else {
      html = CONSOLE_BRIDGE + "\n" + html;
    }
    return html;
  }

  function renderPreviewForActive() {
    const f = activeFile();
    if (!state.ui.preview) return;
    if (f && (f.language === "html" || f.language === "css" || f.language === "javascript" || f.language === "typescript")) {
      renderPreview();
    }
  }

  function renderPreview() {
    const f = activeFile();
    if (!state.ui.preview) return;
    if (f && f.language === "html") previewLabel.textContent = f.name;
    else if (fileByName("index.html")) previewLabel.textContent = fileByName("index.html").name;
    else previewLabel.textContent = f ? f.name : "preview";
    previewFrame.srcdoc = buildPreviewDocument(f);
  }

  function markdownToHtml(md) {
    const codeBlocks = [];
    let text = String(md).replace(/\r\n/g, "\n");
    text = escHtml(text);
    text = text.replace(/```([\s\S]*?)```/g, (_, body) => {
      const i = codeBlocks.push(body) - 1;
      return `\u0000CODE${i}\u0000`;
    });
    const lines = text.split("\n");
    const out = [];
    let inList = false;
    const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) { closeList(); continue; }
      if (/^#{1,6}\s+/.test(line)) {
        closeList();
        const level = Math.min(6, line.match(/^#+/)[0].length);
        out.push(`<h${level}>${inlineMd(line.replace(/^#{1,6}\s+/, ""))}</h${level}>`);
      } else if (/^&gt;\s?/.test(line)) {
        closeList();
        out.push(`<blockquote>${inlineMd(line.replace(/^&gt;\s?/, ""))}</blockquote>`);
      } else if (/^(?:[-*+]|\d+\.)\s+/.test(line)) {
        if (!inList) { out.push("<ul>"); inList = true; }
        out.push(`<li>${inlineMd(line.replace(/^(?:[-*+]|\d+\.)\s+/, ""))}</li>`);
      } else if (/^\u0000CODE\d+\u0000$/.test(line)) {
        closeList();
        out.push(line);
      } else {
        closeList();
        out.push(`<p>${inlineMd(line)}</p>`);
      }
    }
    closeList();
    let html = out.join("\n");
    html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => `<pre><code>${codeBlocks[Number(i)] || ""}</code></pre>`);
    return html;
  }

  function inlineMd(s) {
    return s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "<strong>$1$2</strong>")
      .replace(/\*([^*]+)\*|_([^_]+)_/g, "<em>$1$2</em>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  }

  function renderMarkdownPreview(file) {
    const body = markdownToHtml(file.content);
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
      body{margin:0;padding:24px;font-family:system-ui,sans-serif;line-height:1.6;color:#1c2434;background:#fff;}
      h1,h2,h3{line-height:1.2;} code{background:#eef1f7;padding:2px 5px;border-radius:4px;font-family:ui-monospace,monospace;}
      pre{background:#141923;color:#e7eefb;padding:14px;border-radius:10px;overflow:auto;} pre code{background:none;padding:0;color:inherit;}
      blockquote{border-left:3px solid #7aa2f7;margin:0;padding:2px 12px;color:#5b6780;} a{color:#2d6cdf;}
    </style></head><body>${body}</body></html>`;
    previewLabel.textContent = file.name;
    previewFrame.srcdoc = doc;
  }

  const jsConsoleRuns = new Map();

  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d) return;
    if (d.source === "jen-ide-preview") {
      appendConsole(d.level || "log", d.text || "");
      return;
    }
    if (d.source === "jen-console-snippet") {
      if (d.level === "done") {
        const item = jsConsoleRuns.get(d.token);
        if (item) {
          jsConsoleRuns.delete(d.token);
          if (item.frame.parentNode) item.frame.parentNode.removeChild(item.frame);
          item.resolve();
        }
      } else if (d.level === "result") {
        appendConsole("log", "← " + (d.text || ""));
      } else {
        appendConsole(d.level || "log", d.text || "");
      }
    }
  });

  /* ── console language + history ──────────────────────────────── */

  let consoleLangManual = false;
  const consoleHistory = [];
  let consoleHistoryIndex = 0;

  function updateConsolePlaceholder() {
    if (!consoleInput || !consoleLang) return;
    consoleInput.placeholder = consoleLang.value === "js"
      ? "JavaScript snippet — or help"
      : "Python 3 snippet — or help";
  }

  function syncConsoleLanguage(file) {
    if (!consoleLang || consoleLangManual) return;
    const webLangs = ["html", "css", "javascript", "typescript", "json"];
    consoleLang.value = file && webLangs.includes(file.language) ? "js" : "python";
    updateConsolePlaceholder();
  }

  function stripShellQuotes(value) {
    let text = String(value || "").trim();
    if (text.length >= 2) {
      const first = text.charAt(0);
      const last = text.charAt(text.length - 1);
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        text = text.slice(1, -1);
      }
    }
    return text;
  }

  /* ── runners ─────────────────────────────────────────────────── */

  function loadPyodideRuntime() {
    if (typeof window.loadPyodide === "function") return Promise.resolve(window.loadPyodide);
    if (state.pyodideLoading) return state.pyodideLoading;
    state.pyodideLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = PYODIDE_BASE + "pyodide.js";
      script.async = true;
      script.onload = () => {
        if (typeof window.loadPyodide === "function") resolve(window.loadPyodide);
        else { state.pyodideLoading = null; reject(new Error("Python runtime failed to initialize.")); }
      };
      script.onerror = () => {
        state.pyodideLoading = null;
        reject(new Error("Could not load the Python runtime from the CDN (network blocked?)."));
      };
      document.head.appendChild(script);
    });
    return state.pyodideLoading;
  }

  async function ensurePythonRuntime() {
    const load = await loadPyodideRuntime();
    if (!state.pyodide) {
      state.pyodide = await load({ indexURL: PYODIDE_BASE });
    }
    const py = state.pyodide;
    py.setStdout({ batched: (s) => appendConsole("log", s) });
    py.setStderr({ batched: (s) => appendConsole("error", s) });
    return py;
  }

  let pythonQueue = Promise.resolve();

  function executePython(code, opts) {
    const options = opts || {};
    const job = async () => {
      if (!state.pyodide) {
        appendConsole("system", "Loading Python runtime (first run downloads Pyodide)…");
      } else if (options.loading !== false) {
        appendConsole("system", "▶ Python");
      }
      try {
        const py = await ensurePythonRuntime();
        const result = await py.runPythonAsync(code);
        if (result !== undefined && result !== null) {
          appendConsole("log", String(result));
          if (typeof result.destroy === "function") result.destroy();
        }
      } catch (err) {
        appendConsole("error", err && err.message ? err.message : String(err));
      }
    };
    const next = pythonQueue.then(job, job);
    pythonQueue = next.catch(() => {});
    return next;
  }

  async function runPython(code) {
    runBtn.disabled = true;
    try {
      await executePython(code, { loading: true });
    } finally {
      runBtn.disabled = false;
    }
  }

  function runJsSnippet(code) {
    if (!code.trim()) return Promise.resolve();
    return new Promise((resolve) => {
      const token = "jsrun-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const safeCode = JSON.stringify(code).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("aria-hidden", "true");
      frame.style.display = "none";
      jsConsoleRuns.set(token, { frame, resolve });
      frame.srcdoc = `<!DOCTYPE html><html><body><script>
(function () {
  var TOKEN = ${JSON.stringify(token)};
  function fmt(v) {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || v.message;
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }
  function send(level, text) {
    parent.postMessage({ source: "jen-console-snippet", token: TOKEN, level: level, text: text }, "*");
  }
  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      send(level === "debug" ? "log" : level, Array.prototype.map.call(arguments, fmt).join(" "));
      orig.apply(console, arguments);
    };
  });
  window.addEventListener("error", function (e) {
    send("error", e.message + (e.lineno ? " (line " + e.lineno + ")" : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    send("error", "Unhandled rejection: " + (r && r.message ? r.message : r));
  });
  (async function () {
    try {
      var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      var fn;
      var source = ${safeCode};
      try {
        fn = new AsyncFunction("return (" + source + "\\n);");
      } catch (e) {
        fn = new AsyncFunction(source);
      }
      var result = await fn();
      if (result !== undefined) send("result", fmt(result));
    } catch (err) {
      send("error", err && err.message ? err.message : String(err));
    } finally {
      send("done", "");
    }
  })();
})();
<\/script></body></html>`;
      document.body.appendChild(frame);
    });
  }

  async function submitConsoleLine(raw) {
    const line = String(raw || "").trim();
    if (!line) return;
    consoleHistory.push(line);
    if (consoleHistory.length > 100) consoleHistory.shift();
    consoleHistoryIndex = consoleHistory.length;
    appendConsole("system", "› " + line);

    const setLang = (lang) => {
      if (!consoleLang) return;
      consoleLang.value = lang;
      updateConsolePlaceholder();
    };

    if (/^(?:clear|cls)$/i.test(line)) {
      clearConsole();
      return;
    }
    if (/^help$/i.test(line)) {
      appendConsole("system", [
        "Console commands:",
        "  python3 -c \"print(2+2)\"   run a Python 3 snippet",
        "  python3 main.py            run a project .py file",
        "  node -e \"console.log(1)\"    run a JavaScript snippet",
        "  node app.js                run a project .js file",
        "  ls · cat <file> · pwd · echo <text> · clear · help",
        "Or pick Python 3 / JS in the console and type code directly.",
      ].join("\n"));
      return;
    }
    if (/^pwd$/i.test(line)) {
      appendConsole("log", "/project");
      return;
    }
    if (/^ls$/i.test(line)) {
      appendConsole("log", state.files.map((f) => f.name).join("\n") || "(no files)");
      return;
    }
    let m = line.match(/^cat\s+(.+)$/is);
    if (m) {
      const target = fileByName(m[1].trim().replace(/^\.\//, ""));
      if (!target) appendConsole("error", `No such file: ${m[1].trim()}`);
      else appendConsole("log", target.content);
      return;
    }
    m = line.match(/^(?:python3?|py)\s+-c\s+([\s\S]+)$/i);
    if (m) {
      setLang("python");
      await executePython(stripShellQuotes(m[1]), { loading: false });
      return;
    }
    m = line.match(/^(?:python3?|py)\s+(\S+\.py)$/i);
    if (m) {
      const target = fileByName(m[1].replace(/^\.\//, ""));
      if (!target) appendConsole("error", `No such Python file: ${m[1]}`);
      else await executePython(target.content, { loading: false });
      return;
    }
    if (/^(?:python3?|py)$/i.test(line)) {
      setLang("python");
      appendConsole("system", "Python 3 mode — type Python and press Enter.");
      return;
    }
    m = line.match(/^(?:node|js)\s+-e\s+([\s\S]+)$/i);
    if (m) {
      setLang("js");
      await runJsSnippet(stripShellQuotes(m[1]));
      return;
    }
    m = line.match(/^(?:node|js)\s+(\S+\.(?:js|mjs|ts))$/i);
    if (m) {
      const target = fileByName(m[1].replace(/^\.\//, ""));
      if (!target) appendConsole("error", `No such JavaScript file: ${m[1]}`);
      else await runJsSnippet(target.content);
      return;
    }
    if (/^(?:node|js)$/i.test(line)) {
      setLang("js");
      appendConsole("system", "JavaScript mode — type JS and press Enter.");
      return;
    }
    m = line.match(/^echo\s+([\s\S]*)$/i);
    if (m) {
      appendConsole("log", stripShellQuotes(m[1]));
      return;
    }
    m = line.match(/^python3?\s+([\s\S]+)$/i);
    if (m) {
      setLang("python");
      await executePython(stripShellQuotes(m[1]), { loading: false });
      return;
    }
    m = line.match(/^node\s+([\s\S]+)$/i);
    if (m) {
      setLang("js");
      await runJsSnippet(stripShellQuotes(m[1]));
      return;
    }
    const lang = consoleLang ? consoleLang.value : "python";
    if (lang === "js") await runJsSnippet(line);
    else await executePython(line, { loading: false });
  }

  function runActive() {
    const f = activeFile();
    if (!f) return;
    const lang = f.language;
    if (lang === "html" || lang === "css" || lang === "javascript" || lang === "typescript") {
      if (!state.ui.preview) {
        state.ui.preview = true;
        applyUi();
        saveUi();
      }
      clearConsole();
      appendConsole("system", `▶ Running ${f.name}${lang === "html" ? "" : " (with project HTML)"}`);
      if (lang === "css" || (lang === "javascript" && !fileByName("index.html"))) {
        // still use project preview logic; active styles/scripts get appended
      }
      renderPreview();
      return;
    }
    if (lang === "markdown") {
      clearConsole();
      appendConsole("system", `▶ Rendering ${f.name}`);
      if (!state.ui.preview) { state.ui.preview = true; applyUi(); saveUi(); }
      renderMarkdownPreview(f);
      return;
    }
    if (lang === "json") {
      clearConsole();
      try {
        const parsed = JSON.parse(f.content);
        appendConsole("system", `✓ ${f.name} is valid JSON`);
        appendConsole("log", JSON.stringify(parsed, null, 2));
      } catch (err) {
        appendConsole("error", "JSON error: " + err.message);
      }
      return;
    }
    if (lang === "python") {
      clearConsole();
      runPython(f.content);
      return;
    }
    clearConsole();
    appendConsole("system", `No browser runner for ${languageLabel(lang)} yet — ${f.name} is edit/highlight only.`);
  }

  /* ── editor events ───────────────────────────────────────────── */

  input.addEventListener("input", () => {
    const f = activeFile();
    if (!f) return;
    let value = input.value;
    if (value.length > MAX_FILE_CHARS) {
      value = value.slice(0, MAX_FILE_CHARS);
      input.value = value;
    }
    f.content = value;
    renderEditorDecorations();
    updateStatus();
    scheduleSave();
  });

  input.addEventListener("scroll", syncScroll, { passive: true });
  input.addEventListener("click", updateCursor);
  input.addEventListener("keyup", updateCursor);
  input.addEventListener("select", updateCursor);

  input.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const start = input.selectionStart;
      const end = input.selectionEnd;
      if (e.shiftKey) {
        const lineStart = input.value.lastIndexOf("\n", start - 1) + 1;
        const before = input.value.slice(lineStart, start);
        const remove = Math.min(2, before.match(/^ +/) ? before.match(/^ +/)[0].length : 0);
        if (remove > 0) {
          input.setRangeText("", start - remove, start, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      } else {
        input.setRangeText("  ", start, end, "end");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (state.savedTimer) { clearTimeout(state.savedTimer); state.savedTimer = null; }
      saveProject(false);
      return;
    }
    if (mod && e.key === "Enter") {
      e.preventDefault();
      runActive();
    }
  });

  /* ── toolbar actions ─────────────────────────────────────────── */

  function handleLocalFileSelection(fileList, asProject) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (asProject && state.files.length && !window.confirm(
      "Replace the current project with the selected files from this device? Your browser draft will be replaced."
    )) {
      return;
    }
    const loaded = [];
    let pending = files.length;
    const finish = () => {
      if (!loaded.length) return;
      if (asProject) {
        state.files = [];
        state.openTabs = [];
        state.activeId = null;
        state.nextId = 1;
      }
      let last = null;
      for (const item of loaded) {
        const clean = sanitizeFileName(item.name) || "opened.txt";
        const name = uniqueFileName(clean);
        last = addFile(name, detectLanguage(name), item.content, false);
        appendConsole("system", asProject ? `Opened as project: ${name}` : `Opened ${name}`);
      }
      if (last) selectFile(last.id);
      setExplorerOpen(true);
    };
    for (const file of files) {
      if (file.size > MAX_FILE_CHARS * 4) {
        appendConsole("error", `${file.name}: file too large to open.`);
        pending--;
        if (pending === 0) finish();
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        loaded.push({ name: file.name, content: String(reader.result || "") });
        pending--;
        if (pending === 0) finish();
      };
      reader.onerror = () => {
        appendConsole("error", `${file.name}: could not read file.`);
        pending--;
        if (pending === 0) finish();
      };
      reader.readAsText(file);
    }
  }

  $("ideNewFile").addEventListener("click", createNewFile);
  $("ideOpenFile").addEventListener("click", () => $("ideOpenInput").click());
  $("ideOpenInput").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    handleLocalFileSelection(files, false);
  });
  $("ideOpenAsProject").addEventListener("click", () => $("ideOpenAsProjectInput").click());
  $("ideOpenAsProjectInput").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    handleLocalFileSelection(files, true);
  });

  $("ideDownload").addEventListener("click", () => {
    const f = activeFile();
    if (!f) return;
    const blob = new Blob([f.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    appendConsole("system", `Downloaded ${f.name}`);
  });

  $("ideSave").addEventListener("click", () => {
    if (state.savedTimer) { clearTimeout(state.savedTimer); state.savedTimer = null; }
    if (saveProject(false)) appendConsole("system", "Browser draft saved here. Use “Save to Code” to store it in your upload folder.");
  });

  // Files the game archive refuses to store (server-executable extensions).
  const GAME_BLOCKED_EXT = /\.(php\d*|phtml|phar|cgi|pl|pyw|pyc|pyo|pyd|rb|sh|bash|asp|aspx|jsp|shtml)$/i;

  async function uploadProjectToGames() {
    const f = activeFile();
    if (!state.files.length) return;
    if (state.files.length > 64) {
      appendConsole("error", "Games can contain at most 64 files — remove some files first.");
      return;
    }
    const uploadable = state.files.filter((x) => !GAME_BLOCKED_EXT.test(x.name));
    const skipped = state.files.filter((x) => GAME_BLOCKED_EXT.test(x.name)).map((x) => x.name);
    if (!uploadable.length) {
      appendConsole("error", "None of these files can be uploaded to the Game Archive (server-executable file types are not accepted).");
      return;
    }

    let target = null;
    try {
      const [whoRes, listRes] = await Promise.all([
        fetch("/games.php?action=whoami", { credentials: "same-origin", headers: { Accept: "application/json" } }),
        fetch("/games.php?action=list", { credentials: "same-origin", headers: { Accept: "application/json" } }),
      ]);
      const whoJson = await whoRes.json().catch(() => null);
      const listJson = await listRes.json().catch(() => null);
      if (whoJson && whoJson.signedIn && whoJson.user && listJson && listJson.ok && Array.isArray(listJson.games)) {
        const myOwner = `${whoJson.user}:${whoJson.uid}`;
        const me = String(whoJson.user).toLowerCase();
        const editable = [];
        for (const g of listJson.games) {
          const collabs = Array.isArray(g.collaborators)
            ? g.collaborators.map((c) => (typeof c === "string" ? c : (c && c.username) || "")).filter(Boolean)
            : [];
          const isOwner = g.owner === myOwner;
          const isCollab = collabs.some((n) => String(n).toLowerCase() === me);
          if (isOwner || isCollab) editable.push({ game: g, role: isOwner ? "owner" : "collaborator" });
        }
        if (editable.length) {
          const lines = editable.slice(0, 40).map((item, i) =>
            `${i + 1}. ${item.game.title} — @${item.game.owner_name} (${item.role})`
          );
          const pick = window.prompt(
            `Upload to which game repo? Enter a number:\n0. New game\n\n${lines.join("\n")}`,
            "0"
          );
          if (pick === null) return;
          const choice = Number(pick.trim());
          if (!Number.isInteger(choice) || choice < 0 || choice > editable.length) {
            appendConsole("error", "Invalid game repo number.");
            return;
          }
          if (choice > 0) target = editable[choice - 1];
        }
      }
    } catch (err) {
      appendConsole("error", "Could not load your game repos — uploading as a new/own game instead.");
    }

    let title = "";
    if (target) {
      title = target.game.title;
    } else {
      let suggested = "My Game";
      if (f && f.language === "html") {
        const titleMatch = f.content.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1].trim()) suggested = titleMatch[1].trim().slice(0, 80);
      } else if (f && f.name) {
        suggested = f.name.replace(/\.[^.]+$/, "") || "My Game";
      }
      const raw = window.prompt("Game name for the archive", suggested);
      if (raw === null) return;
      title = raw.trim();
      if (!title) {
        appendConsole("error", "Give the game a name first.");
        return;
      }
    }

    const fd = new FormData();
    if (target) {
      fd.append("target_owner", target.game.owner);
      fd.append("target_folder", target.game.folder);
      fd.append("game", target.game.title);
    } else {
      fd.append("game", title);
    }
    for (const file of uploadable) {
      const blob = new Blob([file.content], { type: "text/plain;charset=utf-8" });
      fd.append("files[]", blob, file.name);
      fd.append("paths[]", file.name);
    }

    uploadGameBtn.disabled = true;
    const targetLabel = target
      ? `to ${target.game.owner}/${target.game.folder} as ${target.role}`
      : "to Games";
    appendConsole("system", `Uploading “${title}” (${uploadable.length} file${uploadable.length === 1 ? "" : "s"}) ${targetLabel}…`);
    if (skipped.length) {
      appendConsole("system", "Skipped server-executable files (Python .py is scanned instead): " + skipped.join(", "));
    }
    try {
      const r = await fetch("/games.php", { method: "POST", body: fd, credentials: "same-origin" });
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (err) { j = null; }
      if (!j) {
        throw new Error(/^\s*<\?php/i.test(text)
          ? "Games API is not running — PHP may be disabled on the server."
          : `Upload failed (HTTP ${r.status}).`);
      }
      if (!r.ok || !j.ok) {
        if (j.scan && Array.isArray(j.scan.findings)) {
          for (const finding of j.scan.findings.slice(0, 20)) {
            const rid = finding.rule_id || "PY-RCE";
            const line = finding.line ? ` line ${finding.line}` : "";
            const title = finding.title || "blocked pattern";
            const excerpt = finding.excerpt ? ` — ${finding.excerpt}` : "";
            appendConsole("error", `${rid}${line}: ${title}${excerpt}`);
          }
        }
        throw new Error(j.error || `Upload failed (HTTP ${r.status}).`);
      }
      const name = j.game && j.game.title ? j.game.title : title;
      const scanned = Number(j.scanned_python) || 0;
      const exempt = Number(j.exempt_python) || 0;
      const scannedOnly = Math.max(0, scanned - exempt);
      const warnings = Array.isArray(j.warnings) ? j.warnings : [];
      const scanNote = scannedOnly
        ? ` ${scannedOnly} Python file${scannedOnly === 1 ? "" : "s"} checked by the RCE scanner.`
        : "";
      const exemptNote = exempt
        ? ` ${exempt} Python file${exempt === 1 ? "" : "s"} exempt from the RCE scanner.`
        : "";
      const warnNote = warnings.length
        ? ` ${warnings.length} warning${warnings.length === 1 ? "" : "s"} flagged.`
        : "";
      statusSaved.textContent = warnings.length ? "Uploaded with warnings" : "Uploaded to Games";
      for (const warning of warnings) {
        appendConsole("warn", "⚠ " + warning);
      }
      appendConsole("system", `✓ “${name}” uploaded to the Game Archive (${uploadable.length} file${uploadable.length === 1 ? "" : "s"}).${scanNote}${exemptNote}${warnNote} View it on the Archive page.`);
    } catch (err) {
      appendConsole("error", err && err.message ? err.message : "Upload failed.");
      statusSaved.textContent = "Upload failed";
      statusSaved.classList.add("is-error");
    } finally {
      uploadGameBtn.disabled = false;
    }
  }

  uploadGameBtn.addEventListener("click", uploadProjectToGames);

  /* ── cloud code projects: uploads/code/<username>:<userid>/<project> ── */

  function codeProjectSuggestion() {
    try {
      const last = localStorage.getItem(CODE_PROJECT_KEY);
      if (last) return last;
    } catch (err) {}
    const f = activeFile();
    if (f && f.language === "html") {
      const titleMatch = f.content.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (titleMatch && titleMatch[1].trim()) return titleMatch[1].trim().slice(0, 80);
    }
    if (f && f.name) return f.name.replace(/\.[^.]+$/, "") || "My Project";
    return "My Project";
  }

  async function readCodeJson(r) {
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch (err) { j = null; }
    if (!j) {
      const html = /^\s*<(!doctype|html)/i.test(text);
      if (r.status === 401 || html) {
        throw new Error("Sign in to use cloud Code projects.");
      }
      if (/^\s*<\?php/i.test(text)) {
        throw new Error("Code API is not running — PHP may be disabled on the server.");
      }
      throw new Error(`Code request failed (HTTP ${r.status}).`);
    }
    return j;
  }

  function codeErrorFindings(j) {
    if (j && j.scan && Array.isArray(j.scan.findings)) {
      for (const finding of j.scan.findings.slice(0, 20)) {
        const rid = finding.rule_id || "PY-RCE";
        const line = finding.line ? ` line ${finding.line}` : "";
        const title = finding.title || "blocked pattern";
        const excerpt = finding.excerpt ? ` — ${finding.excerpt}` : "";
        appendConsole("error", `${rid}${line}: ${title}${excerpt}`);
      }
    }
  }

  async function saveProjectToCode() {
    if (!state.files.length) {
      appendConsole("error", "Add at least one file before saving to Code.");
      return;
    }
    if (state.files.length > MAX_CODE_FILES) {
      appendConsole("error", `Code projects can contain at most ${MAX_CODE_FILES} files — remove some files first.`);
      return;
    }
    const raw = window.prompt(
      "Project name — saves under uploads/code/<username>:<userid>/<project>",
      codeProjectSuggestion()
    );
    if (raw === null) return;
    const title = raw.trim();
    if (!title) {
      appendConsole("error", "Give the project a name first.");
      return;
    }

    const fd = new FormData();
    fd.append("project", title);
    for (const file of state.files) {
      const blob = new Blob([file.content], { type: "text/plain;charset=utf-8" });
      fd.append("files[]", blob, file.name.split("/").pop() || "file.txt");
      fd.append("paths[]", file.name);
    }

    saveCodeBtn.disabled = true;
    appendConsole("system", `Saving “${title}” to your Code upload folder…`);
    try {
      const r = await fetch("/code.php?action=save", {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const j = await readCodeJson(r);
      if (!r.ok || !j.ok) {
        codeErrorFindings(j);
        throw new Error(j.error || `Save failed (HTTP ${r.status}).`);
      }
      const project = j.project || title;
      try { localStorage.setItem(CODE_PROJECT_KEY, project); } catch (err) {}
      const scanned = Number(j.scanned_python) || 0;
      const exempt = Number(j.exempt_python) || 0;
      const scannedOnly = Math.max(0, scanned - exempt);
      const warnings = Array.isArray(j.warnings) ? j.warnings : [];
      const count = Number(j.file_count) || state.files.length;
      const dest = String(j.dest || `uploads/code/${j.owner || "<you>"}/${project}`).replace(/\/+$/, "");
      statusSaved.classList.remove("is-error");
      statusSaved.textContent = warnings.length ? "Saved with warnings" : "Saved to Code";
      for (const warning of warnings) appendConsole("warn", "⚠ " + warning);
      appendConsole(
        "system",
        `✓ “${project}” saved to ${dest}/ (${count} file${count === 1 ? "" : "s"}).` +
        (scannedOnly ? ` ${scannedOnly} Python file${scannedOnly === 1 ? "" : "s"} checked by the RCE scanner.` : "") +
        (exempt ? ` ${exempt} Python file${exempt === 1 ? "" : "s"} exempt from the RCE scanner.` : "") +
        (warnings.length ? ` ${warnings.length} warning${warnings.length === 1 ? "" : "s"} flagged.` : "")
      );
    } catch (err) {
      statusSaved.textContent = "Code save failed";
      statusSaved.classList.add("is-error");
      appendConsole("error", err && err.message ? err.message : "Save failed.");
    } finally {
      saveCodeBtn.disabled = false;
    }
  }

  async function openProjectFromCode() {
    openCodeBtn.disabled = true;
    appendConsole("system", "Loading your saved Code projects…");
    try {
      const r = await fetch("/code.php?action=list", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const j = await readCodeJson(r);
      if (!r.ok || !j.ok) {
        throw new Error(j.error || `Could not list projects (HTTP ${r.status}).`);
      }
      const projects = Array.isArray(j.projects) ? j.projects : [];
      const baseDest = String(j.dest || "uploads/code").replace(/\/+$/, "");
      if (!projects.length) {
        appendConsole("system", `No saved Code projects in ${baseDest}/ yet — use “Save to Code” first.`);
        return;
      }
      const lines = projects.slice(0, 60).map((p, i) => {
        const count = Array.isArray(p.files) ? p.files.length : 0;
        const when = p.updated ? ` · ${new Date(p.updated * 1000).toLocaleString()}` : "";
        return `${i + 1}. ${p.project} (${count} file${count === 1 ? "" : "s"}${when})`;
      });
      const pick = window.prompt(`Open which Code project? Enter a number:\n\n${lines.join("\n")}`, "1");
      if (pick === null) return;
      const idx = Number(pick.trim()) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= projects.length) {
        appendConsole("error", "Invalid project number.");
        return;
      }
      const chosen = projects[idx];
      const entries = Array.isArray(chosen.files) ? chosen.files : [];
      if (!entries.length) {
        appendConsole("error", `“${chosen.project}” has no saved files.`);
        return;
      }
      if (state.files.length && !window.confirm(
        `Replace the current editor contents with “${chosen.project}”? Your browser draft will be replaced (save locally first if needed).`
      )) {
        return;
      }

      const loaded = [];
      for (const entry of entries) {
        const rel = String(entry.path || entry.name || "");
        const url = "/code.php?action=file&project=" + encodeURIComponent(chosen.project) +
          "&path=" + encodeURIComponent(rel);
        const fr = await fetch(url, { credentials: "same-origin", headers: { Accept: "text/plain" } });
        if (!fr.ok) {
          const txt = await fr.text();
          let msg = "";
          try { const jj = JSON.parse(txt); msg = jj.error || ""; } catch (err) {}
          throw new Error(msg || `Could not read ${rel} (HTTP ${fr.status}).`);
        }
        const content = await fr.text();
        if (content.length > MAX_FILE_CHARS) {
          appendConsole("warn", `⚠ ${rel} was truncated to ${MAX_FILE_CHARS.toLocaleString()} chars in the editor.`);
        }
        loaded.push({
          id: loaded.length + 1,
          name: rel || entry.name || "untitled.txt",
          language: detectLanguage(rel || entry.name),
          content: content.slice(0, MAX_FILE_CHARS),
        });
      }

      state.files = loaded;
      state.nextId = loaded.length + 1;
      state.openTabs = [];
      state.activeId = null;
      try { localStorage.setItem(CODE_PROJECT_KEY, chosen.project); } catch (err) {}
      selectFile(loaded[0].id);
      setExplorerOpen(true);
      statusSaved.classList.remove("is-error");
      statusSaved.textContent = "Opened from Code";
      appendConsole(
        "system",
        `✓ Opened “${chosen.project}” from ${baseDest}/${chosen.project}/ (${loaded.length} file${loaded.length === 1 ? "" : "s"}).`
      );
    } catch (err) {
      statusSaved.textContent = "Code open failed";
      statusSaved.classList.add("is-error");
      appendConsole("error", err && err.message ? err.message : "Could not open project.");
    } finally {
      openCodeBtn.disabled = false;
    }
  }

  saveCodeBtn.addEventListener("click", saveProjectToCode);
  openCodeBtn.addEventListener("click", openProjectFromCode);

  $("ideReset").addEventListener("click", () => {
    if (!window.confirm("Restore the starter project? Your local edits will be replaced.")) return;
    resetToStarter(true);
    setExplorerOpen(true);
    clearConsole();
    appendConsole("system", "Starter project restored.");
    saveUi();
  });

  runBtn.addEventListener("click", runActive);
  $("ideConsoleClear").addEventListener("click", clearConsole);

  if (consoleForm && consoleInput) {
    consoleForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = consoleInput.value;
      if (!raw.trim()) {
        consoleInput.focus();
        return;
      }
      consoleInput.value = "";
      consoleInput.disabled = true;
      if (consoleRunBtn) consoleRunBtn.disabled = true;
      try {
        await submitConsoleLine(raw);
      } finally {
        consoleInput.disabled = false;
        if (consoleRunBtn) consoleRunBtn.disabled = false;
        consoleInput.focus();
      }
    });
    consoleInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp") {
        if (!consoleHistory.length) return;
        e.preventDefault();
        consoleHistoryIndex = Math.max(0, consoleHistoryIndex - 1);
        consoleInput.value = consoleHistory[consoleHistoryIndex] || "";
        const end = consoleInput.value.length;
        setTimeout(() => { try { consoleInput.setSelectionRange(end, end); } catch (err) {} }, 0);
      } else if (e.key === "ArrowDown") {
        if (!consoleHistory.length) return;
        e.preventDefault();
        if (consoleHistoryIndex < consoleHistory.length) consoleHistoryIndex++;
        consoleInput.value = consoleHistoryIndex < consoleHistory.length
          ? consoleHistory[consoleHistoryIndex]
          : "";
      }
    });
  }
  if (consoleLang) {
    consoleLang.addEventListener("change", () => {
      consoleLangManual = true;
      updateConsolePlaceholder();
      const label = consoleLang.value === "js" ? "JavaScript" : "Python 3";
      appendConsole("system", `Console language: ${label}`);
      if (consoleInput) consoleInput.focus();
    });
    updateConsolePlaceholder();
  }

  if (themeSelect) {
    themeSelect.addEventListener("change", () => {
      const next = THEMES.includes(themeSelect.value) ? themeSelect.value : "pink";
      state.ui.theme = next;
      applyUi();
      saveUi();
      setMobileMenuOpen(false);
      appendConsole("system", `Palette: ${THEME_LABELS[next] || next}`);
    });
  }

  if (sidebarToggleBtn) {
    sidebarToggleBtn.addEventListener("click", () => {
      state.ui.sidebarOpen = state.ui.sidebarOpen === false;
      applyUi();
      saveUi();
    });
  }

  if (explorerToggleBtn) {
    explorerToggleBtn.addEventListener("click", () => {
      setExplorerOpen(!state.ui.explorer);
    });
  }

  if (consoleCollapseBtn) {
    consoleCollapseBtn.addEventListener("click", () => {
      state.ui.consoleCollapsed = !state.ui.consoleCollapsed;
      applyUi();
      saveUi();
    });
  }

  function setMobileMenuOpen(open) {
    if (!topbar || !menuToggleBtn) return;
    topbar.classList.toggle("ide-topbar--menu-open", !!open);
    menuToggleBtn.setAttribute("aria-expanded", String(!!open));
    menuToggleBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    menuToggleBtn.setAttribute("title", open ? "Close menu" : "Open menu");
  }
  if (menuToggleBtn && topbar && topbarActions) {
    menuToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setMobileMenuOpen(!topbar.classList.contains("ide-topbar--menu-open"));
    });
    topbarActions.addEventListener("click", (e) => {
      if (e.target.closest("button")) setMobileMenuOpen(false);
    });
    document.addEventListener("click", (e) => {
      if (!topbar.contains(e.target)) setMobileMenuOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    });
  }

  togglePreviewBtn.addEventListener("click", () => {
    state.ui.preview = !state.ui.preview;
    applyUi();
    saveUi();
    if (state.ui.preview) renderPreviewForActive();
  });
  toggleConsoleBtn.addEventListener("click", () => {
    state.ui.console = !state.ui.console;
    if (state.ui.console && state.ui.consoleCollapsed) state.ui.consoleCollapsed = false;
    applyUi();
    saveUi();
  });

  /* ── draggable + keyboard-resizable splitters ────────────────── */

  function setupSplitter(el, axis) {
    if (!el) return;
    let drag = null;
    function applyFromEvent(e) {
      if (!drag) return;
      if (axis === "sidebar") {
        const max = Math.max(180, Math.min(440, drag.wsW - 280));
        const w = clamp(drag.startSidebar + (e.clientX - drag.startX), 150, max);
        state.ui.sidebarWidth = Math.round(w);
        app.style.setProperty("--ide-sidebar-width", state.ui.sidebarWidth + "px");
      } else if (axis === "preview") {
        const max = Math.max(260, drag.wsW - 300);
        const w = clamp(drag.startPreview - (e.clientX - drag.startX), 240, max);
        state.ui.previewWidth = Math.round(w);
        app.style.setProperty("--ide-preview-width", state.ui.previewWidth + "px");
      } else if (axis === "console") {
        const max = window.innerWidth <= 900
          ? Math.max(120, Math.round(window.innerHeight * 0.7))
          : Math.max(100, drag.wsH - 160);
        const h = clamp(drag.startConsole - (e.clientY - drag.startY), 80, max);
        state.ui.consoleHeight = Math.round(h);
        app.style.setProperty("--ide-console-height", state.ui.consoleHeight + "px");
      }
    }
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      const wsRect = workspace.getBoundingClientRect();
      const sidebarRect = $("ideSidebar").getBoundingClientRect();
      const previewRect = $("idePreviewPane").getBoundingClientRect();
      const consoleRect = $("ideConsole").getBoundingClientRect();
      drag = {
        startX: e.clientX, startY: e.clientY,
        wsW: wsRect.width, wsH: wsRect.height,
        startSidebar: sidebarRect.width,
        startPreview: previewRect.width,
        startConsole: consoleRect.height,
      };
      el.classList.add("ide-splitter--dragging");
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      el.addEventListener("pointermove", applyFromEvent);
      const end = () => {
        drag = null;
        el.classList.remove("ide-splitter--dragging");
        el.removeEventListener("pointermove", applyFromEvent);
        el.removeEventListener("pointerup", end);
        el.removeEventListener("pointercancel", end);
        saveUi();
      };
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    });
    el.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 40 : 16;
      let handled = false;
      if (axis === "sidebar" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        const cur = state.ui.sidebarWidth || $("ideSidebar").getBoundingClientRect().width;
        state.ui.sidebarWidth = Math.round(clamp(cur + (e.key === "ArrowRight" ? step : -step), 150, 440));
        app.style.setProperty("--ide-sidebar-width", state.ui.sidebarWidth + "px");
        handled = true;
      } else if (axis === "preview" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        const cur = state.ui.previewWidth || $("idePreviewPane").getBoundingClientRect().width;
        state.ui.previewWidth = Math.round(clamp(cur + (e.key === "ArrowLeft" ? step : -step), 240, Math.max(260, workspace.getBoundingClientRect().width - 300)));
        app.style.setProperty("--ide-preview-width", state.ui.previewWidth + "px");
        handled = true;
      } else if (axis === "console" && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const cur = state.ui.consoleHeight || $("ideConsole").getBoundingClientRect().height;
        const max = window.innerWidth <= 900
          ? Math.max(120, Math.round(window.innerHeight * 0.7))
          : Math.max(100, workspace.getBoundingClientRect().height - 160);
        state.ui.consoleHeight = Math.round(clamp(cur + (e.key === "ArrowUp" ? step : -step), 80, max));
        app.style.setProperty("--ide-console-height", state.ui.consoleHeight + "px");
        handled = true;
      }
      if (handled) { e.preventDefault(); saveUi(); }
    });
  }

  /* ── boot ────────────────────────────────────────────────────── */

  input.disabled = false;
  setupSplitter($("ideSplitSidebar"), "sidebar");
  setupSplitter($("ideSplitPreview"), "preview");
  setupSplitter($("ideSplitConsole"), "console");
  loadUi();
  loadProject();
  applyUi();
  renderFiles();
  renderTabs();
  const bootFile = activeFile();
  if (bootFile) {
    input.value = bootFile.content;
    renderEditorDecorations();
    updateStatus();
    syncConsoleLanguage(bootFile);
  }
  renderPreview();
  clearConsole();
  appendConsole("system", "Jen-On Code ready — edit a file and press Run (Ctrl+Enter).");
})();
