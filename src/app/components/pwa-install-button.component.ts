import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { PwaInstallService } from '../pwa-install.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-pwa-install-button',
  imports: [MatIconModule],
  template: `
    @if (!pwa.isInstalled()) {
      <button
        type="button"
        (click)="onInstallClick()"
        class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2 text-sm font-medium text-teal-800 shadow-sm transition hover:bg-teal-100 dark:border-teal-800/60 dark:bg-teal-950/50 dark:text-teal-200 dark:hover:bg-teal-950/80"
        title="Install OLT Hub on Android, iPhone, or Desktop"
      >
        <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">install_mobile</mat-icon>
        <span>{{ pwa.isInstallable() ? 'Install App' : 'Get App' }}</span>
      </button>
    }

    @if (showGuide()) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-labelledby="installGuideTitle"
        (click)="closeGuide()"
      >
        <div
          class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
          (click)="$event.stopPropagation()"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-2.5">
              <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white">
                <mat-icon class="!h-5 !w-5 shrink-0 !text-[20px] leading-5">install_mobile</mat-icon>
              </div>
              <div>
                <h2 id="installGuideTitle" class="text-base font-bold text-slate-900 dark:text-zinc-100">
                  Install OLT Hub App
                </h2>
                <p class="text-xs text-slate-500 dark:text-zinc-400">
                  Runs full-screen like a native Android / mobile app
                </p>
              </div>
            </div>
            <button
              type="button"
              (click)="closeGuide()"
              aria-label="Close install instructions"
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">close</mat-icon>
            </button>
          </div>

          <div class="mt-4 space-y-3 text-sm text-slate-700 dark:text-zinc-300">
            @if (pwa.isIOS()) {
              <div class="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-700 dark:bg-zinc-800/70">
                <p class="font-semibold text-slate-900 dark:text-zinc-100">iPhone / iPad (Safari)</p>
                <ol class="mt-1.5 list-decimal space-y-1 pl-5 text-xs leading-relaxed">
                  <li>Tap the <strong>Share</strong> button in the Safari toolbar.</li>
                  <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                  <li>Tap <strong>Add</strong> to launch OLT Hub full-screen.</li>
                </ol>
              </div>
            } @else {
              <div class="rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 dark:border-teal-800/60 dark:bg-teal-950/35">
                <p class="font-semibold text-teal-900 dark:text-teal-200">Android (Google Chrome)</p>
                <ol class="mt-1.5 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-teal-950/90 dark:text-teal-100/90">
                  <li>Open this link in <strong>Google Chrome</strong>.</li>
                  <li>Tap the menu button (<strong>⋮</strong>) at the top-right.</li>
                  <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                </ol>
              </div>
            }

            <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-400">
              No separate <code>.apk</code> file is needed — this web app installs directly to your home screen with offline shell caching and updates automatically.
            </div>

            @if (copyMessage()) {
              <p class="text-xs font-medium text-emerald-700 dark:text-emerald-400" role="status">
                {{ copyMessage() }}
              </p>
            }
          </div>

          <div class="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              (click)="copyCurrentUrl()"
              class="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">content_copy</mat-icon>
              <span>Copy App Link</span>
            </button>
            @if (pwa.isInstallable()) {
              <button
                type="button"
                (click)="triggerNativePrompt()"
                class="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700"
              >
                <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">download</mat-icon>
                <span>Install Now</span>
              </button>
            }
            <button
              type="button"
              (click)="closeGuide()"
              class="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class PwaInstallButtonComponent {
  readonly pwa = inject(PwaInstallService);
  readonly showGuide = signal(false);
  readonly copyMessage = signal('');

  async onInstallClick(): Promise<void> {
    if (this.pwa.isInstallable()) {
      const outcome = await this.pwa.install();
      if (outcome === 'unavailable') {
        this.showGuide.set(true);
      }
      return;
    }
    this.copyMessage.set('');
    this.showGuide.set(true);
  }

  async triggerNativePrompt(): Promise<void> {
    const outcome = await this.pwa.install();
    if (outcome === 'accepted') {
      this.showGuide.set(false);
    }
  }

  closeGuide(): void {
    this.showGuide.set(false);
    this.copyMessage.set('');
  }

  async copyCurrentUrl(): Promise<void> {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      this.copyMessage.set('App link copied. Paste it in Chrome to install.');
    } catch {
      this.copyMessage.set(`Open ${window.location.origin} in Chrome to install.`);
    }
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-offline-indicator',
  imports: [MatIconModule],
  template: `
    @if (!pwa.isOnline()) {
      <div
        class="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white shadow-lg"
        role="status"
        aria-live="polite"
      >
        <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">wifi_off</mat-icon>
        <span>Offline Mode — Cached shell active</span>
      </div>
    }
  `,
})
export class OfflineIndicatorComponent {
  readonly pwa = inject(PwaInstallService);
}
