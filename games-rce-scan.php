<?php
/**
 * Staged Python upload scanner wrapper for the Game Archive.
 *
 * Runs games-rce-scan.py in an isolated Python process (-I -S) with a
 * short timeout, reading the uploaded file only for ast.parse()/regex
 * checks — nothing from the upload is ever imported or executed.
 * Fails CLOSED: if the scanner cannot run, the .py upload is rejected.
 */
declare(strict_types=1);

const GAME_PY_SCANNER_PYTHON = '/usr/bin/python3';
const GAME_PY_SCANNER_TIMEOUT = 6.0;
const GAME_PY_SCANNER_MAX_BYTES = 2 * 1024 * 1024;

function game_python_scanner_script(): string
{
    return __DIR__ . '/games-rce-scan.py';
}

function game_python_scanner_db(): string
{
    return __DIR__ . '/games-rce-patterns.json';
}

function game_python_scan_upload(string $tmpPath): array
{
    $result = [
        'ok'             => false,
        'scanner'        => 'python-ast+rce-db',
        'db_version'     => null,
        'rules_checked'  => 0,
        'mode'           => 'warn',
        'block_rule_ids' => [],
        'parse_error'    => '',
        'findings'       => [],
        'error'          => '',
    ];

    if (!is_file($tmpPath) || !is_readable($tmpPath)) {
        $result['error'] = 'Uploaded file is not readable for scanning.';
        return $result;
    }
    $size = @filesize($tmpPath);
    if ($size === false) {
        $result['error'] = 'Could not read Python file size for scanning.';
        return $result;
    }
    if ($size > GAME_PY_SCANNER_MAX_BYTES) {
        $result['error'] = 'Python file is larger than 2 MiB; too large to scan safely.';
        return $result;
    }
    if (!function_exists('proc_open')) {
        $result['error'] = 'Python scanner unavailable (proc_open is disabled on the server).';
        return $result;
    }
    $script = game_python_scanner_script();
    $db = game_python_scanner_db();
    if (!is_file($script) || !is_file($db)) {
        $result['error'] = 'Python scanner files are missing on the server.';
        return $result;
    }
    if (!is_executable(GAME_PY_SCANNER_PYTHON)) {
        $result['error'] = 'Python runtime is unavailable on the server.';
        return $result;
    }

    $cmd = [
        GAME_PY_SCANNER_PYTHON,
        '-I',
        '-S',
        $script,
        '--db',
        $db,
        '--file',
        $tmpPath,
    ];
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];
    $pipes = [];
    $proc = @proc_open($cmd, $descriptors, $pipes, null, [
        'PATH' => '/usr/bin:/bin',
        'LANG' => 'C.UTF-8',
    ]);
    if (!is_resource($proc)) {
        $result['error'] = 'Could not start the Python scanner.';
        return $result;
    }

    @fclose($pipes[0]);
    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[2], false);

    $stdout = '';
    $stderr = '';
    $deadline = microtime(true) + GAME_PY_SCANNER_TIMEOUT;
    $stopReason = '';

    while (true) {
        $read = [];
        if (!feof($pipes[1])) {
            $read[] = $pipes[1];
        }
        if (!feof($pipes[2])) {
            $read[] = $pipes[2];
        }
        if (!$read) {
            break;
        }
        $remaining = $deadline - microtime(true);
        if ($remaining <= 0) {
            $stopReason = 'timed out';
            break;
        }
        $write = null;
        $except = null;
        $sec = (int)floor($remaining);
        $usec = (int)(($remaining - $sec) * 1000000);
        $ready = @stream_select($read, $write, $except, $sec, $usec);
        if ($ready === false) {
            $stopReason = 'stream error';
            break;
        }
        if ($ready === 0) {
            continue;
        }
        foreach ($read as $stream) {
            $chunk = @fread($stream, 8192);
            if ($chunk === false || $chunk === '') {
                continue;
            }
            if ($stream === $pipes[1]) {
                $stdout .= $chunk;
                if (strlen($stdout) > 1024 * 1024) {
                    $stopReason = 'output limit exceeded';
                    break 2;
                }
            } else {
                $stderr .= $chunk;
                if (strlen($stderr) > 256 * 1024) {
                    $stopReason = 'stderr limit exceeded';
                    break 2;
                }
            }
        }
    }

    if ($stopReason !== '') {
        @proc_terminate($proc, 9);
    }
    foreach ($pipes as $pipe) {
        if (is_resource($pipe)) {
            @fclose($pipe);
        }
    }
    $exitCode = @proc_close($proc);

    if ($stopReason === 'timed out') {
        $result['error'] = 'Python scan timed out.';
        return $result;
    }
    if ($stopReason !== '') {
        $result['error'] = 'Python scan failed (' . $stopReason . ').';
        return $result;
    }

    $decoded = json_decode(trim($stdout), true);
    if (!is_array($decoded)) {
        $result['error'] = 'Python scanner returned an unreadable result'
            . ($exitCode !== 0 ? ' (exit ' . $exitCode . ')' : '') . '.';
        return $result;
    }

    $findings = [];
    if (isset($decoded['findings']) && is_array($decoded['findings'])) {
        foreach ($decoded['findings'] as $finding) {
            if (!is_array($finding)) {
                continue;
            }
            $findings[] = [
                'rule_id'  => substr((string)($finding['rule_id'] ?? 'PY-RCE'), 0, 40),
                'title'    => substr((string)($finding['title'] ?? 'Suspicious Python code'), 0, 160),
                'severity' => substr((string)($finding['severity'] ?? 'high'), 0, 20),
                'cwe'      => substr((string)($finding['cwe'] ?? ''), 0, 30),
                'line'     => max(1, (int)($finding['line'] ?? 1)),
                'excerpt'  => substr((string)($finding['excerpt'] ?? ''), 0, 200),
                'detail'   => substr((string)($finding['detail'] ?? ''), 0, 300),
            ];
            if (count($findings) >= 60) {
                break;
            }
        }
    }

    $error = isset($decoded['error']) ? (string)$decoded['error'] : '';
    $mode = (isset($decoded['enforcement']) && $decoded['enforcement'] === 'block') ? 'block' : 'warn';
    $blockRuleIds = [];
    if (isset($decoded['block_rule_ids']) && is_array($decoded['block_rule_ids'])) {
        foreach ($decoded['block_rule_ids'] as $rid) {
            if (is_string($rid) && $rid !== '') {
                $blockRuleIds[] = substr($rid, 0, 40);
            }
        }
    }
    $result['scanner'] = is_string($decoded['scanner'] ?? null)
        ? substr($decoded['scanner'], 0, 80)
        : 'python-ast+rce-db';
    $result['db_version'] = $decoded['db_version'] ?? null;
    $result['rules_checked'] = (int)($decoded['rules_checked'] ?? 0);
    $result['mode'] = $mode;
    $result['block_rule_ids'] = $blockRuleIds;
    $result['parse_error'] = isset($decoded['parse_error']) ? substr((string)$decoded['parse_error'], 0, 300) : '';
    $result['findings'] = $findings;
    $result['error'] = $error;
    // ok means "the scanner finished its check"; findings and parse errors are
    // policy warnings evaluated by handle_upload via mode/block_rule_ids.
    $result['ok'] = $error === '';
    return $result;
}

