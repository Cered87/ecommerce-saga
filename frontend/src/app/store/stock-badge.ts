import { Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-stock-badge',
  template: `<span class="chip" [class]="tone()">{{ label() }}</span>`,
})
export class StockBadge {
  readonly available = input.required<number>();
  protected readonly label = computed(() => {
    const n = this.available();
    return n <= 0 ? 'Agotado' : n === 1 ? 'Queda 1' : n <= 5 ? `Quedan ${n}` : `${n} disponibles`;
  });
  protected readonly tone = computed(() => {
    const n = this.available();
    return 'chip ' + (n <= 0 ? 'chip-muted' : n <= 5 ? 'chip-warn' : 'chip-ok');
  });
}
