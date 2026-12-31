<?php
/**
 * Jraw custom brush community API — GPLv3, original code.
 *
 * Shared brushes are small JSON documents stored under:
 *   uploads/brushes/<username>:<userid>/<random>.json
 * (the site's central /uploads/brushes when running inside jen-on-site,
 * or jraw/uploads/brushes when Jraw is deployed on its own).
 *
 * Endpoints:
 *   GET  brushes.php?action=whoami   -> current site account (if any)
 *   GET  brushes.php?action=list     -> shared brushes + signed-in state
 *   POST brushes.php                 -> JSON {brush:{...}} publish (signed in)
 *   POST brushes.php?action=delete   -> JSON {id:"bucket/file.json"} remove own
 *
 * Identity comes only from the signed-in jen_session cookie, validated
 * server-side via the local Flask API (/api/me with iframe-auth fallback).
 * Nothing user-supplied is used in a filesystem path; filenames are random
 * and every brush JSON is re-validated/clamped before it is stored or served.
 */
declare(strict_types=1);

@ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow, noarchive');

const MAX_BRUSH_JSON = 20000;
const MAX_EFFECTS = 8;
const MAX_BRUSHES_PER_BUCKET = 100;
const SITE_API_BASES = ['http://127.0.0.1:8080', 'https://jen-on.top'];

// Inside jen-on-site/jraw, use the shared site upload bucket. In the
// standalone Jraw repo, keep brushes next to Jraw's own uploads folder.
$BRUSH_ROOT = (is_file(__DIR__ . '/../fonts.php') && is_dir(__DIR__ . '/../uploads'))
    ? dirname(__DIR__) . '/uploads/brushes'
    : __DIR__ . '/uploads/brushes';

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

        // Fallback: iframe-auth handshake accepts the same session token.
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

function bucket_name(array $who): string
{
    return user_slug((string)$who['name']) . ':' . user_slug((string)$who['uid']);
}

/* ───────────────────────── brush schema validation ───────────────────────── */

const EFFECT_FIELDS = [
    'fuzz' => [
        'density' => [2, 60, 24], 'size' => [5, 80, 34],
        'spread' => [20, 130, 85], 'opacity' => [5, 100, 55],
    ],
    'static' => [
        'density' => [5, 160, 55], 'size' => [1, 12, 3],
        'spread' => [20, 130, 92], 'opacity' => [5, 100, 65],
    ],
    'lines' => [
        'density' => [2, 50, 14], 'angle' => [0, 180, 0], 'length' => [20, 140, 80],
        'width' => [1, 15, 4], 'jitter' => [0, 100, 12],
        'spread' => [20, 130, 90], 'opacity' => [5, 100, 58],
    ],
    'grit' => [
        'density' => [4, 80, 28], 'size' => [2, 16, 6],
        'spread' => [20, 130, 85], 'opacity' => [5, 100, 68],
    ],
    'swoops' => [
        'density' => [2, 30, 8], 'length' => [20, 140, 85], 'width' => [1, 16, 4],
        'spread' => [20, 130, 78], 'curl' => [0, 100, 45], 'opacity' => [5, 100, 72],
    ],
];

function clamp_num($v, float $min, float $max, float $default): float
{
    if (is_bool($v) || $v === null) {
        return $default;
    }
    if (!is_int($v) && !is_float($v) && !(is_string($v) && is_numeric($v))) {
        return $default;
    }
    $n = (float)$v;
    if (!is_finite($n)) {
        return $default;
    }
    return max($min, min($max, $n));
}

function clean_text($value, int $max): string
{
    $s = is_string($value) ? $value : '';
    $s = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $s) ?? '';
    $s = trim($s);
    if (function_exists('mb_substr')) {
        return mb_substr($s, 0, $max, 'UTF-8');
    }
    return substr($s, 0, $max);
}