function game_python_scan_finding_message(array $finding): string
{
    $line = max(1, (int)($finding['line'] ?? 1));
    $rid = (string)($finding['rule_id'] ?? 'PY-RCE');
    $title = (string)($finding['title'] ?? 'suspicious pattern');
    $excerpt = trim((string)($finding['excerpt'] ?? ''));
    $msg = 'Change line ' . $line . ' — too similar to a common exploit ('
        . $title . ', ' . $rid . ')';
    if ($excerpt !== '') {
        $msg .= ': ' . $excerpt;
    }
    return $msg;
}

function game_python_scan_is_blocked_finding(array $scan, array $finding): bool
{
    if (($scan['mode'] ?? 'warn') === 'block') {
        return true;
    }
    $rid = (string)($finding['rule_id'] ?? '');
    $blocked = is_array($scan['block_rule_ids'] ?? null) ? $scan['block_rule_ids'] : [];
    return $rid !== '' && in_array($rid, $blocked, true);
}

function game_python_scan_warning_messages(array $scan, string $relPath): array
{
    $messages = [];
    foreach (($scan['findings'] ?? []) as $finding) {
        if (!is_array($finding)) {
            continue;
        }
        if (!game_python_scan_is_blocked_finding($scan, $finding)) {
            $messages[] = 'In ' . $relPath . ': ' . game_python_scan_finding_message($finding);
        }
    }
    if (!empty($scan['parse_error'])) {
        $messages[] = 'In ' . $relPath . ': ' . (string)$scan['parse_error'] . '.';
    }
    return $messages;
}

