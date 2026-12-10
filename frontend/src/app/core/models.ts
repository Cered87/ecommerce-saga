// Tipos de las APIs del backend (ver contracts/ y cada servicio). Dinero siempre en centavos.

export interface Product {
  sku: string;
  name: string;
  description: string;
  price_cents: number;
  currency: string;
  available: number;
  in_stock: boolean;
}

export interface OrderItem {
  sku: string;
  qty: number;
  unit_price_cents: number;
}

export interface CreateOrderRequest {
  customer_id: string;
  items: OrderItem[];
  currency: string;
  payment_token: string;
  shipping_address: { line1: string; city: string; country: string };
}

export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';

export interface Order {
  order_id: string;
  status: OrderStatus;
  total_cents: number;
  currency: string;
  reason: string | null;
}

export type SagaStatus = 'RUNNING' | 'COMPENSATING' | 'STUCK' | 'COMPLETED' | 'CANCELLED';
export type SagaStep = 'customer' | 'inventory' | 'payment' | 'shipping';
export const SAGA_STEPS: SagaStep[] = ['customer', 'inventory', 'payment', 'shipping'];

export interface SagaSummary {
  saga_id: string;
  order_id: string;
  status: SagaStatus;
  current_step: SagaStep;
  failure_reason: string | null;
  customer_id: string;
  total_cents: number;
  currency: string;
  created_at: string;
  updated_at: string;
}

export interface SagaList {
  counts: Record<SagaStatus, number>;
  items: SagaSummary[];
}

export interface SagaLogEntry {
  created_at: string;
  /** Tipo de respuesta (inventory.reserved…) o evento del orquestador (saga.timeout…). */
  type: string | null;
  entry: string;
  reason: string | null;
  data: Record<string, unknown> | null;
}

export interface SagaDetail extends Omit<SagaSummary, 'customer_id' | 'total_cents' | 'currency'> {
  log: SagaLogEntry[];
}

export interface QueueInfo {
  name: string;
  messages: number;
  messages_ready: number;
  messages_unacknowledged: number;
  consumers: number;
}
