// Payment Service (C# · .NET 8).
//
// Comandos:   payment.process / payment.refund (compensación).
// Respuestas: payment.completed | payment.failed | payment.refunded.
//
// Pasarela simulada según payment_token:
//   tok_declined     → tarjeta rechazada
//   tok_insufficient → fondos insuficientes
//   tok_timeout      → cobra pero "pierde" la respuesta (para probar el timeout del orquestador)
//   cualquier otro   → cobro aprobado
using System.Text.Json;
using Npgsql;
using Payment;
using RabbitMQ.Client;

string Env(string key, string def) => Environment.GetEnvironmentVariable(key) is { Length: > 0 } v ? v : def;

var dataSource = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder
{
    Host = Env("PGHOST", "localhost"),
    Username = Env("PGUSER", "saga"),
    Password = Env("PGPASSWORD", "saga"),
    Database = Env("PGDATABASE", "payments"),
}.ConnectionString);

await using (var conn = await dataSource.OpenConnectionAsync())
{
    // Advisory lock en la misma conexión: evita migraciones simultáneas entre réplicas.
    await using var cmd = new NpgsqlCommand("""
        SELECT pg_advisory_lock(44);
        CREATE TABLE IF NOT EXISTS payments (
            order_id     uuid PRIMARY KEY,
            status       text   NOT NULL,      -- CHARGED | DECLINED | REFUNDED | VOIDED
            amount_cents bigint NOT NULL,
            currency     char(3),
            payment_id   text,
            reason       text,
            updated_at   timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS processed_messages (
            message_id   uuid PRIMARY KEY,
            outgoing     jsonb NOT NULL,
            processed_at timestamptz NOT NULL DEFAULT now()
        );
        SELECT pg_advisory_unlock(44);
        """, conn);
    await cmd.ExecuteNonQueryAsync();
}

var factory = new ConnectionFactory
{
    Uri = new Uri(Env("AMQP_URL", "amqp://saga:saga@localhost:5672/ecommerce")),
    ClientProvidedName = Messaging.Source,
    AutomaticRecoveryEnabled = true,
};
await using var connection = await factory.CreateConnectionAsync();
using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
AppDomain.CurrentDomain.ProcessExit += (_, _) => cts.Cancel();

await Messaging.ConsumeAsync(connection, "payment.commands", Handle, cts.Token);
Console.WriteLine("payment-service ready");
try { await Task.Delay(Timeout.Infinite, cts.Token); } catch (TaskCanceledException) { }

// ------------------------------------------------------------------ handlers
async Task<List<Outgoing>> Handle(Envelope cmd)
{
    var orderId = cmd.Payload["order_id"]!.GetValue<string>();
    await using var conn = await dataSource.OpenConnectionAsync();
    await using var tx = await conn.BeginTransactionAsync();
    // Serializa los mensajes del mismo pedido (p. ej. process y refund casi simultáneos).
    await using (var lk = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtext(@o))", conn, tx))
    {
        lk.Parameters.AddWithValue("o", orderId);
        await lk.ExecuteNonQueryAsync();
    }

    // Idempotencia: si el comando ya se procesó, se reenvía la misma respuesta.
    await using (var q = new NpgsqlCommand("SELECT outgoing FROM processed_messages WHERE message_id = @id", conn, tx))
    {
        q.Parameters.AddWithValue("id", Guid.Parse(cmd.MessageId));
        if (await q.ExecuteScalarAsync() is string stored)
        {
            Console.WriteLine($"duplicate {cmd.MessageId}: resending stored reply");
            return JsonSerializer.Deserialize<List<Outgoing>>(stored, Messaging.Json)!;
        }
    }

    var outgoing = cmd.Type switch
    {
        "payment.process" => await Process(conn, tx, cmd, orderId),
        "payment.refund" => await Refund(conn, tx, cmd, orderId),
        _ => throw new InvalidOperationException($"unknown command {cmd.Type}"),
    };

    await using (var ins = new NpgsqlCommand(
        "INSERT INTO processed_messages (message_id, outgoing) VALUES (@id, @out::jsonb)", conn, tx))
    {
        ins.Parameters.AddWithValue("id", Guid.Parse(cmd.MessageId));
        ins.Parameters.AddWithValue("out", JsonSerializer.Serialize(outgoing, Messaging.Json));
        await ins.ExecuteNonQueryAsync();
    }
    await tx.CommitAsync();
    return outgoing;
}

