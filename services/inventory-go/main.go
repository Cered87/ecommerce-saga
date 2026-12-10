// Inventory Service (Go).
//
// Comandos: inventory.reserve / inventory.release (compensación).
// Respuestas: inventory.reserved | inventory.reservation_failed | inventory.released.
// Eventos:   inventory.stock_changed en domain.events (lo escucha Catalog).
//
// Puede correr con varias réplicas: el stock se protege con SELECT ... FOR UPDATE.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	amqp "github.com/rabbitmq/amqp091-go"
)

const schema = `
CREATE TABLE IF NOT EXISTS stock (
    sku        text PRIMARY KEY,
    available  int  NOT NULL CHECK (available >= 0)
);
CREATE TABLE IF NOT EXISTS reservations (
    order_id   uuid PRIMARY KEY,
    status     text NOT NULL,          -- RESERVED | RELEASED
    items      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   uuid PRIMARY KEY,
    outgoing     jsonb NOT NULL,       -- respuesta guardada, para reenviarla ante duplicados
    processed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO stock (sku, available) VALUES
    ('TEC-001', 50), ('MOU-002', 100), ('MON-003', 3), ('CAB-004', 0)
ON CONFLICT DO NOTHING;
`

type Item struct {
	Sku string `json:"sku"`
	Qty int    `json:"qty"`
}

type OrderSnapshot struct {
	OrderID string `json:"order_id"`
	Items   []Item `json:"items"`
}

type Service struct{ db *pgxpool.Pool }

func main() {
	ctx := context.Background()
	db, err := pgxpool.New(ctx, "") // lee PGHOST, PGUSER, PGPASSWORD, PGDATABASE
	if err != nil {
		log.Fatal(err)
	}
	if err := migrate(ctx, db); err != nil {
		log.Fatal("migrate: ", err)
	}
	conn, err := amqp.DialConfig(env("AMQP_URL", "amqp://saga:saga@localhost:5672/ecommerce"),
		amqp.Config{Properties: amqp.Table{"connection_name": source}})
	if err != nil {
		log.Fatal(err)
	}
	pub, err := NewPublisher(conn)
	if err != nil {
		log.Fatal(err)
	}
	svc := &Service{db: db}
	log.Println("inventory-service ready")
	log.Fatal(Consume(conn, "inventory.commands", 4, pub, svc.Handle))
}

func migrate(ctx context.Context, db *pgxpool.Pool) error {
	conn, err := db.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	// Varias réplicas arrancan a la vez: un advisory lock evita migraciones simultáneas.
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock(42)"); err != nil {
		return err
	}
	defer conn.Exec(ctx, "SELECT pg_advisory_unlock(42)")
	_, err = conn.Exec(ctx, schema)
	return err
}

