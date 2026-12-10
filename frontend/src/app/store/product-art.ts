import { Component, computed, input } from '@angular/core';

/** Ilustración por tipo de producto (prefijo del SKU) mientras no haya fotos en el catálogo. */
@Component({
  selector: 'app-product-art',
  template: `
    <div class="art" [class.off]="soldOut()">
      <svg viewBox="0 0 120 90" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        @switch (kind()) {
          @case ('TEC') {
            <rect x="10" y="28" width="100" height="40" rx="7" />
            @for (x of keys; track x) { <rect [attr.x]="x" y="36" width="8" height="7" rx="2" /><rect [attr.x]="x + 4" y="47" width="8" height="7" rx="2" /> }
            <rect x="34" y="58" width="52" height="5" rx="2" />
          }
          @case ('MOU') {
            <rect x="42" y="14" width="36" height="62" rx="18" /><path d="M60 14v20M42 34h36" />
          }
          @case ('MON') {
            <rect x="14" y="12" width="92" height="56" rx="5" /><path d="M60 68v10M42 80h36" />
          }
          @case ('CAB') {
            <rect x="12" y="38" width="20" height="14" rx="4" /><rect x="88" y="38" width="20" height="14" rx="4" /><path d="M32 45c18 0 18-26 28-26s10 52 28 26" />
          }
          @default { <rect x="30" y="20" width="60" height="50" rx="6" /><path d="M30 34h60" /> }
        }
      </svg>
    </div>
  `,
  styles: `
    .art { aspect-ratio: 4 / 3; display: grid; place-items: center; background: #e9ecf5; color: #2f4bff; }
    .art.off { background: #eef0f3; color: #8a93a1; }
    svg { width: 54%; height: auto; }
  `,
})
export class ProductArt {
  readonly sku = input.required<string>();
  readonly soldOut = input(false);
  protected readonly kind = computed(() => this.sku().split('-')[0]);
  protected readonly keys = [18, 30, 42, 54, 66, 78, 90];
}
