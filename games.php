<?php
/**
 * Game Archive API — GPLv3, original code.
 *
 * Follows the same per-user bucket convention as upload.php / Jraw:
 *   uploads/<type>/<username>:<userid>/...
 *
 * Game-specific layout:
 *   uploads/games/<username>:<userid>/<game name>/files/<original paths>
 *   uploads/games/<username>:<userid>/<game name>/thumbnail.<ext>
 *   uploads/games/<username>:<userid>/<game name>/meta.json
 *
 * Endpoints:
 *   GET  games.php?action=whoami
 *   GET  games.php?action=list
 *   GET  games.php?action=file&owner=username:uid&game=<folder>&path=<relative path>
 *   POST games.php   multipart: game, thumbnail (optional), files[], paths[]
 *                    optional target_owner + target_folder to update an existing repo
 *                    (owner or listed collaborator only)
 *   POST games.php   action=add_collaborator    owner only: game=<folder>, username=<user>
 *   POST games.php   action=remove_collaborator owner only: game=<folder>, username=<user>
 *   POST games.php   action=clear_collaborators owner only: game=<folder>
 *
 * Identity comes from the site's signed-in session (jen_session cookie),
 * validated server-side by asking the local Flask API (`/api/me`). No
 * identity is trusted from the request body. Uploaded files are stored
 * outside the PHP-executable path and delivered as attachments.
 *
 * Python source (.py) is the one executable-ish extension allowed: each
 * staged .py upload is checked against games-rce-patterns.json before
 * anything is written. Clean files are recorded in meta.json's python_scan;
 * anything matching the RCE database is rejected without storing the game.
 */
declare(strict_types=1);

@ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

require_once __DIR__ . '/games-rce-scan.php';

const GAME_ROOT = __DIR__ . '/uploads/games';
const MAX_FILES_PER_UPLOAD = 64;
const MAX_FILE_BYTES = 64 * 1024 * 1024;   // 64 MiB per game file (server PHP limits may be lower)
const MAX_THUMB_BYTES = 8 * 1024 * 1024;   // 8 MiB thumbnail
const MAX_GAME_TITLE = 80;
const SITE_API_BASES = ['http://127.0.0.1:8080', 'https://jen-on.top'];

/* ───────────────────────── response helpers ───────────────────────── */

function respond(bool $ok, array $data = []): void
{
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    $payload = $ok ? $data : array_merge($data, ['error' => $data['error'] ?? 'Unknown error']);
    echo json_encode(
        array_merge(['ok' => $ok], $payload),
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}

function fail(string $msg, int $code = 400, array $extra = []): void
{
    http_response_code($code);
    respond(false, array_merge($extra, ['error' => $msg]));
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
    // Same alphabet as upload.php / Jraw so a member's folders line up.
    return preg_replace('/[^A-Za-z0-9_-]+/', '', substr($s, 0, 32)) ?? '';
}

/**
 * Pull a username + user id out of whatever shape /api/me or /api/iframe-auth
 * returns, while making sure both values are filesystem-safe.
 */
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

/**
 * Resolve the signed-in member. The site's login is Flask + MongoDB and its
 * jen_session cookie is an opaque token, so PHP cannot read a PHP session
 * file for it. We ask the site's own API with that cookie instead. Nothing
 * supplied by the browser (user/uid form fields) is trusted here.
 */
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
                            'source'   => 'session',
                        ];
                        return $cached;
                    }
                }
                break; // API answered, but nobody is signed in for this token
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
                            'source'   => 'session',
                        ];
                        return $cached;
                    }
                }
                break;
            }
        }
    }

    $cached = ['name' => '', 'uid' => '', 'signedIn' => false, 'source' => 'none'];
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

function clean_game_title(string $raw): string
{
    $raw = str_replace("\0", '', $raw);
    $raw = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $raw) ?? '';
    $raw = preg_replace('/\s+/u', ' ', $raw) ?? '';
    $raw = trim($raw);
    if (u_len($raw) > MAX_GAME_TITLE) {
        $raw = trim(u_cut($raw, MAX_GAME_TITLE));
    }
    return $raw;
}

/** Folder name for a game: readable, collision-free, never a path traversal. */
function game_folder(string $title): string
{
    $s = preg_replace('/[^\p{L}\p{N} _.-]+/u', '', $title) ?? '';
    $s = preg_replace('/\s+/u', ' ', $s) ?? '';
    $s = preg_replace('/\.{2,}/u', '.', $s) ?? '';
    $s = trim($s, " .");
    if (u_len($s) > MAX_GAME_TITLE) {
        $s = u_cut($s, MAX_GAME_TITLE);
    }
    $s = trim($s, " .");
    while (strlen($s) > 200) {
        $s = u_cut($s, max(1, u_len($s) - 1));
        $s = trim($s, " .");
    }
    if ($s === '' || $s === '.' || $s === '..') {
        return '';
    }
    return $s;
}

