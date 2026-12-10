#!/usr/bin/env bash
# Prueba de punta a punta de la Saga: 6 escenarios, cada uno con su resultado esperado.
#   ORDER_URL  API de pedidos   (por defecto el gateway: http://localhost:8000)
#   SAGA_URL   orquestador      (por defecto http://localhost:8080)
#   STEP_TIMEOUT_WAIT  segundos máximos por pedido (el escenario de timeout tarda ~35 s)
set -uo pipefail
ORDER_URL=${ORDER_URL:-http://localhost:8000}
SAGA_URL=${SAGA_URL:-http://localhost:8080}
WAIT=${STEP_TIMEOUT_WAIT:-60}
pass=0; fail=0

order() { # customer sku qty price token country
  cat <<JSON
{"customer_id":"$1","items":[{"sku":"$2","qty":$3,"unit_price_cents":$4}],"currency":"USD",
 "payment_token":"$5","shipping_address":{"line1":"Calle Falsa 123","city":"Ciudad","country":"$6"}}
JSON
}

run() { # name expected_status expected_reason_fragment json
  local name=$1 expected=$2 fragment=$3 body=$4
  local id status reason
  id=$(curl -sf -XPOST "$ORDER_URL/orders" -H 'content-type: application/json' -d "$body" \
        | python3 -c 'import sys,json;print(json.load(sys.stdin)["order_id"])') || { echo "✗ $name: POST failed"; fail=$((fail+1)); return; }
  for _ in $(seq 1 "$WAIT"); do
    read -r status reason < <(curl -sf "$ORDER_URL/orders/$id" \
        | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["status"], d.get("reason") or "")')
    [[ $status != pending ]] && break
    sleep 1
  done
  if [[ $status == "$expected" && $reason == *"$fragment"* ]]; then
    echo "✓ $name → $status${reason:+ ($reason)}"; pass=$((pass+1))
  else
    echo "✗ $name → $status ($reason); expected $expected ($fragment)"; fail=$((fail+1))
  fi
  curl -sf "$SAGA_URL/sagas/$id" | python3 -c '
import sys,json
for e in json.load(sys.stdin)["log"]: print("    ·", e["entry"])' 2>/dev/null
}

run "Compra exitosa"            confirmed ""                     "$(order c-1001 TEC-001 2 4599 tok_ok CL)"
run "Pago rechazado"            cancelled "tarjeta rechazada"    "$(order c-1001 MOU-002 1 2999 tok_declined MX)"
run "Sin stock"                 cancelled "stock insuficiente"   "$(order c-1001 CAB-004 1 990 tok_ok CL)"
run "País sin envíos"           cancelled "no hacemos envíos"    "$(order c-1001 MOU-002 1 2999 tok_ok BR)"
run "Crédito insuficiente"      cancelled "crédito insuficiente" "$(order c-1002 MON-003 1 189990 tok_ok CL)"
run "Respuesta perdida (timeout)" cancelled "timeout"            "$(order c-1001 MOU-002 1 2999 tok_timeout ES)"

echo; echo "$pass ok, $fail fallidos"
[[ $fail == 0 ]]
