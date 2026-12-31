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
 *   GET  posts.php?action=categories
 *   POST posts.php                  multipart: text, category, image (optional)
 *   POST posts.php?action=delete    form field: id
 *   POST posts.php?action=update    multipart: id, text, subcategory?, image?, remove_image?
 *   POST posts.php?action=category  form field: name (instant for uid 1; else proposal)
 *   POST posts.php?action=vote-category  form fields: id, vote=yes|no
 *   POST posts.php?action=subcategory  form field: name (Drawing Board subcategories)
 *   POST posts.php?action=vote-subcategory  form fields: id, vote=yes|no
 *
 * Post categories live in uploads/posts/categories.json:
 *   official: [name, ...]
 *   pending:  [{ id, name, by, by_uid, created, votes: {uid: yes|no} }]
 * Any signed-in user can propose a category on the vote-creation board;
 * other signed-in users like/dislike (yes/no) it and it becomes official
 * once yes votes outnumber no votes (at least one yes). The site owner
 * (uid 1) adds categories instantly and their yes vote officializes a
 * proposal immediately.
 *
 * "Drawing Board" is a permanent major category. Its subcategories live
 * in the same categories.json under subcategories["drawing board"] and
 * follow the same proposal/vote/officialize rules. Posts can carry an
 * optional subcategory when posted in Drawing Board, and authors can
 * update their own posts (text, image replacement/removal, subcategory).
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
const CATEGORY_FILE = POST_ROOT . '/categories.json';
const DEFAULT_OFFICIAL_CATEGORIES = ['General', 'Drawing Board'];
const VOTE_BOARD_CATEGORY = 'vote-creation';
const DRAWING_BOARD_CATEGORY = 'Drawing Board';
const MAX_CATEGORY_NAME = 40;
const MAX_PENDING_CATEGORIES = 50;
const MAX_PENDING_SUBCATEGORIES = 50;
const OWNER_UID = '1';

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

function clean_category_name(string $raw): string
{
    $raw = str_replace("\0", '', $raw);
    $raw = preg_replace('/[\x00-\x1F\x7F]+/u', '', $raw) ?? '';
    $raw = preg_replace('/\s+/u', ' ', $raw) ?? '';
    $raw = trim($raw);
    if (u_len($raw) > MAX_CATEGORY_NAME) {
        $raw = rtrim(u_cut($raw, MAX_CATEGORY_NAME));
    }
    return $raw;
}

function valid_category_name(string $name): bool
{
    if ($name === '' || u_len($name) > MAX_CATEGORY_NAME) {
        return false;
    }
    return (bool)preg_match('/^[\p{L}\p{N}][\p{L}\p{N} _.\-\'&!?+]*$/u', $name);
}

function category_key(string $name): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($name, 'UTF-8') : strtolower($name);
}

function default_subcategories(): array
{
    return ['official' => [], 'pending' => []];
}

function default_categories(): array
{
    return [
        'official'      => DEFAULT_OFFICIAL_CATEGORIES,
        'pending'       => [],
        'subcategories' => [
            category_key(DRAWING_BOARD_CATEGORY) => default_subcategories(),
        ],
    ];
}

function save_categories(array $cats): void
{
    ensure_dir(POST_ROOT);
    $json = json_encode($cats, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    $tmp = CATEGORY_FILE . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, (string)$json, LOCK_EX) === false || !@rename($tmp, CATEGORY_FILE)) {
        @unlink($tmp);
        fail('Could not save categories — check permissions on /uploads/posts.', 500);
    }
    @chmod(CATEGORY_FILE, 0644);
}

