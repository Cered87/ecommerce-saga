import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Subscription, catchError, debounceTime, distinctUntilChanged, of, switchMap, takeWhile, timer } from 'rxjs';
import { Api } from '../core/api';
import { MoneyPipe } from '../core/format';
import { SagaDetail, SagaList, SagaStatus } from '../core/models';
import { STATUS_LABEL, isTerminal, logTone, preciseTime, sagaProgress } from '../core/saga-progress';
import { AdminData } from './admin-data';

const FILTERS: { value: '' | SagaStatus; label: string }[] = [
  { value: '', label: 'Todos' },
  { value: 'RUNNING', label: 'En curso' },
  { value: 'COMPENSATING', label: 'Compensando' },
  { value: 'STUCK', label: 'Atascadas' },
  { value: 'COMPLETED', label: 'Completadas' },
  { value: 'CANCELLED', label: 'Canceladas' },
];

@Component({
  selector: 'app-sagas',
  imports: [RouterLink, MoneyPipe],
  template: `
    <div class="top">
      <div>
        <h1>{{ headline() }}</h1>
        <p class="muted sub">{{ subline() }}</p>
      </div>
      <div class="filters">
        <label class="ctl">Estado
          <select [value]="status()" (change)="status.set($any($event.target).value)">
            @for (f of filters; track f.value) { <option [value]="f.value">{{ f.label }}</option> }
          </select>
        </label>
        <label class="ctl search">
          <span class="sr-only">Buscar por pedido o cliente</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5B6472" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input type="search" placeholder="Pedido o cliente" [value]="query()" (input)="query.set($any($event.target).value)" />
        </label>
      </div>
    </div>

    <div class="kpis">
      @for (k of kpis(); track k.label) {
        <div class="kpi"><div class="muted label">{{ k.label }}</div><div class="value" [style.color]="k.color">{{ k.value }}</div></div>
      }
    </div>

    @if (listError()) { <div class="alert alert-bad" role="alert">El orquestador no responde. Reintentando cada 3 segundos…</div> }

    <div class="cols">
      <div class="table-box">
        <table class="t">
          <colgroup>
            <col style="width: 96px" /><col style="width: 76px" /><col style="width: 112px" /><col style="width: 132px" />
            <col /><col style="width: 84px" />
          </colgroup>
          <thead><tr>
            <th scope="col">Pedido</th>
            <th scope="col">Cliente</th>
            <th scope="col" class="num">Total</th>
            <th scope="col">Estado</th>
            <th scope="col">Motivo</th>
            <th scope="col">Hora</th>
          </tr></thead>
          <tbody>
            @for (s of list()?.items ?? []; track s.saga_id) {
              <tr [class.sel]="s.saga_id === id()">
                <th scope="row"><a class="mono" [routerLink]="['/admin/sagas', s.saga_id]" [attr.aria-current]="s.saga_id === id() ? 'true' : null">{{ s.saga_id.slice(0, 8).toUpperCase() }}</a></th>
                <td>{{ s.customer_id }}</td>
                <td class="num nowrap">{{ s.total_cents | money: s.currency }}</td>
                <td>
                  <span [class]="label[s.status].cls">{{ label[s.status].text }}</span>
                  @if (!terminal(s.status)) { <span class="step muted">{{ s.current_step }}</span> }
                </td>
                <td class="clip" [class.muted]="!s.failure_reason" [attr.title]="s.failure_reason">{{ s.failure_reason ?? '—' }}</td>
                <td class="muted mono small">{{ clock(s.updated_at) }}</td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="muted empty">{{ list() ? 'No hay sagas con este filtro.' : 'Cargando…' }}</td></tr>
            }
          </tbody>
        </table>
      </div>

      <div class="side">
        <section class="card detail" aria-live="polite">
          @if (detail(); as d) {
            <div class="dhead">
              <h2>Saga <span class="mono">{{ d.saga_id.slice(0, 8).toUpperCase() }}</span></h2>
              <span [class]="label[d.status].cls">{{ label[d.status].text }}</span>
            </div>
            @if (d.failure_reason) { <p class="reason">{{ d.failure_reason }}</p> }
            <div class="strip" role="list" aria-label="Pasos hacia adelante">
              @for (p of progress(); track p.step) {
                <div role="listitem" class="cell" [class]="'cell f-' + p.forward">{{ p.step }} {{ forwardMark[p.forward] }}</div>
              }
            </div>
            <div class="strip comp" role="list" aria-label="Compensaciones">
              @for (p of progress(); track p.step) {
                <div role="listitem" class="cell" [class]="'cell c-' + (p.compensation ?? 'none')">{{ compText(p.step, p.compensation, p.forward) }}</div>
              }
            </div>
            <ol class="log">
              @for (e of d.log; track $index) {
                <li [class]="'tone-' + tone(e)">
                  <span class="mono muted">{{ precise(e.created_at) }}</span>
                  <span>{{ e.type ?? e.entry }}@if (e.reason) { · {{ e.reason }} }</span>
                </li>
              }
            </ol>
            <p class="muted small">Pedido: <a [href]="'/pedidos/' + d.order_id" target="_blank" rel="noopener">ver como cliente</a></p>
          } @else if (id()) {
            <div class="skeleton" style="height: 280px"></div>
          } @else {
            <h2>Recorrido de una saga</h2>
            <p class="muted">Elige un pedido de la tabla para ver sus pasos, sus compensaciones y su historial.</p>
          }
        </section>

        <section class="card queues">
          <div class="dhead"><h2>Colas con atención</h2><a routerLink="/admin/colas" class="small">Ver todas</a></div>
          @if (data.queues() === null) {
            <p class="muted small">La API de RabbitMQ no responde.</p>
          } @else if (attention().length === 0) {
            <p class="muted small">Todas las colas están vacías y con consumidor.</p>
          } @else {
            <ul>
              @for (q of attention(); track q.name) {
                @let dead = q.name === 'saga.dead-letters';
                <li><span class="mono">{{ q.name }}</span><span [class.warn]="!q.consumers && !dead" [class.bad]="dead">{{ q.messages }}{{ q.consumers || dead ? '' : ' · sin consumidor' }}</span></li>
              }
            </ul>
          }
        </section>
      </div>
    </div>
  `,
  styles: `
    .top { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px 24px; }
    h1 { font-size: clamp(26px, 3vw, 36px); }
    .sub { margin: 6px 0 0; }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; }
    .ctl { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 12px; border: 1px solid var(--field); border-radius: 10px; background: var(--surface); font-size: 14px; }
    .ctl select, .ctl input { border: 0; outline: 0; font: inherit; font-size: 16px; background: transparent; color: var(--ink); }
    .search { flex: 1 1 240px; }
    .search input { flex: 1; min-width: 0; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin: 22px 0; }
    .kpi { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
    .label { font-size: 13px; }
    .value { font: 700 30px var(--display); }
    .alert { margin-bottom: 16px; }
    .cols { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 20px; }
    .table-box { flex: 999 1 600px; min-width: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 14px; overflow-x: auto; }
    .t { border-collapse: separate; border-spacing: 0; width: 100%; min-width: 600px; table-layout: fixed; font-size: 14px; }
    .t th, .t td { padding: 11px 12px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; white-space: nowrap; }
    .step { display: block; margin-top: 3px; font-size: 12px; }
    .t .clip { overflow: hidden; text-overflow: ellipsis; }
    .t thead th { font-size: 13px; font-weight: 600; color: var(--muted); background: #f9fafb; }
    .t tbody tr:last-child > * { border-bottom: 0; }
    .t tbody tr:hover > * { background: #f9fafb; }
    .t tr.sel > * { background: var(--accent-soft); }
    .t tr.sel > th { box-shadow: inset 3px 0 0 var(--accent); }
    .t th a { font-size: 13px; text-decoration: none; padding: 6px 0; display: inline-block; }
    .t .chip { font-size: 12px; padding: 2px 9px; }
    .num { text-align: right !important; }
    .empty { text-align: center !important; padding: 28px !important; }
    .side { flex: 1 1 360px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
    .detail, .queues { padding: 20px; }
    .dhead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    .dhead .mono { font-size: 17px; }
    .reason { margin: 8px 0 0; color: var(--bad); font-weight: 500; font-size: 14px; }
    .strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 14px; text-align: center; font-size: 12px; font-weight: 600; }
    .strip.comp { margin-top: 6px; }
    .cell { padding: 8px 4px; border-radius: 8px; overflow-wrap: anywhere; }
    .f-ok { background: var(--ok-soft); color: var(--ok); }
    .f-failed { background: var(--bad-strong); color: #fff; }
    .f-running { background: var(--accent-soft); color: var(--accent-ink); }
    .f-not_run, .c-none { color: var(--muted); font-weight: 500; background: #f3f4f6; }
    .c-compensated { background: var(--warn-soft); color: var(--warn); }
    .c-compensating { background: var(--warn-soft); color: var(--warn); outline: 2px dashed var(--warn); outline-offset: -2px; }
    .log { list-style: none; margin: 16px 0 0; padding: 0; font-size: 13px; display: flex; flex-direction: column; gap: 6px; }
    .log li { display: flex; gap: 10px; }
    .log li .mono { flex: none; font-size: 12px; }
    .tone-ok > span:last-child { color: var(--ok); }
    .tone-bad > span:last-child { color: var(--bad); font-weight: 600; }
    .tone-warn > span:last-child { color: var(--warn); }
    .small { font-size: 13px; }
    .queues ul { list-style: none; margin: 10px 0 0; padding: 0; font-size: 13px; }
    .queues li { display: flex; justify-content: space-between; gap: 8px; padding: 7px 0; border-bottom: 1px solid #eef0f3; }
    .queues li:last-child { border-bottom: 0; }
    .warn { color: var(--warn); font-weight: 600; }
    .bad { color: var(--bad); font-weight: 600; }
  `,
})
export class Sagas {
  /** Saga seleccionada, desde la ruta /admin/sagas/:id. */
  readonly id = input<string | undefined>();

