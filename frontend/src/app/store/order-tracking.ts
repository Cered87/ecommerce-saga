import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { Subscription, catchError, forkJoin, of, switchMap, takeWhile, timer } from 'rxjs';
import { Api } from '../core/api';
import { Cart } from '../core/cart';
import { DateTimePipe, MoneyPipe, TimePipe, countryName } from '../core/format';
import { MyOrders } from '../core/my-orders';
import { Order, SagaDetail } from '../core/models';
import { buildTimeline, shipmentOf } from '../core/timeline';

@Component({
  selector: 'app-order-tracking',
  imports: [RouterLink, MoneyPipe, TimePipe, DateTimePipe],
  template: `
    <div class="wrap page">
      @if (notFound()) {
        <div class="card empty">
          <h1>No encontramos ese pedido</h1>
          <p class="muted">Revisa el enlace o busca el pedido en tu historial.</p>
          <a routerLink="/pedidos" class="btn btn-primary">Ver mis pedidos</a>
        </div>
      } @else if (order(); as o) {
        <div class="head">
          <h1>Pedido #{{ shortId() }}</h1>
          <span class="chip" [class]="chip().cls">{{ chip().label }}</span>
        </div>
        @if (placed(); as p) { <p class="muted when">Realizado el {{ p.placed_at | dateTime }}</p> }

        <div class="cols">
          <section class="card status" aria-label="Estado del pedido">
            <p class="lead" aria-live="polite">{{ lead() }}</p>
            <ol class="timeline">
              @for (s of timeline(); track s.key; let last = $last) {
                <li [class]="s.kind">
                  <div class="rail">
                    <span class="dot" aria-hidden="true">
                      @switch (s.kind) {
                        @case ('done') { <svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10" /></svg> }
                        @case ('failed') { <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg> }
                        @case ('undone') { <svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></svg> }
                        @case ('current') { <span class="pulse"></span> }
                      }
                    </span>
                    @if (!last) { <span class="line" aria-hidden="true"></span> }
                  </div>
                  <div class="text">
                    <div class="title">
                      <span>{{ s.title }}</span>
                      @if (s.at) { <time class="muted">{{ s.at | time }}</time> }
                      @if (s.kind === 'current') { <span class="sr-only">(en curso)</span> }
                    </div>
                    @if (s.detail) { <div class="muted detail">{{ s.detail }}</div> }
                  </div>
                </li>
              }
            </ol>
          </section>

          <aside class="side">
            <section class="card">
              <h2>Resumen</h2>
              @if (placed(); as p) {
                <ul class="lines">
                  @for (l of p.lines; track l.product.sku) {
                    <li><span>{{ l.product.name }} × {{ l.qty }}</span><span class="nowrap">{{ l.qty * l.product.price_cents | money: l.product.currency }}</span></li>
                  }
                </ul>
              }
              <div class="total"><span>Total</span><span class="amount nowrap">{{ o.total_cents | money: o.currency }}</span></div>
              <p class="muted small">{{ paymentNote() }}</p>
            </section>
            <section class="card">
              <h2>Envío</h2>
              @if (placed(); as p) {
                <p class="addr">{{ p.address.line1 }}<br />{{ p.address.city }}, {{ country(p.address.country) }}</p>
              }
              <p class="muted small">{{ shippingNote() }}</p>
            </section>
            @if (o.status === 'cancelled' && placed()) {
              <button class="btn btn-primary btn-lg" (click)="retry()">Intentar de nuevo</button>
            }
            <a routerLink="/" class="btn btn-ghost btn-lg">Volver al catálogo</a>
          </aside>
        </div>
      } @else {
        <div class="skeleton" style="height: 48px; width: 360px"></div>
        <div class="skeleton" style="height: 420px; margin-top: 28px"></div>
      }
    </div>
  `,
  styles: `
    .page { padding-block: 36px 24px; }
    .empty { max-width: 560px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
    .head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
    .head .chip { font-size: 14px; padding: 5px 12px; }
    .when { margin: 8px 0 0; }
    .cols { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 24px; margin-top: 28px; }
    .status { flex: 999 1 560px; min-width: 0; padding: 28px; }
    .lead { margin: 0 0 24px; font-size: 18px; line-height: 1.45; max-width: 620px; }
    .timeline { list-style: none; margin: 0; padding: 0; }
    .timeline li { display: flex; gap: 16px; }
    .rail { display: flex; flex-direction: column; align-items: center; flex: none; }
    .dot { width: 32px; height: 32px; border-radius: 16px; display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; }
    .dot svg { width: 16px; height: 16px; fill: none; stroke: #fff; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
    .done .dot { background: var(--ok-strong); }
    .failed .dot { background: var(--bad-strong); }
    .undone .dot { background: var(--warn-soft); }
    .undone .dot svg { stroke: var(--warn); stroke-width: 2.5; }
    .current .dot { border: 3px solid var(--accent); }
    .pending .dot { border: 2px solid var(--field); }
    .pulse { width: 10px; height: 10px; border-radius: 5px; background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
    @keyframes pulse { 50% { transform: scale(0.6); opacity: 0.5; } }
    @media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
    .line { width: 2px; flex: 1; min-height: 26px; background: var(--line); margin: 4px 0; }
    .text { padding: 4px 0 20px; min-width: 0; }
    .title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; font-weight: 600; font-size: 16px; }
    .title time { font-size: 13px; font-weight: 400; }
    .pending .title span:first-child { color: var(--muted); }
    .failed .title span:first-child { color: var(--bad-strong); }
    .detail { font-size: 14px; }
    .side { flex: 1 1 340px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
    .side h2 { margin-bottom: 12px; }
    .lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
    .lines li { display: flex; justify-content: space-between; gap: 12px; }
    .total { display: flex; justify-content: space-between; align-items: baseline; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); font-weight: 600; }
    .amount { font: 700 22px var(--display); }
    .small { font-size: 13px; margin: 8px 0 0; }
    .addr { margin: 0; font-size: 14px; }
  `,
})
export class OrderTracking {
  readonly id = input.required<string>();

