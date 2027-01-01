# Jen-On Code (`/ide/`)

A self-contained, client-side multi-language IDE. No build step, no framework —
`index.html`, `ide.css`, and `ide.js` are the whole app. Files are saved in
`localStorage` (`jenIdeProjectV1`) and UI layout preferences in `jenIdeUiV1`.

## Languages

HTML, CSS, JavaScript, TypeScript, JSON, Python, PHP, Markdown, SQL, and plain
text. HTML/CSS/JS/TS run in the sandboxed preview, Markdown renders a preview,
JSON validates/pretty-prints in the console, and Python runs in the browser via
Pyodide loaded on demand from a CDN (fails gracefully offline). PHP/SQL/plain
text are highlighted/editable only.

## Divisions (for styling)

Each major section is an element with an `id`, a semantic class, and a
`data-division` attribute:

| Division | Selector | What it is |
| --- | --- | --- |
| App shell | `#ideApp.ide-app` | Theme scope + CSS variables |
| Topbar | `#ideTopbar.ide-topbar` | Brand, file actions, Upload to Games, toggles, Run |
| Workspace | `#ideWorkspace.ide-workspace` | CSS grid holding the four panes |
| Sidebar | `#ideSidebar.ide-sidebar` | Explorer (`#ideFiles`, `#ideFileCount`, `#ideReset`) |
| Editor | `#ideEditorRegion.ide-editor-region` | Tabs (`#ideTabs`) + editor (`#ideEditor`) |
| Gutter | `#ideGutter.ide-gutter` | Line numbers (`#ideGutterInner`) |
| Code layers | `.ide-code` → `#ideHighlight` + `#ideInput` | Highlight `<pre>` behind the `<textarea>` |
| Console | `#ideConsole.ide-console` | `#ideConsoleOutput`, `#ideConsoleClear` |
| Preview | `#idePreviewPane.ide-preview` | `#idePreviewLabel`, `#idePreviewFrame` |
| Statusbar | `#ideStatusbar.ide-statusbar` | File, language, Ln/Col, size, save state |

Sub-elements use BEM-style classes: `.ide-topbar__brand`, `.ide-topbar__actions`,
`.ide-btn` (plus `.ide-btn--primary`, `.ide-btn--game`, `.ide-btn--toggle`,
`.ide-btn--small`), `.ide-sidebar__head`, `.ide-file` / `.ide-file--active`,
`.ide-file__dot`, `.ide-file__name`, `.ide-file__delete`, `.ide-tab` /
`.ide-tab--active`, `.ide-console__line--log|info|warn|error|system`.

Splitters: `#ideSplitSidebar`, `#ideSplitPreview`, `#ideSplitConsole`.

## Theme variables

Everything themable is a custom property on `.ide-app` (section 1 of
`ide.css`). Override them on `.ide-app` or add a theme:

```css
.ide-app {
  --ide-bg: #0d1017;
  --ide-surface: #141923;
  --ide-surface-2: #1b2231;
  --ide-border: #283247;
  --ide-text: #e7eefb;
  --ide-muted: #8b98b3;
  --ide-accent: #7aa2f7;
  --ide-font-ui: system-ui, sans-serif;
  --ide-font-code: "JetBrains Mono", Consolas, monospace;
  --ide-font-size: 14px;
  --ide-line-height: 1.55;
  --ide-sidebar-width: 224px;
  --ide-preview-width: min(38vw, 520px);
  --ide-console-height: 188px;
}
```

`#ideApp[data-theme="light"]` also has a ready-made light palette. Layout
variables (`--ide-sidebar-width`, `--ide-preview-width`, `--ide-console-height`)
are updated live when splitters are dragged.

Pane visibility is driven by classes on `#ideApp`:
`.ide-app--no-preview` and `.ide-app--no-console`.

## Syntax token classes

`.ide-tok` plus `.ide-tok--comment`, `keyword`, `string`, `number`, `func`,
`tag`, `attr`, `prop`, `op`, `punct`, `variable`, `key`, `heading`, `bold`,
`italic`, `code`, `link`, `list`, `quote`, `entity`.

The highlight layer and textarea must have identical typography (font, size,
line-height, padding) so the caret lines up. Style tokens with colors if you
want to keep alignment; avoid changing font weight/style on individual tokens
unless the textarea gets the same treatment.

## Games integration

- **Upload to Games** (`#ideUploadGame`) posts the current project files to
  `/games.php` (the game name is prompted). Python `.py` files are included
  and checked server-side against the RCE signature database before storage;
  other server-executable files (`.php`, `.pyc`, `.sh`, etc.) are skipped
  because `games.php` rejects them. Similarity matches are shown as
  “Change line ___ — too similar to a common exploit” warnings and the upload
  still goes through; exact exploit-payload signatures are blocked.
- The Game Archive page (`/users/archive.html`) has a **Create a game** button
  that opens this IDE.
