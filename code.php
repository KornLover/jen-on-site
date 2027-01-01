<?php
/**
 * Jen-On Code project store — GPLv3, original code.
 *
 * Code editing outside GitHub is deliberately confined to the member's own
 * upload bucket using the site-wide envelope convention:
 *
 *   uploads/code/<username>:<userid>/<project name>/<relative files...>
 *
 * Only the signed-in member's own bucket can be listed, read, replaced, or
 * saved. The owner segment is always derived from the server-validated
 * session — never from the request body — and relative paths are sanitized
 * so no request can escape that bucket.
 *
 * Direct web access to /uploads/code is denied by the root .htaccess and by
 * uploads/code/.htaccess; files are only delivered as text/plain by this
 * endpoint. Python .py files run through the same staged RCE scanner as the
 * Game Archive (warnings allowed, known exploit payloads blocked).
 *
 * Endpoints:
 *   GET  code.php?action=whoami
 *   GET  code.php?action=list
 *   GET  code.php?action=file&project=<folder>&path=<relative path>
 *   POST code.php?action=save  multipart: project, files[], paths[]
 */
declare(strict_types=1);

@ini_set('display_errors', '0');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

const CODE_ROOT = __DIR__ . '/uploads/code';
const CODE_MAX_FILES = 128;
const CODE_MAX_FILE_BYTES = 2 * 1024 * 1024;   // matches scanner / typical PHP limit
const CODE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const CODE_MAX_PROJECT_NAME = 80;
const CODE_API_BASES = ['http://127.0.0.1:8080', 'https://jen-on.top'];

