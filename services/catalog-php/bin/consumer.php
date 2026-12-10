<?php
// Catalog Service · consumidor de eventos (PHP · php-amqplib).
// Escucha inventory.stock_changed y actualiza la copia local del stock.
declare(strict_types=1);

require __DIR__ . '/../vendor/autoload.php';

use Catalog\Db;
use PhpAmqpLib\Connection\AMQPConnectionConfig;
use PhpAmqpLib\Connection\AMQPConnectionFactory;
use PhpAmqpLib\Message\AMQPMessage;

$pdo = Db::connect();
Db::migrate($pdo);

$url = parse_url(getenv('AMQP_URL') ?: 'amqp://saga:saga@localhost:5672/ecommerce');
$config = new AMQPConnectionConfig();
$config->setHost($url['host']);
$config->setPort($url['port'] ?? 5672);
$config->setUser(urldecode($url['user']));
$config->setPassword(urldecode($url['pass']));
$config->setVhost(urldecode(ltrim($url['path'] ?? '/', '/')) ?: '/');
$config->setConnectionName('catalog-service');
$connection = AMQPConnectionFactory::create($config);
$channel = $connection->channel();
$channel->basic_qos(0, 20, false);

// Los eventos pueden llegar desordenados: solo se aplica uno más nuevo que el último aplicado.
// Es idempotente por naturaleza (aplicar dos veces el mismo valor no cambia nada).
$update = $pdo->prepare(<<<SQL
    UPDATE products SET available = :available, stock_updated_at = :at
    WHERE sku = :sku AND (stock_updated_at IS NULL OR stock_updated_at <= :at)
    SQL);

$channel->basic_consume('catalog.events', 'catalog-service', false, false, false, false,
    function (AMQPMessage $msg) use ($update): void {
        try {
            $env = json_decode($msg->getBody(), true, flags: JSON_THROW_ON_ERROR);
            if ($env['type'] === 'inventory.stock_changed') {
                $update->execute([
                    'sku' => $env['payload']['sku'],
                    'available' => $env['payload']['available'],
                    'at' => $env['occurred_at'],
                ]);
                fwrite(STDOUT, sprintf("stock %s = %d\n", $env['payload']['sku'], $env['payload']['available']));
            }
            $msg->ack();
        } catch (Throwable $e) {
            // Error técnico: se reencola; tras 5 entregas va a saga.dlx.
            fwrite(STDERR, 'error: ' . $e->getMessage() . "; requeueing\n");
            usleep(500_000);
            $msg->nack(true);
        }
    });

fwrite(STDOUT, "catalog-consumer ready\n");
$channel->consume(); // si se cae la conexión lanza excepción, el proceso termina y Docker lo reinicia