  private readonly api = inject(Api);
  protected readonly data = inject(AdminData);
  protected readonly filters = FILTERS;
  protected readonly label = STATUS_LABEL;
  protected readonly forwardMark = { ok: '✓', failed: '✕', running: '…', not_run: '' } as const;
  protected readonly precise = preciseTime;
  protected readonly tone = logTone;
  protected readonly terminal = isTerminal;

  protected readonly status = signal<'' | SagaStatus>('');
  protected readonly query = signal('');
  protected readonly list = signal<SagaList | null>(null);
  protected readonly listError = signal(false);
  protected readonly detail = signal<SagaDetail | null>(null);
  protected readonly progress = computed(() => (this.detail() ? sagaProgress(this.detail()!) : []));

  protected readonly kpis = computed(() => {
    const c = this.list()?.counts;
    const n = (s: SagaStatus) => c?.[s] ?? 0;
    const total = c ? Object.values(c).reduce((a, b) => a + Number(b), 0) : 0;
    return [
      { label: 'Sagas', value: total, color: null },
      { label: 'Completadas', value: n('COMPLETED'), color: 'var(--ok)' },
      { label: 'Canceladas', value: n('CANCELLED'), color: null },
      { label: 'En curso / compensando', value: n('RUNNING') + n('COMPENSATING'), color: 'var(--accent-ink)' },
      { label: 'Atascadas', value: n('STUCK'), color: n('STUCK') ? 'var(--bad)' : null },
    ];
  });

