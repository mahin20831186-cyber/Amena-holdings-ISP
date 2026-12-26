import { describe, it, expect } from 'vitest';
import { detectPlatformHints, isStandaloneDisplay } from './pwa-install.service';

describe('PWA install platform helpers', () => {
  it('detects Android Chrome accurately', () => {
    const hints = detectPlatformHints(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    );
    expect(hints.isAndroid).toBe(true);
    expect(hints.isIOS).toBe(false);
    expect(hints.isMobile).toBe(true);
    expect(hints.isInAppBrowser).toBe(false);
  });

  it('detects Android WebView / in-app browsers', () => {
    const hints = detectPlatformHints(
      'Mozilla/5.0 (Linux; Android 13; SM-A546E Build/TP1A; wv) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36',
    );
    expect(hints.isAndroid).toBe(true);
    expect(hints.isInAppBrowser).toBe(true);
  });

  it('detects iOS Safari accurately', () => {
    const hints = detectPlatformHints(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    );
    expect(hints.isIOS).toBe(true);
    expect(hints.isAndroid).toBe(false);
    expect(hints.isMobile).toBe(true);
  });

  it('detects desktop browsers as non-mobile', () => {
    const hints = detectPlatformHints(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    );
    expect(hints.isAndroid).toBe(false);
    expect(hints.isIOS).toBe(false);
    expect(hints.isMobile).toBe(false);
  });

  it('identifies standalone display mode from either media query or navigator flag', () => {
    expect(isStandaloneDisplay(true, false)).toBe(true);
    expect(isStandaloneDisplay(false, true)).toBe(true);
    expect(isStandaloneDisplay(false, false)).toBe(false);
  });
});
