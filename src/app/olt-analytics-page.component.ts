/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  PLATFORM_ID,
  ViewChild,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { User } from 'firebase/auth';
import { Subscription } from 'rxjs';
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { AuthenticationService, evaluateLicenseStatus, isDeveloperAdminEmail } from './authentication.service';
import { getFirebaseClient, sanitizeId, truncStr } from './firebase';

type GateState = 'checking' | 'signin' | 'pending' | 'rejected' | 'approved';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-olt-analytics-page',
  template: `
    @if (!deviceProps.embedded && gateState() !== 'approved') {
      <div class="gate-shell" [attr.data-theme]="deviceProps.theme">
        <div class="gate-card">
          <div class="gate-icon">
            @switch (gateState()) {
              @case ('checking') { ⏳ }
              @case ('pending') { ⏳ }
              @case ('rejected') { ⛔ }
              @default { 🔐 }
            }
          </div>
          <h2>
            @switch (gateState()) {
              @case ('checking') { Verifying Access... }
              @case ('pending') { Waiting for Developer Admin Approval }
              @case ('rejected') { Access Denied }
              @default { Sign in required }
            }
          </h2>
          <p class="gate-msg">
            @switch (gateState()) {
              @case ('checking') { Checking your Google account and license status... }
              @case ('pending') { {{ currentEmail() }} is added with Inactive license status and waiting for Admin approval. Access will unlock automatically once approved. }
              @case ('rejected') { Admin has not approved {{ currentEmail() }} to view OLT Analytics. }
              @default { Sign in with Google to activate your license or request Admin approval. }
            }
          </p>
          @if (gateError()) {
            <p class="gate-err">{{ gateError() }}</p>
          }
          <div class="gate-actions">
            @if (gateState() === 'signin') {
              <button
                type="button"
                class="btn-primary"
                [disabled]="auth.loading()"
                (click)="signIn()"
              >
                {{ auth.loading() ? 'Signing in...' : 'Sign in with Google' }}
              </button>
            } @else if (gateState() === 'pending' || gateState() === 'rejected') {
              <button type="button" class="btn-primary" (click)="recheckAccess()">Check again</button>
              <button type="button" class="btn-ghost" (click)="switchAccount()">Switch account</button>
            }
            <button type="button" class="btn-ghost" (click)="goHome()">Back to Hub</button>
          </div>
        </div>
      </div>
    }
    <div #reactRoot class="analytics-root" [hidden]="!deviceProps.embedded && gateState() !== 'approved'"></div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        min-height: 100dvh;
      }
      .analytics-root {
        width: 100%;
        min-height: 100dvh;
      }
      .gate-shell {
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: 20px;
        background: #f1f5f9;
        color: #0f172a;
        font-family: Inter, system-ui, -apple-system, sans-serif;
      }
      .gate-shell[data-theme='dark'] {
        background: #0f172a;
        color: #f8fafc;
      }
      .gate-card {
        width: 100%;
        max-width: 410px;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 24px;
        padding: 28px 24px;
        text-align: center;
        box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
      }
      .gate-shell[data-theme='dark'] .gate-card {
        background: #1e293b;
        border-color: #334155;
      }
      .gate-icon {
        width: 78px;
        height: 78px;
        margin: 0 auto 14px;
        border-radius: 50%;
        background: #dbeafe;
        display: grid;
        place-items: center;
        font-size: 34px;
      }
      .gate-shell[data-theme='dark'] .gate-icon {
        background: #1e3a8a;
      }
      .gate-card h2 {
        margin: 0 0 8px;
        font-size: 20px;
      }
      .gate-msg {
        margin: 0 0 14px;
        font-size: 14px;
        line-height: 1.5;
        color: #64748b;
      }
      .gate-shell[data-theme='dark'] .gate-msg {
        color: #94a3b8;
      }
      .gate-err {
        color: #dc2626;
        font-size: 13px;
        margin: 0 0 12px;
      }
      .gate-actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        justify-content: center;
      }
      .btn-primary,
      .btn-ghost {
        border-radius: 12px;
        padding: 11px 18px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn-primary {
        border: 0;
        background: #2563eb;
        color: #ffffff;
      }
      .btn-ghost {
        background: transparent;
        color: inherit;
        border: 1.5px solid #64748b;
      }
    `,
  ],
})
export class OltAnalyticsPageComponent implements AfterViewInit, OnDestroy {
  private platformId = inject(PLATFORM_ID);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  readonly auth = inject(AuthenticationService);

