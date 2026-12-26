import { RenderMode, ServerRoute } from '@angular/ssr';

export const serverRoutes: ServerRoute[] = [
  {
    path: 'dashboard',
    renderMode: RenderMode.Client,
  },
  {
    path: 'analytics',
    renderMode: RenderMode.Client,
  },
  {
    path: 'drive',
    renderMode: RenderMode.Client,
  },
  {
    path: 'docs',
    renderMode: RenderMode.Client,
  },
  {
    path: 'gmail',
    renderMode: RenderMode.Client,
  },
  {
    path: '**',
    renderMode: RenderMode.Client,
  },
];
