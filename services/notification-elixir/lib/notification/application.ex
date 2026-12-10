defmodule Notification.Application do
  @moduledoc """
  Notification Service (Elixir · Broadway).

  Escucha order.confirmed, order.cancelled y shipping.scheduled y avisa al cliente.
  Broadway da concurrencia, back-pressure y ack/requeue automáticos.
  """
  use Application

  @impl true
  def start(_type, _args) do
    env = &System.get_env/2

    children = [
      {Postgrex,
       name: Notification.DB,
       hostname: env.("PGHOST", "localhost"),
       username: env.("PGUSER", "saga"),
       password: env.("PGPASSWORD", "saga"),
       database: env.("PGDATABASE", "notifications")},
      Notification.Migrator,
      {Notification.Pipeline, amqp_url: env.("AMQP_URL", "amqp://saga:saga@localhost:5672/ecommerce")}
    ]

    Supervisor.start_link(children, strategy: :rest_for_one, name: Notification.Supervisor)
  end
end
