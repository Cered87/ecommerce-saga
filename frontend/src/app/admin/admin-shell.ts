import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Logo } from '../core/logo';
import { AdminData } from './admin-data';

@Component({
  selector: 'app-admin-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Logo],
  template: `
    <nav aria-label="Operación">
      <a routerLink="/admin" class="brand"><app-logo /><span>Nodo · Operación</span></a>
      <a routerLink="/admin/sagas" routerLinkActive="on">Sagas</a>
      <a routerLink="/admin/colas" routerLinkActive="on">
        Colas
        @if (deadLetters(); as n) { <span class="badge bad" [attr.aria-label]="n + ' mensajes muertos'">{{ n }}</span> }
      </a>
      <a routerLink="/" class="store">← Ver la tienda</a>
    </nav>
    <main><router-outlet /></main>
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; min-height: 100vh; }
    nav { flex: 1 1 220px; max-width: 260px; background: var(--ink); color: #fff; padding: 20px 14px; display: flex; flex-direction: column; gap: 4px; }
    nav a { min-height: 44px; padding: 0 12px; border-radius: 10px; color: #c7cdd6; text-decoration: none; display: flex; align-items: center; justify-content: space-between; }
    nav a:hover { color: #fff; background: #1c2430; }
    nav a.on { background: #26303d; color: #fff; font-weight: 600; }
    .brand { color: #fff; font: 700 18px var(--display); gap: 10px; justify-content: flex-start; margin-bottom: 16px; }
    .brand:hover { background: transparent; }
    .store { margin-top: auto; font-size: 14px; }
    .badge { font-size: 12px; padding: 1px 8px; border-radius: 10px; }
    .badge.bad { background: var(--bad-strong); color: #fff; }
    main { flex: 999 1 720px; min-width: 0; padding: 28px clamp(16px, 3vw, 36px) 48px; }
    @media (max-width: 720px) { nav { max-width: none; flex-direction: row; flex-wrap: wrap; align-items: center; } .brand { margin: 0 8px 0 0; } .store { margin-top: 0; } }
  `,
})
export class AdminShell {
  private readonly data = inject(AdminData);
  protected readonly deadLetters = computed(() => this.data.queues()?.find((q) => q.name === 'saga.dead-letters')?.messages ?? 0);
}
