import { Injectable, computed, signal } from '@angular/core';
import { Product } from './models';
import { load, save } from './storage';

export interface CartLine {
  product: Product;
  qty: number;
}

/** Carrito del navegador. El stock real se valida en la Saga (Inventory), no aquí. */
@Injectable({ providedIn: 'root' })
export class Cart {
  private readonly lines = signal<CartLine[]>(load('nodo.cart', []));

  readonly items = this.lines.asReadonly();
  readonly count = computed(() => this.lines().reduce((n, l) => n + l.qty, 0));
  readonly totalCents = computed(() => this.lines().reduce((n, l) => n + l.qty * l.product.price_cents, 0));
  readonly currency = computed(() => this.lines()[0]?.product.currency ?? 'USD');

  /** Guarda en el acto: un effect llegaría tarde si la página se recarga enseguida. */
  private write(lines: CartLine[]): void {
    this.lines.set(lines);
    save('nodo.cart', lines);
  }

  qtyOf(sku: string): number {
    return this.lines().find((l) => l.product.sku === sku)?.qty ?? 0;
  }

  add(product: Product, qty = 1): void {
    const lines = this.lines();
    const found = lines.find((l) => l.product.sku === product.sku);
    this.write(found ? lines.map((l) => (l === found ? { product, qty: l.qty + qty } : l)) : [...lines, { product, qty }]);
  }

  setQty(sku: string, qty: number): void {
    if (qty <= 0) return this.remove(sku);
    this.write(this.lines().map((l) => (l.product.sku === sku ? { ...l, qty } : l)));
  }

  remove(sku: string): void {
    this.write(this.lines().filter((l) => l.product.sku !== sku));
  }

  replace(lines: CartLine[]): void {
    this.write(lines);
  }

  clear(): void {
    this.write([]);
  }
}
