import { Pipe, PipeTransform } from '@angular/core';

const money = new Map<string, Intl.NumberFormat>();

/** 4599, 'USD' → "US$45,99" (formato es-CL: punto de miles, coma decimal). */
export function formatMoney(cents: number, currency = 'USD'): string {
  let f = money.get(currency);
  if (!f) {
    f = new Intl.NumberFormat('es-CL', { style: 'currency', currency, minimumFractionDigits: 2 });
    money.set(currency, f);
  }
  return f.format(cents / 100);
}

const time = new Intl.DateTimeFormat('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTime = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function formatTime(iso: string): string {
  return time.format(new Date(iso));
}

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  transform(cents: number | null | undefined, currency = 'USD'): string {
    return cents == null ? '' : formatMoney(cents, currency);
  }
}

@Pipe({ name: 'time' })
export class TimePipe implements PipeTransform {
  transform(iso: string | null | undefined): string {
    return iso ? formatTime(iso) : '';
  }
}

@Pipe({ name: 'dateTime' })
export class DateTimePipe implements PipeTransform {
  transform(iso: string | null | undefined): string {
    return iso ? formatDateTime(iso) : '';
  }
}

export const COUNTRIES: { code: string; name: string }[] = [
  { code: 'CL', name: 'Chile' },
  { code: 'AR', name: 'Argentina' },
  { code: 'MX', name: 'México' },
  { code: 'CO', name: 'Colombia' },
  { code: 'PE', name: 'Perú' },
  { code: 'ES', name: 'España' },
  { code: 'US', name: 'Estados Unidos' },
];

export function countryName(code: string): string {
  if (code === 'BR') return 'Brasil'; // solo para la demostración "sin cobertura"
  return COUNTRIES.find((c) => c.code === code)?.name ?? code;
}
