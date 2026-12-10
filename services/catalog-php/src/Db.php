<?php
declare(strict_types=1);

namespace Catalog;

use PDO;

final class Db
{
    private const SCHEMA = <<<SQL
        CREATE TABLE IF NOT EXISTS products (
            sku              text PRIMARY KEY,
            name             text    NOT NULL,
            description      text    NOT NULL,
            price_cents      bigint  NOT NULL,
            currency         char(3) NOT NULL,
            available        int     NOT NULL DEFAULT 0,  -- copia de Inventory, actualizada por eventos
            stock_updated_at timestamptz
        );
        INSERT INTO products (sku, name, description, price_cents, currency, available) VALUES
            ('TEC-001', 'Teclado mecánico',   'Switches marrones, layout español', 4599,   'USD', 50),
            ('MOU-002', 'Mouse inalámbrico',  'Sensor óptico 4000 DPI',            2999,   'USD', 100),
            ('MON-003', 'Monitor 27" 4K',     'Panel IPS, 60 Hz, USB-C',           189990, 'USD', 3),
            ('CAB-004', 'Cable USB-C 2 m',    'Carga 100 W y datos 10 Gbps',       990,    'USD', 0)
        ON CONFLICT DO NOTHING;
        SQL;

    public static function connect(): PDO
    {
        $env = static fn(string $k, string $d): string => getenv($k) ?: $d;
        $pdo = new PDO(
            sprintf('pgsql:host=%s;dbname=%s', $env('PGHOST', 'localhost'), $env('PGDATABASE', 'catalog')),
            $env('PGUSER', 'saga'),
            $env('PGPASSWORD', 'saga'),
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC],
        );
        return $pdo;
    }

    public static function migrate(PDO $pdo): void
    {
        // La API y el consumidor arrancan a la vez: el advisory lock evita migrar dos veces en paralelo.
        $pdo->exec('SELECT pg_advisory_lock(46)');
        try {
            $pdo->exec(self::SCHEMA);
        } finally {
            $pdo->exec('SELECT pg_advisory_unlock(46)');
        }
    }
}
