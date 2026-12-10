package main

// Mensajería común: sobre JSON, consumo con ack manual y publicación con confirms.
// Si se pierde la conexión con RabbitMQ el proceso termina y Docker lo reinicia
// (restart: unless-stopped): es más simple y seguro que reconectar a mano.

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
)

const source = "inventory-service"

type Envelope struct {
	MessageID  string          `json:"message_id"`
	SagaID     *string         `json:"saga_id"`
	Type       string          `json:"type"`
	Version    int             `json:"version"`
	OccurredAt string          `json:"occurred_at"`
	Source     string          `json:"source"`
	Payload    json.RawMessage `json:"payload"`
}

// Outgoing es un mensaje por publicar. Se guarda en processed_messages para
// poder reenviarlo idéntico si el comando llega duplicado.
type Outgoing struct {
	Exchange   string   `json:"exchange"`
	RoutingKey string   `json:"routing_key"`
	Envelope   Envelope `json:"envelope"`
}

func newEnvelope(typ string, sagaID *string, payload any) Envelope {
	body, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}
	return Envelope{
		MessageID:  uuid.NewString(),
		SagaID:     sagaID,
		Type:       typ,
		Version:    1,
		OccurredAt: time.Now().UTC().Format(time.RFC3339Nano),
		Source:     source,
		Payload:    body,
	}
}

// SagaReply sigue contracts/schemas/saga-reply.schema.json.
type SagaReply struct {
	OrderID string  `json:"order_id"`
	Step    string  `json:"step"`
	Outcome string  `json:"outcome"` // succeeded | failed | compensated
	Reason  *string `json:"reason"`
}

func reply(cmd Envelope, typ, orderID, outcome string, reason *string) Outgoing {
	return Outgoing{
		Exchange:   "saga.replies",
		RoutingKey: "saga.reply",
		Envelope: newEnvelope(typ, cmd.SagaID, SagaReply{
			OrderID: orderID, Step: "inventory", Outcome: outcome, Reason: reason,
		}),
	}
}

func event(typ string, sagaID *string, payload any) Outgoing {
	return Outgoing{Exchange: "domain.events", RoutingKey: typ, Envelope: newEnvelope(typ, sagaID, payload)}
}

type Publisher struct {
	mu sync.Mutex
	ch *amqp.Channel
}

func NewPublisher(conn *amqp.Connection) (*Publisher, error) {
	ch, err := conn.Channel()
	if err != nil {
		return nil, err
	}
	if err := ch.Confirm(false); err != nil {
		return nil, err
	}
	return &Publisher{ch: ch}, nil
}

// Publish espera la confirmación del broker de cada mensaje.
func (p *Publisher) Publish(ctx context.Context, msgs []Outgoing) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, m := range msgs {
		body, err := json.Marshal(m.Envelope)
		if err != nil {
			return err
		}
		correlation := ""
		if m.Envelope.SagaID != nil {
			correlation = *m.Envelope.SagaID
		}
		dc, err := p.ch.PublishWithDeferredConfirmWithContext(ctx, m.Exchange, m.RoutingKey, false, false, amqp.Publishing{
			ContentType:   "application/json",
			DeliveryMode:  amqp.Persistent,
			MessageId:     m.Envelope.MessageID,
			CorrelationId: correlation,
			Type:          m.Envelope.Type,
			AppId:         source,
			Timestamp:     time.Now(),
			Body:          body,
		})
		if err != nil {
			return err
		}
		ok, err := dc.WaitContext(ctx)
		if err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("broker nacked message %s", m.Envelope.MessageID)
		}
	}
	return nil
}

// Consume procesa la cola con `workers` goroutines. handle devuelve los mensajes a publicar;
// se publican y solo entonces se hace ack. Ante un error técnico, nack con requeue: la quorum
// queue cuenta las entregas y lo manda a saga.dlx tras 5 intentos.
func Consume(conn *amqp.Connection, queue string, workers int, pub *Publisher,
	handle func(context.Context, Envelope) ([]Outgoing, error)) error {
	ch, err := conn.Channel()
	if err != nil {
		return err
	}
	if err := ch.Qos(10, 0, false); err != nil {
		return err
	}
	deliveries, err := ch.Consume(queue, source, false, false, false, false, nil)
	if err != nil {
		return err
	}
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for d := range deliveries {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				var env Envelope
				err := json.Unmarshal(d.Body, &env)
				var out []Outgoing
				if err == nil {
					out, err = handle(ctx, env)
				}
				if err == nil {
					err = pub.Publish(ctx, out)
				}
				cancel()
				if err != nil {
					log.Printf("error handling %s (%s): %v; requeueing", env.MessageID, env.Type, err)
					time.Sleep(500 * time.Millisecond)
					_ = d.Nack(false, true)
					continue
				}
				_ = d.Ack(false)
			}
		}()
	}
	wg.Wait()
	return fmt.Errorf("delivery channel closed")
}
