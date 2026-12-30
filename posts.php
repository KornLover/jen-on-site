<?php
/**
 * Posts API — GPLv3, original code.
 *
 * Same per-user bucket convention as upload.php / Jraw:
 *   uploads/posts/<username>:<userid>/
 *     <random>.json   — { text, created, updated, image? }
 *     <random>.<ext>  — optional attached image
 *
 * Endpoints:
 *   GET  posts.php?action=whoami
 *   GET  posts.php?action=list
 *   GET  posts.php?action=image&owner=username:uid&file=<random>.<ext>
 *   POST posts.php                  multipart: text, image (optional)
 *   POST posts.php?action=delete    form field: id
 *
 * Identity comes from the site's signed-in session (jen_session cookie),
 * validated server-side by asking the local Flask API (`/api/me`). No
 * identity is trusted from the request body. Stored filenames are random
 * so nothing user-supplied ever touches the filesystem path.
 */
declare(strict_types=1);

@ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Cross-Origin-Resource-Policy: same-origin');

const POST_ROOT = __DIR__ . '/uploads/posts';
const MAX_POST_CHARS = 4000;
const MAX_POST_BYTES = 8 * 1024 * 1024;   // 8 MiB image attachment (same as upload.php)
const MAX_LISTED_POSTS = 100;
const SITE_API_BASES = ['http://127.0.0.1:8080', 'https://jen-on.top'];

/* ───────────────────────── response helpers ───────────────────────── */

function respond(bool $ok, array $data = []): void
{
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode(
        array_merge(['ok' => $ok], $ok ? $data : ['error' => $data['error'] ?? 'Unknown error']),
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}

function fail(string $msg, int $code = 400): void
{
    http_response_code($code);
    respond(false, ['error' => $msg]);
}

/* ───────────────────────── small HTTP client (PHP -> site API) ───────────────────────── */

function http_request(string $method, string $url, array $headers = [], ?string $body = null): array
{
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CUSTOMREQUEST  => $method,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT        => 4,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
        ]);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        return [$code, is_string($resp) ? $resp : ''];
    }

    $opts = [
        'http' => [
            'method'          => $method,
            'header'          => implode("\r\n", $headers),
            'timeout'         => 4,
            'ignore_errors'   => true,
            'follow_location' => 0,
        ],
    ];
    if ($body !== null) {
        $opts['http']['content'] = $body;
    }
    $resp = @file_get_contents($url, false, stream_context_create($opts));
    $code = 0;
    if (isset($http_response_header) && is_array($http_response_header)) {
        foreach ($http_response_header as $h) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $h, $m)) {
                $code = (int)$m[1];
            }
        }
    }
    return [$code, is_string($resp) ? $resp : ''];
}

/* ───────────────────────── identity ───────────────────────── */

function user_slug(string $s): string
{
    return preg_replace('/[^A-Za-z0-9_-]+/', '', substr($s, 0, 32)) ?? '';
}

function extract_identity($data): array
{
    $username = '';
    $fallback = '';
    $uid = '';

    $walk = function ($node) use (&$walk, &$username, &$fallback, &$uid): void {
        if (!is_array($node)) {
            return;
        }
        foreach ($node as $k => $v) {
            $lk = strtolower((string)$k);
            if (is_string($v) || is_int($v)) {
                $sv = (string)$v;
                if ($username === '' && in_array($lk, ['username', 'user_name', 'login'], true)) {
                    $slug = user_slug($sv);
                    if ($slug !== '') {
                        $username = $slug;
                    }
                } elseif ($fallback === '' && in_array($lk, ['name', 'user'], true)) {
                    $slug = user_slug($sv);
                    if ($slug !== '') {
                        $fallback = $slug;
                    }
                }
                if ($uid === '' && in_array($lk, ['user_id', 'userid', 'uid', 'id', '_id'], true)) {
                    $slug = user_slug($sv);
                    if ($slug !== '') {
                        $uid = $slug;
                    }
                }
            } elseif (is_array($v)) {
                $walk($v);
            }
        }
    };
    $walk($data);
    if ($username === '') {
        $username = $fallback;
    }
    return ['name' => $username, 'uid' => $uid];
}