function load_categories(): array
{
    ensure_dir(POST_ROOT);
    if (!is_file(CATEGORY_FILE)) {
        $cats = default_categories();
        save_categories($cats);
        return $cats;
    }
    $raw = @file_get_contents(CATEGORY_FILE);
    $j = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($j)) {
        return default_categories();
    }

    $dirty = false;
    $official = [];
    $seen = [];
    $drawingKey = category_key(DRAWING_BOARD_CATEGORY);
    $rawOfficial = isset($j['official']) && is_array($j['official']) ? $j['official'] : [];
    foreach ($rawOfficial as $c) {
        if (!is_string($c)) {
            continue;
        }
        $c = clean_category_name($c);
        if (!valid_category_name($c)) {
            continue;
        }
        if (category_key($c) === category_key(VOTE_BOARD_CATEGORY)) {
            continue; // reserved for the category-proposal board
        }
        if (category_key($c) === $drawingKey) {
            $c = DRAWING_BOARD_CATEGORY;
        }
        $k = category_key($c);
        if (isset($seen[$k])) {
            continue;
        }
        $seen[$k] = true;
        $official[] = $c;
    }
    if (!$official) {
        $official = DEFAULT_OFFICIAL_CATEGORIES;
        foreach ($official as $c) {
            $seen[category_key($c)] = true;
        }
        $dirty = true;
    }
    if (!isset($seen[$drawingKey])) {
        $official[] = DRAWING_BOARD_CATEGORY;
        $seen[$drawingKey] = true;
        $dirty = true;
    }

    $pending = [];
    $pendingIds = [];
    $rawPending = isset($j['pending']) && is_array($j['pending']) ? $j['pending'] : [];
    foreach ($rawPending as $p) {
        if (!is_array($p)) {
            continue;
        }
        $id = isset($p['id']) && is_string($p['id']) ? $p['id'] : '';
        if (!preg_match('/^[a-f0-9]{12}$/', $id) || isset($pendingIds[$id])) {
            continue;
        }
        $name = isset($p['name']) && is_string($p['name']) ? clean_category_name($p['name']) : '';
        if (!valid_category_name($name)) {
            continue;
        }
        $k = category_key($name);
        if (isset($seen[$k])) {
            continue;
        }
        $votes = [];
        if (isset($p['votes']) && is_array($p['votes'])) {
            foreach ($p['votes'] as $vuid => $v) {
                if (!is_string($vuid) || !is_string($v)) {
                    continue;
                }
                if ($v === 'yes' || $v === 'no') {
                    $votes[substr($vuid, 0, 64)] = $v;
                }
            }
        }
        $pending[] = [
            'id'      => $id,
            'name'    => $name,
            'by'      => isset($p['by']) && is_string($p['by']) ? substr($p['by'], 0, 64) : '',
            'by_uid'  => isset($p['by_uid']) && is_string($p['by_uid']) ? substr($p['by_uid'], 0, 64) : '',
            'created' => isset($p['created']) && is_int($p['created']) ? $p['created'] : time(),
            'votes'   => $votes,
        ];
        $seen[$k] = true;
        $pendingIds[$id] = true;
    }

    $hasSubMap = isset($j['subcategories']) && is_array($j['subcategories'])
        && array_key_exists($drawingKey, $j['subcategories'])
        && is_array($j['subcategories'][$drawingKey]);
    if (!$hasSubMap) {
        $dirty = true;
    }
    $rawSub = $hasSubMap ? $j['subcategories'][$drawingKey] : [];

    $subOfficial = [];
    $subSeen = [];
    $rawSubOfficial = isset($rawSub['official']) && is_array($rawSub['official']) ? $rawSub['official'] : [];
    foreach ($rawSubOfficial as $sc) {
        if (!is_string($sc)) {
            continue;
        }
        $sc = clean_category_name($sc);
        if (!valid_category_name($sc)) {
            continue;
        }
        $sk = category_key($sc);
        if (isset($subSeen[$sk])) {
            continue;
        }
        $subSeen[$sk] = true;
        $subOfficial[] = $sc;
    }

    $subPending = [];
    $subPendingIds = [];
    $rawSubPending = isset($rawSub['pending']) && is_array($rawSub['pending']) ? $rawSub['pending'] : [];
    foreach ($rawSubPending as $sp) {
        if (!is_array($sp)) {
            continue;
        }
        $sid = isset($sp['id']) && is_string($sp['id']) ? $sp['id'] : '';
        if (!preg_match('/^[a-f0-9]{12}$/', $sid) || isset($subPendingIds[$sid])) {
            continue;
        }
        $sname = isset($sp['name']) && is_string($sp['name']) ? clean_category_name($sp['name']) : '';
        if (!valid_category_name($sname)) {
            continue;
        }
        $sk = category_key($sname);
        if (isset($subSeen[$sk])) {
            continue;
        }
        $svotes = [];
        if (isset($sp['votes']) && is_array($sp['votes'])) {
            foreach ($sp['votes'] as $svuid => $sv) {
                if (!is_string($svuid) || !is_string($sv)) {
                    continue;
                }
                if ($sv === 'yes' || $sv === 'no') {
                    $svotes[substr($svuid, 0, 64)] = $sv;
                }
            }
        }
        $subPending[] = [
            'id'      => $sid,
            'name'    => $sname,
            'by'      => isset($sp['by']) && is_string($sp['by']) ? substr($sp['by'], 0, 64) : '',
            'by_uid'  => isset($sp['by_uid']) && is_string($sp['by_uid']) ? substr($sp['by_uid'], 0, 64) : '',
            'created' => isset($sp['created']) && is_int($sp['created']) ? $sp['created'] : time(),
            'votes'   => $svotes,
        ];
        $subSeen[$sk] = true;
        $subPendingIds[$sid] = true;
    }

    $cats = [
        'official'      => $official,
        'pending'       => $pending,
        'subcategories' => [
            $drawingKey => [
                'official' => $subOfficial,
                'pending'  => $subPending,
            ],
        ],
    ];
    if ($dirty) {
        save_categories($cats);
    }
    return $cats;
}

