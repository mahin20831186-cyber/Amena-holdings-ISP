import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach } from 'vitest';
import { App } from './app';
import { OltShellComponent } from './olt-shell.component';
import { DashboardComponent } from './components/dashboard.component';
import { OltAnalyticsPageComponent } from './olt-analytics-page.component';

describe('Dashboard & App Component Rendering', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders App root with router-outlet cleanly', async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('router-outlet')).toBeTruthy();
  });

  it('renders OltShellComponent with OLT Hub iframe and fallback chrome', async () => {
    await TestBed.configureTestingModule({
      imports: [OltShellComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(OltShellComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const iframe = el.querySelector('iframe.olt-frame') as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute('src')).toContain('/assets/aistudio/2029__1__4426b6f0_80454a31.html');
  });

  it('renders DashboardComponent operations view without throwing or blanking out', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('OLT Operations Dashboard');
    expect(el.textContent).toContain('Live Network Overview');
    expect(el.querySelector('header')).toBeTruthy();
    expect(el.querySelector('main')).toBeTruthy();
    expect(el.querySelectorAll('section').length).toBeGreaterThanOrEqual(4);
  });

  it('renders OltAnalyticsPageComponent shell cleanly', async () => {
    await TestBed.configureTestingModule({
      imports: [OltAnalyticsPageComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(OltAnalyticsPageComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.analytics-root')).toBeTruthy();
  });

  it('navigates to /dashboard when OltShellComponent receives same-origin olt-navigate message', async () => {
    let navigatedUrl = '';
    await TestBed.configureTestingModule({
      imports: [OltShellComponent],
      providers: [provideRouter([{ path: 'dashboard', component: DashboardComponent }])],
    }).compileComponents();

    const fixture = TestBed.createComponent(OltShellComponent);
    fixture.detectChanges();
    const shell = fixture.componentInstance as unknown as {
      router: { navigateByUrl: (url: string) => Promise<boolean> };
    };
    const origNavigate = shell.router.navigateByUrl.bind(shell.router);
    shell.router.navigateByUrl = async (url: string) => {
      navigatedUrl = url;
      return origNavigate(url);
    };

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'olt-navigate', path: '/dashboard' },
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(navigatedUrl).toBe('/dashboard');
  });
});

