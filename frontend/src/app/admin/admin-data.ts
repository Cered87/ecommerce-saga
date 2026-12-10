import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of, shareReplay, switchMap, timer } from 'rxjs';
import { Api } from '../core/api';
import { QueueInfo } from '../core/models';

/** Estado de las colas, compartido por el menú y las páginas de operación (cada 3 s). */
@Injectable({ providedIn: 'root' })
export class AdminData {
  private readonly api = inject(Api);

  readonly queues$ = timer(0, 3000).pipe(
    switchMap(() => this.api.queues().pipe(catchError(() => of(null as QueueInfo[] | null)))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  /** undefined = cargando · null = la API de RabbitMQ no respondió. */
  readonly queues = toSignal(this.queues$);
}
