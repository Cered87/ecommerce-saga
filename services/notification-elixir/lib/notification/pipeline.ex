defmodule Notification.Pipeline do
  @moduledoc """
  Consume notification.events. La cola ya existe (definitions.json): no se declara.
  Si handle_message lanza una excepción, el mensaje se reencola (:reject_and_requeue)
  y la quorum queue lo manda a saga.dlx tras 5 entregas.
  """
  use Broadway
  require Logger

  alias Broadway.Message

  def start_link(opts) do
    Broadway.start_link(__MODULE__,
      name: __MODULE__,
      producer: [
        module:
          {BroadwayRabbitMQ.Producer,
           queue: "notification.events",
           connection: Keyword.fetch!(opts, :amqp_url),
           qos: [prefetch_count: 20],
           on_failure: :reject_and_requeue},
        concurrency: 1
      ],
      processors: [default: [concurrency: 5]]
    )
  end

  @impl true
  def handle_message(_processor, %Message{data: data} = message, _context) do
    env = Jason.decode!(data)

    case Notification.Templates.render(env["type"], env["payload"]) do
      nil -> :ok
      {channel, subject, body} -> deliver(env, channel, subject, body)
    end

    message
  end

  # Primero se registra (si ya existía, es un duplicado y no se reenvía) y después se "envía".
  # En producción el envío real iría a un proveedor de email/push.
  defp deliver(env, channel, subject, body) do
    p = env["payload"]

    %{num_rows: inserted} =
      Postgrex.query!(
        Notification.DB,
        """
        INSERT INTO notifications (message_id, customer_id, order_id, channel, subject, body)
        VALUES ($1::text::uuid, $2, $3::text::uuid, $4, $5, $6) ON CONFLICT DO NOTHING
        """,
        [env["message_id"], p["customer_id"], p["order_id"], channel, subject, body]
      )

    if inserted == 1 do
      Logger.info("#{channel} → #{p["customer_id"]}: #{subject} | #{body}")
    else
      Logger.info("duplicate #{env["message_id"]} ignored")
    end
  end
end