function sanitize_relpath(string $raw): ?string
{
    $raw = str_replace('\\', '/', $raw);
    $raw = ltrim($raw, '/');
    if ($raw === '') {
        return null;
    }
    $parts = explode('/', $raw);
    $clean = [];
    foreach ($parts as $p) {
        if ($p === '' || $p === '.') {
            continue;
        }
        if ($p === '..' || $p[0] === '.') {
            return null; // no traversal, no dotfiles (.htaccess etc.)
        }
        $p = preg_replace('/[\x00-\x1F\x7F]+/u', '', $p) ?? '';
        $p = str_replace(['<', '>', ':', '"', '|', '?', '*'], '_', $p);
        $p = trim($p);
        if ($p === '' || $p === '.' || $p === '..') {
            return null;
        }
        if (preg_match('/\.(php\d*|phtml|phar|cgi|pl|pyw|pyc|pyo|pyd|rb|sh|bash|asp|aspx|jsp|shtml)$/i', $p)) {
            return null; // never accept server-executable file types
        }
        if (strlen($p) > 150) {
            $ext = '';
            $dot = strrpos($p, '.');
            if ($dot !== false && strlen($p) - $dot <= 16) {
                $ext = substr($p, $dot);
                $p = substr($p, 0, max(1, 150 - strlen($ext)));
            } else {
                $p = substr($p, 0, 150);
            }
            $p .= $ext;
        }
        $clean[] = $p;
        if (count($clean) > 8) {
            return null;
        }
    }
    if (!$clean) {
        return null;
    }
    $rel = implode('/', $clean);
    return strlen($rel) <= 300 ? $rel : null;
}

/* ───────────────────────── upload plumbing ───────────────────────── */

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

/** Preserve original indices so files[] and paths[] stay paired. */
function normalize_upload_array($f): array
{
    $out = [];
    if (!is_array($f) || !isset($f['name'])) {
        return $out;
    }
    if (is_array($f['name'])) {
        foreach ($f['name'] as $i => $name) {
            $out[$i] = [
                'name'     => (string)$name,
                'tmp_name' => (string)($f['tmp_name'][$i] ?? ''),
                'error'    => (int)($f['error'][$i] ?? UPLOAD_ERR_NO_FILE),
                'size'     => (int)($f['size'][$i] ?? 0),
            ];
        }
    } else {
        $out[0] = [
            'name'     => (string)$f['name'],
            'tmp_name' => (string)($f['tmp_name'] ?? ''),
            'error'    => (int)($f['error'] ?? UPLOAD_ERR_NO_FILE),
            'size'     => (int)($f['size'] ?? 0),
        ];
    }
    return $out;
}

function ensure_dir(string $path): void
{
    if (!is_dir($path)) {
        if (!@mkdir($path, 0755, true) && !is_dir($path)) {
            fail('Could not create ' . basename($path) . ' — check that Apache can write to /uploads/games.', 500);
        }
    }
}

/**
 * Belt-and-braces guard for uploads: no directory listings, no script
 * execution, no dotfiles served, and HTML-ish files always download.
 * (uploads/games/.htaccess is also committed to the repo; this recreates it.)
 */
function ensure_guard(string $dir): void
{
    $guard = $dir . '/.htaccess';
    if (is_file($guard)) {
        return;
    }
    @file_put_contents(
        $guard,
        "Options -Indexes -ExecCGI\n" .
        "<FilesMatch \"^\\.\">\n  Require all denied\n</FilesMatch>\n" .
        "<FilesMatch \"^meta\\.json$\">\n  Require all denied\n</FilesMatch>\n" .
        "<FilesMatch \"\\.(php\\d*|phtml|phar|cgi|pl|py|rb|sh|bash)$\">\n  Require all denied\n</FilesMatch>\n" .
        "<FilesMatch \"\\.(html?|xhtml|svg|js|mjs|xml)$\">\n  Header set Content-Disposition \"attachment\"\n</FilesMatch>\n"
    );
}

/* ───────────────────────── metadata + collaborators ───────────────────────── */

function load_game_meta(string $gameDir): array
{
    $path = $gameDir . '/meta.json';
    if (!is_file($path)) {
        return [];
    }
    $decoded = json_decode((string)@file_get_contents($path), true);
    return is_array($decoded) ? $decoded : [];
}

function normalize_collaborators($raw): array
{
    $out = [];
    $seen = [];
    if (!is_array($raw)) {
        return $out;
    }
    foreach ($raw as $entry) {
        $username = '';
        $addedAt = 0;
        $addedBy = '';
        if (is_string($entry)) {
            $username = $entry;
        } elseif (is_array($entry)) {
            $username = (string)($entry['username'] ?? '');
            $addedAt = (int)($entry['added_at'] ?? 0);
            $addedBy = (string)($entry['added_by'] ?? '');
        }
        $slug = user_slug(trim($username));
        if ($slug === '') {
            continue;
        }
        $key = strtolower($slug);
        if (isset($seen[$key])) {
            continue;
        }
        $seen[$key] = true;
        $out[] = [
            'username' => $slug,
            'added_at' => $addedAt,
            'added_by' => user_slug($addedBy),
        ];
        if (count($out) >= 50) {
            break;
        }
    }
    return $out;
}

