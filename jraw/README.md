# Jraw — draw for your book

A standalone, dependency-free drawing web app (GPLv3). Layers with blend modes,
pressure-aware brushes (real stylus pressure or velocity simulation), soft
airbrush, smudge blender, eraser, eyedropper, symmetry painting, undo/redo,
PNG export and 512×512 sticker export. It also includes procedural painterly
nature brushes — long grass (layered light/dark green feather blades with
crisp 2px white and beige pencil swoops), fern sprigs, and wildflowers —
stamped from the pointer upward, plus a stucco brush that layers a fuzzy
plaster base with static grain and embossed bumps. All code is original — nothing is copied from Krita or any
other project.

It also has a **custom brush maker**: stack up to 8 procedural effects
(random fuzz clouds, broadcast static speckles, lined static / hatching,
embossed grit, and curved swoops), tweak the size, spacing, core dab and
tone of each layer, preview live, and save brushes in the browser. Signed-in
site users can publish brushes to the shared **Community** shelf and anyone
can browse, search, use, copy, edit, or unshare their own contributions.

## Run

Serve the folder with PHP (only needed for uploads/library):

```
php -S localhost:8080
```

or open `index.html` directly — drawing works without PHP; upload and the
Library just show a hint instead.

## GIFs & stickers (KLIPY)

The **✨ GIFs** button opens a picker backed by the
[KLIPY API](https://docs.klipy.com/) (GIFs + stickers, trending and search).
To enable it:

1. Create an API key at <https://partner.klipy.com/> → API Keys.
2. Paste it into `KLIPY_APP_KEY` near the bottom of `jraw.js`
   (or set it in the in-site copy at `/jraw/jraw.js`).
3. Testing keys are limited to 100 requests/hour — request Production
   access in the Partner Panel when you go live.

Requests go straight from the browser to `api.klipy.com`, media is loaded
from KLIPY's own URLs (never proxied or re-hosted), and KLIPY content is
kept in its own picker dialog with "Powered by KLIPY" attribution.
KLIPY's own ad objects are skipped — the main site uses Google AdSense.

## Deploy

The app is live at <https://jen-on.top/jraw/> (behind the site's member
gate). To run it on its own subdomain instead, point a document root at
this folder and make sure `uploads/drawings` and `uploads/stickers` are
writable by PHP. `upload.php` creates the directories and a `.htaccess`
guard that disables PHP execution inside `/uploads` on first run.

## Embed protocol (used by ScribeVG)

Load `index.html?embed=1` inside an iframe; a **Send to page** button appears
that posts the flattened PNG to the parent:

```js
window.parent.postMessage({ type: 'jraw:png', dataUrl: 'data:image/png;…' }, '*')
```

## Custom brushes & community shelf

- **🧪 Create brush** opens the brush maker in the left tools pane.
- Brushes are portable JSON: a name/description, `sizeMul`, `spacingMul`,
  `core` (0–100%), and an ordered `effects` stack (max 8). Effect types:
  `fuzz`, `static`, `lines`, `grit`, `swoops`. Every effect paints with the
  currently selected colour plus derived light/dark tones.
- Saved brushes live in `localStorage` under `jraw.customBrushes.v1` and
  appear as selectable tools under **My brushes**.
- **🌍 Community brushes** lists local brushes and the shared shelf.
  Publishing requires a signed-in site account (`jen_session` cookie);
  brushes are stored as JSON at `uploads/brushes/<username>:<uid>/<random>.json`
  (inside `jen-on-site` this resolves to the site's central `/uploads/brushes`;
  standalone Jraw uses `jraw/uploads/brushes`).
- `brushes.php` re-validates and clamps every field on both upload and read,
  authenticates only via the site's `/api/me` session check, uses random
  stored filenames, and disables PHP execution in the uploads guard.

### Brush API (`brushes.php`)

- `GET brushes.php?action=whoami` — `{signedIn, user, uid}`.
- `GET brushes.php?action=list` — shared brushes (`id`, `name`, `author`,
  `created`, `own`, sanitized `brush`) plus signed-in state.
- `POST brushes.php` — JSON `{brush:{...}}`; requires a signed-in session.
- `POST brushes.php?action=delete` — JSON `{id:"bucket/file.json"}`; removes
  only the signed-in user's own shared brush.

## Upload API

Uploads are bucketed per artist: `uploads/{type}/{username}:{userid}/…`

- `POST upload.php` — multipart fields `dir` (`drawings` | `stickers` | `writings`),
  `user`, `uid`, `name` (optional display name), `file`. Returns `{ok:true, url, name}`.
  Omitting `user`/`uid` stores under `guest:<8-char ip-hash>`.
- `GET upload.php?action=list&dir=…&user=…&uid=…` — that artist's files,
  newest first (max 200).

To tie buckets to real accounts, edit `current_user()` in `upload.php` to read
your existing session/auth instead of the request fields.

Stickers are validated server-side as exactly 512×512 **with transparency**
(PNG alpha sampling; GIF via palette transparency). Extension and MIME type
whitelists are enforced for every directory; stored filenames are random.
A generated `.htaccess` inside each uploads folder disables PHP execution.

## Hidden easter egg

On the main drawing screen, enter the classic sequence
`↑ ↑ ↓ ↓ ← → ← → b a` and then press **Enter** or **Space** to open a
digital rainbow scratch-art card. Each card gets a freshly randomized
rainbow gradient (linear, radial, or conic), glowing colour blobs,
wavy foil ribbons, spiral swirls, loop rings, glitter sparkles, and a
scratchable dark coating. Drag to scratch, adjust scratch size, roll a
new rainbow, or save the result as a PNG.

## License

GPLv3 — see `LICENSE`.
