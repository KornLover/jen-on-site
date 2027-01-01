# Jen-On Code (`/ide/`)

A self-contained multi-language IDE. No build step, no framework —
`index.html`, `ide.css`, and `ide.js` are the whole app. The browser draft and
layout preferences live in `localStorage` (`jenIdeProjectV1` / `jenIdeUiV1`),
and the palette choice persists in `jenIdeThemeV1`. Cloud projects are stored
server-side only in the signed-in member's own upload bucket:

```
uploads/code/<username>:<userid>/<project name>/<relative files...>
```

That user-first envelope matches every other Jen-On upload type (`games`,
`posts`, `fonts`, `brushes`, `drawings`, `stickers`, `writings`). Shared
indexes (`uploads/posts/categories.json`, hidden RCE state files) stay at their
type root.

## Languages

HTML, CSS, JavaScript, TypeScript, JSON, Python, PHP, Markdown, SQL, and plain
text. HTML/CSS/JS/TS run in the sandboxed preview, Markdown renders a preview,
JSON validates/pretty-prints in the console, and Python runs in the browser via
Pyodide loaded on demand from a CDN (fails gracefully offline). The console is
two-way on desktop and mobile: it accepts Python 3 or JavaScript snippets,
`python3 -c "..."`, `python3 main.py`, `node -e "..."`, `node app.js`, plus
`ls`, `cat <file>`, `pwd`, `echo`, `clear`, and `help`. PHP/SQL/plain text are
highlighted/editable only.

## Divisions (for styling)

Each major section is an element with an `id`, a semantic class, and a
`data-division` attribute:

| Division | Selector | What it is |
| --- | --- | --- |
| App shell | `#ideApp.ide-app` | Theme scope + CSS variables |
| Topbar | `#ideTopbar.ide-topbar` | Site link, file-pane toggle, Preview/Console/Run, palette menu, mobile ☰ menu |
| Workspace | `#ideWorkspace.ide-workspace` | CSS grid holding the four panes |
| Sidebar | `#ideSidebar.ide-sidebar` | Explorer (`#ideFiles`, `#ideFileCount`, `#ideReset`) |
| Editor | `#ideEditorRegion.ide-editor-region` | Tabs (`#ideTabs`) + editor (`#ideEditor`) |
| Gutter | `#ideGutter.ide-gutter` | Line numbers (`#ideGutterInner`) |
| Code layers | `.ide-code` → `#ideHighlight` + `#ideInput` | Highlight `<pre>` behind the `<textarea>` |
| Console | `#ideConsole.ide-console` | `#ideConsoleOutput`, `#ideConsoleForm`, `#ideConsoleInput`, `#ideConsoleLang`, `#ideConsoleClear`, `#ideConsoleCollapse` |
| Preview | `#idePreviewPane.ide-preview` | `#idePreviewLabel`, `#idePreviewFrame` |
| Statusbar | `#ideStatusbar.ide-statusbar` | File, language, Ln/Col, size, save state |

