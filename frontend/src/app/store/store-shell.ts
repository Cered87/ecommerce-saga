import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Cart } from '../core/cart';
import { Logo } from '../core/logo';

@Component({
  selector: 'app-store-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Logo],
  template: `
    <a class="skip" href="#main">Saltar al contenido</a>
    <header class="top">
      <div class="wrap bar">
        <a routerLink="/" class="brand"><app-logo /><span>Nodo</span></a>
        <nav aria-label="Principal">
          <a routerLink="/" routerLinkActive="on" [routerLinkActiveOptions]="{ exact: true }">Catálogo</a>
          <a routerLink="/pedidos" routerLinkActive="on">Mis pedidos</a>
          <a routerLink="/checkout" class="btn btn-dark cart" [attr.aria-label]="'Carrito, ' + cart.count() + ' productos'">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6.2" /><circle cx="10" cy="20" r="1.3" /><circle cx="17" cy="20" r="1.3" />
            </svg>
            Carrito <span class="badge">{{ cart.count() }}</span>
          </a>
        </nav>
      </div>
    </header>
    <main id="main"><router-outlet /></main>
    <footer>
      <div class="wrap foot">
        <span>Nodo · tienda de tecnología</span>
        <span>Pagos seguros · Si tu pedido no se completa, se revierte solo</span>
        <a routerLink="/admin">Operación</a>
      </div>
    </footer>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 100vh; }
    main { flex: 1; }
    .skip { position: absolute; left: -9999px; }
    .skip:focus { left: 16px; top: 8px; z-index: 10; background: #fff; padding: 8px 12px; border-radius: 8px; }
    .top { background: var(--surface); border-bottom: 1px solid var(--line); position: sticky; top: 0; z-index: 5; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; padding-block: 12px; }
    .brand { display: flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; font: 700 22px var(--display); letter-spacing: -0.02em; }
    nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 20px; font-weight: 500; }
    nav a:not(.btn) { color: var(--ink); text-decoration: none; padding: 10px 0; border-bottom: 2px solid transparent; }
    nav a.on { border-bottom-color: var(--accent); }
    .badge { min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: var(--accent); font-size: 13px; display: inline-flex; align-items: center; justify-content: center; }
    footer { border-top: 1px solid var(--line); background: var(--surface); margin-top: 56px; }
    .foot { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; padding-block: 22px; color: var(--muted); font-size: 14px; }
  `,
})
export class StoreShell {
  protected readonly cart = inject(Cart);
}
