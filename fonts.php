<?php
/**
 * Handwriting fonts API — GPLv3, original code.
 *
 * Stores one generated WOFF font per signed-in user using the same bucket
 * convention as uploads/posts:
 *   uploads/fonts/<username>:<userid>/handwriting.woff
 *
 * Endpoints:
 *   GET  fonts.php?action=whoami  -> signed-in user + saved font URL (if any)
 *   POST fonts.php                multipart field: file (a WOFF file)
 *
 * Identity only comes from the signed-in jen_session cookie, validated
 * server-side via the local Flask API (/api/me, with iframe-auth fallback).
 * Nothing user-supplied is used in the filesystem path or filename.
 */
declare(strict_types=1);

@ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Cross-Origin-Resource-Policy: same-origin');

const FONT_ROOT = __DIR__ . '/uploads/fonts';
const FONT_FILE = 'handwriting.woff';
const FONT_FAMILY = 'JenOnHandwriting';
const MAX_FONT_BYTES = 4 * 1024 * 1024;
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

/* ───────────────────────── font helpers ───────────────────────── */

function bucket_name(array $who): string
{
    return user_slug((string)$who['name']) . ':' . user_slug((string)$who['uid']);
}

function font_url(string $bucket, string $path): string
{
    return '/uploads/fonts/' . $bucket . '/' . FONT_FILE . '?v=' . (string)@filemtime($path) . '-' . (string)@filesize($path);
}

/**
 * Validate the outer WOFF container before storing it. We only accept
 * real WOFF 1.0 TrueType fonts with the required tables present.
 */
function valid_woff(string $bytes): bool
{
    $size = strlen($bytes);
    if ($size < 44 || $size > MAX_FONT_BYTES) {
        return false;
    }
    if (substr($bytes, 0, 4) !== 'wOFF') {
        return false;
    }
    $flavor = unpack('N', substr($bytes, 4, 4))[1];
    $length = unpack('N', substr($bytes, 8, 4))[1];
    $numTables = unpack('n', substr($bytes, 12, 2))[1];
    if ($flavor !== 0x00010000 || $length !== $size || $numTables < 1 || $numTables > 64) {
        return false;
    }
    $dirEnd = 44 + 20 * $numTables;
    if ($size < $dirEnd) {
        return false;
    }
    $required = ['head', 'hhea', 'maxp', 'cmap', 'hmtx', 'loca', 'glyf', 'name', 'post'];
    $seen = [];
    for ($i = 0; $i < $numTables; $i++) {
        $e = 44 + $i * 20;
        $tag = substr($bytes, $e, 4);
        $offset = unpack('N', substr($bytes, $e + 4, 4))[1];
        $compLen = unpack('N', substr($bytes, $e + 8, 4))[1];
        $origLen = unpack('N', substr($bytes, $e + 12, 4))[1];
        if ($compLen < 1 || $compLen > $origLen || $origLen > MAX_FONT_BYTES) {
            return false;
        }
        if ($offset < $dirEnd || $offset + $compLen > $size) {
            return false;
        }
        $seen[$tag] = true;
    }
    foreach ($required as $tag) {
        if (!isset($seen[$tag])) {
            return false;
        }
    }
    return true;
}

function ensure_font_dir(string $dir): bool
{
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        return false;
    }
    $guard = $dir . '/.htaccess';
    if (!file_exists($guard)) {
        $rules = "Options -Indexes\n"
            . "<FilesMatch \"\\.(php|phtml|phar)$\">\n"
            . "  Require all denied\n"
            . "</FilesMatch>\n"
            . "AddType font/woff .woff\n"
            . "<FilesMatch \"\\.woff$\">\n"
            . "  Header set Cache-Control \"public, max-age=300\"\n"
            . "  Header set X-Content-Type-Options \"nosniff\"\n"
            . "</FilesMatch>\n";
        @file_put_contents($guard, $rules);
    }
    return true;
}

/* ───────────────────────── request handling ───────────────────────── */

$action = isset($_GET['action']) ? (string)$_GET['action'] : '';
$who = resolve_user();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if ($action !== 'whoami') {
        fail('Unknown action.', 404);
    }
    $data = [
        'signedIn' => (bool)$who['signedIn'],
        'user' => $who['signedIn'] ? (string)$who['name'] : '',
        'uid' => $who['signedIn'] ? (string)$who['uid'] : '',
        'hasFont' => false,
        'fontUrl' => null,
        'family' => FONT_FAMILY,
    ];
    if ($who['signedIn']) {
        $bucket = bucket_name($who);
        $dir = FONT_ROOT . '/' . $bucket;
        $path = $dir . '/' . FONT_FILE;
        if (is_file($path)) {
            $data['hasFont'] = true;
            $data['fontUrl'] = font_url($bucket, $path);
        }
    }
    respond(true, $data);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    fail('Method not allowed.', 405);
}

if (!$who['signedIn']) {
    fail('Sign in to save your handwriting font.', 401);
}

$bucket = bucket_name($who);
if ($bucket === ':' || $bucket === '') {
    fail('Could not resolve your account folder.', 500);
}

$dir = FONT_ROOT . '/' . $bucket;
$target = $dir . '/' . FONT_FILE;

if ($action === 'delete') {
    if (is_file($target)) {
        @unlink($target);
    }
    respond(true, ['deleted' => true, 'hasFont' => false, 'fontUrl' => null, 'family' => FONT_FAMILY]);
}

if (!isset($_FILES['file']) || !is_array($_FILES['file'])) {
    fail('No font file uploaded.', 400);
}
$upload = $_FILES['file'];
if (($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
    fail('Font upload failed (error ' . (string)($upload['error'] ?? '?') . ').', 400);
}
$tmp = (string)($upload['tmp_name'] ?? '');
if ($tmp === '' || !is_uploaded_file($tmp)) {
    fail('Invalid upload.', 400);
}
$size = (int)($upload['size'] ?? 0);
if ($size < 44 || $size > MAX_FONT_BYTES) {
    fail('Font must be a WOFF file under 4 MiB.', 400);
}
$bytes = file_get_contents($tmp);
if (!is_string($bytes) || !valid_woff($bytes)) {
    fail('That file is not a valid WOFF font.', 400);
}
if (!ensure_font_dir(FONT_ROOT) || !ensure_font_dir($dir)) {
    fail('Could not prepare the font storage folder.', 500);
}
$tmpTarget = $dir . '/handwriting.' . bin2hex(random_bytes(6)) . '.tmp';
if (@file_put_contents($tmpTarget, $bytes, LOCK_EX) === false) {
    fail('Could not save your font — check permissions on /uploads/fonts.', 500);
}
@chmod($tmpTarget, 0644);
if (!@rename($tmpTarget, $target)) {
    @unlink($tmpTarget);
    fail('Could not finalize your font file.', 500);
}
@chmod($target, 0644);
respond(true, [
    'signedIn' => true,
    'user' => (string)$who['name'],
    'uid' => (string)$who['uid'],
    'hasFont' => true,
    'fontUrl' => font_url($bucket, $target),
    'family' => FONT_FAMILY,
]);