function write_game_meta(string $gameDir, array $meta): bool
{
    $json = json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($json === false) {
        return false;
    }
    $path = $gameDir . '/meta.json';
    $tmp = $path . '.tmp.' . bin2hex(random_bytes(4));
    if (@file_put_contents($tmp, $json, LOCK_EX) === false) {
        return false;
    }
    @chmod($tmp, 0644);
    if (!@rename($tmp, $path)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

/** GitHub-style role for the signed-in viewer: owner, collaborator, or null. */
function game_user_role(string $owner, array $meta, array $user): ?string
{
    if (empty($user['signedIn']) || (string)($user['name'] ?? '') === '' || (string)($user['uid'] ?? '') === '') {
        return null;
    }
    if ($owner === ((string)$user['name'] . ':' . (string)$user['uid'])) {
        return 'owner';
    }
    $me = strtolower(user_slug((string)$user['name']));
    foreach (normalize_collaborators($meta['collaborators'] ?? []) as $collab) {
        if (strtolower($collab['username']) === $me) {
            return 'collaborator';
        }
    }
    return null;
}

function require_same_origin(): void
{
    $origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin === '') {
        return;
    }
    $host = strtolower((string)(parse_url($origin, PHP_URL_HOST) ?: ''));
    if ($host !== 'jen-on.top' && !preg_match('/\.jen-on\.top$/', $host) && $host !== 'localhost' && $host !== '127.0.0.1') {
        fail('Cross-origin requests are not allowed.', 403);
    }
}

/* ───────────────────────── listing ───────────────────────── */

function build_game_entry(string $ownerDir, string $gameDir): array
{
    $owner = basename($ownerDir);
    $folder = basename($gameDir);
    $ownerBits = explode(':', $owner, 2);
    $ownerName = $ownerBits[0] ?? $owner;
    $ownerId = $ownerBits[1] ?? '';

    $meta = load_game_meta($gameDir);
    $title = isset($meta['title']) && is_string($meta['title']) && trim($meta['title']) !== ''
        ? $meta['title']
        : $folder;
    $collaborators = [];
    foreach (normalize_collaborators($meta['collaborators'] ?? []) as $collab) {
        if (strcasecmp($collab['username'], $ownerName) === 0) {
            continue;
        }
        $collaborators[] = $collab['username'];
    }

    $thumb = null;
    foreach (['png', 'jpg', 'jpeg', 'webp', 'gif'] as $ext) {
        if (is_file($gameDir . '/thumbnail.' . $ext)) {
            $thumb = '/uploads/games/' . rawurlencode($owner) . '/' . rawurlencode($folder)
                . '/' . rawurlencode('thumbnail.' . $ext);
            break;
        }
    }

    $files = [];
    $filesDir = $gameDir . '/files';
    $updated = is_dir($gameDir) ? (int)@filemtime($gameDir) : 0;
    if (is_dir($filesDir)) {
        try {
            $it = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($filesDir, FilesystemIterator::SKIP_DOTS)
            );
            foreach ($it as $file) {
                if (!$file->isFile()) {
                    continue;
                }
                $real = $file->getPathname();
                $rel = str_replace('\\', '/', substr($real, strlen($filesDir) + 1));
                if ($rel === '') {
                    continue;
                }
                $name = basename($rel);
                if (strpos($rel, '/.') !== false || $name === '' || $name[0] === '.') {
                    continue;
                }
                $mt = (int)@$file->getMTime();
                if ($mt > $updated) {
                    $updated = $mt;
                }
                $files[] = [
                    'name' => $name,
                    'path' => $rel,
                    'size' => (int)@$file->getSize(),
                    'url'  => '/games.php?action=file&owner=' . rawurlencode($owner)
                        . '&game=' . rawurlencode($folder)
                        . '&path=' . rawurlencode($rel),
                ];
                if (count($files) >= 500) {
                    break;
                }
            }
        } catch (Throwable $e) {
            // unreadable folder — skip its contents
        }
    }
    usort($files, static fn(array $a, array $b): int => strcasecmp($a['path'], $b['path']));
    if (isset($meta['updated']) && is_int($meta['updated']) && $meta['updated'] > $updated) {
        $updated = $meta['updated'];
    }
    if ($updated <= 0) {
        $updated = time();
    }

    $pythonScan = null;
    if (is_array($meta['python_scan'] ?? null)) {
        $scanFiles = is_array($meta['python_scan']['files'] ?? null) ? $meta['python_scan']['files'] : [];
        $scanWarnings = 0;
        $scanExempt = 0;
        foreach ($scanFiles as $scanFile) {
            if (!is_array($scanFile)) {
                continue;
            }
            if (($scanFile['status'] ?? '') === 'exempt') {
                $scanExempt++;
            }
            if (is_array($scanFile['findings'] ?? null)) {
                $scanWarnings += count($scanFile['findings']);
            }
            if (!empty($scanFile['parse_error'])) {
                $scanWarnings++;
            }
        }
        $scanStatus = (string)($meta['python_scan']['status'] ?? 'passed');
        if ($scanWarnings > 0) {
            $scanStatus = 'warned';
        }
        $pythonScan = [
            'status'     => $scanStatus,
            'files'      => count($scanFiles),
            'warnings'   => $scanWarnings,
            'exempt'     => $scanExempt,
            'scanner'    => (string)($meta['python_scan']['scanner'] ?? 'python-ast+rce-db'),
            'db_version' => $meta['python_scan']['db_version'] ?? null,
            'scanned_at' => is_int($meta['python_scan']['scanned_at'] ?? null) ? $meta['python_scan']['scanned_at'] : null,
        ];
    }

    return [
        'owner'       => $owner,
        'owner_name'  => $ownerName,
        'owner_id'    => $ownerId,
        'folder'      => $folder,
        'title'       => $title,
        'thumbnail'   => $thumb,
        'updated'     => $updated,
        'files'       => $files,
        'file_count'  => count($files),
        'python_scan' => $pythonScan,
        'collaborators' => $collaborators,
        'collaborator_count' => count($collaborators),
    ];
}