  @ViewChild('reactRoot') reactRoot?: ElementRef<HTMLDivElement>;

  readonly gateState = signal<GateState>('checking');
  readonly currentEmail = signal<string>('');
  readonly gateError = signal<string>('');

  private root: any = null;
  private ReactMod: any = null;
  private DashboardComp: any = null;
  private messageHandler: ((ev: MessageEvent) => void) | null = null;
  private querySub: { unsubscribe: () => void } | null = null;
  private authSub: Subscription | null = null;
  private pendingPollTimer: ReturnType<typeof setInterval> | null = null;
  private currentUser: User | null = null;
  private liveSnapshot: any = null;
  deviceProps: {
    embedded: boolean;
    host: string;
    port: number;
    brand: string;
    deviceName: string;
    isDemo: boolean;
    theme: 'light' | 'dark';
  } = {
    embedded: false,
    host: '',
    port: 80,
    brand: 'Generic',
    deviceName: '',
    isDemo: false,
    theme: 'light',
  };

  async ngAfterViewInit(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;

    const qp = this.route.snapshot.queryParamMap;
    this.applyQueryParams(qp);

    this.querySub = this.route.queryParamMap.subscribe((params) => {
      this.applyQueryParams(params);
      this.renderReact();
    });

    this.messageHandler = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || !ev.data) return;
      if (ev.data.type !== 'olt-analytics-data') return;
      const d = ev.data.device || {};
      this.deviceProps = {
        ...this.deviceProps,
        host: String(d.IP ?? d.host ?? this.deviceProps.host ?? '').trim(),
        port: Number(d.Port ?? d.port ?? this.deviceProps.port) || 80,
        brand: String(d.Brand ?? d.brand ?? this.deviceProps.brand ?? 'Generic').trim(),
        deviceName: String(d.Name ?? d.name ?? this.deviceProps.deviceName ?? '').trim(),
        isDemo:
          Boolean(ev.data.isDemo) ||
          String(d.IP ?? '').toLowerCase() === 'demo.local' ||
          String(d.Brand ?? '').toLowerCase() === 'demo',
        theme: ev.data.theme === 'dark' ? 'dark' : 'light',
      };
      this.liveSnapshot = {
        overview: ev.data.overview ?? null,
        tables: Array.isArray(ev.data.tables) ? ev.data.tables : [],
        onus: Array.isArray(ev.data.onus) ? ev.data.onus : [],
      };
      this.renderReact();
    };
    window.addEventListener('message', this.messageHandler);

    if (this.deviceProps.embedded) {
      this.gateState.set('approved');
    } else {
      this.authSub = this.auth.user$.subscribe((user) => {
        this.currentUser = user;
        void this.verifyUserAccess(user);
      });
    }

    const [reactMod, reactDomClient, dashMod] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('./components/OltAnalyticsDashboard'),
    ]);
    this.ReactMod = reactMod.default || reactMod;
    this.DashboardComp = dashMod.OltAnalyticsDashboard || dashMod.default;
    if (this.reactRoot?.nativeElement) {
      this.root = reactDomClient.createRoot(this.reactRoot.nativeElement);
      this.renderReact();
    }
  }

  private async verifyUserAccess(user: User | null): Promise<void> {
    this.clearPendingTimer();
    this.gateError.set('');

    if (!user || !user.email) {
      this.currentEmail.set('');
      this.gateState.set('signin');
      this.renderReact();
      return;
    }

    const email = user.email.trim().toLowerCase();
    this.currentEmail.set(email);

    if (user.emailVerified && isDeveloperAdminEmail(email)) {
      this.gateState.set('approved');
      this.renderReact();
      return;
    }

    const client = getFirebaseClient();
    if (!client) {
      this.gateState.set('signin');
      this.renderReact();
      return;
    }

    const uid = sanitizeId(user.uid, 'user');
    try {
      const selfRef = doc(client.db, 'accessUsers', uid);
      const selfSnap = await getDoc(selfRef);
      let status: string | null = selfSnap.exists() ? String(selfSnap.data()?.['status'] || '') : null;

      if (!status) {
        const q = query(collection(client.db, 'accessUsers'), where('uid', '==', uid));
        const qSnap = await getDocs(q);
        if (!qSnap.empty) {
          status = String(qSnap.docs[0].data()?.['status'] || '');
        }
      }

      if (!status) {
        await setDoc(selfRef, {
          uid,
          email: truncStr(user.email.trim(), 254),
          status: 'pending',
          ts: Date.now(),
          updatedAt: serverTimestamp(),
        });
        status = 'pending';
      }

      const licSnap = await getDoc(doc(client.db, 'licenses', uid)).catch(() => null);
      const licData = licSnap?.exists() ? (licSnap.data() as Record<string, unknown>) : null;
      const licStatus = evaluateLicenseStatus(licData as any, email, user.emailVerified, Date.now(), status);

      if (licStatus === 'ACTIVE' || (!licData && status === 'approved')) {
        this.gateState.set('approved');
      } else if (licStatus === 'DEACTIVATED' || licStatus === 'EXPIRED' || status === 'rejected') {
        this.gateError.set(
          licStatus === 'EXPIRED'
            ? 'Your license has expired. Contact Developer Admin to extend your license.'
            : 'Access deactivated by Developer Admin.',
        );
        this.gateState.set('rejected');
      } else {
        this.gateState.set('pending');
        this.startPendingTimer();
      }
    } catch (err: any) {
      this.gateError.set(err?.message || 'Unable to verify approval status.');
      this.gateState.set('pending');
      this.startPendingTimer();
    }
    this.renderReact();
  }

  private startPendingTimer(): void {
    this.clearPendingTimer();
    this.pendingPollTimer = setInterval(() => {
      if (this.currentUser) {
        void this.verifyUserAccess(this.currentUser);
      }
    }, 8000);
  }

  private clearPendingTimer(): void {
    if (this.pendingPollTimer) {
      clearInterval(this.pendingPollTimer);
      this.pendingPollTimer = null;
    }
  }

  signIn(): void {
    this.gateError.set('');
    void this.auth
      .signInWithGoogle()
      .then((user) => {
        this.currentUser = user;
        return this.verifyUserAccess(user);
      })
      .catch((err: any) => {
        this.gateError.set(err?.message || 'Google Sign-In failed.');
      });
  }

  async recheckAccess(): Promise<void> {
    await this.verifyUserAccess(this.currentUser);
  }

  async switchAccount(): Promise<void> {
    await this.auth.signOut().catch(() => undefined);
    this.currentUser = null;
    this.currentEmail.set('');
    this.gateState.set('signin');
    this.renderReact();
  }

  goHome(): void {
    void this.router.navigateByUrl('/');
  }

  private applyQueryParams(qp: any): void {
    const themeRaw = String(qp.get('theme') || '').toLowerCase();
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const embedded = qp.get('embedded') === '1';
    this.deviceProps = {
      embedded,
      host: String(qp.get('host') || '').trim(),
      port: Number(qp.get('port') || '80') || 80,
      brand: String(qp.get('brand') || 'Generic').trim(),
      deviceName: String(qp.get('name') || '').trim(),
      isDemo:
        qp.get('isDemo') === '1' ||
        String(qp.get('host') || '').toLowerCase() === 'demo.local' ||
        String(qp.get('brand') || '').toLowerCase() === 'demo',
      theme: themeRaw === 'dark' ? 'dark' : themeRaw === 'light' ? 'light' : prefersDark ? 'dark' : 'light',
    };
  }

  private renderReact(): void {
    if (!this.root || !this.ReactMod || !this.DashboardComp) return;
    if (!this.deviceProps.embedded && this.gateState() !== 'approved') {
      this.root.render(null);
      return;
    }
    this.root.render(
      this.ReactMod.createElement(this.DashboardComp, {
        ...this.deviceProps,
        liveSnapshot: this.liveSnapshot,
        onBack: this.deviceProps.embedded
          ? undefined
          : () => {
              void this.router.navigateByUrl('/');
            },
      }),
    );
  }

  ngOnDestroy(): void {
    this.clearPendingTimer();
    if (this.authSub) {
      this.authSub.unsubscribe();
      this.authSub = null;
    }
    if (this.querySub) {
      this.querySub.unsubscribe();
      this.querySub = null;
    }
    if (isPlatformBrowser(this.platformId) && this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
  }
}
