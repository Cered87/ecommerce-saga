// Mensajería común: sobre JSON, consumo con ack manual y publicación con confirms.
// RabbitMQ.Client 7 reconecta solo (automatic recovery) y espera cada confirmación en BasicPublishAsync.
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;

namespace Payment;

public record Envelope(
    string MessageId, string? SagaId, string Type, int Version, string OccurredAt, string Source, JsonNode Payload);

public record Outgoing(string Exchange, string RoutingKey, Envelope Envelope);

public static class Messaging
{
    public const string Source = "payment-service";

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never,
    };

    public static Envelope NewEnvelope(string type, string? sagaId, object payload) => new(
        Guid.NewGuid().ToString(), sagaId, type, 1,
        DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"), Source,
        JsonSerializer.SerializeToNode(payload, Json)!);

    /// <summary>Respuesta al orquestador (contracts/schemas/saga-reply.schema.json).</summary>
    public static Outgoing Reply(Envelope cmd, string type, string orderId, string outcome,
                                 string? reason = null, object? data = null) =>
        new("saga.replies", "saga.reply", NewEnvelope(type, cmd.SagaId, new
        {
            order_id = orderId, step = "payment", outcome, reason, data = data ?? new { },
        }));

    public static async Task ConsumeAsync(IConnection conn, string queue,
                                          Func<Envelope, Task<List<Outgoing>>> handle, CancellationToken ct)
    {
        var pub = await conn.CreateChannelAsync(new CreateChannelOptions(
            publisherConfirmationsEnabled: true, publisherConfirmationTrackingEnabled: true), ct);
        var ch = await conn.CreateChannelAsync(cancellationToken: ct);
        await ch.BasicQosAsync(0, 10, false, ct);

        var consumer = new AsyncEventingBasicConsumer(ch);
        consumer.ReceivedAsync += async (_, delivery) =>
        {
            Envelope? cmd = null;
            try
            {
                cmd = JsonSerializer.Deserialize<Envelope>(delivery.Body.Span, Json)!;
                foreach (var m in await handle(cmd))
                {
                    var props = new BasicProperties
                    {
                        ContentType = "application/json",
                        DeliveryMode = DeliveryModes.Persistent,
                        MessageId = m.Envelope.MessageId,
                        CorrelationId = m.Envelope.SagaId,
                        Type = m.Envelope.Type,
                        AppId = Source,
                    };
                    var body = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(m.Envelope, Json));
                    await pub.BasicPublishAsync(m.Exchange, m.RoutingKey, false, props, body, ct);
                }
                await ch.BasicAckAsync(delivery.DeliveryTag, false, ct);
            }
            catch (Exception ex)
            {
                // Error técnico: requeue. La quorum queue lo manda a saga.dlx tras 5 entregas.
                Console.Error.WriteLine($"error handling {cmd?.MessageId} ({cmd?.Type}); requeueing: {ex}");
                await Task.Delay(500, ct);
                await ch.BasicNackAsync(delivery.DeliveryTag, false, true, ct);
            }
        };
        await ch.BasicConsumeAsync(queue, autoAck: false, consumerTag: $"{Source}-{Guid.NewGuid()}",
                                   noLocal: false, exclusive: false, arguments: null, consumer: consumer,
                                   cancellationToken: ct);
    }
}
