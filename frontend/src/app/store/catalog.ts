import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { switchMap, timer } from 'rxjs';
import { Api } from '../core/api';
import { Cart } from '../core/cart';
import { MoneyPipe } from '../core/format';
import { Product } from '../core/models';
import { ProductArt } from './product-art';
import { StockBadge } from './stock-badge';

@Component({
  selector: 'app-catalog',
  imports: [MoneyPipe, ProductArt, StockBadge, RouterLink],
  template: `
    <section class="wrap hero">
      <div>
        <h1>Tu escritorio, mejor equipado</h1>
        <p class="muted lead">Periféricos, monitores y cables con stock en tiempo real. Enviamos a Chile, Argentina, México, Colombia, Perú, España y Estados Unidos.</p>
      </div>
      <label class="search">
        <span class="sr-only">Buscar productos</span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#5B6472" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input type="search" placeholder="Buscar teclados, monitores, cables…" [value]="query()" (input)="query.set($any($event.target).value)" />
      </label>
    </section>

    <section class="wrap" aria-live="polite">
      @if (error()) {
        <div class="alert alert-bad" role="alert">
          No pudimos cargar el catálogo. <button class="btn btn-ghost" (click)="reload()">Reintentar</button>
        </div>
      } @else if (!products()) {
        <div class="grid">@for (i of [1, 2, 3, 4]; track i) { <div class="skeleton" style="height: 380px"></div> }</div>
      } @else {
        <p class="muted count">{{ visible().length }} de {{ products()!.length }} productos · el stock se actualiza solo</p>
        @if (visible().length === 0) {
          <div class="card empty">No encontramos productos para “{{ query() }}”.</div>
        }
        <div class="grid">
          @for (p of visible(); track p.sku) {
            <article class="product">
              <app-product-art [sku]="p.sku" [soldOut]="p.available <= 0" />
              <div class="body">
                <app-stock-badge [available]="p.available" />
                <h2>{{ p.name }}</h2>
                <p class="muted desc">{{ p.description }}</p>
                <div class="buy">
                  <span class="price nowrap">{{ p.price_cents | money: p.currency }}</span>
                  @if (p.available <= 0) {
                    <button class="btn btn-ghost" disabled>Sin stock</button>
                  } @else {
                    <button class="btn btn-primary" [disabled]="cart.qtyOf(p.sku) >= p.available" (click)="add(p)">
                      {{ cart.qtyOf(p.sku) ? 'Agregar otro' : 'Agregar' }}
                    </button>
                  }
                </div>
                @if (cart.qtyOf(p.sku)) {
                  <a routerLink="/checkout" class="in-cart">{{ cart.qtyOf(p.sku) }} en el carrito · ver carrito</a>
                }
              </div>
            </article>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .hero { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 20px 40px; padding-block: 40px 20px; }
    .hero > div { flex: 1 1 520px; }
    .lead { margin: 10px 0 0; font-size: 17px; max-width: 560px; }
    .search { flex: 0 1 380px; display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 0 14px; border: 1px solid var(--field); border-radius: 10px; background: var(--surface); }
    .search input { flex: 1; min-width: 0; border: 0; outline: 0; font: inherit; font-size: 16px; background: transparent; color: var(--ink); }
    .count { margin: 0 0 16px; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 20px; }
    .product { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; display: flex; flex-direction: column; }
    .body { padding: 18px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
    .body app-stock-badge { align-self: flex-start; }
    .body h2 { margin-top: 4px; line-height: 1.2; }
    .desc { margin: 0; font-size: 14px; }
    .buy { margin-top: auto; padding-top: 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .price { font: 700 22px var(--display); }
    .in-cart { font-size: 13px; font-weight: 500; }
    .empty { margin-bottom: 20px; }
  `,
})
export class Catalog {
  private readonly api = inject(Api);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly cart = inject(Cart);

  protected readonly products = signal<Product[] | null>(null);
  protected readonly error = signal(false);
  protected readonly query = signal('');
  protected readonly visible = computed(() => {
    const q = this.query().trim().toLowerCase();
    const all = this.products() ?? [];
    return q ? all.filter((p) => `${p.name} ${p.description} ${p.sku}`.toLowerCase().includes(q)) : all;
  });

  constructor() {
    this.reload();
  }

  protected reload(): void {
    this.error.set(false);
    // El stock lo actualiza Catalog con eventos de Inventory: se refresca cada 15 s.
    timer(0, 15_000)
      .pipe(switchMap(() => this.api.products()), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.products.set(items);
          this.syncCart(items);
        },
        error: () => this.error.set(true),
      });
  }

  protected add(p: Product): void {
    this.cart.add(p);
  }

  /** Mantiene precios y stock del carrito al día con el catálogo. */
  private syncCart(items: Product[]): void {
    for (const line of this.cart.items()) {
      const fresh = items.find((p) => p.sku === line.product.sku);
      if (fresh && fresh !== line.product) this.cart.replace(this.cart.items().map((l) => (l.product.sku === fresh.sku ? { ...l, product: fresh } : l)));
    }
  }
}
