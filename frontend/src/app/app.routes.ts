import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./store/store-shell').then((m) => m.StoreShell),
    children: [
      { path: '', title: 'Nodo · Catálogo', loadComponent: () => import('./store/catalog').then((m) => m.Catalog) },
      { path: 'checkout', title: 'Nodo · Finalizar compra', loadComponent: () => import('./store/checkout').then((m) => m.Checkout) },
      { path: 'pedidos', title: 'Nodo · Mis pedidos', loadComponent: () => import('./store/my-orders-page').then((m) => m.MyOrdersPage) },
      { path: 'pedidos/:id', title: 'Nodo · Seguimiento', loadComponent: () => import('./store/order-tracking').then((m) => m.OrderTracking) },
    ],
  },
  {
    path: 'admin',
    loadComponent: () => import('./admin/admin-shell').then((m) => m.AdminShell),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'sagas' },
      { path: 'sagas', title: 'Operación · Sagas', loadComponent: () => import('./admin/sagas').then((m) => m.Sagas) },
      { path: 'sagas/:id', title: 'Operación · Sagas', loadComponent: () => import('./admin/sagas').then((m) => m.Sagas) },
      { path: 'colas', title: 'Operación · Colas', loadComponent: () => import('./admin/queues').then((m) => m.Queues) },
    ],
  },
  { path: '**', redirectTo: '' },
];
