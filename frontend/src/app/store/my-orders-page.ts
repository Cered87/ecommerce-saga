import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';
import { Api } from '../core/api';
import { DateTimePipe, MoneyPipe } from '../core/format';
import { MyOrders } from '../core/my-orders';
import { OrderStatus } from '../core/models';

const LABEL: Record<OrderStatus, { text: string; cls: string }> = {
  pending: { text: 'En proceso', cls: 'chip chip-info' },
  confirmed: { text: 'Confirmado', cls: 'chip chip-ok' },
  cancelled: { text: 'Cancelado', cls: 'chip chip-bad' },
};

@Component({
  selector: 'app-my-orders-page',
  imports: [RouterLink, MoneyPipe, DateTimePipe],
  template: `
    <div class="wrap page">
      <h1>Mis pedidos</h1>
      <p class="muted sub">Los pedidos hechos desde este navegador.</p>
      @if (orders.all().length === 0) {
        <div class="card empty">
          <h2>Todavía no tienes pedidos</h2>
          <a routerLink="/" class="btn btn-primary">Ir al catálogo</a>
        </div>
      } @else {
        <ul class="list">
          @for (o of orders.all(); track o.order_id) {
            <li>
              <a class="card row" [routerLink]="['/pedidos', o.order_id]">
                <div class="main">
                  <div class="id">Pedido #{{ o.order_id.slice(0, 8).toUpperCase() }}</div>
                  <div class="muted small">{{ o.placed_at | dateTime }} · {{ summary(o.lines) }}</div>
                </div>
                @if (status()[o.order_id]; as s) { <span [class]="label[s].cls">{{ label[s].text }}</span> }
                <span class="amount nowrap">{{ o.total_cents | money: o.currency }}</span>
              </a>
            </li>
          }
        </ul>
      }
    </div>
  `,
  styles: `
    .page { padding-block: 36px 24px; }
    .sub { margin: 8px 0 24px; }
    .empty { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; max-width: 520px; }
    .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; color: var(--ink); text-decoration: none; padding: 18px 22px; }
    .row:hover { border-color: var(--field); color: var(--ink); }
    .main { flex: 1 1 280px; min-width: 0; }
    .id { font-weight: 600; }
    .small { font-size: 14px; }
    .amount { font: 700 20px var(--display); }
  `,
})
export class MyOrdersPage {
  protected readonly orders = inject(MyOrders);
  protected readonly label = LABEL;
  protected readonly status = signal<Record<string, OrderStatus>>({});

  constructor() {
    const api = inject(Api);
    const list = this.orders.all().slice(0, 20);
    if (!list.length) return;
    forkJoin(list.map((o) => api.order(o.order_id).pipe(catchError(() => of(null))))).subscribe((res) => {
      const map: Record<string, OrderStatus> = {};
      res.forEach((r) => r && (map[r.order_id] = r.status));
      this.status.set(map);
    });
  }

  protected summary(lines: { product: { name: string }; qty: number }[]): string {
    return lines.map((l) => `${l.product.name} × ${l.qty}`).join(', ');
  }
}
