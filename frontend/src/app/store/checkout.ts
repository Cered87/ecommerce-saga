import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Cart } from '../core/cart';
import { CurrentCustomer, DEMO_CUSTOMERS } from '../core/customers';
import { COUNTRIES, MoneyPipe } from '../core/format';
import { MyOrders } from '../core/my-orders';
import { ProductArt } from './product-art';

/** Resultados de la pasarela simulada de Payment (C#) según payment_token. */
const PAYMENT_SCENARIOS = [
  { token: 'tok_ok', label: 'Aprobado' },
  { token: 'tok_declined', label: 'Tarjeta rechazada' },
  { token: 'tok_insufficient', label: 'Fondos insuficientes' },
  { token: 'tok_timeout', label: 'Sin respuesta (30 s)' },
];

@Component({
  selector: 'app-checkout',
  imports: [ReactiveFormsModule, RouterLink, MoneyPipe, ProductArt],
  template: `
    <div class="wrap page">
      <a routerLink="/" class="back">← Seguir comprando</a>
      <h1>Finalizar compra</h1>

      @if (cart.count() === 0) {
        <div class="card empty">
          <h2>Tu carrito está vacío</h2>
          <p class="muted">Agrega productos desde el catálogo para comprarlos.</p>
          <a routerLink="/" class="btn btn-primary">Ir al catálogo</a>
        </div>
      } @else {
        <div class="cols">
          <form [formGroup]="form" (ngSubmit)="submit()" id="checkout" class="main" novalidate>
            <section class="card">
              <h2>Tus datos</h2>
              <div class="who">
                <span class="avatar" aria-hidden="true">{{ initials() }}</span>
                <div>
                  <div class="name">{{ customer.customer().name }}</div>
                  <div class="muted small">{{ customer.customer().email }} · cliente {{ customer.customer().id }}</div>
                </div>
              </div>
            </section>

            <section class="card">
              <h2>Dirección de envío</h2>
              <div class="grid2">
                <label class="field span2">Dirección
                  <input formControlName="line1" autocomplete="street-address" />
                  @if (invalid('line1')) { <span class="error">Escribe la dirección</span> }
                </label>
                <label class="field">Ciudad
                  <input formControlName="city" autocomplete="address-level2" />
                  @if (invalid('city')) { <span class="error">Escribe la ciudad</span> }
                </label>
                <label class="field">País
                  <select formControlName="country">
                    @for (c of countries; track c.code) { <option [value]="c.code">{{ c.name }}</option> }
                    <optgroup label="Modo demostración">
                      <option value="BR">Brasil (sin cobertura de envío)</option>
                    </optgroup>
                  </select>
                </label>
              </div>
            </section>

            <section class="card">
              <h2>Pago</h2>
              <div class="grid2">
                <label class="field span2">Número de tarjeta
                  <input formControlName="cardNumber" inputmode="numeric" autocomplete="cc-number" placeholder="1234 5678 9012 3456" />
                  @if (invalid('cardNumber')) { <span class="error">Revisa el número: entre 12 y 19 dígitos</span> }
                </label>
                <label class="field">Vencimiento
                  <input formControlName="cardExp" autocomplete="cc-exp" placeholder="MM/AA" />
                  @if (invalid('cardExp')) { <span class="error">Usa el formato MM/AA</span> }
                </label>
                <label class="field">CVC
                  <input formControlName="cardCvc" inputmode="numeric" autocomplete="cc-csc" placeholder="123" />
                  @if (invalid('cardCvc')) { <span class="error">3 o 4 dígitos</span> }
                </label>
              </div>

              <fieldset class="demo">
                <legend>Modo demostración · la pasarela de pago es simulada</legend>
                <label class="field">Comprar como
                  <select [value]="customer.customer().id" (change)="customer.select($any($event.target).value)">
                    @for (c of customers; track c.id) { <option [value]="c.id">{{ c.name }} ({{ c.id }}) · {{ c.note }}</option> }
                  </select>
                </label>
                <div class="field">Resultado del pago
                  <div class="pills" role="radiogroup" aria-label="Resultado del pago">
                    @for (s of scenarios; track s.token) {
                      <button type="button" role="radio" class="pill" [class.on]="token() === s.token" [attr.aria-checked]="token() === s.token" (click)="token.set(s.token)">{{ s.label }}</button>
                    }
                  </div>
                </div>
              </fieldset>
            </section>
          </form>

          <aside class="card summary" aria-label="Resumen del pedido">
            <h2>Tu pedido</h2>
            <ul class="lines">
              @for (l of cart.items(); track l.product.sku) {
                <li>
                  <app-product-art class="thumb" [sku]="l.product.sku" />
                  <div class="info">
                    <div class="name">{{ l.product.name }}</div>
                    <div class="muted small">{{ l.product.price_cents | money: l.product.currency }} c/u</div>
                    <div class="qty">
                      <button type="button" class="step" (click)="cart.setQty(l.product.sku, l.qty - 1)" [attr.aria-label]="'Quitar un ' + l.product.name">−</button>
                      <span aria-live="polite">{{ l.qty }}</span>
                      <button type="button" class="step" (click)="cart.setQty(l.product.sku, l.qty + 1)" [disabled]="l.qty >= l.product.available" [attr.aria-label]="'Agregar un ' + l.product.name">+</button>
                      <button type="button" class="link" (click)="cart.remove(l.product.sku)">Quitar</button>
                    </div>
                  </div>
                  <span class="nowrap strong">{{ l.qty * l.product.price_cents | money: l.product.currency }}</span>
                </li>
              }
            </ul>
            <div class="row total"><span>Total</span><span class="amount nowrap">{{ cart.totalCents() | money: cart.currency() }}</span></div>
            @if (error()) { <div class="alert alert-bad" role="alert">{{ error() }}</div> }
            <button type="submit" form="checkout" class="btn btn-primary btn-lg" [disabled]="sending()">
              {{ sending() ? 'Enviando…' : 'Pagar ' + (cart.totalCents() | money: cart.currency()) }}
            </button>
            <div class="alert alert-info">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2F4BFF" stroke-width="2" aria-hidden="true" style="flex: none"><path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></svg>
              <span>Reservamos tu stock y tu crédito al pagar. Si algún paso falla, todo se revierte solo y no se te cobra.</span>
            </div>
          </aside>
        </div>
      }
    </div>
  `,
  styles: `
    .page { padding-block: 32px 24px; }
    .back { font-size: 14px; font-weight: 500; text-decoration: none; }
    h1 { margin: 10px 0 28px; }
    .empty { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; max-width: 520px; }
    .empty p { margin: 0 0 8px; }
    .cols { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 24px; }
    .main { flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
    .main h2 { margin-bottom: 16px; }
    .who { display: flex; align-items: center; gap: 12px; }
    .avatar { width: 44px; height: 44px; border-radius: 22px; background: #e9ecf5; color: var(--accent); display: inline-flex; align-items: center; justify-content: center; font-weight: 600; }
    .name { font-weight: 600; }
    .small { font-size: 14px; }
    .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    .span2 { grid-column: 1 / -1; }
    .demo { margin: 20px 0 0; padding: 16px; border: 1px dashed #b8bfca; border-radius: 12px; background: #f9fafb; display: flex; flex-direction: column; gap: 14px; }
    .demo legend { padding: 0 6px; font-size: 13px; font-weight: 600; color: var(--warn); }
    .pills { display: flex; flex-wrap: wrap; gap: 8px; }
    .pill { min-height: 40px; padding: 0 14px; border-radius: 20px; border: 1px solid var(--field); background: var(--surface); color: var(--ink); font: inherit; font-size: 14px; font-weight: 500; cursor: pointer; }
    .pill.on { background: var(--ink); border-color: var(--ink); color: #fff; }
    .summary { flex: 1 1 340px; min-width: 0; display: flex; flex-direction: column; gap: 16px; position: sticky; top: 84px; }
    .lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; }
    .lines li { display: flex; gap: 12px; align-items: flex-start; }
    .thumb { width: 64px; flex: none; border-radius: 10px; overflow: hidden; }
    .info { flex: 1; min-width: 0; }
    .strong { font-weight: 600; }
    .qty { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
    .step { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--field); background: var(--surface); font: inherit; font-size: 18px; line-height: 1; cursor: pointer; }
    .step:disabled { opacity: 0.4; cursor: not-allowed; }
    .link { border: 0; background: none; color: var(--accent); font: inherit; font-size: 14px; cursor: pointer; padding: 6px; }
    .row { display: flex; justify-content: space-between; align-items: baseline; border-top: 1px solid var(--line); padding-top: 14px; }
    .total span:first-child { font-weight: 600; }
    .amount { font: 700 28px var(--display); }
    @media (max-width: 640px) { .grid2 { grid-template-columns: minmax(0, 1fr); } .summary { position: static; } }
  `,
})
export class Checkout {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly orders = inject(MyOrders);
  protected readonly cart = inject(Cart);
  protected readonly customer = inject(CurrentCustomer);