Sub-elements use BEM-style classes: `.ide-topbar__brand`, `.ide-topbar__actions`,
`.ide-btn` (plus `.ide-btn--primary`, `.ide-btn--game`, `.ide-btn--code`, `.ide-btn--toggle`,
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

## Code project storage (`code.php`)

### Shell controls

- File actions live in the hideable **File pane** (`#ideSidebar`, toggled with
  `#ideSidebarToggle`). It contains New file, **Open in project** (adds local
  files), **Open as project** (replaces the project with local files),
  Download, Save draft, Save to Code, Open Code, and Upload to Games.
- The **Explorer** list (`#ideExplorerBody`) starts hidden behind its dropdown
  arrow (`#ideExplorerToggle`) and can be expanded when needed.
- The topbar keeps Preview, Console, Run, and the palette menu. On screens
  `≤ 900px`, those topbar controls collapse into the `☰` menu button.
- **Palette** defaults to **Pink Lemonade**, with **Regular** and **Dark**
  options. Choices are persisted per browser in `jenIdeThemeV1`.
- The console can be collapsed/expanded from its header (`#ideConsoleCollapse`)
  and its top splitter resizes it both ways on desktop and mobile. Mobile uses
  a smaller editor font size (12px) and tighter line padding for more lines.

- **Save to Code** (`#ideSaveCode`) prompts for a project name and replaces
  that project in the signed-in member's own folder:
  `uploads/code/<username>:<userid>/<project name>/`. The owner segment is
  resolved server-side from `jen_session` via `code.php` (`resolve_user()`),
  never supplied by the browser.
- **Open Code** (`#ideOpenCode`) lists only the signed-in member's projects and
  loads their files through `code.php?action=file` as `text/plain`.
- Direct web access to `/uploads/code/` is denied by the root `.htaccess` and
  `uploads/code/.htaccess`; files leave through `code.php` only.
- Project names and relative paths are sanitized (`code_project_folder()`,
  `sanitize_code_relpath()`): no traversal, no dotfiles, max 8 path segments.
  Limits: 128 files, 2 MiB per file, 8 MiB per project, UTF-8 text only.
- Python `.py` files run through the same staged RCE scanner as Game Archive.
  Similarity matches are returned as warnings; known exploit payloads are
  blocked with HTTP 422. Owner-only SSH exemptions apply.
- API actions: `GET ?action=whoami`, `GET ?action=list`,
  `GET ?action=file&project=…&path=…`, `POST ?action=save` (multipart fields
  `project`, `files[]`, `paths[]`).
- The local `💾 Save` button / Ctrl+S still stores a browser draft only.

## Games integration

- **Upload to Games** (`#ideUploadGame`) posts the current project files to
  `/games.php`. If the signed-in user owns or collaborates on any game repos,
  a numbered picker lets them update one of those repos; `0` creates a new
  game and prompts for its name. Collaborator uploads send `target_owner` and
  `target_folder`; the server verifies the collaborator list before writing.
  Python `.py` files are included and checked server-side against the RCE
  signature database before storage; other server-executable files (`.php`,
  `.pyc`, `.sh`, etc.) are skipped because `games.php` rejects them.
  Similarity matches are shown as “Change line ___ — too similar to a common
  exploit” warnings and the upload still goes through; exact exploit-payload
  signatures are blocked.
- The Game Archive page (`/users/archive.html`) has a **Create a game** button
  that opens this IDE. Owners can add/remove/clear GitHub-style collaborators
  on each game card; collaborators get an **Update as collaborator** button
  that targets the owner's repo from the upload form. The layout is responsive
  so games can be built and uploaded from phones.

## Upload-check exemptions and IP bans (server-side)

- Hidden files inside `uploads/games/` (denied to the web by `.htaccess`):
  - `.rce-events.jsonl` — append-only audit log of Python upload scans
    (IP, account, game, path, sha256, warned/blocked rules, findings).
  - `.rce-exemptions.json` — SSH/managed temporary exemption. Hardened:
    only the owner account (uid 1) is eligible, only for ~5 minutes
    (`expires_at`), and IP / file-hash / other-user exemptions are ignored.
    A matching owner upload skips the RCE scan; the window auto-expires.
  - `.rce-ip-bans.json` — active auto/manual IP bans.
- `rce-ip-ban.py` scores the event log and keeps the managed
  `# BEGIN RCE-IP-BANS` / `# END RCE-IP-BANS` block in the root `.htaccess`
  in sync (HTTP 403 for banned IPs). Auto-bans trigger on a blocked exploit
  signature or enough weighted warnings, with fresh accounts (`users.created`
  in MongoDB) weighted higher; auto-bans expire after 7 days. Run it with the
  `~/jenon-api/venv/bin/python3` interpreter so pymongo can read account
  freshness. Cron runs `--apply-only` after each site pull so a `git checkout`
  of `.htaccess` never drops active bans.
- The **upload-check exemption applet** lives outside the web root on the
  server PC at `/home/jen/upload-check` and is only reachable over SSH as
  `jen` (no web endpoint/account). Its exemption feature is restricted to a
  temporary ~5 minute window for owner uid 1 only: `~/upload-check
  grant-owner` starts/refreshes it, `revoke-owner` clears it, and
  `exempt-ip`/`exempt-hash`/other-user exemptions are rejected and ignored
  by PHP and the ban scorer. It can still view recent scan events
  (grant/ban from an event), show accounts/freshness, manage manual IP bans
  (`ban-ip`/`unban-ip`), and run/re-apply the ban analyzer. Start it
  interactively with `ssh -t jen@192.168.0.100 '~/upload-check'`.
