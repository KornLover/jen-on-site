<?php
/**
 * Landing gate — decides where a visitor to / lands.  GPLv3, original code.
 *
 *   valid jen_session  ->  /users/home.html    (members' area)
 *   no/stale session   ->  /guests/posts.html  (guest area)
 *
 * Apache can only see cookie PRESENCE, not validity, so the root routes
 * here whenever a session cookie exists. The login session belongs to the
 * Flask API (MongoDB-backed opaque token), not to PHP's session handler —
 * so we ask the site's own API (`/api/me`) to validate the cookie instead
 * of calling session_start(). Starting a PHP session named jen_session
 * would mint a PHP session id and overwrite the real login cookie.
 */
declare(strict_types=1);

header('Cache-Control: no-store');

/** Tiny GET client: returns [http_code, body]. */
function gate_http_get(string $url, string $cookie): array
{
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => ['Accept: application/json', 'Cookie: ' . $cookie],
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT        => 4,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
        ]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        return [$code, is_string($resp) ? $resp : ''];
    }

    $ctx = stream_context_create([
        'http' => [
            'method'        => 'GET',
            'header'        => "Accept: application/json\r\nCookie: " . $cookie,
            'timeout'       => 4,
            'ignore_errors' => true,
            'follow_location' => 0,
        ],
    ]);
    $resp = @file_get_contents($url, false, $ctx);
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

function gate_has_valid_session(): bool
{
    $token = $_COOKIE['jen_session'] ?? '';
    if (!is_string($token) || $token === '' || !preg_match('/^[A-Za-z0-9_\-\.=%+\/]{8,512}$/', $token)) {
        return false;
    }
    $cookie = 'jen_session=' . $token;
    foreach (['http://127.0.0.1:8080', 'https://jen-on.top'] as $base) {
        [$code, $body] = gate_http_get(rtrim($base, '/') . '/api/me', $cookie);
        if ($code === 200) {
            $j = json_decode($body, true);
            return is_array($j) && !empty($j['user']);
        }
    }
    return false;
}

$valid = gate_has_valid_session();
header('Location: ' . ($valid ? '/users/home.html' : '/guests/posts.html'), true, 302);
exit;
