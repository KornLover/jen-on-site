<?php
/**
 * Jraw / ScribeVG uploader — GPLv3, original code.
 *
 * POST upload.php            fields: dir, name (optional), file
 * GET  upload.php?action=list&dir=drawings|stickers|writings
 *
 * Files land in /uploads/{drawings,stickers,writings}. Stickers are
 * enforced server-side as exactly 512x512 PNG. Only whitelisted
 * extensions and MIME types are accepted; filenames are randomized
 * so nothing user-supplied ever touches the filesystem path.
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *'); // uploads are public; POST is a simple request (no preflight)
header('X-Content-Type-Options: nosniff');

const MAX_BYTES = 8 * 1024 * 1024; // 8 MiB

$ROOT = __DIR__ . '/uploads';

/**
 * Identity resolution, in priority order:
 *   1. The jen-on.top sign-in session (shared via cookie domain .jen-on.top,
 *      so draw.jen-on.top sees the same login). Tolerant of the common
 *      session key names; adapt here if yours differ.
 *   2. Explicit `user` + `uid` request fields (local dev / lightweight id).
 *   3. Guest fallback tracked by IP hash.
 * Both name and id are strictly sanitized — no path traversal possible.
 */
$AUTH_SOURCE = 'guest';
function userSlug(string $s): string {
    return preg_replace('/[^A-Za-z0-9_-]+/', '', substr($s, 0, 32)) ?? '';
}
function current_user(): array {
    global $AUTH_SOURCE;
    // 1) site session
    if (session_status() === PHP_SESSION_NONE) {
        @ini_set('session.cookie_domain', '.jen-on.top');
        @session_start();
    }
    $cands = [];
    foreach (['user', 'userdata', 'account'] as $k) {
        if (isset($_SESSION[$k])) $cands[] = $_SESSION[$k];
    }
    foreach (['username', 'user_name', 'login', 'name'] as $k) {
        if (!empty($_SESSION[$k])) $cands[] = ['name' => $_SESSION[$k], 'id' => $_SESSION['user_id'] ?? $_SESSION['uid'] ?? $_SESSION['id'] ?? null];
    }
    foreach ($cands as $c) {
        if (is_array($c)) {
            $n = userSlug((string)($c['name'] ?? $c['username'] ?? ''));
            $i = userSlug((string)($c['id'] ?? $c['user_id'] ?? $c['uid'] ?? '0'));
        } else {
            $n = userSlug((string)$c); $i = '0';
        }
        if ($n !== '') { $AUTH_SOURCE = 'session'; return [$n, $i !== '' ? $i : '0']; }
    }
    // 2) explicit request fields
    $name = userSlug($_REQUEST['user'] ?? '');
    $uid  = userSlug($_REQUEST['uid'] ?? '');
    if ($name !== '' && $uid !== '') { $AUTH_SOURCE = 'request'; return [$name, $uid]; }
    // 3) guest fallback
    $AUTH_SOURCE = 'guest';
    return ['guest', substr(hash('sha256', $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0'), 0, 8)];
}
function user_dir(string $typeRoot): string {
    [$name, $uid] = current_user();
    return $typeRoot . '/' . $name . ':' . $uid; // colon is safe on Linux ext4
}

$DIRS = [
    'drawings' => ['ext' => ['png', 'gif'], 'mime' => ['image/png', 'image/gif']],
    'stickers' => ['ext' => ['png', 'gif'], 'mime' => ['image/png', 'image/gif'], 'exact' => [512, 512]],
    'writings' => ['ext' => ['html', 'md', 'txt'], 'mime' => ['text/html', 'text/plain', 'text/markdown']],
];

function respond(bool $ok, array $data = []): void {
    echo json_encode(array_merge(['ok' => $ok], $ok ? $data : ['error' => $data['error'] ?? 'Unknown error']));
    exit;
}

function fail(string $msg, int $code = 400): void {
    http_response_code($code);
    respond(false, ['error' => $msg]);
}

// ── ensure upload dirs exist (best effort; also create .htaccess blocking PHP execution) ──
function ensure_dir(string $path): void {
    if (!is_dir($path) && !@mkdir($path, 0755, true)) {
        fail('Upload directory missing and could not be created: ' . basename($path), 500);
    }
    $guard = $path . '/.htaccess';
    if (!file_exists($guard)) {
        @file_put_contents($guard, "php_flag engine off\n<FilesMatch \"\\.(php|phtml|phar|cgi|pl)$\">\n  Require all denied\n</FilesMatch>\nOptions -ExecCGI\n");
    }
}
foreach (array_keys($DIRS) as $d) ensure_dir($ROOT . '/' . $d);

// ── who am I (apps call this to show the signed-in artist) ──
if (($_GET['action'] ?? '') === 'whoami') {
    [$n, $id] = current_user();
    respond(true, ['user' => $n, 'uid' => $id, 'signedIn' => $AUTH_SOURCE === 'session']);
}

// ── listing (scoped to the resolved user directory) ──
if (($_GET['action'] ?? '') === 'list') {
    $dir = $_GET['dir'] ?? '';
    if (!isset($DIRS[$dir])) fail('Unknown directory');
    [$name, $uid] = current_user();
    $udir = user_dir($ROOT . '/' . $dir);
    $files = [];
    if (is_dir($udir)) {
        foreach (glob($udir . '/*.{png,gif,html,md,txt}', GLOB_BRACE) ?: [] as $f) {
            $files[] = ['name' => basename($f), 'url' => '/uploads/' . $dir . '/' . $name . ':' . $uid . '/' . rawurlencode(basename($f)),
                        'size' => filesize($f), 'time' => filemtime($f)];
        }
    }
    usort($files, fn($a, $b) => $b['time'] <=> $a['time']);
    respond(true, ['files' => array_slice($files, 0, 200), 'user' => $name . ':' . $uid]);
}

// ── upload ──
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail('POST required');

$dir = $_POST['dir'] ?? '';
if (!isset($DIRS[$dir])) fail('Unknown or missing directory');

$rules = $DIRS[$dir];
if (!isset($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'] ?? '')) fail('No file received');
if ($_FILES['file']['error'] !== UPLOAD_ERR_OK) fail('Upload error code ' . $_FILES['file']['error']);
if ($_FILES['file']['size'] > MAX_BYTES) fail('File exceeds 8 MiB limit');

$ext = strtolower(pathinfo($_FILES['file']['name'], PATHINFO_EXTENSION));
if (!in_array($ext, $rules['ext'], true)) fail('Extension not allowed here (want: ' . implode(', ', $rules['ext']) . ')');

$finfo = new finfo(FILEINFO_MIME_TYPE);
$mime = $finfo->file($_FILES['file']['tmp_name']);
if (!in_array($mime, $rules['mime'], true)) fail('MIME type not allowed (' . $mime . ')');

// sticker rule: exactly 512x512 with real transparency (emoji feel — no opaque background)
if (isset($rules['exact'])) {
    $img = @getimagesize($_FILES['file']['tmp_name']);
    if (!$img || $img[0] !== $rules['exact'][0] || $img[1] !== $rules['exact'][1]) {
        fail('Stickers must be exactly ' . $rules['exact'][0] . 'x' . $rules['exact'][1] . ' px (got ' . ($img ? $img[0] . 'x' . $img[1] : '?') . ')');
    }
    if ($mime === 'image/png') {
        $im = @imagecreatefrompng($_FILES['file']['tmp_name']);
        if ($im) {
            $hasAlpha = false;
            for ($y = 0; $y < $img[1] && !$hasAlpha; $y += 4) {
                for ($x = 0; $x < $img[0] && !$hasAlpha; $x += 4) {
                    if (((imagecolorat($im, $x, $y) >> 24) & 0x7F) > 0) $hasAlpha = true; // GD alpha: 127 = transparent
                }
            }
            imagedestroy($im);
            if (!$hasAlpha) fail('Stickers must be transparent PNGs — no opaque background.');
        }
    } elseif ($mime === 'image/gif') {
        $im = @imagecreatefromgif($_FILES['file']['tmp_name']);
        if ($im) {
            if (imagecolortransparent($im) === -1) {
                imagedestroy($im);
                fail('Animated stickers must have transparency — no opaque background.');
            }
            imagedestroy($im);
        }
    }
}

// user-friendly name is sanitized for display only; disk name is random
$userName = preg_replace('/[^a-zA-Z0-9 _-]+/', '', substr(trim($_POST['name'] ?? ''), 0, 60));
$diskName = bin2hex(random_bytes(8)) . '.' . $ext;
$uPath = user_dir($ROOT . '/' . $dir);
ensure_dir($uPath);
$dest = $uPath . '/' . $diskName;

if (!@move_uploaded_file($_FILES['file']['tmp_name'], $dest)) fail('Server could not store file (check permissions on /uploads)', 500);
@chmod($dest, 0644);

respond(true, [
    'url'  => '/uploads/' . $dir . '/' . current_user()[0] . ':' . current_user()[1] . '/' . $diskName,
    'name' => $userName !== '' ? $userName : $diskName,
    'size' => filesize($dest),
]);
