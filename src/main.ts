import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';

const RELOAD_GUARD_KEY = 'olt_chunk_recover_ts';

async function recoverFromBrokenAssets(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
    if (Date.now() - last < 15000) return;
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
    window.location.reload();
  } catch {
    // ignore storage/SW errors
  }
}

function renderBootstrapFallback(err: unknown): void {
  if (typeof document === 'undefined') return;
  const root = document.querySelector('app-root');
  if (!root) return;
  const msg = err instanceof Error ? err.message : String(err || 'Unknown startup error');
  root.innerHTML = `
    <div style="min-height:100dvh;display:grid;place-items:center;padding:24px;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,sans-serif">
      <div style="max-width:420px;width:100%;background:#fff;border:1px solid #cbd5e1;border-radius:18px;padding:22px;text-align:center;box-shadow:0 10px 28px rgba(15,23,42,.08)">
        <h2 style="margin:0 0 8px;font-size:18px;font-weight:700">Dashboard failed to load</h2>
        <p style="margin:0 0 14px;font-size:13px;color:#475569;word-break:break-word">${msg.replace(/[<>&]/g, '')}</p>
        <button onclick="window.location.reload()" style="border:0;background:#0284c7;color:#fff;border-radius:10px;padding:10px 18px;font-weight:600;cursor:pointer">Reload Page</button>
      </div>
    </div>
  `;
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', () => {
    void recoverFromBrokenAssets();
  });
}

bootstrapApplication(App, appConfig).catch((err) => {
  console.error('[App] Bootstrap failed:', err);
  renderBootstrapFallback(err);
});

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        void reg.update().catch(() => undefined);
      })
      .catch((err) => console.warn('[PWA] Service worker registration skipped:', err));
  });
}
