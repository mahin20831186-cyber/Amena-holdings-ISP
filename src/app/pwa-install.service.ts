import { Injectable, OnDestroy, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PlatformHints {
  isAndroid: boolean;
  isIOS: boolean;
  isMobile: boolean;
  isInAppBrowser: boolean;
}

export function detectPlatformHints(userAgent: string): PlatformHints {
  const ua = String(userAgent || '').toLowerCase();
  const isAndroid = ua.includes('android');
  const isIOS = /iphone|ipad|ipod/.test(ua);
  const isMobile = isAndroid || isIOS || ua.includes('mobile');
  const isInAppBrowser =
    /\bwv\b|; wv\)|fbav|fban|instagram|line\/|whatsapp|micromessenger/.test(ua);
  return { isAndroid, isIOS, isMobile, isInAppBrowser };
}

export function isStandaloneDisplay(
  matchStandalone: boolean,
  navigatorStandalone: boolean,
): boolean {
  return Boolean(matchStandalone || navigatorStandalone);
}

@Injectable({ providedIn: 'root' })
export class PwaInstallService implements OnDestroy {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private deferredPrompt: BeforeInstallPromptEvent | null = null;

  readonly isInstallable = signal(false);
  readonly isInstalled = signal(false);
  readonly isAndroid = signal(false);
  readonly isIOS = signal(false);
  readonly isMobile = signal(false);
  readonly isInAppBrowser = signal(false);
  readonly isOnline = signal(true);
  readonly promptOutcome = signal<'accepted' | 'dismissed' | null>(null);

  private readonly handleBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    this.deferredPrompt = e as BeforeInstallPromptEvent;
    this.isInstallable.set(true);
  };

  private readonly handleAppInstalled = () => {
    this.isInstalled.set(true);
    this.isInstallable.set(false);
    this.deferredPrompt = null;
    this.promptOutcome.set('accepted');
  };

  private readonly handleOnline = () => this.isOnline.set(true);
  private readonly handleOffline = () => this.isOnline.set(false);

  constructor() {
    if (!this.isBrowser) return;

    const hints = detectPlatformHints(window.navigator.userAgent);
    this.isAndroid.set(hints.isAndroid);
    this.isIOS.set(hints.isIOS);
    this.isMobile.set(hints.isMobile);
    this.isInAppBrowser.set(hints.isInAppBrowser);

    const standalone = isStandaloneDisplay(
      window.matchMedia?.('(display-mode: standalone)').matches ?? false,
      (window.navigator as unknown as { standalone?: boolean }).standalone === true,
    );
    this.isInstalled.set(standalone);
    this.isOnline.set(window.navigator.onLine);

    window.addEventListener('beforeinstallprompt', this.handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', this.handleAppInstalled);
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
  }

  async install(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    if (!this.isBrowser || !this.deferredPrompt) {
      return 'unavailable';
    }
    const promptEvent = this.deferredPrompt;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      this.promptOutcome.set(outcome);
      if (outcome === 'accepted') {
        this.isInstalled.set(true);
        this.deferredPrompt = null;
        this.isInstallable.set(false);
      }
      return outcome;
    } catch {
      return 'unavailable';
    }
  }

  ngOnDestroy(): void {
    if (!this.isBrowser) return;
    window.removeEventListener('beforeinstallprompt', this.handleBeforeInstallPrompt);
    window.removeEventListener('appinstalled', this.handleAppInstalled);
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
  }
}
