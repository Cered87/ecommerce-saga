defmodule Notification.Migrator do
  @moduledoc "Crea la tabla al arrancar y termina (:ignore)."
  use GenServer

  def start_link(_), do: GenServer.start_link(__MODULE__, nil)

  @impl true
  def init(nil) do
    Postgrex.query!(Notification.DB, """
    CREATE TABLE IF NOT EXISTS notifications (
        message_id  uuid PRIMARY KEY,      -- idempotencia: un evento duplicado no avisa dos veces
        customer_id text NOT NULL,
        order_id    uuid NOT NULL,
        channel     text NOT NULL,         -- email | push
        subject     text NOT NULL,
        body        text NOT NULL,
        sent_at     timestamptz NOT NULL DEFAULT now()
    )
    """, [])

    :ignore
  end
end