// Handle es idempotente: si el message_id ya se procesó, devuelve la misma respuesta guardada.
func (s *Service) Handle(ctx context.Context, cmd Envelope) ([]Outgoing, error) {
	var snap OrderSnapshot
	if err := json.Unmarshal(cmd.Payload, &snap); err != nil {
		return nil, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// Serializa los mensajes del mismo pedido (p. ej. reserve y release casi simultáneos).
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", snap.OrderID); err != nil {
		return nil, err
	}

	var stored []Outgoing
	err = tx.QueryRow(ctx, "SELECT outgoing FROM processed_messages WHERE message_id = $1", cmd.MessageID).Scan(&stored)
	if err == nil {
		log.Printf("duplicate %s: resending stored reply", cmd.MessageID)
		return stored, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	var out []Outgoing
	switch cmd.Type {
	case "inventory.reserve":
		out, err = s.reserve(ctx, tx, cmd, snap)
	case "inventory.release":
		out, err = s.release(ctx, tx, cmd, snap)
	default:
		err = fmt.Errorf("unknown command %q", cmd.Type)
	}
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "INSERT INTO processed_messages (message_id, outgoing) VALUES ($1, $2)",
		cmd.MessageID, out); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

func (s *Service) reserve(ctx context.Context, tx pgx.Tx, cmd Envelope, snap OrderSnapshot) ([]Outgoing, error) {
	fail := func(reason string) []Outgoing {
		log.Printf("order %s: reservation failed: %s", snap.OrderID, reason)
		return []Outgoing{reply(cmd, "inventory.reservation_failed", snap.OrderID, "failed", &reason)}
	}

	var status string
	err := tx.QueryRow(ctx, "SELECT status FROM reservations WHERE order_id = $1 FOR UPDATE", snap.OrderID).Scan(&status)
	switch {
	case err == nil && status == "RESERVED":
		return []Outgoing{reply(cmd, "inventory.reserved", snap.OrderID, "succeeded", nil)}, nil
	case err == nil && status == "RELEASED":
		// La compensación llegó antes que la reserva (timeout del orquestador): no reservar.
		return fail("el pedido ya fue compensado"), nil
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}

	// Se agrupan los SKU y se bloquean en orden alfabético para evitar deadlocks entre réplicas.
	qty := map[string]int{}
	for _, it := range snap.Items {
		qty[it.Sku] += it.Qty
	}
	skus := make([]string, 0, len(qty))
	for sku := range qty {
		skus = append(skus, sku)
	}
	sort.Strings(skus)

	available := map[string]int{}
	for _, sku := range skus {
		var n int
		err := tx.QueryRow(ctx, "SELECT available FROM stock WHERE sku = $1 FOR UPDATE", sku).Scan(&n)
		if errors.Is(err, pgx.ErrNoRows) {
			return fail("el producto " + sku + " no existe"), nil
		}
		if err != nil {
			return nil, err
		}
		if n < qty[sku] {
			return fail(fmt.Sprintf("stock insuficiente de %s (disponible %d, pedido %d)", sku, n, qty[sku])), nil
		}
		available[sku] = n - qty[sku]
	}

	out := []Outgoing{reply(cmd, "inventory.reserved", snap.OrderID, "succeeded", nil)}
	for _, sku := range skus {
		if _, err := tx.Exec(ctx, "UPDATE stock SET available = $2 WHERE sku = $1", sku, available[sku]); err != nil {
			return nil, err
		}
		out = append(out, event("inventory.stock_changed", cmd.SagaID, map[string]any{"sku": sku, "available": available[sku]}))
	}
	items, _ := json.Marshal(qty)
	if _, err := tx.Exec(ctx, "INSERT INTO reservations (order_id, status, items) VALUES ($1, 'RESERVED', $2)",
		snap.OrderID, items); err != nil {
		return nil, err
	}
	log.Printf("order %s: reserved %v", snap.OrderID, qty)
	return out, nil
}

func (s *Service) release(ctx context.Context, tx pgx.Tx, cmd Envelope, snap OrderSnapshot) ([]Outgoing, error) {
	out := []Outgoing{reply(cmd, "inventory.released", snap.OrderID, "compensated", nil)}

	var status string
	var qty map[string]int
	err := tx.QueryRow(ctx, "SELECT status, items FROM reservations WHERE order_id = $1 FOR UPDATE", snap.OrderID).Scan(&status, &qty)
	if errors.Is(err, pgx.ErrNoRows) {
		// Nunca se reservó: se deja una marca para rechazar una reserva que llegue tarde.
		_, err = tx.Exec(ctx, "INSERT INTO reservations (order_id, status, items) VALUES ($1, 'RELEASED', '{}')", snap.OrderID)
		return out, err
	}
	if err != nil || status == "RELEASED" {
		return out, err
	}

	skus := make([]string, 0, len(qty))
	for sku := range qty {
		skus = append(skus, sku)
	}
	sort.Strings(skus)
	for _, sku := range skus {
		var n int
		if err := tx.QueryRow(ctx, "UPDATE stock SET available = available + $2 WHERE sku = $1 RETURNING available",
			sku, qty[sku]).Scan(&n); err != nil {
			return nil, err
		}
		out = append(out, event("inventory.stock_changed", cmd.SagaID, map[string]any{"sku": sku, "available": n}))
	}
	_, err = tx.Exec(ctx, "UPDATE reservations SET status = 'RELEASED', updated_at = now() WHERE order_id = $1", snap.OrderID)
	log.Printf("order %s: released %v", snap.OrderID, qty)
	return out, err
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
