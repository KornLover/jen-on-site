<?php
declare(strict_types=1);

// Streams the split NeoAxo Revelations Emerald instance zip as one file.
// The zip is split only to stay under GitHub's per-file size limit.
ini_set('display_errors', '0');
$filename = 'NeoAxo-Revelations-Emerald-Instance.zip';
$parts = glob(__DIR__ . '/parts/NeoAxo-Revelations-Emerald-Instance.zip.part*') ?: [];
sort($parts, SORT_STRING);

if (!$parts) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    exit("Archive parts not found\n");
}

$total = 0;
foreach ($parts as $part) {
    if (!is_readable($part)) {
        http_response_code(500);
        header('Content-Type: text/plain; charset=utf-8');
        exit("Archive part unreadable\n");
    }
    $total += filesize($part);
}

header('Content-Type: application/zip');
header('Content-Disposition: attachment; filename="' . $filename . '"');
header('Content-Length: ' . $total);
header('Cache-Control: public, max-age=3600');
header('X-Content-Type-Options: nosniff');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') {
    exit;
}

@set_time_limit(0);
while (ob_get_level() > 0) {
    ob_end_clean();
}

foreach ($parts as $part) {
    $fh = fopen($part, 'rb');
    if ($fh === false) {
        exit;
    }
    while (!feof($fh)) {
        $chunk = fread($fh, 1024 * 1024);
        if ($chunk === false || $chunk === '') {
            break;
        }
        echo $chunk;
        flush();
    }
    fclose($fh);
}