  private readonly api = inject(Api);
  private readonly cart = inject(Cart);
  private readonly router = inject(Router);
  private readonly myOrders = inject(MyOrders);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly order = signal<Order | null>(null);
  protected readonly saga = signal<SagaDetail | null>(null);
  protected readonly notFound = signal(false);
  protected readonly country = countryName;

  protected readonly placed = computed(() => this.myOrders.get(this.id()));
  protected readonly shortId = computed(() => this.id().slice(0, 8).toUpperCase());
  protected readonly timeline = computed(() => {
    const o = this.order();
    return o ? buildTimeline(o, this.saga(), this.placed()?.placed_at ?? null) : [];
  });
  protected readonly shipment = computed(() => shipmentOf(this.saga()));
  protected readonly chip = computed(() => {
    switch (this.order()?.status) {
      case 'confirmed': return { label: 'Confirmado', cls: 'chip chip-ok' };
      case 'cancelled': return { label: 'Cancelado', cls: 'chip chip-bad' };
      default: return { label: 'En proceso', cls: 'chip chip-info' };
    }
  });
  protected readonly lead = computed(() => {
    const o = this.order();
    if (o?.status === 'confirmed') return '¡Listo! Tu pedido está confirmado y va en camino.';
    if (o?.status === 'cancelled') {
      return `No pudimos completar tu pedido: ${o.reason ?? 'uno de los pasos falló'}. Liberamos todo lo reservado y no quedó ningún cobro.`;
    }
    return 'Estamos procesando tu pedido. Esta página se actualiza sola.';
  });
  protected readonly paymentNote = computed(() => {
    const o = this.order();
    if (o?.status === 'confirmed') return 'Pagado con tarjeta';
    if (o?.status === 'cancelled') return this.timeline().some((s) => s.key === 'payment.refunded') ? 'Cobro reembolsado' : 'Sin cobro';
    return 'Pago en proceso';
  });
  protected readonly shippingNote = computed(() => {
    const s = this.shipment();
    if (s) return `${s.carrier} · seguimiento ${s.tracking}`;
    return this.order()?.status === 'cancelled' ? 'No se generó envío.' : 'El transportista se asigna al confirmar el pago.';
  });

  private polling?: Subscription;

  constructor() {
    // Se vuelve a consultar cada segundo hasta que el pedido salga de "pending".
    effect(() => {
      const id = this.id();
      untracked(() => this.watch(id));
    });
  }

  private watch(id: string): void {
    this.polling?.unsubscribe();
    this.order.set(null);
    this.saga.set(null);
    this.notFound.set(false);
    this.polling = timer(0, 1000)
      .pipe(
        switchMap(() =>
          forkJoin({
            order: this.api.order(id),
            saga: this.api.saga(id).pipe(catchError(() => of(null))), // aún puede no existir
          }),
        ),
        takeWhile(({ order }) => order.status === 'pending', true),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ order, saga }) => {
          this.order.set(order);
          this.saga.set(saga);
        },
        error: (err) => {
          if (err.status === 404 || err.status === 422) this.notFound.set(true);
        },
      });
  }

  protected retry(): void {
    const p = this.placed();
    if (!p) return;
    this.cart.replace(p.lines);
    this.router.navigate(['/checkout']);
  }
}