  protected readonly headline = computed(() => {
    const c = this.list()?.counts;
    if (!c) return 'Sagas';
    if (c.STUCK) return `${c.STUCK} ${c.STUCK === 1 ? 'saga atascada necesita' : 'sagas atascadas necesitan'} revisión`;
    const active = c.RUNNING + c.COMPENSATING;
    if (active) return `${active} ${active === 1 ? 'saga en curso' : 'sagas en curso'}`;
    return 'Todas las sagas terminaron';
  });
  protected readonly subline = computed(() => {
    const c = this.list()?.counts;
    if (!c) return 'Cargando…';
    const dl = this.data.queues()?.find((q) => q.name === 'saga.dead-letters')?.messages;
    const done = `${c.COMPLETED} completadas y ${c.CANCELLED} canceladas con sus compensaciones.`;
    return dl == null ? done : `${done} ${dl ? `${dl} mensajes en saga.dead-letters.` : 'La cola de mensajes muertos está vacía.'}`;
  });

  /** Colas con mensajes o sin consumidor. saga.dead-letters no tiene consumidor a propósito: solo cuenta si tiene mensajes. */
  protected readonly attention = computed(() =>
    (this.data.queues() ?? [])
      .filter((q) => q.messages > 0 || (q.consumers === 0 && q.name !== 'saga.dead-letters'))
      .sort((a, b) => b.messages - a.messages),
  );

  private detailSub?: Subscription;

  constructor() {
    // Lista: se recarga cada 3 s y cuando cambian los filtros (la búsqueda espera 300 ms).
    const filters = computed(() => ({ status: this.status(), q: this.query().trim() }));
    toObservable(filters)
      .pipe(
        debounceTime(300),
        distinctUntilChanged((a, b) => a.status === b.status && a.q === b.q),
        switchMap((f) =>
          timer(0, 3000).pipe(
            switchMap(() => this.api.sagas({ status: f.status || undefined, q: f.q || undefined }).pipe(catchError(() => of(null)))),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((res) => {
        this.listError.set(res === null);
        if (res) this.list.set(res);
      });

    // Detalle: cada 2 s mientras la saga no termine.
    effect(() => {
      const id = this.id();
      untracked(() => this.watchDetail(id));
    });
  }

  private watchDetail(id: string | undefined): void {
    this.detailSub?.unsubscribe();
    this.detail.set(null);
    if (!id) return;
    this.detailSub = timer(0, 2000)
      .pipe(
        switchMap(() => this.api.saga(id).pipe(catchError(() => of(null)))),
        takeWhile((d) => !d || !isTerminal(d.status), true),
      )
      .subscribe((d) => d && this.detail.set(d));
  }

  /** Hora 24 h, igual que el historial. */
  protected clock(iso: string): string {
    return preciseTime(iso).slice(0, 8);
  }

  protected compText(step: string, c: 'compensated' | 'compensating' | null, forward: string): string {
    if (c === 'compensated') return step === 'payment' ? '↩ reembolsado' : '↩ liberado';
    if (c === 'compensating') return '↩ en curso';
    return forward === 'ok' ? 'sin compensar' : 'no ejecutado';
  }
}