async Task<List<Outgoing>> Process(NpgsqlConnection conn, NpgsqlTransaction tx, Envelope cmd, string orderId)
{
    var amount = cmd.Payload["total_cents"]!.GetValue<long>();
    var currency = cmd.Payload["currency"]!.GetValue<string>();
    var token = cmd.Payload["payment_token"]!.GetValue<string>();

    await using (var q = new NpgsqlCommand(
        "SELECT status, payment_id, reason FROM payments WHERE order_id = @o FOR UPDATE", conn, tx))
    {
        q.Parameters.AddWithValue("o", Guid.Parse(orderId));
        await using var r = await q.ExecuteReaderAsync();
        if (await r.ReadAsync())
        {
            var status = r.GetString(0);
            var paymentId = r.IsDBNull(1) ? null : r.GetString(1);
            var reason = r.IsDBNull(2) ? null : r.GetString(2);
            return status switch
            {
                "CHARGED" => [Messaging.Reply(cmd, "payment.completed", orderId, "succeeded", null, new { payment_id = paymentId })],
                "DECLINED" => [Messaging.Reply(cmd, "payment.failed", orderId, "failed", reason)],
                _ => [Messaging.Reply(cmd, "payment.failed", orderId, "failed", "el pedido ya fue compensado")],
            };
        }
    }

    string? declineReason = token switch
    {
        "tok_declined" => "tarjeta rechazada",
        "tok_insufficient" => "fondos insuficientes",
        _ => null,
    };
    var newPaymentId = declineReason is null ? $"pay_{Guid.NewGuid():N}"[..16] : null;

    await using (var ins = new NpgsqlCommand("""
        INSERT INTO payments (order_id, status, amount_cents, currency, payment_id, reason)
        VALUES (@o, @s, @a, @c, @p, @r)
        """, conn, tx))
    {
        ins.Parameters.AddWithValue("o", Guid.Parse(orderId));
        ins.Parameters.AddWithValue("s", declineReason is null ? "CHARGED" : "DECLINED");
        ins.Parameters.AddWithValue("a", amount);
        ins.Parameters.AddWithValue("c", currency);
        ins.Parameters.AddWithValue("p", (object?)newPaymentId ?? DBNull.Value);
        ins.Parameters.AddWithValue("r", (object?)declineReason ?? DBNull.Value);
        await ins.ExecuteNonQueryAsync();
    }

    if (declineReason is not null)
    {
        Console.WriteLine($"order {orderId}: payment declined ({declineReason})");
        return [Messaging.Reply(cmd, "payment.failed", orderId, "failed", declineReason)];
    }
    if (token == "tok_timeout")
    {
        Console.WriteLine($"order {orderId}: charged {amount} {currency} but simulating a lost reply");
        return [];
    }
    Console.WriteLine($"order {orderId}: charged {amount} {currency} as {newPaymentId}");
    return [Messaging.Reply(cmd, "payment.completed", orderId, "succeeded", null, new { payment_id = newPaymentId })];
}

async Task<List<Outgoing>> Refund(NpgsqlConnection conn, NpgsqlTransaction tx, Envelope cmd, string orderId)
{
    var amount = cmd.Payload["total_cents"]!.GetValue<long>();
    // CHARGED → REFUNDED. Si no existía, queda VOIDED para rechazar un cobro que llegue tarde.
    await using var upsert = new NpgsqlCommand("""
        INSERT INTO payments (order_id, status, amount_cents) VALUES (@o, 'VOIDED', 0)
        ON CONFLICT (order_id) DO UPDATE SET status = 'REFUNDED', updated_at = now()
        WHERE payments.status = 'CHARGED'
        RETURNING status
        """, conn, tx);
    upsert.Parameters.AddWithValue("o", Guid.Parse(orderId));
    var result = await upsert.ExecuteScalarAsync() as string;
    Console.WriteLine($"order {orderId}: refund -> {result ?? "nothing to refund"}");
    return [Messaging.Reply(cmd, "payment.refunded", orderId, "compensated", null,
        new { refunded_cents = result == "REFUNDED" ? amount : 0 })];
}
