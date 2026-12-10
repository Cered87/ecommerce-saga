import { describe, expect, it } from 'vitest';
import { SagaDetail } from './models';
import { sagaProgress } from './saga-progress';

const detail = (status: SagaDetail['status'], current: SagaDetail['current_step'], types: (string | [string, object])[]): SagaDetail => ({
  saga_id: 's', order_id: 's', status, current_step: current, failure_reason: null, created_at: '', updated_at: '',
  log: types.map((t) => (Array.isArray(t)
    ? { created_at: '', type: t[0], entry: '', reason: null, data: t[1] as Record<string, unknown> }
    : { created_at: '', type: t, entry: '', reason: null, data: null })),
});

describe('sagaProgress', () => {
  it('marks the running step and leaves the rest not run', () => {
    const p = sagaProgress(detail('RUNNING', 'inventory', ['customer.validated']));
    expect(p.map((s) => s.forward)).toEqual(['ok', 'running', 'not_run', 'not_run']);
  });

  it('shows the failed step and the compensations of the earlier ones', () => {
    const p = sagaProgress(detail('CANCELLED', 'customer', [
      'customer.validated', 'inventory.reserved', 'payment.completed', 'shipping.failed',
      'payment.refunded', 'inventory.released', 'customer.released',
    ]));
    expect(p.map((s) => s.forward)).toEqual(['ok', 'ok', 'ok', 'failed']);
    expect(p.map((s) => s.compensation)).toEqual(['compensated', 'compensated', 'compensated', null]);
  });

  it('treats a timeout as a failure of that step and shows the compensation in progress', () => {
    const p = sagaProgress(detail('COMPENSATING', 'payment', ['customer.validated', 'inventory.reserved', ['saga.timeout', { step: 'payment' }]]));
    expect(p[2]).toEqual({ step: 'payment', forward: 'failed', compensation: 'compensating' });
  });
});
