import { Component, computed, inject } from '@angular/core';
import { QueueInfo } from '../core/models';
import { AdminData } from './admin-data';

const DEAD_LETTERS = 'saga.dead-letters';

@Component({
  selector: 'app-queues',
  template: `
    <h1>Colas</h1>
    <p class="muted sub">Vhost <span class="mono">ecommerce</span> · se actualiza cada 3 segundos.</p>

    @if (data.queues() === null) {
      <div class="alert alert-bad" role="alert">La API de administración de RabbitMQ no responde. Revisa que el clúster y el gateway estén arriba.</div>
    } @else if (data.queues() === undefined) {
      <div class="skeleton" style="height: 320px; margin-top: 20px"></div>
    } @else {
      <div class="kpis">
        <div class="kpi"><div class="muted label">Colas</div><div class="value">{{ rows().length }}</div></div>
        <div class="kpi"><div class="muted label">Mensajes en espera</div><div class="value">{{ totals().messages }}</div></div>
        <div class="kpi"><div class="muted label">Sin consumidor</div><div class="value" [style.color]="totals().idle ? 'var(--warn)' : null">{{ totals().idle }}</div></div>
        <div class="kpi"><div class="muted label">Mensajes muertos</div><div class="value" [style.color]="totals().dead ? 'var(--bad)' : null">{{ totals().dead }}</div></div>
      </div>
      <div class="table-box">
        <table class="t">
          <thead><tr>
            <th scope="col">Cola</th>
            <th scope="col" class="num">Mensajes</th>
            <th scope="col" class="num">Listos</th>
            <th scope="col" class="num">Sin confirmar</th>
            <th scope="col" class="num">Consumidores</th>
            <th scope="col">Estado</th>
          </tr></thead>
          <tbody>
            @for (q of rows(); track q.name) {
              <tr>
                <th scope="row" class="mono">{{ q.name }}</th>
                <td class="num">{{ q.messages }}</td>
                <td class="num">{{ q.messages_ready }}</td>
                <td class="num">{{ q.messages_unacknowledged }}</td>
                <td class="num">{{ q.consumers }}</td>
                <td><span [class]="state(q).cls">{{ state(q).text }}</span></td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="muted">No hay colas en el vhost.</td></tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styles: `
    h1 { font-size: clamp(26px, 3vw, 36px); }
    .sub { margin: 6px 0 0; }
    .alert { margin-top: 20px; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 22px 0; }
    .kpi { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
    .label { font-size: 13px; }
    .value { font: 700 30px var(--display); }
    .table-box { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; overflow-x: auto; }
    .t { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 14px; }
    .t th, .t td { padding: 11px 14px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
    .t thead th { font-size: 13px; font-weight: 600; color: var(--muted); background: #f9fafb; }
    .t tbody th { font-weight: 500; font-size: 13px; }
    .t tbody tr:last-child > * { border-bottom: 0; }
    .t .num { text-align: right; font-variant-numeric: tabular-nums; }
    .t .chip { font-size: 12px; padding: 2px 9px; }
  `,
})
export class Queues {
  protected readonly data = inject(AdminData);

  protected readonly rows = computed(() =>
    [...(this.data.queues() ?? [])].sort((a, b) => this.rank(a) - this.rank(b) || a.name.localeCompare(b.name)),
  );
  protected readonly totals = computed(() => {
    const qs = this.rows();
    return {
      messages: qs.reduce((n, q) => n + q.messages, 0),
      idle: qs.filter((q) => q.consumers === 0 && q.name !== DEAD_LETTERS).length,
      dead: qs.find((q) => q.name === DEAD_LETTERS)?.messages ?? 0,
    };
  });

  protected state(q: QueueInfo): { text: string; cls: string } {
    if (q.name === DEAD_LETTERS) return q.messages ? { text: 'Revisar', cls: 'chip chip-bad' } : { text: 'Vacía', cls: 'chip chip-ok' };
    if (q.consumers === 0) return { text: 'Sin consumidor', cls: 'chip chip-warn' };
    if (q.messages > 0) return { text: 'Procesando', cls: 'chip chip-info' };
    return { text: 'Al día', cls: 'chip chip-ok' };
  }

  /** Primero lo que pide atención. */
  private rank(q: QueueInfo): number {
    if (q.name === DEAD_LETTERS && q.messages) return 0;
    if (q.consumers === 0 && q.name !== DEAD_LETTERS) return 1;
    if (q.messages) return 2;
    return 3;
  }
}
