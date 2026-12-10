defmodule Notification.Templates do
  @moduledoc "Qué mensaje recibe el cliente por cada evento. nil = no se avisa."

  def render("order.confirmed", %{"order_id" => id}) do
    {"email", "Tu pedido fue confirmado",
     "¡Gracias por tu compra! Tu pedido #{short(id)} está confirmado y lo estamos preparando."}
  end

  def render("order.cancelled", %{"order_id" => id} = p) do
    {"email", "No pudimos completar tu pedido",
     "Tu pedido #{short(id)} fue cancelado. Motivo: #{p["reason"] || "desconocido"}. " <>
       "No se realizó ningún cobro, o ya fue reembolsado."}
  end

  def render("shipping.scheduled", %{"order_id" => id, "carrier" => carrier, "tracking_number" => tn}) do
    {"push", "Tu pedido va en camino", "El pedido #{short(id)} viaja con #{carrier}. Seguimiento: #{tn}."}
  end

  def render(_type, _payload), do: nil

  defp short(id), do: String.slice(id, 0, 8)
end