function resolve_user(): array
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }

    $token = $_COOKIE['jen_session'] ?? '';
    if (is_string($token) && $token !== '' && preg_match('/^[A-Za-z0-9_\-\.=%+\/]{8,512}$/', $token)) {
        foreach (SITE_API_BASES as $base) {
            $base = rtrim($base, '/');
            [$code, $body] = http_request('GET', $base . '/api/me', [
                'Accept: application/json',
                'Cookie: jen_session=' . $token,
            ]);
            if ($code === 200) {
                $j = json_decode($body, true);
                if (is_array($j)) {
                    $id = extract_identity($j);
                    if ($id['name'] !== '') {
                        $cached = [
                            'name'     => $id['name'],
                            'uid'      => $id['uid'] !== '' ? $id['uid'] : '0',
                            'signedIn' => true,
                        ];
                        return $cached;
                    }
                }
                break;
            }
        }

        // Fallback: RocketChat's iframe-auth handshake uses the same token.
        foreach (SITE_API_BASES as $base) {
            $base = rtrim($base, '/');
            [$code, $body] = http_request(
                'POST',
                $base . '/api/iframe-auth',
                [
                    'Accept: application/json',
                    'Content-Type: application/x-www-form-urlencoded',
                    'Cookie: jen_session=' . $token,
                ],
                http_build_query(['token' => $token])
            );
            if ($code === 200) {
                $j = json_decode($body, true);
                if (is_array($j)) {
                    $id = extract_identity($j);
                    if ($id['name'] !== '') {
                        $cached = [
                            'name'     => $id['name'],
                            'uid'      => $id['uid'] !== '' ? $id['uid'] : '0',
                            'signedIn' => true,
                        ];
                        return $cached;
                    }
                }
                break;
            }
        }
    }

    $cached = ['name' => '', 'uid' => '', 'signedIn' => false];
    return $cached;
}

/* ───────────────────────── sanitizers ───────────────────────── */

function u_len(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
}

function u_cut(string $s, int $n): string
{
    return function_exists('mb_substr') ? mb_substr($s, 0, $n, 'UTF-8') : substr($s, 0, $n);
}

function clean_post_text(string $raw): string
{
    $raw = str_replace("\0", '', $raw);
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    // keep newlines and tabs, drop other control chars
    $raw = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/u', '', $raw) ?? '';
    $raw = preg_replace('/\n{4,}/', "\n\n\n", $raw) ?? '';
    $raw = trim($raw);
    if (u_len($raw) > MAX_POST_CHARS) {
        $raw = rtrim(u_cut($raw, MAX_POST_CHARS));
    }
    return $raw;
}

function valid_owner(string $owner): bool
{
    return (bool)preg_match('/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/', $owner);
}

function valid_post_file(string $name): bool
{
    return (bool)preg_match('/^[a-f0-9]{16}\.json$/', $name);
}

function valid_image_file(string $name): bool
{
    return (bool)preg_match('/^[a-f0-9]{16}\.(png|jpg|jpeg|webp|gif)$/', $name);
}

function ensure_dir(string $path): void
{
    if (!is_dir($path)) {
        if (!@mkdir($path, 0755, true) && !is_dir($path)) {
            fail('Could not create ' . basename($path) . ' — check that Apache can write to /uploads/posts.', 500);
        }
    }
    $guard = $path . '/.htaccess';
    $guardBody = "# Post uploads are private to posts.php — never served directly over HTTP.\n"
        . "Options -Indexes -ExecCGI\nRequire all denied\n";
    if (!is_file($guard) || trim((string)@file_get_contents($guard)) !== trim($guardBody)) {
        @file_put_contents($guard, $guardBody);
    }
}

function upload_error_message(int $code, string $label): string
{
    switch ($code) {
        case UPLOAD_ERR_INI_SIZE:
            return $label . ' is larger than the server allows (upload_max_filesize = ' . ini_get('upload_max_filesize') . ').';
        case UPLOAD_ERR_FORM_SIZE:
            return $label . ' is larger than the form allows.';
        case UPLOAD_ERR_PARTIAL:
            return $label . ' was only partially uploaded.';
        case UPLOAD_ERR_NO_FILE:
            return 'No file was uploaded.';
        case UPLOAD_ERR_NO_TMP_DIR:
            return 'Server has no temporary upload directory.';
        case UPLOAD_ERR_CANT_WRITE:
            return 'Server could not write the uploaded file to disk.';
        case UPLOAD_ERR_EXTENSION:
            return 'A PHP extension stopped the upload.';
        default:
            return $label . ' failed to upload (error ' . $code . ').';
    }
}

/* ───────────────────────── listing ───────────────────────── */