function list_games(): array
{
    $games = [];
    $owners = @glob(GAME_ROOT . '/*', GLOB_ONLYDIR) ?: [];
    foreach ($owners as $ownerDir) {
        $owner = basename($ownerDir);
        if (!preg_match('/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/', $owner)) {
            continue;
        }
        $gameDirs = @glob($ownerDir . '/*', GLOB_ONLYDIR) ?: [];
        foreach ($gameDirs as $gameDir) {
            $folder = basename($gameDir);
            if ($folder === '' || $folder[0] === '.') {
                continue;
            }
            $games[] = build_game_entry($ownerDir, $gameDir);
            if (count($games) >= 400) {
                break 2;
            }
        }
    }
    usort($games, static function (array $a, array $b): int {
        return ($b['updated'] <=> $a['updated']) ?: strcasecmp($a['title'], $b['title']);
    });
    return array_slice($games, 0, 200);
}

/* ───────────────────────── upload ───────────────────────── */

function handle_upload(array $user): void
{
    // PHP discards $_POST/$_FILES entirely when body exceeds post_max_size.
    if (empty($_POST) && empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
        fail('Upload is larger than the server accepts (post_max_size = ' . ini_get('post_max_size') . ').', 413);
    }

    require_same_origin();

    $postedTitle = clean_game_title((string)($_POST['game'] ?? ''));
    $targetOwner = trim((string)($_POST['target_owner'] ?? ''));
    $targetFolder = trim((string)($_POST['target_folder'] ?? ''));
    $sessionOwner = $user['name'] . ':' . $user['uid'];
    $oldMeta = [];
    $role = 'owner';

    if ($targetOwner !== '' || $targetFolder !== '') {
        if ($targetOwner === '' || $targetFolder === '') {
            fail('Choose a valid game repository to update.');
        }
        if (!preg_match('/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/', $targetOwner)) {
            fail('Unknown game repository.', 404);
        }
        if ($targetFolder === '' || $targetFolder[0] === '.' || $targetFolder !== game_folder($targetFolder)) {
            fail('Unknown game repository.', 404);
        }
        $owner = $targetOwner;
        $folder = $targetFolder;
        $ownerDir = GAME_ROOT . '/' . $owner;
        $gameDir = $ownerDir . '/' . $folder;
        $filesDir = $gameDir . '/files';
        if (!is_dir($gameDir) || !is_file($gameDir . '/meta.json')) {
            fail('Unknown game repository.', 404);
        }
        $oldMeta = load_game_meta($gameDir);
        if (!$oldMeta || (isset($oldMeta['owner']) && (string)$oldMeta['owner'] !== $owner)) {
            fail('Unknown game repository.', 404);
        }
        $role = game_user_role($owner, $oldMeta, $user);
        if ($role === null) {
            fail('Only the game owner or a collaborator can update this game.', 403);
        }
        $title = isset($oldMeta['title']) && is_string($oldMeta['title']) && trim($oldMeta['title']) !== ''
            ? trim($oldMeta['title'])
            : $folder;
    } else {
        $title = $postedTitle;
        if ($title === '') {
            fail('Game name is required.');
        }
        $folder = game_folder($title);
        if ($folder === '') {
            fail('Game name needs at least one letter or number.');
        }
        $owner = $sessionOwner;
        $ownerDir = GAME_ROOT . '/' . $owner;
        $gameDir = $ownerDir . '/' . $folder;
        $filesDir = $gameDir . '/files';
        if (is_file($gameDir . '/meta.json')) {
            $oldMeta = load_game_meta($gameDir);
        }
    }

    // ── thumbnail (optional) ──
    $thumb = null;
    if (isset($_FILES['thumbnail']) && is_array($_FILES['thumbnail'])
        && ($_FILES['thumbnail']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
        $t = $_FILES['thumbnail'];
        if ($t['error'] !== UPLOAD_ERR_OK) {
            fail(upload_error_message((int)$t['error'], 'Thumbnail'));
        }
        if ((int)$t['size'] > MAX_THUMB_BYTES) {
            fail('Thumbnail exceeds the 8 MiB limit.');
        }
        if (!is_uploaded_file((string)($t['tmp_name'] ?? ''))) {
            fail('Thumbnail was not received.');
        }
        $ext = strtolower(pathinfo((string)($t['name'] ?? ''), PATHINFO_EXTENSION));
        $allowed = [
            'png'  => ['image/png', 'image/x-png'],
            'jpg'  => ['image/jpeg', 'image/pjpeg'],
            'jpeg' => ['image/jpeg', 'image/pjpeg'],
            'webp' => ['image/webp'],
            'gif'  => ['image/gif'],
        ];
        if (!isset($allowed[$ext])) {
            fail('Thumbnail must be a PNG, JPG, WebP or GIF image.');
        }
        if (class_exists('finfo')) {
            $fi = new finfo(FILEINFO_MIME_TYPE);
            $mime = (string)$fi->file($t['tmp_name']);
            if ($mime !== '' && !in_array($mime, $allowed[$ext], true)) {
                fail('Thumbnail content does not match its extension (' . $mime . ').');
            }
        }
        $info = @getimagesize($t['tmp_name']);
        if (!$info || $info[0] < 1 || $info[1] < 1) {
            fail('Thumbnail is not a readable image.');
        }
        $thumb = ['tmp_name' => $t['tmp_name'], 'ext' => $ext];
    }

    // ── game files ──
    $uploads = normalize_upload_array($_FILES['files'] ?? null);
    $paths = $_POST['paths'] ?? [];
    if (!is_array($paths)) {
        $paths = [];
    }
    $valid = [];
    foreach ($uploads as $idx => $f) {
        if ($f['error'] === UPLOAD_ERR_NO_FILE) {
            continue;
        }
        $label = 'File "' . basename($f['name']) . '"';
        if ($f['error'] !== UPLOAD_ERR_OK) {
            fail(upload_error_message((int)$f['error'], $label));
        }
        if (!is_uploaded_file($f['tmp_name'])) {
            fail($label . ' was not received.');
        }
        if ((int)$f['size'] > MAX_FILE_BYTES) {
            fail($label . ' exceeds the 64 MiB per-file limit.');
        }
        $rawPath = (isset($paths[$idx]) && is_string($paths[$idx]) && trim($paths[$idx]) !== '')
            ? $paths[$idx]
            : $f['name'];
        $rel = sanitize_relpath($rawPath);
        if ($rel === null) {
            fail('Unsafe or unsupported file path: ' . basename($rawPath));
        }
        $valid[] = ['rel' => $rel, 'tmp' => $f['tmp_name']];
        if (count($valid) > MAX_FILES_PER_UPLOAD) {
            fail('Too many files in one upload (max ' . MAX_FILES_PER_UPLOAD . ').');
        }
    }

    if (count($valid) === 0) {
        $existing = is_dir($filesDir) ? build_game_entry($ownerDir, $gameDir) : null;
        if ($thumb === null || !$existing || $existing['file_count'] === 0) {
            fail('Choose at least one game file to upload.');
        }
    }

    // ── staged Python RCE scan (before any file is moved into the archive) ──
    // Heuristic code-similarity matches are warnings (the game still uploads
    // and the flagged lines are recorded in meta.json). Known exploit payload
    // signatures (block_rule_ids) and unreadable/unscannable files fail closed.
    // The SSH-managed exemption is owner-only (uid 1) and temporary (~5 min).
    $scannedPython = [];
    $scanWarnings = [];
    $exemptPython = 0;
    $exemptions = game_rce_load_exemptions();
    $clientIp = game_rce_client_ip();
    $compactFindings = static function (array $findings): array {
        $out = [];
        foreach ($findings as $finding) {
            if (!is_array($finding)) {
                continue;
            }
            $out[] = [
                'rule_id'  => (string)($finding['rule_id'] ?? 'PY-RCE'),
                'title'    => (string)($finding['title'] ?? 'suspicious pattern'),
                'severity' => (string)($finding['severity'] ?? 'high'),
                'line'     => max(1, (int)($finding['line'] ?? 1)),
                'excerpt'  => (string)($finding['excerpt'] ?? ''),
            ];
            if (count($out) >= 30) {
                break;
            }
        }
        return $out;
    };
    $baseEvent = [
        'ts'   => time(),
        'ip'   => $clientIp,
        'uid'  => (string)$user['uid'],
        'user' => (string)$user['name'],
        'game' => $title,
        'repo' => $owner . '/' . $folder,
        'role' => $role,
    ];

    foreach ($valid as $item) {
        if (strtolower(pathinfo($item['rel'], PATHINFO_EXTENSION)) !== 'py') {
            continue;
        }
        $hash = @hash_file('sha256', $item['tmp']);
        $hash = is_string($hash) ? $hash : '';
        $exemptReason = game_rce_exemption_reason(
            $exemptions,
            (string)$user['uid'],
            (string)$user['name'],
            $clientIp,
            $hash
        );
        if ($exemptReason !== '') {
            $exemptPython++;
            $scannedPython[] = [
                'path'          => $item['rel'],
                'sha256'        => $hash,
                'status'        => 'exempt',
                'exempt_reason' => $exemptReason,
                'scanner'       => 'exemption',
                'db_version'    => null,
                'rules_checked' => 0,
                'findings'      => [],
                'parse_error'   => '',
            ];
            game_rce_log_event($baseEvent + [
                'path'          => $item['rel'],
                'sha256'        => $hash,
                'status'        => 'exempt',
                'exempt_reason' => $exemptReason,
                'findings'      => [],
                'warned'        => [],
                'blocked'       => [],
                'parse_error'   => false,
            ]);
            continue;
        }

        $scan = game_python_scan_upload($item['tmp']);
        if (empty($scan['ok'])) {
            game_rce_log_event($baseEvent + [
                'path'          => $item['rel'],
                'sha256'        => $hash,
                'status'        => 'error',
                'scanner_error' => (string)($scan['error'] ?? 'scanner failed'),
                'findings'      => [],
                'warned'        => [],
                'blocked'       => [],
                'parse_error'   => false,
            ]);
            fail(game_python_scan_failure_message($scan, $item['rel']), 422, ['scan' => $scan]);
        }

        $warnedFindings = [];
        $warnedIds = [];
        $blockedIds = [];
        foreach (($scan['findings'] ?? []) as $finding) {
            if (!is_array($finding)) {
                continue;
            }
            $rid = (string)($finding['rule_id'] ?? 'PY-RCE');
            if (game_python_scan_is_blocked_finding($scan, $finding)) {
                $blockedIds[] = $rid;
                continue;
            }
            $warnedIds[] = $rid;
            $warnedFindings[] = [
                'rule_id'  => $rid,
                'title'    => (string)($finding['title'] ?? 'suspicious pattern'),
                'severity' => (string)($finding['severity'] ?? 'high'),
                'cwe'      => (string)($finding['cwe'] ?? ''),
                'line'     => max(1, (int)($finding['line'] ?? 1)),
                'excerpt'  => (string)($finding['excerpt'] ?? ''),
            ];
        }

        if ($blockedIds) {
            game_rce_log_event($baseEvent + [
                'path'        => $item['rel'],
                'sha256'      => $hash,
                'status'      => 'blocked',
                'findings'    => $compactFindings($scan['findings'] ?? []),
                'warned'      => $warnedIds,
                'blocked'     => $blockedIds,
                'parse_error' => !empty($scan['parse_error']),
            ]);
            fail(game_python_scan_block_message($scan, $item['rel']), 422, ['scan' => $scan]);
        }

        foreach (game_python_scan_warning_messages($scan, $item['rel']) as $warning) {
            $scanWarnings[] = $warning;
        }
        $hasWarning = count($warnedFindings) > 0 || !empty($scan['parse_error']);
        $scannedPython[] = [
            'path'          => $item['rel'],
            'sha256'        => $hash,
            'status'        => $hasWarning ? 'warned' : 'passed',
            'scanner'       => (string)$scan['scanner'],
            'db_version'    => $scan['db_version'],
            'rules_checked' => (int)$scan['rules_checked'],
            'findings'      => $warnedFindings,
            'parse_error'   => (string)($scan['parse_error'] ?? ''),
        ];
        game_rce_log_event($baseEvent + [
            'path'             => $item['rel'],
            'sha256'           => $hash,
            'status'           => $hasWarning ? 'warned' : 'clean',
            'findings'         => $compactFindings($warnedFindings),
            'warned'           => $warnedIds,
            'blocked'          => [],
            'parse_error'      => !empty($scan['parse_error']),
            'parse_error_text' => (string)($scan['parse_error'] ?? ''),
        ]);
    }

    // ── write ──
    ensure_dir(GAME_ROOT);
    ensure_dir($ownerDir);
    ensure_dir($gameDir);
    ensure_dir($filesDir);
    ensure_guard(GAME_ROOT);
    ensure_guard($gameDir);

    if ($thumb !== null) {
        foreach (glob($gameDir . '/thumbnail.*') ?: [] as $old) {
            if (is_file($old)) {
                @unlink($old);
            }
        }
        $dest = $gameDir . '/thumbnail.' . $thumb['ext'];
        if (!@move_uploaded_file($thumb['tmp_name'], $dest)) {
            fail('Server could not store the thumbnail — check permissions on /uploads/games.', 500);
        }
        @chmod($dest, 0644);
    }

    foreach ($valid as $item) {
        $dest = $filesDir . '/' . $item['rel'];
        $dir = dirname($dest);
        if ($dir !== $filesDir) {
            ensure_dir($dir);
        }
        if (!@move_uploaded_file($item['tmp'], $dest)) {
            fail('Server could not store ' . $item['rel'] . ' — check permissions on /uploads/games.', 500);
        }
        @chmod($dest, 0644);
    }

    $metaPath = $gameDir . '/meta.json';
    $now = time();
    $meta = [
        'title'   => $title,
        'folder'  => $folder,
        'owner'   => $owner,
        'created' => (is_array($oldMeta) && isset($oldMeta['created']) && is_int($oldMeta['created'])) ? $oldMeta['created'] : $now,
        'updated' => $now,
    ];
    $existingCollaborators = normalize_collaborators($oldMeta['collaborators'] ?? []);
    if ($existingCollaborators) {
        $meta['collaborators'] = $existingCollaborators;
    }
    if ($scannedPython || (is_array($oldMeta) && is_array($oldMeta['python_scan'] ?? null))) {
        $scanFiles = [];
        if (is_array($oldMeta) && is_array($oldMeta['python_scan']['files'] ?? null)) {
            foreach ($oldMeta['python_scan']['files'] as $oldScan) {
                if (is_array($oldScan) && is_string($oldScan['path'] ?? null) && $oldScan['path'] !== '') {
                    $scanFiles[$oldScan['path']] = $oldScan;
                }
            }
        }
        foreach ($scannedPython as $newScan) {
            $scanFiles[$newScan['path']] = $newScan;
        }
        $latestScan = $scannedPython ? $scannedPython[count($scannedPython) - 1] : null;
        $anyWarned = false;
        $warningCount = 0;
        foreach ($scanFiles as $scanFile) {
            if (!is_array($scanFile)) {
                continue;
            }
            if (($scanFile['status'] ?? '') === 'warned' || !empty($scanFile['parse_error'])) {
                $anyWarned = true;
            }
            if (is_array($scanFile['findings'] ?? null)) {
                $warningCount += count($scanFile['findings']);
            }
            if (!empty($scanFile['parse_error'])) {
                $warningCount++;
            }
        }
        if ($warningCount > 0) {
            $anyWarned = true;
        }
        $meta['python_scan'] = [
            'status'     => $anyWarned ? 'warned' : 'passed',
            'warnings'   => $warningCount,
            'scanner'    => $latestScan ? $latestScan['scanner'] : (string)($oldMeta['python_scan']['scanner'] ?? 'python-ast+rce-db'),
            'db_version' => $latestScan ? $latestScan['db_version'] : ($oldMeta['python_scan']['db_version'] ?? null),
            'scanned_at' => $now,
            'files'      => array_values($scanFiles),
        ];
    }
    @write_game_meta($gameDir, $meta);

    $response = [
        'game' => build_game_entry($ownerDir, $gameDir),
        'user' => $user['name'],
        'uid'  => $user['uid'],
    ];
    if ($scannedPython) {
        $response['scanned_python'] = count($scannedPython);
    }
    if ($exemptPython > 0) {
        $response['exempt_python'] = $exemptPython;
    }
    if ($scanWarnings) {
        $response['warnings'] = $scanWarnings;
    }
    respond(true, $response);
}

/* ───────────────────────── secure download ───────────────────────── */

function send_file(string $owner, string $game, string $rel): void
{
    if (!preg_match('/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/', $owner)) {
        fail('Unknown game.', 404);
    }
    if ($game === '' || $game === '.' || $game === '..' || strpbrk($game, "/\\\0") !== false || $game !== game_folder($game)) {
        fail('Unknown game.', 404);
    }
    $safeRel = sanitize_relpath($rel);
    if ($safeRel === null || $safeRel !== $rel) {
        fail('Unknown file.', 404);
    }

    $base = realpath(GAME_ROOT . '/' . $owner . '/' . $game . '/files');
    if ($base === false || !is_dir($base)) {
        fail('Unknown file.', 404);
    }
    $full = realpath($base . '/' . $safeRel);
    if ($full === false || !is_file($full)) {
        fail('Unknown file.', 404);
    }
    $prefix = rtrim($base, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
    if (strpos($full, $prefix) !== 0) {
        fail('Unknown file.', 404);
    }

    $baseName = basename($full);
    $ascii = preg_replace('/[^\x20-\x7E]/', '_', $baseName) ?? 'download';
    $ascii = str_replace(['"', '\\', "\r", "\n"], '_', $ascii);
    if (!headers_sent()) {
        header('Content-Type: application/octet-stream');
        header('Content-Length: ' . (string)filesize($full));
        header('Content-Disposition: attachment; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($baseName));
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: private, max-age=0, must-revalidate');
    }
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    readfile($full);
    exit;
}

/* ───────────────────────── collaborators (owner-managed) ───────────────────────── */

function handle_collaborator_action(string $action, array $user): void
{
    require_same_origin();
    $owner = $user['name'] . ':' . $user['uid'];
    $folder = trim((string)($_POST['game'] ?? ''));
    if ($folder === '' || $folder[0] === '.' || $folder !== game_folder($folder)) {
        fail('Unknown game repository.', 404);
    }
    $ownerDir = GAME_ROOT . '/' . $owner;
    $gameDir = $ownerDir . '/' . $folder;
    if (!is_dir($gameDir) || !is_file($gameDir . '/meta.json')) {
        fail('Unknown game repository.', 404);
    }
    $meta = load_game_meta($gameDir);
    if (!$meta) {
        fail('Game metadata is missing or unreadable.', 500);
    }
    if (isset($meta['owner']) && (string)$meta['owner'] !== $owner) {
        fail('Only the game owner can manage collaborators.', 403);
    }
    $collabs = normalize_collaborators($meta['collaborators'] ?? []);

    if ($action === 'add_collaborator') {
        $username = user_slug(trim((string)($_POST['username'] ?? '')));
        if (strlen($username) < 2) {
            fail('Enter a valid collaborator username.');
        }
        if (strcasecmp($username, (string)$user['name']) === 0) {
            fail('You already own this game.');
        }
        $exists = false;
        foreach ($collabs as $collab) {
            if (strcasecmp($collab['username'], $username) === 0) {
                $exists = true;
                break;
            }
        }
        if (!$exists) {
            if (count($collabs) >= 50) {
                fail('This game already has the maximum of 50 collaborators.');
            }
            $collabs[] = [
                'username' => $username,
                'added_at' => time(),
                'added_by' => (string)$user['name'],
            ];
            $meta['collaborators'] = $collabs;
            if (!write_game_meta($gameDir, $meta)) {
                fail('Could not update game metadata — check permissions on /uploads/games.', 500);
            }
        }
        respond(true, [
            'game'    => build_game_entry($ownerDir, $gameDir),
            'message' => $exists ? '@' . $username . ' is already a collaborator.' : 'Added @' . $username . ' as a collaborator.',
        ]);
    }

    if ($action === 'remove_collaborator') {
        $username = user_slug(trim((string)($_POST['username'] ?? '')));
        if ($username === '') {
            fail('Enter the collaborator username to remove.');
        }
        $kept = [];
        $removed = false;
        foreach ($collabs as $collab) {
            if (strcasecmp($collab['username'], $username) === 0) {
                $removed = true;
                continue;
            }
            $kept[] = $collab;
        }
        if (!$removed) {
            fail('That user is not a collaborator on this game.', 404);
        }
        if ($kept) {
            $meta['collaborators'] = $kept;
        } else {
            unset($meta['collaborators']);
        }
        if (!write_game_meta($gameDir, $meta)) {
            fail('Could not update game metadata — check permissions on /uploads/games.', 500);
        }
        respond(true, [
            'game'    => build_game_entry($ownerDir, $gameDir),
            'message' => 'Removed @' . $username . ' from collaborators.',
        ]);
    }

    if ($action === 'clear_collaborators') {
        unset($meta['collaborators']);
        if (!write_game_meta($gameDir, $meta)) {
            fail('Could not update game metadata — check permissions on /uploads/games.', 500);
        }
        respond(true, [
            'game'    => build_game_entry($ownerDir, $gameDir),
            'message' => 'Cleared all collaborators. You are the only editor again.',
        ]);
    }

    fail('Unknown collaborator action.', 404);
}

/* ───────────────────────── dispatch ───────────────────────── */

$action = (string)($_GET['action'] ?? $_POST['action'] ?? '');

if (in_array($action, ['add_collaborator', 'remove_collaborator', 'clear_collaborators'], true)) {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        fail('POST required to manage collaborators.', 405);
    }
    $u = resolve_user();
    if (!$u['signedIn']) {
        fail('You must be signed in to manage collaborators.', 401);
    }
    handle_collaborator_action($action, $u);
}

if ($action === 'whoami') {
    $u = resolve_user();
    respond(true, [
        'signedIn' => $u['signedIn'],
        'user'     => $u['signedIn'] ? $u['name'] : null,
        'uid'      => $u['signedIn'] ? $u['uid'] : null,
    ]);
}

if ($action === 'list') {
    respond(true, ['games' => list_games()]);
}

if ($action === 'file') {
    send_file(
        (string)($_GET['owner'] ?? ''),
        (string)($_GET['game'] ?? ''),
        (string)($_GET['path'] ?? '')
    );
}

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $u = resolve_user();
    if (!$u['signedIn']) {
        fail('You must be signed in to upload a game.', 401);
    }
    handle_upload($u);
}

fail('Unknown action.', 404);