if (!defined('GAME_ROOT')) {
    define('GAME_ROOT', __DIR__ . '/uploads/games');
}
require_once __DIR__ . '/games-rce-scan.php';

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
        foreach (CODE_API_BASES as $base) {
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
                break;
            }
        }

        // Fallback for accounts authenticated through the iframe handshake.
        foreach (CODE_API_BASES as $base) {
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

function code_owner_bucket(array $user): string
{
    $name = user_slug((string)($user['name'] ?? ''));
    $uid = user_slug((string)($user['uid'] ?? ''));
    if ($name === '') {
        return '';
    }
    if ($uid === '') {
        $uid = '0';
    }
    return $name . ':' . $uid;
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

function clean_code_project_title(string $raw): string
{
    $raw = str_replace("\0", '', $raw);
    $raw = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $raw) ?? '';
    $raw = preg_replace('/\s+/u', ' ', $raw) ?? '';
    $raw = trim($raw);
    if (u_len($raw) > CODE_MAX_PROJECT_NAME) {
        $raw = trim(u_cut($raw, CODE_MAX_PROJECT_NAME));
    }
    return $raw;
}

/** Readable project folder name, collision-safe and never a traversal. */
function code_project_folder(string $title): string
{
    $s = preg_replace('/[^\p{L}\p{N} _.-]+/u', '', $title) ?? '';
    $s = preg_replace('/\s+/u', ' ', $s) ?? '';
    $s = preg_replace('/\.{2,}/u', '.', $s) ?? '';
    $s = trim($s, " .");
    if (u_len($s) > CODE_MAX_PROJECT_NAME) {
        $s = u_cut($s, CODE_MAX_PROJECT_NAME);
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

/** Relative path inside a project; blocks traversal and dotfiles. */
function sanitize_code_relpath(string $raw): ?string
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
            return null; // no traversal, no .htaccess / hidden files
        }
        $p = preg_replace('/[\x00-\x1F\x7F]+/u', '', $p) ?? '';
        $p = str_replace(['<', '>', ':', '"', '|', '?', '*'], '_', $p);
        $p = trim($p);
        if ($p === '' || $p === '.' || $p === '..') {
            return null;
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
        if (!@mkdir($path, 0775, true) && !is_dir($path)) {
            fail('Could not create ' . basename($path) . ' — check that Apache can write to /uploads/code.', 500);
        }
    }
}

/** No direct web serving from uploads/code; code.php is the only doorway. */
function ensure_guard(string $dir): void
{
    $guard = $dir . '/.htaccess';
    if (!is_file($guard)) {
        @file_put_contents(
            $guard,
            "Options -Indexes -ExecCGI\n" .
            "Require all denied\n"
        );
    }
}

function code_remove_path(string $path): void
{
    if (is_link($path) || is_file($path)) {
        @unlink($path);
        return;
    }
    if (!is_dir($path)) {
        return;
    }
    foreach (scandir($path) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        code_remove_path($path . '/' . $entry);
    }
    @rmdir($path);
}

/** Collect files in one project (never follows symlinks, skips dotfiles). */
function code_collect_files(string $projectDir): array
{
    $files = [];
    if (!is_dir($projectDir)) {
        return $files;
    }
    try {
        $it = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($projectDir, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::LEAVES_ONLY
        );
        foreach ($it as $file) {
            if (!$file instanceof SplFileInfo || $file->isLink() || !$file->isFile()) {
                continue;
            }
            $full = $file->getPathname();
            $rel = ltrim(substr($full, strlen($projectDir)), DIRECTORY_SEPARATOR);
            $rel = str_replace('\\', '/', $rel);
            $segments = explode('/', $rel);
            $hidden = false;
            foreach ($segments as $seg) {
                if ($seg === '' || $seg[0] === '.') {
                    $hidden = true;
                    break;
                }
            }
            if ($hidden) {
                continue;
            }
            $files[] = [
                'path'    => $rel,
                'name'    => basename($rel),
                'size'    => (int)$file->getSize(),
                'updated' => (int)$file->getMTime(),
            ];
            if (count($files) >= 500) {
                break;
            }
        }
    } catch (Throwable $e) {
        return [];
    }
    usort($files, static fn($a, $b) => strcmp($a['path'], $b['path']));
    return $files;
}

function code_list_projects(string $ownerRoot): array
{
    $projects = [];
    if (!is_dir($ownerRoot)) {
        return $projects;
    }
    foreach (scandir($ownerRoot) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..' || $entry[0] === '.') {
            continue;
        }
        $projectDir = $ownerRoot . '/' . $entry;
        if (is_link($projectDir) || !is_dir($projectDir)) {
            continue;
        }
        $files = code_collect_files($projectDir);
        $updated = (int)@filemtime($projectDir);
        foreach ($files as $f) {
            $updated = max($updated, (int)$f['updated']);
        }
        $projects[] = [
            'project' => $entry,
            'updated' => $updated,
            'files'   => $files,
        ];
    }
    usort($projects, static fn($a, $b) => ($b['updated'] <=> $a['updated']) ?: strcmp($a['project'], $b['project']));
    return $projects;
}

/* ───────────────────────── save (staged + optional Python scan) ───────────────────────── */

