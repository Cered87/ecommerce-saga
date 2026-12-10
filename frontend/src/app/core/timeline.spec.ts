import { describe, expect, it } from 'vitest';
import { Order, SagaDetail, SagaLogEntry } from './models';
import { buildTimeline, shipmentOf } from './timeline';

const order = (status: Order['status'], reason: string | null = null): Order => ({
  order_id: 'o1', status, total_cents: 9198, currency: 'USD', reason,
});

const saga = (...log: Partial<SagaLogEntry>[]): SagaDetail => ({
  saga_id: 'o1', order_id: 'o1', status: 'RUNNING', current_step: 'customer', failure_reason: null,
  created_at: 't0', updated_at: 't0',
  log: log.map((l, i) => ({ created_at: `t${i}`, type: null, entry: '', reason: null, data: null, ...l })),
});

const view = (steps: ReturnType<typeof buildTimeline>) => steps.map((s) => `${s.kind}:${s.title}`);

describe('buildTimeline', () => {
  it('shows every step as upcoming before the saga exists', () => {
    expect(view(buildTimeline(order('pending'), null, 'now'))).toEqual([
      'done:Pedido recibido',
      'current:Verificando tu cuenta',
      'pending:Stock reservado',
      'pending:Pago aprobado',
      'pending:Envío programado',
    ]);
  });

  it('marks the next step as current while the saga runs', () => {
    const s = saga({ type: 'saga.started' }, { type: 'customer.validated' }, { type: 'inventory.reserved' });
    expect(view(buildTimeline(order('pending'), s, null)).slice(-3)).toEqual([
      'done:Stock reservado',
      'current:Procesando el pago',
      'pending:Envío programado',
    ]);
  });

  it('shows tracking data when the order is confirmed', () => {
    const s = saga(
      { type: 'customer.validated' }, { type: 'inventory.reserved' },
      { type: 'payment.completed', data: { payment_id: 'pay_1' } },
      { type: 'shipping.scheduled', data: { carrier: 'Chilexpress', tracking_number: 'TRK-1' } },
      { type: 'saga.completed' },
    );
    const steps = buildTimeline(order('confirmed'), s, null);
    expect(steps.at(-1)).toMatchObject({ kind: 'done', detail: 'Chilexpress · seguimiento TRK-1' });
    expect(steps.some((x) => x.kind === 'current' || x.kind === 'pending')).toBe(false);
    expect(shipmentOf(s)).toEqual({ carrier: 'Chilexpress', tracking: 'TRK-1' });
  });

  it('shows the failure and the compensations in order when payment is declined', () => {
    const s = saga(
      { type: 'customer.validated' }, { type: 'inventory.reserved' },
      { type: 'payment.failed', reason: 'tarjeta rechazada' },
      { type: 'inventory.released' }, { type: 'customer.released' }, { type: 'saga.cancelled' },
    );
    expect(view(buildTimeline(order('cancelled', 'tarjeta rechazada'), s, null)).slice(3)).toEqual([
      'failed:Pago rechazado',
      'undone:Stock liberado',
      'undone:Crédito liberado',
    ]);
  });

  it('hides compensations of steps the customer never saw, but shows a real refund', () => {
    const s = saga(
      { type: 'customer.validated' }, { type: 'inventory.reserved' },
      { type: 'saga.timeout', data: { step: 'payment' } },
      { type: 'payment.refunded', data: { refunded_cents: 2999 } },
      { type: 'shipping.cancelled' },
      { type: 'inventory.released' }, { type: 'customer.released' },
    );
    expect(view(buildTimeline(order('cancelled'), s, null)).slice(3)).toEqual([
      'failed:No tuvimos respuesta del pago a tiempo',
      'undone:Pago reembolsado',
      'undone:Stock liberado',
      'undone:Crédito liberado',
    ]);
  });

  it('says it is undoing while a failed saga is still compensating', () => {
    const s = saga({ type: 'customer.validated' }, { type: 'inventory.reservation_failed', reason: 'stock insuficiente de CAB-004' });
    const steps = buildTimeline(order('pending'), s, null);
    expect(steps.at(-2)).toMatchObject({ kind: 'failed', detail: 'Stock insuficiente de CAB-004' });
    expect(steps.at(-1)).toMatchObject({ kind: 'current', title: 'Deshaciendo lo reservado' });
  });

  it('counts a retried compensation only once', () => {
    const s = saga({ type: 'customer.validated' }, { type: 'payment.failed' }, { type: 'customer.released' }, { type: 'customer.released' });
    expect(buildTimeline(order('cancelled'), s, null).filter((x) => x.kind === 'undone')).toHaveLength(1);
  });
});