function game_python_scan_block_message(array $scan, string $relPath): string
{
    $blocked = [];
    foreach (($scan['findings'] ?? []) as $finding) {
        if (is_array($finding) && game_python_scan_is_blocked_finding($scan, $finding)) {
            $blocked[] = $finding;
        }
    }
    if (!$blocked) {
        return game_python_scan_failure_message($scan, $relPath);
    }
    $bits = [];
    foreach (array_slice($blocked, 0, 4) as $finding) {
        $bits[] = game_python_scan_finding_message($finding);
    }
    $more = count($blocked) > 4 ? ' (+' . (count($blocked) - 4) . ' more)' : '';
    return 'Python file "' . $relPath . '" was blocked because it matches a known exploit signature. '
        . implode('; ', $bits) . $more . '.';
}

function game_python_scan_failure_message(array $scan, string $relPath): string
{
    $findings = is_array($scan['findings'] ?? null) ? $scan['findings'] : [];
    if ($findings) {
        $bits = [];
        foreach (array_slice($findings, 0, 4) as $finding) {
            $rid = (string)($finding['rule_id'] ?? 'PY-RCE');
            $title = (string)($finding['title'] ?? 'dangerous pattern');
            $line = isset($finding['line']) ? ' line ' . (int)$finding['line'] : '';
            $bits[] = $rid . $line . ' — ' . $title;
        }
        $extra = count($findings) > 4 ? ' (+' . (count($findings) - 4) . ' more)' : '';
        return 'Python file "' . $relPath . '" was staged but blocked by the RCE scanner: '
            . implode('; ', $bits) . $extra . '.';
    }
    $err = (string)($scan['error'] ?? 'unknown scan error');
    return 'Python file "' . $relPath . '" could not be scanned: ' . $err;
}

/* ───────────────────────── exemptions + audit events ───────────────────────── */

const GAME_RCE_EVENTS_MAX_BYTES = 5 * 1024 * 1024;

/** True when an IP is inside Cloudflare's published edge ranges. */
function game_rce_is_cloudflare_ip(string $ip): bool
{
    static $v4 = [
        '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
        '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
        '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
        '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    ];
    static $v6 = [
        '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
        '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
    ];
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $ipLong = ip2long($ip);
        if ($ipLong === false) {
            return false;
        }
        foreach ($v4 as $cidr) {
            [$net, $bits] = explode('/', $cidr);
            $netLong = ip2long($net);
            $bits = (int)$bits;
            $mask = $bits === 0 ? 0 : ((-1 << (32 - $bits)) & 0xFFFFFFFF);
            if (($ipLong & $mask) === ($netLong & $mask)) {
                return true;
            }
        }
        return false;
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
        $ipBin = inet_pton($ip);
        if ($ipBin === false) {
            return false;
        }
        foreach ($v6 as $cidr) {
            [$net, $bits] = explode('/', $cidr);
            $netBin = inet_pton($net);
            if ($netBin === false) {
                continue;
            }
            $bits = (int)$bits;
            $fullBytes = intdiv($bits, 8);
            $rem = $bits % 8;
            if ($fullBytes > 0 && substr($ipBin, 0, $fullBytes) !== substr($netBin, 0, $fullBytes)) {
                continue;
            }
            if ($rem > 0) {
                $mask = (0xFF << (8 - $rem)) & 0xFF;
                if ((ord($ipBin[$fullBytes]) & $mask) !== (ord($netBin[$fullBytes]) & $mask)) {
                    continue;
                }
            }
            return true;
        }
    }
    return false;
}

