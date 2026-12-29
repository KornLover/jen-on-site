# Jraw — draw for your book

A standalone, dependency-free drawing web app (GPLv3). Layers with blend modes,
pressure-aware brushes (real stylus pressure or velocity simulation), soft
airbrush, smudge blender, eraser, eyedropper, symmetry painting, undo/redo,
PNG export and 512×512 sticker export. All code is original — nothing is
copied from Krita or any other project.

## Run

Serve the folder with PHP (only needed for uploads/library):

```
php -S localhost:8080
```

or open `index.html` directly — drawing works without PHP; upload and the
Library just show a hint instead.

## Deploy (draw.jen-on.top)

1. Point the `draw.jen-on.top` subdomain's document root at this folder
   (or copy its contents there).
2. Make sure `uploads/drawings` and `uploads/stickers` are writable by PHP.
3. That's it. `upload.php` creates the directories and a `.htaccess` guard
   that disables PHP execution inside `/uploads` on first run.

## Embed protocol (used by ScribeVG)

Load `index.html?embed=1` inside an iframe; a **Send to page** button appears
that posts the flattened PNG to the parent:

```js
window.parent.postMessage({ type: 'jraw:png', dataUrl: 'data:image/png;…' }, '*')
```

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

## License

GPLv3 — see `LICENSE`.
