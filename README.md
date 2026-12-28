# jen-on.top

Source for [jen-on.top](https://jen-on.top) — a small self-hosted video/social
site, hand-built HTML/CSS/JS on the frontend with a Python (Flask) + MongoDB
backend behind it.

## Layout

```
guests/     pages for signed-out visitors (with their own stylesheet)
users/      pages for logged-in members (own stylesheet)
palettes/   shared color tokens
fonts/      self-hosted fonts
.htaccess   HTTPS/canonical redirects, the guest gate, cache policy
```

## How it's put together

- **Static frontend** served by Apache on an Ubuntu box at home
- **Gate:** `.htaccess` sends cookieless visitors to `guests/` — members
  get a `jen_session` cookie from the login API
- **API:** Flask on `127.0.0.1:8080`, proxied by Apache at `/api/` —
  signup with sequential user IDs (MongoDB atomic counters), scrypt
  password hashing, server-side session tokens
- **Edge:** Cloudflare (proxied DNS, Origin CA cert, always-HTTPS)

## Running locally

The frontend is plain files — open `guests/posts.html` in a browser.
The backend lives in a separate repo (Flask + MongoDB on the server).
