/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { installOltFirebaseBridge } from './olt-bridge';
import { OltDataService } from './olt-data.service';
import { PwaInstallService } from './pwa-install.service';

interface SignInFallbackState {
  reason: string;
  isWebView: boolean;
  busy: boolean;
  error: string;
  externalHref: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-olt-shell',
  imports: [RouterLink],
  template: `
    @if (!frameLoaded() && !frameError()) {
      <div class="shell-status" role="status" aria-live="polite">
        <div class="shell-card">
          <div class="shell-spinner" aria-hidden="true"></div>
          <p class="shell-title">Loading OLT Hub…</p>
          <p class="shell-sub">Initializing monitor &amp; device controls</p>
        </div>
      </div>
    }

    @if (frameError()) {
      <div class="shell-status" role="alert">
        <div class="shell-card">
          <p class="shell-title">OLT Hub could not finish loading</p>
          <p class="shell-sub">{{ frameError() }}</p>
          <div class="shell-actions">
            <button type="button" class="auth-btn-primary" (click)="reloadFrame()">
              Reload Panel
            </button>
            <a class="auth-btn-secondary" routerLink="/dashboard">
              Open Operations Dashboard
            </a>
          </div>
        </div>
      </div>
    }

    <iframe
      #panelFrame
      class="olt-frame"
      [src]="frameSrc()"
      title="OLT Hub - OLT Monitor"
      allow="geolocation; clipboard-write; clipboard-read"
      (load)="onFrameLoad()"
      (error)="onFrameError()"
    ></iframe>

    @if (pwa.isInstallable() && !pwa.isInstalled() && !installDismissed()) {
      <div class="pwa-fab-wrap" role="region" aria-label="Install OLT Hub app">
        <button type="button" class="pwa-fab-btn" (click)="installPwaApp()">
          Install App
        </button>
        <button
          type="button"
          class="pwa-fab-close"
          aria-label="Dismiss install prompt"
          (click)="installDismissed.set(true)"
        >
          ×
        </button>
      </div>
    }

    @if (signInFallbackState(); as modal) {
      <div class="auth-fallback-backdrop" role="dialog" aria-modal="true" aria-labelledby="authFallbackTitle">
        <div class="auth-fallback-card">
          <div class="auth-fallback-badge">{{ modal.isWebView ? '📱' : '🔐' }}</div>
          <h2 id="authFallbackTitle">
            {{ modal.isWebView ? 'Open in Chrome for Google Sign-In' : 'Google Sign-In' }}
          </h2>
          <p class="auth-fallback-desc">{{ modal.reason }}</p>
          @if (modal.error) {
            <p class="auth-fallback-error">{{ modal.error }}</p>
          }
          <div class="auth-fallback-actions">
            @if (!modal.isWebView) {
              <button
                type="button"
                class="auth-btn-primary"
                [disabled]="modal.busy"
                (click)="retryTopFramePopupSignIn()"
              >
                {{ modal.busy ? 'Opening Google Sign-In…' : 'Continue with Google' }}
              </button>
            }
            <a
              class="auth-btn-secondary"
              [href]="modal.externalHref"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ modal.isWebView ? 'Open in Chrome Browser' : 'Open App in New Tab' }}
            </a>
            <button type="button" class="auth-btn-ghost" (click)="closeSignInFallback()">
              Close
            </button>
          </div>
        </div>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        position: relative;
        width: 100%;
        height: 100dvh;
        margin: 0;
        padding: 0;
        overflow: hidden;
      }

      .olt-frame {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        margin: 0;
        padding: 0;
        background: #f4f4f4;
      }

      .shell-status {
        position: absolute;
        inset: 0;
        z-index: 20;
        display: grid;
        place-items: center;
        padding: 20px;
        background: #f8fafc;
        color: #0f172a;
        font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans Bengali', sans-serif;
      }

      .shell-card {
        width: 100%;
        max-width: 360px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 20px;
        padding: 24px 20px;
        text-align: center;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
      }

      .shell-spinner {
        width: 36px;
        height: 36px;
        margin: 0 auto 14px;
        border-radius: 50%;
        border: 3px solid #e2e8f0;
        border-top-color: #0284c7;
        animation: shellSpin 0.8s linear infinite;
      }

      @keyframes shellSpin {
        to {
          transform: rotate(360deg);
        }
      }

      .shell-title {
        margin: 0 0 6px;
        font-size: 16px;
        font-weight: 700;
      }

      .shell-sub {
        margin: 0 0 14px;
        font-size: 13px;
        color: #475569;
      }

      .shell-actions {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .auth-fallback-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: rgba(15, 23, 42, 0.72);
        backdrop-filter: blur(6px);
        display: grid;
        place-items: center;
        padding: 20px;
        font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans Bengali', sans-serif;
      }

      .auth-fallback-card {
        width: 100%;
        max-width: 390px;
        background: #ffffff;
        color: #0f172a;
        border-radius: 22px;
        padding: 24px 22px 20px;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
        text-align: center;
      }

      .auth-fallback-badge {
        width: 64px;
        height: 64px;
        margin: 0 auto 14px;
        border-radius: 50%;
        background: #e0f2fe;
        display: grid;
        place-items: center;
        font-size: 30px;
      }

      .auth-fallback-card h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 700;
      }

      .auth-fallback-desc {
        margin: 0 0 14px;
        font-size: 14px;
        line-height: 1.5;
        color: #475569;
      }

      .auth-fallback-error {
        margin: 0 0 14px;
        padding: 9px 12px;
        border-radius: 10px;
        background: #fef2f2;
        color: #b91c1c;
        font-size: 13px;
        font-weight: 600;
      }

      .auth-fallback-actions {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .auth-btn-primary {
        border: 0;
        border-radius: 14px;
        background: #0284c7;
        color: #ffffff;
        padding: 13px 16px;
        font: inherit;
        font-size: 15px;
        font-weight: 700;
        cursor: pointer;
      }

      .auth-btn-primary:disabled {
        opacity: 0.65;
        cursor: wait;
      }

      .auth-btn-secondary {
        display: block;
        text-decoration: none;
        border-radius: 14px;
        background: #f1f5f9;
        color: #0f172a;
        padding: 12px 16px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        border: 1px solid #cbd5e1;
      }

      .auth-btn-ghost {
        border: 0;
        background: transparent;
        color: #64748b;
        padding: 8px 12px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }

      .pwa-fab-wrap {
        position: fixed;
        right: 14px;
        bottom: calc(14px + env(safe-area-inset-bottom, 0px));
        z-index: 40;
        display: inline-flex;
        align-items: center;
        border-radius: 12px;
        background: #0b8fb5;
        color: #ffffff;
        box-shadow: 0 8px 20px rgba(2, 132, 199, 0.32);
        overflow: hidden;
      }

      .pwa-fab-btn {
        border: 0;
        background: transparent;
        color: #ffffff;
        padding: 9px 12px 9px 14px;
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
      }

      .pwa-fab-close {
        border: 0;
        border-left: 1px solid rgba(255, 255, 255, 0.28);
        background: transparent;
        color: #ffffff;
        padding: 9px 10px;
        font: inherit;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
      }
    `,
  ],
})
export class OltShellComponent implements OnInit, OnDestroy {
  private platformId = inject(PLATFORM_ID);
  private ngZone = inject(NgZone);
  private router = inject(Router);
  private sanitizer = inject(DomSanitizer);
  readonly oltData = inject(OltDataService);
  readonly pwa = inject(PwaInstallService);
  private uninstallBridge: (() => void) | null = null;
  private messageHandler: ((ev: MessageEvent) => void) | null = null;
  private loadTimeoutId: ReturnType<typeof setTimeout> | null = null;
  readonly signInFallbackState = signal<SignInFallbackState | null>(null);
  readonly frameLoaded = signal<boolean>(false);
  readonly frameError = signal<string | null>(null);
  readonly installDismissed = signal<boolean>(false);
  readonly frameSrc = signal<SafeResourceUrl>(
    this.sanitizer.bypassSecurityTrustResourceUrl('/assets/aistudio/2029__1__4426b6f0_80454a31.html'),
  );

