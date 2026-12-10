<?php
// Catalog Service · API HTTP (PHP).
//   GET /products            lista (filtro opcional ?q=texto)
//   GET /products/{sku}      detalle
//   GET /health
declare(strict_types=1);

require __DIR__ . '/../vendor/autoload.php';

use Catalog\Db;

header('Content-Type: application/json; charset=utf-8');

function respond(int $status, array $body): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

function present(array $p): array
{
    return [
        'sku' => $p['sku'],
        'name' => $p['name'],
        'description' => $p['description'],
        'price_cents' => (int) $p['price_cents'],
        'currency' => $p['currency'],
        'available' => (int) $p['available'],
        'in_stock' => (int) $p['available'] > 0,
    ];
}

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    respond(405, ['error' => 'method not allowed']);
    return;
}
if ($path === '/health') {
    respond(200, ['status' => 'ok']);
    return;
}

$pdo = Db::connect();
// Normalmente el consumidor ya creó la tabla; si la API arranca primero, la crea ella.
if ($pdo->query("SELECT to_regclass('products')")->fetchColumn() === null) {
    Db::migrate($pdo);
}

if ($path === '/products') {
    $q = trim((string) ($_GET['q'] ?? ''));
    $stmt = $pdo->prepare("SELECT * FROM products WHERE :q1 = '' OR name ILIKE '%' || :q2 || '%' ORDER BY sku");
    $stmt->execute(['q1' => $q, 'q2' => $q]);
    respond(200, ['items' => array_map('present', $stmt->fetchAll())]);
    return;
}
if (preg_match('#^/products/([A-Za-z0-9-]+)$#', $path, $m)) {
    $stmt = $pdo->prepare('SELECT * FROM products WHERE sku = :sku');
    $stmt->execute(['sku' => $m[1]]);
    $row = $stmt->fetch();
    $row ? respond(200, present($row)) : respond(404, ['error' => 'product not found']);
    return;
}
respond(404, ['error' => 'not found']);