function category_lock()
{
    ensure_dir(POST_ROOT);
    $fh = @fopen(CATEGORY_FILE . '.lock', 'c');
    if ($fh) {
        @flock($fh, LOCK_EX);
    }
    return $fh;
}

function category_unlock($fh): void
{
    if ($fh) {
        @flock($fh, LOCK_UN);
        @fclose($fh);
    }
}

function category_view(array $p, string $viewerUid): array
{
    $yes = 0;
    $no = 0;
    foreach ($p['votes'] as $v) {
        if ($v === 'yes') {
            $yes++;
        } elseif ($v === 'no') {
            $no++;
        }
    }
    $myVote = ($viewerUid !== '' && isset($p['votes'][$viewerUid])) ? $p['votes'][$viewerUid] : null;
    return [
        'id'          => $p['id'],
        'name'        => $p['name'],
        'by'          => $p['by'],
        'by_uid'      => $p['by_uid'],
        'created'     => $p['created'],
        'yes'         => $yes,
        'no'          => $no,
        'my_vote'     => $myVote,
        'votes_total' => $yes + $no,
    ];
}

function categories_payload(array $cats, array $user): array
{
    $uid = $user['signedIn'] ? (string)$user['uid'] : '';
    $pending = [];
    foreach ($cats['pending'] as $p) {
        $pending[] = category_view($p, $uid);
    }
    $drawingKey = category_key(DRAWING_BOARD_CATEGORY);
    $sub = isset($cats['subcategories'][$drawingKey]) && is_array($cats['subcategories'][$drawingKey])
        ? $cats['subcategories'][$drawingKey] : default_subcategories();
    $subPending = [];
    foreach (($sub['pending'] ?? []) as $sp) {
        $subPending[] = category_view($sp, $uid);
    }
    $subOfficial = isset($sub['official']) && is_array($sub['official']) ? $sub['official'] : [];
    return [
        'official'      => $cats['official'],
        'pending'       => $pending,
        'board'         => VOTE_BOARD_CATEGORY,
        'subcategories' => [
            $drawingKey => [
                'category' => DRAWING_BOARD_CATEGORY,
                'official' => array_values($subOfficial),
                'pending'  => $subPending,
            ],
        ],
        'signedIn'      => (bool)$user['signedIn'],
        'uid'           => $user['signedIn'] ? (string)$user['uid'] : null,
        'can_instant'   => $user['signedIn'] && (string)$user['uid'] === OWNER_UID,
    ];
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
    $category = isset($meta['category']) && is_string($meta['category'])
        ? clean_category_name($meta['category']) : '';
    if ($category === '' || !valid_category_name($category)) {
        $category = 'General';
    }
    $subcategory = isset($meta['subcategory']) && is_string($meta['subcategory'])
        ? clean_category_name($meta['subcategory']) : '';
    if ($subcategory === '' || !valid_category_name($subcategory)) {
        $subcategory = null;
    }
    $mtime = (int)@filemtime($full);
    return [
        'id'          => $id,
        'owner'       => $owner,
        'owner_name'  => $bits[0] ?? $owner,
        'owner_id'    => $bits[1] ?? '',
        'text'        => $text,
        'category'    => $category,
        'subcategory' => $subcategory,
        'image'       => $imageUrl,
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

function receive_uploaded_image(): ?array
{
    if (!isset($_FILES['image']) || !is_array($_FILES['image'])
        || ($_FILES['image']['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
        return null;
    }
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
    return ['tmp_name' => $img['tmp_name'], 'ext' => $ext];
}

function find_official_subcategory(array $cats, string $raw): ?string
{
    $raw = clean_category_name($raw);
    if ($raw === '') {
        return null;
    }
    $drawingKey = category_key(DRAWING_BOARD_CATEGORY);
    $sub = isset($cats['subcategories'][$drawingKey]) && is_array($cats['subcategories'][$drawingKey])
        ? $cats['subcategories'][$drawingKey] : null;
    if (!is_array($sub) || !isset($sub['official']) || !is_array($sub['official'])) {
        return null;
    }
    $key = category_key($raw);
    foreach ($sub['official'] as $name) {
        if (is_string($name) && category_key($name) === $key) {
            return $name;
        }
    }
    return null;
}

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

    $image = receive_uploaded_image();

    if ($text === '' && $image === null) {
        fail('Write something or attach an image.');
    }

    $cats = load_categories();
    $requestedCategory = clean_category_name((string)($_POST['category'] ?? ''));
    if ($requestedCategory === '') {
        $requestedCategory = 'General';
    }
    $matchedCategory = null;
    foreach ($cats['official'] as $officialName) {
        if (category_key($officialName) === category_key($requestedCategory)) {
            $matchedCategory = $officialName;
            break;
        }
    }
    if ($matchedCategory === null) {
        if (category_key($requestedCategory) === 'general' && !$cats['official']) {
            $matchedCategory = 'General';
        } else {
            fail('Choose an official category (or propose it first).');
        }
    }

    $subcategory = null;
    if (category_key($matchedCategory) === category_key(DRAWING_BOARD_CATEGORY)) {
        $rawSub = clean_category_name((string)($_POST['subcategory'] ?? ''));
        if ($rawSub !== '') {
            $matchedSub = find_official_subcategory($cats, $rawSub);
            if ($matchedSub === null) {
                fail('Choose an official Drawing Board subcategory (or propose it first).');
            }
            $subcategory = $matchedSub;
        }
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
        'text'        => $text,
        'category'    => $matchedCategory,
        'subcategory' => $subcategory,
        'image'       => $imageName,
        'created'     => $now,
        'updated'     => $now,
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

function handle_update(array $user): void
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
    if (!is_array($meta)) {
        fail('Could not read this post.', 500);
    }
    $category = isset($meta['category']) && is_string($meta['category'])
        ? clean_category_name($meta['category']) : '';
    if ($category === '' || !valid_category_name($category)) {
        $category = 'General';
    }
    $oldText = isset($meta['text']) && is_string($meta['text']) ? $meta['text'] : '';
    $newText = array_key_exists('text', $_POST)
        ? clean_post_text((string)$_POST['text']) : $oldText;

    $oldImage = null;
    if (isset($meta['image']) && is_string($meta['image']) && valid_image_file($meta['image'])
        && is_file($ownerDir . '/' . $meta['image'])) {
        $oldImage = $meta['image'];
    }
    $image = receive_uploaded_image();
    $removeImage = (string)($_POST['remove_image'] ?? '') === '1';
    $finalImage = $oldImage;
    if ($image !== null) {
        $finalImage = '__NEW__';
    } elseif ($removeImage) {
        $finalImage = null;
    }
    if ($newText === '' && $finalImage === null) {
        fail('Write something or attach an image.');
    }

    $subcategory = isset($meta['subcategory']) && is_string($meta['subcategory'])
        ? clean_category_name($meta['subcategory']) : '';
    if ($subcategory === '' || !valid_category_name($subcategory)) {
        $subcategory = null;
    }
    if (category_key($category) === category_key(DRAWING_BOARD_CATEGORY)) {
        if (array_key_exists('subcategory', $_POST)) {
            $rawSub = clean_category_name((string)$_POST['subcategory']);
            if ($rawSub === '') {
                $subcategory = null;
            } else {
                $cats = load_categories();
                $matchedSub = find_official_subcategory($cats, $rawSub);
                if ($matchedSub === null) {
                    fail('Choose an official Drawing Board subcategory (or propose it first).');
                }
                $subcategory = $matchedSub;
            }
        }
    } else {
        $subcategory = null;
    }

    $newImageName = null;
    if ($image !== null) {
        $newImageName = bin2hex(random_bytes(8)) . '.' . $image['ext'];
        $dest = $ownerDir . '/' . $newImageName;
        if (!@move_uploaded_file($image['tmp_name'], $dest)) {
            fail('Server could not store the image — check permissions on /uploads/posts.', 500);
        }
        @chmod($dest, 0644);
        $finalImage = $newImageName;
    }

    $now = time();
    $metaOut = [
        'text'        => $newText,
        'category'    => $category,
        'subcategory' => $subcategory,
        'image'       => $finalImage,
        'created'     => isset($meta['created']) && is_int($meta['created']) ? $meta['created'] : $now,
        'updated'     => $now,
    ];
    $json = json_encode($metaOut, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    $tmp = $jsonPath . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (!is_string($json) || @file_put_contents($tmp, $json, LOCK_EX) === false || !@rename($tmp, $jsonPath)) {
        @unlink($tmp);
        if ($newImageName !== null && is_file($ownerDir . '/' . $newImageName)) {
            @unlink($ownerDir . '/' . $newImageName);
        }
        fail('Server could not save the post — check permissions on /uploads/posts.', 500);
    }
    @chmod($jsonPath, 0644);
    if ($oldImage !== null && $oldImage !== $finalImage && is_file($ownerDir . '/' . $oldImage)) {
        @unlink($ownerDir . '/' . $oldImage);
    }

    respond(true, [
        'post' => build_post_entry($owner, $id . '.json'),
        'user' => $user['name'],
        'uid'  => $user['uid'],
    ]);
}

/* ───────────────────────── categories ───────────────────────── */

function handle_category_create(array $user): void
{
    $name = clean_category_name((string)($_POST['name'] ?? ''));
    if (!valid_category_name($name)) {
        fail("Category names must be 1–40 characters: letters, numbers, spaces, or . _ - ' & ! ? +");
    }
    $key = category_key($name);
    if ($key === category_key(VOTE_BOARD_CATEGORY)) {
        fail('That name is reserved for the category voting board.');
    }
    $uid = (string)$user['uid'];
    $lock = category_lock();
    $cats = load_categories();
    foreach ($cats['official'] as $c) {
        if (category_key($c) === $key) {
            category_unlock($lock);
            fail('That category already exists.');
        }
    }
    foreach ($cats['pending'] as $p) {
        if (category_key($p['name']) === $key) {
            category_unlock($lock);
            fail('That category is already proposed — vote on it instead.');
        }
    }

    if ($uid === OWNER_UID) {
        $cats['official'][] = $name;
        save_categories($cats);
        $payload = categories_payload($cats, $user);
        category_unlock($lock);
        respond(true, array_merge($payload, [
            'instant'  => true,
            'category' => $name,
        ]));
    }

    if (count($cats['pending']) >= MAX_PENDING_CATEGORIES) {
        category_unlock($lock);
        fail('Too many category proposals are pending right now.');
    }
    $id = bin2hex(random_bytes(6));
    $proposal = [
        'id'      => $id,
        'name'    => $name,
        'by'      => $user['name'],
        'by_uid'  => $uid,
        'created' => time(),
        'votes'   => [],
    ];
    array_unshift($cats['pending'], $proposal);
    save_categories($cats);
    $payload = categories_payload($cats, $user);
    $view = category_view($proposal, $uid);
    category_unlock($lock);
    respond(true, array_merge($payload, [
        'instant'  => false,
        'proposal' => $view,
    ]));
}

function handle_category_vote(array $user): void
{
    $id = (string)($_POST['id'] ?? '');
    $vote = (string)($_POST['vote'] ?? '');
    if (!preg_match('/^[a-f0-9]{12}$/', $id)) {
        fail('Unknown category proposal.', 404);
    }
    if ($vote !== 'yes' && $vote !== 'no') {
        fail('Vote must be yes or no.');
    }
    $uid = (string)$user['uid'];
    $lock = category_lock();
    $cats = load_categories();
    $idx = null;
    foreach ($cats['pending'] as $i => $p) {
        if ($p['id'] === $id) {
            $idx = $i;
            break;
        }
    }
    if ($idx === null) {
        category_unlock($lock);
        fail('Unknown or already officialized category proposal.', 404);
    }
    $proposal = $cats['pending'][$idx];
    if ((string)$proposal['by_uid'] === $uid) {
        category_unlock($lock);
        fail('You cannot vote on your own category proposal.');
    }

    $proposal['votes'][$uid] = $vote;
    $yes = 0;
    $no = 0;
    foreach ($proposal['votes'] as $v) {
        if ($v === 'yes') {
            $yes++;
        } elseif ($v === 'no') {
            $no++;
        }
    }
    $officialized = false;
    if (($vote === 'yes' && $uid === OWNER_UID) || ($yes > $no && $yes >= 1)) {
        $cats['official'][] = $proposal['name'];
        array_splice($cats['pending'], $idx, 1);
        $officialized = true;
    } else {
        $cats['pending'][$idx] = $proposal;
    }
    save_categories($cats);
    $payload = categories_payload($cats, $user);
    category_unlock($lock);
    respond(true, array_merge($payload, [
        'officialized' => $officialized,
        'category'     => $proposal['name'],
    ]));
}

function handle_subcategory_create(array $user): void
{
    $name = clean_category_name((string)($_POST['name'] ?? ''));
    if (!valid_category_name($name)) {
        fail("Subcategory names must be 1–40 characters: letters, numbers, spaces, or . _ - ' & ! ? +");
    }
    $uid = (string)$user['uid'];
    $drawingKey = category_key(DRAWING_BOARD_CATEGORY);
    $lock = category_lock();
    $cats = load_categories();
    $sub = isset($cats['subcategories'][$drawingKey]) && is_array($cats['subcategories'][$drawingKey])
        ? $cats['subcategories'][$drawingKey] : default_subcategories();
    $cats['subcategories'][$drawingKey] = $sub;
    $key = category_key($name);
    foreach ($sub['official'] as $existing) {
        if (category_key($existing) === $key) {
            category_unlock($lock);
            fail('That subcategory already exists.');
        }
    }
    foreach ($sub['pending'] as $p) {
        if (category_key($p['name']) === $key) {
            category_unlock($lock);
            fail('That subcategory is already proposed — vote on it instead.');
        }
    }

    if ($uid === OWNER_UID) {
        $cats['subcategories'][$drawingKey]['official'][] = $name;
        save_categories($cats);
        $payload = categories_payload($cats, $user);
        category_unlock($lock);
        respond(true, array_merge($payload, [
            'instant'     => true,
            'subcategory' => $name,
            'board'       => DRAWING_BOARD_CATEGORY,
        ]));
    }

    if (count($sub['pending']) >= MAX_PENDING_SUBCATEGORIES) {
        category_unlock($lock);
        fail('Too many subcategory proposals are pending right now.');
    }
    $id = bin2hex(random_bytes(6));
    $proposal = [
        'id'      => $id,
        'name'    => $name,
        'by'      => $user['name'],
        'by_uid'  => $uid,
        'created' => time(),
        'votes'   => [],
    ];
    array_unshift($cats['subcategories'][$drawingKey]['pending'], $proposal);
    save_categories($cats);
    $payload = categories_payload($cats, $user);
    $view = category_view($proposal, $uid);
    category_unlock($lock);
    respond(true, array_merge($payload, [
        'instant'  => false,
        'proposal' => $view,
        'board'    => DRAWING_BOARD_CATEGORY,
    ]));
}

function handle_subcategory_vote(array $user): void
{
    $id = (string)($_POST['id'] ?? '');
    $vote = (string)($_POST['vote'] ?? '');
    if (!preg_match('/^[a-f0-9]{12}$/', $id)) {
        fail('Unknown subcategory proposal.', 404);
    }
    if ($vote !== 'yes' && $vote !== 'no') {
        fail('Vote must be yes or no.');
    }
    $uid = (string)$user['uid'];
    $drawingKey = category_key(DRAWING_BOARD_CATEGORY);
    $lock = category_lock();
    $cats = load_categories();
    $sub = isset($cats['subcategories'][$drawingKey]) && is_array($cats['subcategories'][$drawingKey])
        ? $cats['subcategories'][$drawingKey] : default_subcategories();
    $cats['subcategories'][$drawingKey] = $sub;
    $idx = null;
    foreach ($cats['subcategories'][$drawingKey]['pending'] as $i => $p) {
        if ($p['id'] === $id) {
            $idx = $i;
            break;
        }
    }
    if ($idx === null) {
        category_unlock($lock);
        fail('Unknown or already officialized subcategory proposal.', 404);
    }
    $proposal = $cats['subcategories'][$drawingKey]['pending'][$idx];
    if ((string)$proposal['by_uid'] === $uid) {
        category_unlock($lock);
        fail('You cannot vote on your own subcategory proposal.');
    }

    $proposal['votes'][$uid] = $vote;
    $yes = 0;
    $no = 0;
    foreach ($proposal['votes'] as $v) {
        if ($v === 'yes') {
            $yes++;
        } elseif ($v === 'no') {
            $no++;
        }
    }
    $officialized = false;
    if (($vote === 'yes' && $uid === OWNER_UID) || ($yes > $no && $yes >= 1)) {
        $cats['subcategories'][$drawingKey]['official'][] = $proposal['name'];
        array_splice($cats['subcategories'][$drawingKey]['pending'], $idx, 1);
        $officialized = true;
    } else {
        $cats['subcategories'][$drawingKey]['pending'][$idx] = $proposal;
    }
    save_categories($cats);
    $payload = categories_payload($cats, $user);
    category_unlock($lock);
    respond(true, array_merge($payload, [
        'officialized' => $officialized,
        'subcategory'  => $proposal['name'],
        'board'        => DRAWING_BOARD_CATEGORY,
    ]));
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

if ($action === 'categories') {
    $u = resolve_user();
    respond(true, categories_payload(load_categories(), $u));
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
        fail('You must be signed in.', 401);
    }
    if ($action === 'delete') {
        handle_delete($u);
    }
    if ($action === 'update') {
        handle_update($u);
    }
    if ($action === 'category') {
        handle_category_create($u);
    }
    if ($action === 'vote-category') {
        handle_category_vote($u);
    }
    if ($action === 'subcategory') {
        handle_subcategory_create($u);
    }
    if ($action === 'vote-subcategory') {
        handle_subcategory_vote($u);
    }
    handle_create($u);
}

fail('Unknown action.', 404);