  async installPwaApp(): Promise<void> {
    await this.pwa.install();
  }

  @ViewChild('panelFrame') panelFrame?: ElementRef<HTMLIFrameElement>;

  ngOnInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.armLoadTimeout();
    this.messageHandler = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || !ev.data) return;
      if (ev.data.type === 'olt-navigate' && typeof ev.data.path === 'string') {
        const path = ev.data.path.trim();
        if (
          path === '/' ||
          path === '/dashboard' ||
          path === '/drive' ||
          path === '/docs' ||
          path === '/gmail' ||
          path.startsWith('/analytics')
        ) {
          this.ngZone.run(() => {
            void this.router
              .navigateByUrl(path)
              .then((navigated) => {
                if (!navigated && typeof window !== 'undefined') {
                  window.location.assign(path);
                }
              })
              .catch(() => {
                if (typeof window !== 'undefined') {
                  window.location.assign(path);
                }
              });
          });
        }
      }
    };
    window.addEventListener('message', this.messageHandler);

    this.uninstallBridge = installOltFirebaseBridge(
      (payload) => this.postToFrame(payload),
      (reason, isWebView) => {
        const cleanReason = String(reason || '').replace(/^(WEBVIEW_BLOCKED|POPUP_BLOCKED):/, '');
        this.signInFallbackState.set({
          reason:
            cleanReason ||
            'Continue with Google below to sign in from the top window.',
          isWebView: Boolean(isWebView),
          busy: false,
          error: '',
          externalHref: this.resolveExternalHref(Boolean(isWebView)),
        });
      },
    );
  }

  private armLoadTimeout(): void {
    if (this.loadTimeoutId) {
      clearTimeout(this.loadTimeoutId);
      this.loadTimeoutId = null;
    }
    this.loadTimeoutId = setTimeout(() => {
      if (!this.frameLoaded()) {
        this.frameError.set('Timed out waiting for OLT Hub view to initialize.');
      }
    }, 12000);
  }

  reloadFrame(): void {
    this.frameError.set(null);
    this.frameLoaded.set(false);
    this.armLoadTimeout();
    this.frameSrc.set(
      this.sanitizer.bypassSecurityTrustResourceUrl(
        `/assets/aistudio/2029__1__4426b6f0_80454a31.html?t=${Date.now()}`,
      ),
    );
  }

  onFrameError(): void {
    if (this.loadTimeoutId) {
      clearTimeout(this.loadTimeoutId);
      this.loadTimeoutId = null;
    }
    this.frameLoaded.set(false);
    this.frameError.set('Unable to load the OLT Hub interface. Check your connection and try again.');
  }

  private resolveExternalHref(isWebView: boolean): string {
    const bridge = (window as any).OLTFirebaseBridge;
    const ext = bridge?.openExternalBrowserUrl?.();
    if (ext) {
      if (ext.isAndroid && (ext.isWebView || isWebView) && ext.intentUrl) {
        return ext.intentUrl;
      }
      if (ext.url) return ext.url;
    }
    return window.location.href;
  }

  retryTopFramePopupSignIn(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const bridge = (window as any).OLTFirebaseBridge;
    if (!bridge?.signInWithGoogle) {
      this.signInFallbackState.update((cur) =>
        cur ? { ...cur, error: 'Google Sign-In service is still loading. Please try again.' } : cur,
      );
      return;
    }
    let signInPromise: Promise<any>;
    try {
      signInPromise = bridge.signInWithGoogle({ method: 'popup', fromTopFrame: true });
    } catch (syncErr: any) {
      this.signInFallbackState.update((cur) =>
        cur
          ? {
              ...cur,
              busy: false,
              error: String(syncErr?.message || 'Google Sign-In could not open.'),
            }
          : cur,
      );
      return;
    }

    this.signInFallbackState.update((cur) => (cur ? { ...cur, busy: true, error: '' } : cur));
    signInPromise
      .then((res) => {
        if (res?.email) {
          this.signInFallbackState.set(null);
        } else {
          this.signInFallbackState.update((cur) => (cur ? { ...cur, busy: false } : cur));
        }
      })
      .catch((err: any) => {
        const raw = String(err?.message || 'Google Sign-In failed');
        const clean = raw.replace(/^(WEBVIEW_BLOCKED|POPUP_BLOCKED):/, '');
        this.signInFallbackState.update((cur) =>
          cur ? { ...cur, busy: false, error: clean } : cur,
        );
      });
  }

  closeSignInFallback(): void {
    this.signInFallbackState.set(null);
  }

  async onFrameLoad(): Promise<void> {
    if (this.loadTimeoutId) {
      clearTimeout(this.loadTimeoutId);
      this.loadTimeoutId = null;
    }
    this.frameLoaded.set(true);
    this.frameError.set(null);
    if (!isPlatformBrowser(this.platformId)) return;
    const bridge = (window as any).OLTFirebaseBridge;
    if (!bridge) return;
    if (bridge.waitForAuthReady) {
      await bridge.waitForAuthReady().catch(() => {
        /* ignore */
      });
    }
    const user = bridge.getUser?.() || null;
    if (user?.email) {
      this.signInFallbackState.set(null);
    }
    const isAdmin = Boolean(bridge.isMainAdmin?.() || bridge.isAdmin?.());
    const adminSession = bridge.getAdminSession?.() || null;
    const authError = bridge.getLastAuthError?.() || '';
    this.postToFrame({
      type: 'olt-firebase-auth',
      user,
      isAdmin,
      adminSession,
      authError: authError || undefined,
    });
    const snap = bridge.getOltStatuses?.();
    if (snap?.statuses) {
      this.postToFrame({
        type: 'olt-status-snapshot',
        statuses: snap.statuses,
        transition: snap.lastTransition,
        forceUpdate: false,
      });
    }
  }

  private postToFrame(payload: any): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (payload?.type === 'olt-firebase-auth' && payload?.user?.email) {
      this.signInFallbackState.set(null);
    }
    try {
      const target = this.panelFrame?.nativeElement?.contentWindow;
      if (target) {
        target.postMessage(payload, window.location.origin);
      }
    } catch {
      // Ignore cross-frame timing errors before load completes
    }
  }

  ngOnDestroy(): void {
    if (this.loadTimeoutId) {
      clearTimeout(this.loadTimeoutId);
      this.loadTimeoutId = null;
    }
    if (isPlatformBrowser(this.platformId) && this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }
    if (this.uninstallBridge) {
      this.uninstallBridge();
      this.uninstallBridge = null;
    }
  }
}