function sanitize_brush($raw): ?array
{
    if (!is_array($raw)) {
        return null;
    }
    $name = clean_text($raw['name'] ?? '', 40);
    if ($name === '') {
        return null;
    }
    $def = [
        'version'    => 1,
        'name'       => $name,
        'description' => clean_text($raw['description'] ?? '', 160),
        'sizeMul'    => round(clamp_num($raw['sizeMul'] ?? 2.4, 0.5, 6, 2.4), 1),
        'spacingMul' => round(clamp_num($raw['spacingMul'] ?? 2.4, 0.4, 8, 2.4), 1),
        'core'       => (int)round(clamp_num($raw['core'] ?? 35, 0, 100, 35)),
        'effects'    => [],
    ];

    $rawEffects = (isset($raw['effects']) && is_array($raw['effects']))
        ? array_slice($raw['effects'], 0, MAX_EFFECTS)
        : [];

    foreach ($rawEffects as $eff) {
        if (!is_array($eff)) {
            continue;
        }
        $type = (isset($eff['type']) && is_string($eff['type'])) ? $eff['type'] : '';
        if (!isset(EFFECT_FIELDS[$type])) {
            continue;
        }
        $out = [
            'type'    => $type,
            'enabled' => !(array_key_exists('enabled', $eff) && $eff['enabled'] === false),
        ];
        foreach (EFFECT_FIELDS[$type] as $key => $spec) {
            [$min, $max, $default] = $spec;
            $out[$key] = (int)round(clamp_num($eff[$key] ?? $default, $min, $max, $default));
        }
        $tone = (isset($eff['tone']) && is_string($eff['tone'])) ? $eff['tone'] : '';
        $out['tone'] = in_array($tone, ['mixed', 'color', 'light', 'dark'], true) ? $tone : 'mixed';
        $def['effects'][] = $out;
    }

    $hasEnabled = false;
    foreach ($def['effects'] as $eff) {
        if ($eff['enabled']) {
            $hasEnabled = true;
            break;
        }
    }
    if (!$hasEnabled && $def['core'] <= 0) {
        return null;
    }
    return $def;
}

/* ───────────────────────── storage helpers ───────────────────────── */

function ensure_storage(string $root, ?string $bucket = null): string
{
    if (!is_dir($root) && !@mkdir($root, 0775, true) && !is_dir($root)) {
        fail('Brush storage directory could not be created', 500);
    }
    $guard = $root . '/.htaccess';
    if (!file_exists($guard)) {
        @file_put_contents($guard,
            "Options -Indexes -ExecCGI\n" .
            "<FilesMatch \"\\.(php|phtml|phar|cgi|pl)$\">\n" .
            "  Require all denied\n" .
            "</FilesMatch>\n"
        );
    }
    if ($bucket !== null) {
        $dir = $root . '/' . $bucket;
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            fail('Brush bucket could not be created', 500);
        }
        return $dir;
    }
    return $root;
}

function read_json_body(): array
{
    $raw = @file_get_contents('php://input', false, null, 0, MAX_BRUSH_JSON + 1);
    if ($raw === false) {
        fail('Could not read request body', 400);
    }
    if (strlen($raw) > MAX_BRUSH_JSON) {
        fail('Brush payload too large', 413);
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        fail('Invalid JSON body', 400);
    }
    return $data;
}

/* ───────────────────────── routes ───────────────────────── */

$action = isset($_GET['action']) && is_string($_GET['action']) ? $_GET['action'] : '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($action === 'whoami') {
    $who = resolve_user();
    respond(true, [
        'user'     => $who['name'],
        'uid'      => $who['uid'],
        'signedIn' => $who['signedIn'],
    ]);
}