function code_save_project(array $user, string $ownerBucket, string $clientIp): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        fail('POST required to save a code project.', 405);
    }
    $project = code_project_folder(clean_code_project_title((string)($_POST['project'] ?? '')));
    if ($project === '') {
        fail('Give the project a name (letters, numbers, spaces, _ . -).');
    }

    $rawFiles = normalize_upload_array($_FILES['files'] ?? null);
    if (!$rawFiles) {
        fail('No project files received.');
    }
    if (count($rawFiles) > CODE_MAX_FILES) {
        fail('Projects can contain at most ' . CODE_MAX_FILES . ' files.');
    }
    $rawPaths = $_POST['paths'] ?? [];
    if (!is_array($rawPaths)) {
        $rawPaths = [$rawPaths];
    }

    $items = [];
    $totalBytes = 0;
    foreach ($rawFiles as $i => $f) {
        $label = (string)($f['name'] ?? 'file');
        $rel = sanitize_code_relpath((string)($rawPaths[$i] ?? $f['name'] ?? ''));
        if ($rel === null) {
            fail('Invalid file path for "' . $label . '".');
        }
        if (isset($items[$rel])) {
            fail('Duplicate file path in project: ' . $rel);
        }
        if ($f['error'] !== UPLOAD_ERR_OK) {
            fail(upload_error_message((int)$f['error'], $label));
        }
        $tmp = $f['tmp_name'];
        if (!is_string($tmp) || $tmp === '' || !is_uploaded_file($tmp)) {
            fail('Uploaded file is missing: ' . $label);
        }
        $size = @filesize($tmp);
        if ($size === false) {
            fail('Could not measure ' . $label . '.');
        }
        if ($size > CODE_MAX_FILE_BYTES) {
            fail($label . ' is larger than the 2 MiB code-file limit.', 413);
        }
        $totalBytes += (int)$size;
        if ($totalBytes > CODE_MAX_TOTAL_BYTES) {
            fail('Project is larger than the 8 MiB total code-project limit.', 413);
        }
        $content = @file_get_contents($tmp);
        if ($content === false) {
            fail('Could not read ' . $label . '.');
        }
        if (strpos($content, "\0") !== false) {
            fail('Binary files are not supported in Code projects: ' . $label);
        }
        $hash = @hash_file('sha256', $tmp);
        $items[$rel] = [
            'rel'  => $rel,
            'tmp'  => $tmp,
            'size' => (int)$size,
            'hash' => is_string($hash) ? $hash : '',
        ];
    }

    // Same warning/block policy as Game Archive Python uploads.
    $exemptions = game_rce_load_exemptions();
    $baseEvent = [
        'ts'   => time(),
        'ip'   => $clientIp,
        'uid'  => (string)$user['uid'],
        'user' => (string)$user['name'],
        'game' => 'Code: ' . $project,
    ];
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
    $scannedPython = 0;
    $exemptPython = 0;
    $scanWarnings = [];

    foreach ($items as $rel => &$item) {
        if (strtolower((string)pathinfo($rel, PATHINFO_EXTENSION)) !== 'py') {
            continue;
        }
        $exemptReason = game_rce_exemption_reason(
            $exemptions,
            (string)$user['uid'],
            (string)$user['name'],
            $clientIp,
            (string)$item['hash']
        );
        if ($exemptReason !== '') {
            $exemptPython++;
            $scannedPython++;
            game_rce_log_event($baseEvent + [
                'path'          => $rel,
                'sha256'        => $item['hash'],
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
                'path'          => $rel,
                'sha256'        => $item['hash'],
                'status'        => 'error',
                'scanner_error' => (string)($scan['error'] ?? 'scanner failed'),
                'findings'      => [],
                'warned'        => [],
                'blocked'       => [],
                'parse_error'   => false,
            ]);
            fail(game_python_scan_failure_message($scan, $rel), 422, ['scan' => $scan]);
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
                'path'        => $rel,
                'sha256'      => $item['hash'],
                'status'      => 'blocked',
                'findings'    => $compactFindings($scan['findings'] ?? []),
                'warned'      => $warnedIds,
                'blocked'     => $blockedIds,
                'parse_error' => !empty($scan['parse_error']),
            ]);
            fail(game_python_scan_block_message($scan, $rel), 422, ['scan' => $scan]);
        }
        foreach (game_python_scan_warning_messages($scan, $rel) as $warning) {
            $scanWarnings[] = $warning;
        }
        $scannedPython++;
        $hasWarning = count($warnedFindings) > 0 || !empty($scan['parse_error']);
        game_rce_log_event($baseEvent + [
            'path'             => $rel,
            'sha256'           => $item['hash'],
            'status'           => $hasWarning ? 'warned' : 'clean',
            'findings'         => $compactFindings($warnedFindings),
            'warned'           => $warnedIds,
            'blocked'          => [],
            'parse_error'      => !empty($scan['parse_error']),
            'parse_error_text' => (string)($scan['parse_error'] ?? ''),
        ]);
    }
    unset($item);

    // All validation/scans passed — write only inside this member's own bucket.
    ensure_dir(CODE_ROOT);
    ensure_guard(CODE_ROOT);
    $ownerRoot = CODE_ROOT . '/' . $ownerBucket;
    if (is_link($ownerRoot)) {
        fail('Refusing to write through a symlinked account folder.', 500);
    }
    ensure_dir($ownerRoot);
    $projectDir = $ownerRoot . '/' . $project;
    if (is_link($projectDir)) {
        fail('Refusing to write through a symlinked project folder.', 500);
    }
    if (is_dir($projectDir)) {
        code_remove_path($projectDir);
    }
    ensure_dir($projectDir);

    foreach ($items as $item) {
        $dest = $projectDir . '/' . $item['rel'];
        $parent = dirname($dest);
        ensure_dir($parent);
        if (!@move_uploaded_file($item['tmp'], $dest)) {
            fail('Server could not store ' . $item['rel'] . ' — check permissions on /uploads/code.', 500);
        }
        @chmod($dest, 0644);
    }

    respond(true, [
        'project'        => $project,
        'owner'          => $ownerBucket,
        'dest'           => 'uploads/code/' . $ownerBucket . '/' . $project,
        'file_count'     => count($items),
        'files'          => array_keys($items),
        'scanned_python' => $scannedPython,
        'exempt_python'  => $exemptPython,
        'warnings'       => $scanWarnings,
    ]);
}

