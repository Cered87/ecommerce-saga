import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { CreateOrderRequest, Order, Product, QueueInfo, SagaDetail, SagaList } from './models';

/**
 * Todas las llamadas van al mismo origen. El gateway (Traefik) las reparte:
 * /orders → Order (Python) · /products → Catalog (PHP) · /sagas → Orchestrator (Java)
 * /rabbitmq/api/queues → RabbitMQ Management (solo desarrollo).
 */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  products(): Observable<Product[]> {
    return this.http.get<{ items: Product[] }>('/products').pipe(map((r) => r.items));
  }

  createOrder(body: CreateOrderRequest): Observable<Order> {
    return this.http.post<Order>('/orders', body);
  }

  order(id: string): Observable<Order> {
    return this.http.get<Order>(`/orders/${encodeURIComponent(id)}`);
  }

  sagas(filters: { status?: string; q?: string; limit?: number } = {}): Observable<SagaList> {
    let params = new HttpParams().set('limit', filters.limit ?? 50);
    if (filters.status) params = params.set('status', filters.status);
    if (filters.q) params = params.set('q', filters.q);
    return this.http.get<SagaList>('/sagas', { params });
  }

  saga(id: string): Observable<SagaDetail> {
    return this.http.get<SagaDetail>(`/sagas/${encodeURIComponent(id)}`);
  }

  queues(): Observable<QueueInfo[]> {
    const params = new HttpParams().set('columns', 'name,messages,messages_ready,messages_unacknowledged,consumers');
    return this.http.get<QueueInfo[]>('/rabbitmq/api/queues/ecommerce', { params });
  }
}