if ($action === 'list') {
    ensure_storage($BRUSH_ROOT);
    $who = resolve_user();
    $ownBucket = $who['signedIn'] ? bucket_name($who) : '';
    $files = glob($BRUSH_ROOT . '/*/*.json') ?: [];
    usort($files, function (string $a, string $b): int {
        return (@filemtime($b) ?: 0) <=> (@filemtime($a) ?: 0);
    });

    $brushes = [];
    foreach (array_slice($files, 0, 500) as $file) {
        $raw = @file_get_contents($file, false, null, 0, MAX_BRUSH_JSON + 1);
        if ($raw === false || strlen($raw) > MAX_BRUSH_JSON) {
            continue;
        }
        $rec = json_decode($raw, true);
        if (!is_array($rec)) {
            continue;
        }
        $def = sanitize_brush($rec['brush'] ?? null);
        if (!$def) {
            continue;
        }
        $rel = str_replace('\\', '/', substr($file, strlen($BRUSH_ROOT) + 1));
        if (!preg_match('#^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+/[a-f0-9]{12,32}\.json$#', $rel)) {
            continue;
        }
        $bucket = explode('/', $rel, 2)[0];
        $author = clean_text($rec['author'] ?? '', 40);
        if ($author === '') {
            $author = explode(':', $bucket)[0];
        }
        $created = (isset($rec['created']) && is_string($rec['created']))
            ? $rec['created']
            : gmdate('c', @filemtime($file) ?: time());

        $brushes[] = [
            'id'      => $rel,
            'name'    => $def['name'],
            'author'  => $author,
            'created' => $created,
            'own'     => $who['signedIn'] && $bucket === $ownBucket,
            'brush'   => $def,
        ];
        if (count($brushes) >= 240) {
            break;
        }
    }

    respond(true, [
        'brushes'  => $brushes,
        'signedIn' => $who['signedIn'],
        'user'     => $who['name'],
        'uid'      => $who['uid'],
    ]);
}

if ($action === 'delete') {
    if ($method !== 'POST') {
        fail('POST required', 405);
    }
    $who = resolve_user();
    if (!$who['signedIn']) {
        fail('Sign in at jen-on.top to manage community brushes.', 401);
    }
    $body = read_json_body();
    $id = (isset($body['id']) && is_string($body['id'])) ? $body['id'] : '';
    if (!preg_match('#^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+/[a-f0-9]{12,32}\.json$#', $id)) {
        fail('Invalid brush id', 400);
    }
    $bucket = explode('/', $id, 2)[0];
    if ($bucket !== bucket_name($who)) {
        fail('You can only remove your own shared brushes.', 403);
    }
    $root = ensure_storage($BRUSH_ROOT);
    $bucketDir = ensure_storage($root, $bucket);
    $target = $bucketDir . '/' . basename($id);
    if (!is_file($target)) {
        fail('Brush not found', 404);
    }
    if (!@unlink($target)) {
        fail('Could not delete brush', 500);
    }
    respond(true, ['deleted' => $id]);
}

if ($method !== 'POST') {
    fail('POST required', 405);
}

$who = resolve_user();
if (!$who['signedIn']) {
    fail('Sign in at jen-on.top to publish a brush.', 401);
}

$body = read_json_body();
$input = (isset($body['brush']) && is_array($body['brush'])) ? $body['brush'] : $body;
$def = sanitize_brush($input);
if (!$def) {
    fail('That brush needs a name and at least one enabled effect or a core dab.', 400);
}

$root = ensure_storage($BRUSH_ROOT);
$bucket = bucket_name($who);
$bucketDir = ensure_storage($root, $bucket);
$existing = glob($bucketDir . '/*.json') ?: [];
if (count($existing) >= MAX_BRUSHES_PER_BUCKET) {
    fail('Brush limit reached for this account — remove one from Community first.', 429);
}

$filename = bin2hex(random_bytes(12)) . '.json';
$record = [
    'version' => 1,
    'author'  => $who['name'],
    'uid'     => $who['uid'],
    'created' => gmdate('c'),
    'brush'   => $def,
];
$json = json_encode($record, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
if ($json === false) {
    fail('Could not encode brush', 500);
}
$dest = $bucketDir . '/' . $filename;
if (@file_put_contents($dest, $json, LOCK_EX) === false) {
    fail('Server could not store brush (check /uploads/brushes permissions)', 500);
}
@chmod($dest, 0644);

$rel = $bucket . '/' . $filename;
respond(true, [
    'brush' => [
        'id'      => $rel,
        'name'    => $def['name'],
        'author'  => $who['name'],
        'created' => $record['created'],
        'own'     => true,
        'brush'   => $def,
    ],
]);
