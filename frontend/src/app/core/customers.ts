import { Injectable, computed, signal } from '@angular/core';
import { load, save } from './storage';

export interface DemoCustomer {
  id: string;
  name: string;
  email: string;
  note: string;
}

/**
 * Clientes de ejemplo (los seeds de Customer Service). Customer no expone una API HTTP
 * ni hay login todavía: en desarrollo se elige con quién comprar.
 */
export const DEMO_CUSTOMERS: DemoCustomer[] = [
  { id: 'c-1001', name: 'Ana Pérez', email: 'ana@example.com', note: 'Crédito disponible US$ 5.000' },
  { id: 'c-1002', name: 'Luis Gómez', email: 'luis@example.com', note: 'Crédito disponible US$ 200' },
  { id: 'c-1003', name: 'Marta Ruiz', email: 'marta@example.com', note: 'Cuenta inactiva' },
];

@Injectable({ providedIn: 'root' })
export class CurrentCustomer {
  private readonly id = signal<string>(load('nodo.customer', DEMO_CUSTOMERS[0].id));
  readonly customer = computed(() => DEMO_CUSTOMERS.find((c) => c.id === this.id()) ?? DEMO_CUSTOMERS[0]);

  select(id: string): void {
    this.id.set(id);
    save('nodo.customer', id);
  }
}