function build_post_entry(string $owner, string $jsonFile): ?array
{
    if (!valid_owner($owner) || !valid_post_file($jsonFile)) {
        return null;
    }
    $ownerDir = POST_ROOT . '/' . $owner;
    $full = $ownerDir . '/' . $jsonFile;
    if (!is_file($full)) {
        return null;
    }
    $meta = json_decode((string)@file_get_contents($full), true);
    if (!is_array($meta)) {
        return null;
    }
    $id = substr($jsonFile, 0, -5); // random 16-hex stem
    $bits = explode(':', $owner, 2);
    $text = isset($meta['text']) && is_string($meta['text']) ? $meta['text'] : '';
    $imageFile = isset($meta['image']) && is_string($meta['image']) && valid_image_file($meta['image'])
        ? $meta['image'] : null;
    $imageUrl = null;
    if ($imageFile !== null && is_file($ownerDir . '/' . $imageFile)) {
        $imageUrl = '/posts.php?action=image&owner=' . rawurlencode($owner)
            . '&file=' . rawurlencode($imageFile);
    }
    $mtime = (int)@filemtime($full);
    return [
        'id'         => $id,
        'owner'      => $owner,
        'owner_name' => $bits[0] ?? $owner,
        'owner_id'   => $bits[1] ?? '',
        'text'       => $text,
        'image'      => $imageUrl,
        'created'    => isset($meta['created']) && is_int($meta['created']) ? $meta['created'] : $mtime,
        'updated'    => isset($meta['updated']) && is_int($meta['updated']) ? $meta['updated'] : $mtime,
    ];
}

function list_posts(): array
{
    $posts = [];
    $owners = @glob(POST_ROOT . '/*', GLOB_ONLYDIR) ?: [];
    foreach ($owners as $ownerDir) {
        $owner = basename($ownerDir);
        if (!valid_owner($owner)) {
            continue;
        }
        $jsonFiles = @glob($ownerDir . '/*.json') ?: [];
        foreach ($jsonFiles as $jsonPath) {
            $entry = build_post_entry($owner, basename($jsonPath));
            if ($entry !== null) {
                $posts[] = $entry;
            }
        }
    }
    usort($posts, static function (array $a, array $b): int {
        return ($b['created'] <=> $a['created']) ?: strcmp($b['id'], $a['id']);
    });
    return array_slice($posts, 0, MAX_LISTED_POSTS);
}

/* ───────────────────────── create / delete ───────────────────────── */

function handle_create(array $user): void
{
    if (empty($_POST) && empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
        fail('Post is larger than the server accepts (post_max_size = ' . ini_get('post_max_size') . ').', 413);
    }

    $origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '') {
        $host = strtolower((string)(parse_url($origin, PHP_URL_HOST) ?: ''));
        if ($host !== 'jen-on.top' && !preg_match('/\.jen-on\.top$/', $host) && $host !== 'localhost' && $host !== '127.0.0.1') {
            fail('Cross-origin posts are not allowed.', 403);
        }
    }

    $text = clean_post_text((string)($_POST['text'] ?? ''));

    $image = null;
    if (isset($_FILES['image']) && is_array($_FILES['image'])
        && ($_FILES['image']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
        $img = $_FILES['image'];
        if ($img['error'] !== UPLOAD_ERR_OK) {
            fail(upload_error_message((int)$img['error'], 'Image'));
        }
        if ((int)$img['size'] > MAX_POST_BYTES) {
            fail('Image exceeds the 8 MiB limit.');
        }
        if (!is_uploaded_file((string)($img['tmp_name'] ?? ''))) {
            fail('Image was not received.');
        }
        $ext = strtolower(pathinfo((string)($img['name'] ?? ''), PATHINFO_EXTENSION));
        $allowed = [
            'png'  => ['image/png', 'image/x-png'],
            'jpg'  => ['image/jpeg', 'image/pjpeg'],
            'jpeg' => ['image/jpeg', 'image/pjpeg'],
            'webp' => ['image/webp'],
            'gif'  => ['image/gif'],
        ];
        if (!isset($allowed[$ext])) {
            fail('Image must be a PNG, JPG, WebP or GIF.');
        }
        if (class_exists('finfo')) {
            $fi = new finfo(FILEINFO_MIME_TYPE);
            $mime = (string)$fi->file($img['tmp_name']);
            if ($mime !== '' && !in_array($mime, $allowed[$ext], true)) {
                fail('Image content does not match its extension (' . $mime . ').');
            }
        }
        $info = @getimagesize($img['tmp_name']);
        if (!$info || $info[0] < 1 || $info[1] < 1) {
            fail('Image is not a readable picture.');
        }
        $image = ['tmp_name' => $img['tmp_name'], 'ext' => $ext];
    }

    if ($text === '' && $image === null) {
        fail('Write something or attach an image.');
    }

    $owner = $user['name'] . ':' . $user['uid'];
    $ownerDir = POST_ROOT . '/' . $owner;
    ensure_dir(POST_ROOT);
    ensure_dir($ownerDir);

    $imageName = null;
    if ($image !== null) {
        $imageName = bin2hex(random_bytes(8)) . '.' . $image['ext'];
        $dest = $ownerDir . '/' . $imageName;
        if (!@move_uploaded_file($image['tmp_name'], $dest)) {
            fail('Server could not store the image — check permissions on /uploads/posts.', 500);
        }
        @chmod($dest, 0644);
    }

    $id = bin2hex(random_bytes(8));
    $now = time();
    $meta = [
        'text'    => $text,
        'image'   => $imageName,
        'created' => $now,
        'updated' => $now,
    ];
    if (!@file_put_contents($ownerDir . '/' . $id . '.json', json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT))) {
        fail('Server could not save the post — check permissions on /uploads/posts.', 500);
    }
    @chmod($ownerDir . '/' . $id . '.json', 0644);

    respond(true, [
        'post' => build_post_entry($owner, $id . '.json'),
        'user' => $user['name'],
        'uid'  => $user['uid'],
    ]);
}

