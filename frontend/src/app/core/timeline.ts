import { Order, SAGA_STEPS, SagaDetail, SagaStep } from './models';

export type StepKind = 'done' | 'current' | 'pending' | 'failed' | 'undone';

export interface TimelineStep {
  key: string;
  kind: StepKind;
  title: string;
  detail: string;
  at: string | null;
}

interface StepCopy {
  current: [string, string];
  done: (data: Record<string, unknown>) => [string, string];
  failed: string;
  undone: (data: Record<string, unknown>) => [string, string] | null;
  timeout: string;
}

/** Textos para el cliente: nada de nombres técnicos de mensajes. */
const COPY: Record<SagaStep, StepCopy> = {
  customer: {
    current: ['Verificando tu cuenta', 'Suele tardar unos segundos'],
    done: () => ['Cuenta verificada', 'Tu cuenta está activa y tiene crédito disponible'],
    failed: 'No pudimos validar tu cuenta',
    undone: () => ['Crédito liberado', 'Tu crédito disponible quedó como antes'],
    timeout: 'No pudimos verificar tu cuenta a tiempo',
  },
  inventory: {
    current: ['Reservando stock', 'Apartando los productos para ti'],
    done: () => ['Stock reservado', 'Apartamos los productos para ti'],
    failed: 'Sin stock suficiente',
    undone: () => ['Stock liberado', 'Los productos vuelven a estar disponibles'],
    timeout: 'No pudimos reservar el stock a tiempo',
  },
  payment: {
    current: ['Procesando el pago', 'Suele tardar unos segundos'],
    done: (d) => ['Pago aprobado', d['payment_id'] ? `Cobro ${d['payment_id']}` : 'Cobro realizado'],
    failed: 'Pago rechazado',
    undone: (d) => (Number(d['refunded_cents'] ?? 0) > 0 ? ['Pago reembolsado', 'Devolvimos el cobro a tu tarjeta'] : null),
    timeout: 'No tuvimos respuesta del pago a tiempo',
  },
  shipping: {
    current: ['Programando el envío', 'Asignando un transportista'],
    done: (d) => [
      'Envío programado',
      d['tracking_number'] ? `${d['carrier'] ?? 'Transportista'} · seguimiento ${d['tracking_number']}` : 'Transportista asignado',
    ],
    failed: 'No pudimos programar el envío',
    undone: () => ['Envío cancelado', 'Anulamos el envío'],
    timeout: 'No pudimos programar el envío a tiempo',
  },
};

const OUTCOME: Record<string, { step: SagaStep; outcome: 'done' | 'failed' | 'undone' }> = {};
for (const [step, ok, ko, undo] of [
  ['customer', 'customer.validated', 'customer.rejected', 'customer.released'],
  ['inventory', 'inventory.reserved', 'inventory.reservation_failed', 'inventory.released'],
  ['payment', 'payment.completed', 'payment.failed', 'payment.refunded'],
  ['shipping', 'shipping.scheduled', 'shipping.failed', 'shipping.cancelled'],
] as const) {
  OUTCOME[ok] = { step, outcome: 'done' };
  OUTCOME[ko] = { step, outcome: 'failed' };
  OUTCOME[undo] = { step, outcome: 'undone' };
}

/**
 * Convierte el estado del pedido y el historial de su Saga en los pasos que ve el cliente.
 * `saga` puede ser null: el orquestador todavía no recibió order.created.
 */
export function buildTimeline(order: Order, saga: SagaDetail | null, placedAt: string | null): TimelineStep[] {
  const log = saga?.log ?? [];
  const steps: TimelineStep[] = [
    { key: 'received', kind: 'done', title: 'Pedido recibido', detail: 'Lo registramos y empezamos a procesarlo', at: placedAt ?? log[0]?.created_at ?? null },
  ];
  const done = new Set<SagaStep>();
  const seen = new Set<string>();
  let failed = false;

  for (const e of log) {
    if (!e.type || seen.has(e.type)) continue; // reintentos y respuestas tardías: una vez cada una
    seen.add(e.type);
    const data = e.data ?? {};

    if (e.type === 'saga.timeout') {
      const step = data['step'] as SagaStep;
      failed = true;
      steps.push({ key: e.type, kind: 'failed', title: COPY[step]?.timeout ?? 'Un paso no respondió a tiempo', detail: 'Por seguridad deshicimos todo lo reservado', at: e.created_at });
      continue;
    }
    const o = OUTCOME[e.type];
    if (!o) continue;
    const copy = COPY[o.step];
    if (o.outcome === 'done') {
      done.add(o.step);
      const [title, detail] = copy.done(data);
      steps.push({ key: e.type, kind: 'done', title, detail, at: e.created_at });
    } else if (o.outcome === 'failed') {
      failed = true;
      steps.push({ key: e.type, kind: 'failed', title: copy.failed, detail: capitalize(e.reason ?? 'Motivo no informado'), at: e.created_at });
    } else {
      // Solo se cuenta lo que el cliente vio pasar (o un cobro real que se devuelve).
      const undone = copy.undone(data);
      if (undone && (done.has(o.step) || o.step === 'payment')) {
        steps.push({ key: e.type, kind: 'undone', title: undone[0], detail: undone[1], at: e.created_at });
      }
    }
  }

  if (order.status === 'pending') {
    if (failed) {
      steps.push({ key: 'compensating', kind: 'current', title: 'Deshaciendo lo reservado', detail: 'No se te cobrará nada', at: null });
    } else {
      const next = SAGA_STEPS.filter((s) => !done.has(s));
      next.forEach((s, i) => {
        const [title, detail] = i === 0 ? COPY[s].current : [COPY[s].done({})[0], ''];
        steps.push({ key: `next-${s}`, kind: i === 0 ? 'current' : 'pending', title, detail, at: null });
      });
    }
  }
  return steps;
}

/** Datos del envío, si la Saga llegó a programarlo. */
export function shipmentOf(saga: SagaDetail | null): { carrier: string; tracking: string } | null {
  const e = saga?.log.find((l) => l.type === 'shipping.scheduled');
  const d = e?.data;
  return d && d['tracking_number'] ? { carrier: String(d['carrier'] ?? ''), tracking: String(d['tracking_number']) } : null;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
