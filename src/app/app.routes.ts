import { Routes } from '@angular/router';
import { OltShellComponent } from './olt-shell.component';

export const routes: Routes = [
  {
    path: '',
    component: OltShellComponent,
  },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./components/dashboard.component').then(
        (m) => m.DashboardComponent,
      ),
  },
  {
    path: 'analytics',
    loadComponent: () =>
      import('./olt-analytics-page.component').then(
        (m) => m.OltAnalyticsPageComponent,
      ),
  },
  {
    path: 'drive',
    loadComponent: () =>
      import('./components/google-drive.component').then(
        (m) => m.GoogleDriveComponent,
      ),
  },
  {
    path: 'docs',
    loadComponent: () =>
      import('./components/google-docs.component').then(
        (m) => m.GoogleDocsComponent,
      ),
  },
  {
    path: 'gmail',
    loadComponent: () =>
      import('./components/gmail.component').then((m) => m.GmailComponent),
  },
  {
    path: '**',
    redirectTo: '',
  },
];