function handle_delete(array $user): void
{
    $id = (string)($_POST['id'] ?? '');
    if (!preg_match('/^[a-f0-9]{16}$/', $id)) {
        fail('Unknown post.', 404);
    }
    $owner = $user['name'] . ':' . $user['uid'];
    $ownerDir = POST_ROOT . '/' . $owner;
    $jsonPath = $ownerDir . '/' . $id . '.json';
    if (!is_file($jsonPath)) {
        fail('Post not found.', 404);
    }
    $meta = json_decode((string)@file_get_contents($jsonPath), true);
    $imageFile = is_array($meta) && isset($meta['image']) && is_string($meta['image']) && valid_image_file($meta['image'])
        ? $meta['image'] : null;
    @unlink($jsonPath);
    if ($imageFile !== null && is_file($ownerDir . '/' . $imageFile)) {
        @unlink($ownerDir . '/' . $imageFile);
    }
    respond(true, ['deleted' => $id]);
}

/* ───────────────────────── image delivery ───────────────────────── */

function send_image(string $owner, string $file): void
{
    if (!valid_owner($owner) || !valid_image_file($file)) {
        fail('Unknown image.', 404);
    }
    $ownerDir = realpath(POST_ROOT . '/' . $owner);
    if ($ownerDir === false || !is_dir($ownerDir)) {
        fail('Unknown image.', 404);
    }
    $full = realpath($ownerDir . '/' . $file);
    if ($full === false || !is_file($full)
        || strpos($full, rtrim($ownerDir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR) !== 0) {
        fail('Unknown image.', 404);
    }
    $ext = strtolower(pathinfo($full, PATHINFO_EXTENSION));
    $types = [
        'png'  => 'image/png',
        'jpg'  => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'webp' => 'image/webp',
        'gif'  => 'image/gif',
    ];
    if (!isset($types[$ext])) {
        fail('Unknown image.', 404);
    }
    if (!headers_sent()) {
        header('Content-Type: ' . $types[$ext]);
        header('Content-Length: ' . (string)filesize($full));
        header('Content-Disposition: inline');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: private, max-age=300');
    }
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    readfile($full);
    exit;
}

/* ───────────────────────── dispatch ───────────────────────── */

$action = (string)($_GET['action'] ?? $_POST['action'] ?? '');

if ($action === 'whoami') {
    $u = resolve_user();
    respond(true, [
        'signedIn' => $u['signedIn'],
        'user'     => $u['signedIn'] ? $u['name'] : null,
        'uid'      => $u['signedIn'] ? $u['uid'] : null,
    ]);
}

if ($action === 'list') {
    respond(true, ['posts' => list_posts()]);
}

if ($action === 'image') {
    send_image(
        (string)($_GET['owner'] ?? ''),
        (string)($_GET['file'] ?? '')
    );
}

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $u = resolve_user();
    if (!$u['signedIn']) {
        fail('You must be signed in to post.', 401);
    }
    if ($action === 'delete') {
        handle_delete($u);
    }
    handle_create($u);
}

fail('Unknown action.', 404);
