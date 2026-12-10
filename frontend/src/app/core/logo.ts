import { Component } from '@angular/core';

@Component({
  selector: 'app-logo',
  template: `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
    <rect x="1" y="1" width="26" height="26" rx="7" fill="#2F4BFF" />
    <circle cx="9" cy="14" r="3" fill="#fff" /><circle cx="19" cy="9" r="3" fill="#fff" /><circle cx="19" cy="19" r="3" fill="#fff" />
    <path d="M11.5 13 16.5 10M11.5 15l5 3" stroke="#fff" stroke-width="1.6" />
  </svg>`,
  styles: ':host { display: inline-flex; }',
})
export class Logo {}
