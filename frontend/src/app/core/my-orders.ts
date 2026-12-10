import { Injectable, signal } from '@angular/core';
import { CartLine } from './cart';
import { load, save } from './storage';

/** Lo que el navegador recuerda de cada pedido (GET /orders no devuelve los productos). */
export interface PlacedOrder {
  order_id: string;
  placed_at: string;
  customer_id: string;
  lines: CartLine[];
  total_cents: number;
  currency: string;
  address: { line1: string; city: string; country: string };
}

@Injectable({ providedIn: 'root' })
export class MyOrders {
  private readonly list = signal<PlacedOrder[]>(load('nodo.orders', []));
  readonly all = this.list.asReadonly();

  add(order: PlacedOrder): void {
    const next = [order, ...this.list().filter((o) => o.order_id !== order.order_id)].slice(0, 50);
    this.list.set(next);
    save('nodo.orders', next);
  }

  get(id: string): PlacedOrder | undefined {
    return this.list().find((o) => o.order_id === id);
  }
}
