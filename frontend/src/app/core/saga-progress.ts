import { SAGA_STEPS, SagaDetail, SagaLogEntry, SagaStep, SagaStatus } from './models';

const TYPES: Record<SagaStep, { ok: string; ko: string; undo: string }> = {
  customer: { ok: 'customer.validated', ko: 'customer.rejected', undo: 'customer.released' },
  inventory: { ok: 'inventory.reserved', ko: 'inventory.reservation_failed', undo: 'inventory.released' },
  payment: { ok: 'payment.completed', ko: 'payment.failed', undo: 'payment.refunded' },
  shipping: { ok: 'shipping.scheduled', ko: 'shipping.failed', undo: 'shipping.cancelled' },
};

export interface StepProgress {
  step: SagaStep;
  forward: 'ok' | 'failed' | 'running' | 'not_run';
  compensation: 'compensated' | 'compensating' | null;
}

/** Estado de cada paso, hacia adelante y en compensación, para el monitor. */
export function sagaProgress(s: SagaDetail): StepProgress[] {
  const types = new Set(s.log.map((e) => e.type));
  const timedOut = new Set(s.log.filter((e) => e.type === 'saga.timeout').map((e) => e.data?.['step']));
  return SAGA_STEPS.map((step) => {
    const t = TYPES[step];
    const ok = types.has(t.ok);
    const failed = types.has(t.ko) || timedOut.has(step);
    const forward = ok ? 'ok' : failed ? 'failed' : s.status === 'RUNNING' && s.current_step === step ? 'running' : 'not_run';
    const compensation = types.has(t.undo)
      ? 'compensated'
      : (s.status === 'COMPENSATING' || s.status === 'STUCK') && s.current_step === step ? 'compensating' : null;
    return { step, forward, compensation };
  });
}

export type Tone = 'ok' | 'bad' | 'warn' | 'neutral';

export function logTone(e: SagaLogEntry): Tone {
  const t = e.type ?? '';
  if (Object.values(TYPES).some((x) => x.ok === t) || t === 'saga.completed') return 'ok';
  if (Object.values(TYPES).some((x) => x.ko === t) || t === 'saga.timeout' || t === 'saga.stuck') return 'bad';
  if (Object.values(TYPES).some((x) => x.undo === t) || t === 'saga.compensation_retry') return 'warn';
  return 'neutral';
}

export const STATUS_LABEL: Record<SagaStatus, { text: string; cls: string }> = {
  RUNNING: { text: 'En curso', cls: 'chip chip-info' },
  COMPENSATING: { text: 'Compensando', cls: 'chip chip-warn' },
  STUCK: { text: 'Atascada', cls: 'chip chip-bad' },
  COMPLETED: { text: 'Completada', cls: 'chip chip-ok' },
  CANCELLED: { text: 'Cancelada', cls: 'chip chip-muted' },
};

export function isTerminal(status: SagaStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED';
}

/** 15:43:16.3 */
export function preciseTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)}`;
}
