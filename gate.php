<?php
/**
 * Landing gate — decides where a visitor to / lands.  GPLv3, original code.
 *
 *   valid jen_session  ->  /users/home.html    (members' area)
 *   no/stale session   ->  /guests/posts.html  (guest area)
 *
 * Apache can only see cookie PRESENCE, not validity, so the root routes
 * here whenever a session cookie exists. Session validation mirrors
 * upload.php's current_user() — if your login stores the username under
 * different keys, adjust gate_user() (and upload.php) in one place.
 */
declare(strict_types=1);

if (session_status() === PHP_SESSION_NONE) {
    // The site's session cookie is jen_session (see .htaccess guest gate),
    // but fall back to PHP's default name in case the login ever used it.
    $cookie = $_COOKIE['jen_session'] ?? ($_COOKIE['PHPSESSID'] ?? null);
    @session_name($cookie === null ? 'jen_session' : (isset($_COOKIE['jen_session']) ? 'jen_session' : 'PHPSESSID'));
    @session_start();
}

function gate_user(): string {
    $clean = fn($s) => preg_replace('/[^A-Za-z0-9_-]+/', '', substr((string)$s, 0, 32)) ?? '';
    foreach (['username', 'user_name', 'login', 'name'] as $k) {
        if (!empty($_SESSION[$k]) && $clean($_SESSION[$k]) !== '') return $clean($_SESSION[$k]);
    }
    if (!empty($_SESSION['user'])) {
        $u = $_SESSION['user'];
        if (is_array($u)) {
            $n = $clean($u['name'] ?? $u['username'] ?? '');
            if ($n !== '') return $n;
        } elseif ($clean($u) !== '') {
            return $clean($u);
        }
    }
    return '';
}

$valid = gate_user() !== '';
header('Cache-Control: no-store');
header('Location: ' . ($valid ? '/users/home.html' : '/guests/posts.html'), true, 302);
exit;