function game_rce_is_loopback_ip(string $ip): bool
{
    if ($ip === '::1') {
        return true;
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) && str_starts_with($ip, '127.')) {
        return true;
    }
    return false;
}

/**
 * Real client IP for audit/ban logs.
 *
 * Prefer REMOTE_ADDR. Trust CF-Connecting-IP only when the TCP peer is a
 * Cloudflare edge IP (or local cloudflared/loopback), so direct-origin clients
 * cannot spoof their logged IP with a forged header. Apache mod_remoteip, once
 * the remoteip conf is enabled, already resolves REMOTE_ADDR to the real IP.
 */
function game_rce_client_ip(): string
{
    $remote = trim((string)($_SERVER['REMOTE_ADDR'] ?? ''));
    $cf = trim((string)($_SERVER['HTTP_CF_CONNECTING_IP'] ?? ''));
    if (filter_var($cf, FILTER_VALIDATE_IP)
        && (game_rce_is_cloudflare_ip($remote) || game_rce_is_loopback_ip($remote))) {
        return $cf;
    }
    return filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '';
}

function game_rce_exemptions_path(): string
{
    return GAME_ROOT . '/.rce-exemptions.json';
}

/**
 * Load the SSH-managed upload-check exemption.
 * Hardened policy: only the owner account (uid 1) can be exempted, and only
 * for a short temporary window (~5 minutes, set by the SSH applet as
 * expires_at). IP, username and file-hash exemptions are intentionally
 * ignored even if present in an old file.
 */
function game_rce_load_exemptions(): array
{
    $out = ['owner_uid' => '1', 'owner_expires_at' => 0];
    $raw = @file_get_contents(game_rce_exemptions_path());
    if (!is_string($raw) || trim($raw) === '') {
        return $out;
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        return $out;
    }
    $now = time();
    foreach (($data['users'] ?? []) as $entry) {
        if (!is_array($entry)) {
            continue;
        }
        $uid = trim((string)($entry['uid'] ?? ''));
        if ($uid !== '1') {
            continue;
        }
        $expires = $entry['expires_at'] ?? null;
        if (is_numeric($expires) && (int)$expires > $now) {
            $out['owner_expires_at'] = max($out['owner_expires_at'], (int)$expires);
        }
    }
    return $out;
}

function game_rce_exemption_reason(array $exemptions, string $uid, string $username, string $ip, string $sha256): string
{
    if ($uid === '1' && ($exemptions['owner_expires_at'] ?? 0) > time()) {
        return 'owner-temp';
    }
    return '';
}

/** Append one JSONL audit event (hidden file inside uploads/games, denied by .htaccess). */
function game_rce_log_event(array $event): void
{
    $path = GAME_ROOT . '/.rce-events.jsonl';
    if (is_file($path) && (int)@filesize($path) > GAME_RCE_EVENTS_MAX_BYTES) {
        @unlink($path . '.1');
        @rename($path, $path . '.1');
    }
    $line = json_encode($event, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($line === false) {
        return;
    }
    @file_put_contents($path, $line . "\n", FILE_APPEND | LOCK_EX);
    @chmod($path, 0644);
}