/* ───────────────────────── routing ───────────────────────── */

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$action = strtolower(trim((string)($_GET['action'] ?? $_POST['action'] ?? '')));
if ($action === '') {
    $action = $method === 'POST' ? 'save' : 'list';
}

$user = resolve_user();
if (empty($user['signedIn']) || $user['name'] === '') {
    fail('Sign in to use Code projects.', 401);
}
$ownerBucket = code_owner_bucket($user);
if ($ownerBucket === '') {
    fail('Could not resolve your account folder.', 500);
}
$ownerRoot = CODE_ROOT . '/' . $ownerBucket;

if ($action === 'whoami') {
    respond(true, [
        'user'   => $user['name'],
        'uid'    => $user['uid'],
        'owner'  => $ownerBucket,
        'dest'   => 'uploads/code/' . $ownerBucket,
    ]);
}

if ($action === 'list') {
    respond(true, [
        'user'     => $user['name'],
        'uid'      => $user['uid'],
        'owner'    => $ownerBucket,
        'dest'     => 'uploads/code/' . $ownerBucket,
        'projects' => code_list_projects($ownerRoot),
    ]);
}

if ($action === 'file') {
    if ($method !== 'GET' && $method !== 'HEAD') {
        fail('GET required to read a code file.', 405);
    }
    $project = code_project_folder(clean_code_project_title((string)($_GET['project'] ?? '')));
    $rel = sanitize_code_relpath((string)($_GET['path'] ?? ''));
    if ($project === '' || $rel === null) {
        fail('Invalid file request.');
    }
    $base = $ownerRoot . '/' . $project;
    $realBase = realpath($base);
    if ($realBase === false || !is_dir($realBase)) {
        fail('Project not found.', 404);
    }
    $full = realpath($realBase . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel));
    if ($full === false || !is_file($full)
        || !str_starts_with($full, $realBase . DIRECTORY_SEPARATOR)) {
        fail('File not found.', 404);
    }
    $safeName = preg_replace('/[^A-Za-z0-9._-]+/', '_', basename($rel)) ?: 'file.txt';
    header('Content-Type: text/plain; charset=utf-8');
    header('Content-Disposition: inline; filename="' . $safeName . '"');
    header('Content-Length: ' . (string)filesize($full));
    if ($method !== 'HEAD') {
        readfile($full);
    }
    exit;
}

if ($action === 'save') {
    code_save_project($user, $ownerBucket, game_rce_client_ip());
}

fail('Unknown action.', 404);