  protected readonly countries = COUNTRIES;
  protected readonly customers = DEMO_CUSTOMERS;
  protected readonly scenarios = PAYMENT_SCENARIOS;
  protected readonly token = signal('tok_ok');
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly initials = computed(() =>
    this.customer.customer().name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(),
  );

  // Los datos de la tarjeta solo se validan aquí: la pasarela es simulada y no se envían al backend.
  protected readonly form = inject(FormBuilder).nonNullable.group({
    line1: ['Av. Siempre Viva 742', Validators.required],
    city: ['Santiago', Validators.required],
    country: ['CL', Validators.required],
    cardNumber: ['4242 4242 4242 4242', [Validators.required, Validators.pattern(/^[\d ]{12,23}$/)]],
    cardExp: ['12/28', [Validators.required, Validators.pattern(/^(0[1-9]|1[0-2])\/\d{2}$/)]],
    cardCvc: ['123', [Validators.required, Validators.pattern(/^\d{3,4}$/)]],
  });

  protected invalid(name: 'line1' | 'city' | 'cardNumber' | 'cardExp' | 'cardCvc'): boolean {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  protected submit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const lines = this.cart.items();
    const address = { line1: v.line1, city: v.city, country: v.country };
    this.sending.set(true);
    this.error.set(null);
    this.api
      .createOrder({
        customer_id: this.customer.customer().id,
        items: lines.map((l) => ({ sku: l.product.sku, qty: l.qty, unit_price_cents: l.product.price_cents })),
        currency: this.cart.currency(),
        payment_token: this.token(),
        shipping_address: address,
      })
      .subscribe({
        next: (order) => {
          this.orders.add({
            order_id: order.order_id,
            placed_at: new Date().toISOString(),
            customer_id: this.customer.customer().id,
            lines,
            total_cents: order.total_cents,
            currency: order.currency,
            address,
          });
          this.cart.clear();
          this.router.navigate(['/pedidos', order.order_id]);
        },
        error: (err) => {
          this.sending.set(false);
          this.error.set(err.status === 422 ? 'Revisa los datos del pedido.' : 'No pudimos registrar tu pedido. Inténtalo de nuevo en unos segundos.');
        },
      });
  }
}
