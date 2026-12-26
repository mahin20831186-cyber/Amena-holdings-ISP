import {
  Injectable,
  InjectionToken,
  OnDestroy,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import {
  Auth,
  GoogleAuthProvider,
  Unsubscribe,
  User,
  UserCredential,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import { BehaviorSubject, Observable } from 'rxjs';
import { createGoogleProvider, getFirebaseClient } from './firebase';

export const DEVELOPER_ADMIN_EMAILS = [
  'mahin20831186@gmail.com',
  'mamnun253888@gmail.com',
  'faravimamnun@gmail.com',
] as const;

export type LicenseStatus =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'DEACTIVATED'
  | 'EXPIRED'
  | 'PENDING';

export interface UserLicenseRecord {
  uid: string;
  licenseId?: string;
  email?: string;
  displayName?: string;
  status?: LicenseStatus | string;
  active?: boolean;
  permanent?: boolean;
  type?: string;
  activationDate?: string;
  expiryDate?: string;
  expires?: string;
  maxOlt?: number;
  approvedBy?: string;
  updatedAt?: number;
  isAdmin?: boolean;
}

export function isDeveloperAdminEmail(email: string | null | undefined): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  return (DEVELOPER_ADMIN_EMAILS as readonly string[]).includes(normalized);
}

export function evaluateLicenseStatus(
  record: Partial<UserLicenseRecord> | null | undefined,
  email?: string | null,
  emailVerified = true,
  nowMs = Date.now(),
  accessStatus?: string | null,
): LicenseStatus {
  const targetEmail = String(email || record?.email || '').trim().toLowerCase();
  if (emailVerified && isDeveloperAdminEmail(targetEmail)) {
    return 'ACTIVE';
  }
  const rawStatus = String(record?.status || '').trim().toUpperCase();
  if (rawStatus === 'DEACTIVATED' || String(record?.type || '').toLowerCase() === 'deactivated') {
    return 'DEACTIVATED';
  }
  const expStr = String(record?.expiryDate || record?.expires || '').trim();
  const expMs = expStr ? Date.parse(expStr) : NaN;
  const isPermanent = Boolean(record?.permanent === true || record?.type === 'permanent');
  if (Number.isFinite(expMs) && expMs <= nowMs && !isPermanent) {
    return 'EXPIRED';
  }
  if (rawStatus === 'EXPIRED') {
    return 'EXPIRED';
  }
  if (record?.active === true || rawStatus === 'ACTIVE') {
    if (isPermanent || !expStr || (Number.isFinite(expMs) && expMs > nowMs)) {
      return 'ACTIVE';
    }
    return 'EXPIRED';
  }
  const normAccess = String(accessStatus || '').trim().toLowerCase();
  if (normAccess === 'rejected') {
    return 'DEACTIVATED';
  }
  if (rawStatus === 'PENDING' || normAccess === 'pending') {
    return 'PENDING';
  }
  if (rawStatus === 'INACTIVE' || record) {
    return 'INACTIVE';
  }
  return 'PENDING';
}

export interface FirebaseAuthAdapter {
  getAuth: () => Auth | null;
  createGoogleProvider: () => GoogleAuthProvider;
  onAuthStateChanged: (
    auth: Auth,
    next: (user: User | null) => void,
    error: (err: unknown) => void,
  ) => Unsubscribe;
  signInWithPopup: (
    auth: Auth,
    provider: GoogleAuthProvider,
  ) => Promise<UserCredential>;
  signOut: (auth: Auth) => Promise<void>;
  getRedirectResult: (auth: Auth) => Promise<UserCredential | null>;
  extractAccessToken?: (credential: UserCredential | null) => string | null;
}

export const FIREBASE_AUTH_ADAPTER = new InjectionToken<FirebaseAuthAdapter>(
  'FIREBASE_AUTH_ADAPTER',
  {
    providedIn: 'root',
    factory: () => ({
      getAuth: () => getFirebaseClient()?.auth ?? null,
      createGoogleProvider: () => createGoogleProvider(),
      onAuthStateChanged: (auth, next, error) =>
        onAuthStateChanged(auth, next, error),
      signInWithPopup: (auth, provider) => signInWithPopup(auth, provider),
      signOut: (auth) => firebaseSignOut(auth),
      getRedirectResult: (auth) => getRedirectResult(auth),
      extractAccessToken: (cred) =>
        cred ? (GoogleAuthProvider.credentialFromResult(cred)?.accessToken ?? null) : null,
    }),
  },
);

function formatAuthError(err: unknown, fallback: string): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const message = err instanceof Error ? err.message : String(err || '');

  switch (code) {
    case 'auth/popup-blocked':
      return 'Browser blocked the Google Sign-In popup. Please allow popups and try again.';
    case 'auth/cancelled-popup-request':
      return 'Google Sign-In popup was interrupted. Please try signing in again.';
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In popup was closed before completion.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Firebase Authentication.';
    case 'auth/network-request-failed':
      return 'Network error during authentication. Check your connection and try again.';
    case 'auth/operation-not-supported-in-this-environment':
    case 'auth/web-storage-unsupported':
      return 'Google Sign-In is restricted in this browser view. Open in a standard browser tab.';
    default:
      return message.trim() || fallback;
  }
}

@Injectable({
  providedIn: 'root',
})
export class AuthenticationService implements OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly adapter = inject(FIREBASE_AUTH_ADAPTER);

  private readonly userSubject = new BehaviorSubject<User | null>(null);
  private readonly readyWaiters: ((user: User | null) => void)[] = [];
  private unsubAuth: Unsubscribe | null = null;
  private signInPromise: Promise<User | null> | null = null;
  private isSigningIn = false;
  private cachedAccessToken: string | null = null;
  private redirectSettled = false;
  private authStateSettled = false;

  readonly user$: Observable<User | null> = this.userSubject.asObservable();

  readonly user = signal<User | null>(null);
  readonly accessToken = signal<string | null>(null);
  readonly authReady = signal<boolean>(false);
  readonly loading = signal<boolean>(false);
  readonly error = signal<string | null>(null);

  readonly isAuthenticated = computed(() => this.user() !== null);
  readonly hasAccessToken = computed(() => this.accessToken() !== null);
  readonly uid = computed(() => this.user()?.uid ?? null);
  readonly email = computed(() => {
    const raw = this.user()?.email;
    return raw ? raw.trim().toLowerCase() : null;
  });
  readonly displayName = computed(
    () => this.user()?.displayName ?? this.user()?.email ?? null,
  );
  readonly photoURL = computed(() => this.user()?.photoURL ?? null);
  readonly emailVerified = computed(() => Boolean(this.user()?.emailVerified));
  readonly isDeveloperAdmin = computed(
    () => this.emailVerified() && isDeveloperAdminEmail(this.email()),
  );

  constructor() {
    if (!isPlatformBrowser(this.platformId)) {
      this.redirectSettled = true;
      this.authStateSettled = true;
      this.authReady.set(true);
      return;
    }

    const auth = this.adapter.getAuth();
    if (!auth) {
      this.redirectSettled = true;
      this.authStateSettled = true;
      this.authReady.set(true);
      return;
    }

    const initialUser = auth.currentUser ?? null;
    if (initialUser) {
      this.updateUserState(initialUser);
    }

    this.unsubAuth = this.adapter.onAuthStateChanged(
      auth,
      (firebaseUser) => {
        if (!firebaseUser) {
          this.setAccessToken(null);
        } else if (!this.cachedAccessToken && !this.isSigningIn) {
          this.setAccessToken(null);
        }
        this.updateUserState(firebaseUser);
        this.authStateSettled = true;
        this.maybeResolveAuthReady();
      },
      (err) => {
        this.setAccessToken(null);
        this.error.set(formatAuthError(err, 'Failed to track authentication state.'));
        this.authStateSettled = true;
        this.maybeResolveAuthReady();
      },
    );

    void this.adapter
      .getRedirectResult(auth)
      .then((cred) => {
        if (cred?.user) {
          const token = this.extractTokenFromCredential(cred);
          if (token) {
            this.setAccessToken(token);
          }
          this.updateUserState(cred.user);
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (msg && !/no-auth-event|null-user/i.test(msg)) {
          this.error.set(formatAuthError(err, 'Google Sign-In redirect failed.'));
        }
      })
      .finally(() => {
        this.redirectSettled = true;
        this.maybeResolveAuthReady();
      });
  }

  async signInWithGoogle(): Promise<User | null> {
    if (!isPlatformBrowser(this.platformId)) {
      return null;
    }

    const auth = this.adapter.getAuth();
    if (!auth) {
      const msg = 'Firebase Authentication is unavailable.';
      this.error.set(msg);
      throw new Error(msg);
    }

    if (this.signInPromise) {
      return this.signInPromise;
    }

    this.error.set(null);
    this.loading.set(true);
    this.isSigningIn = true;

    // Invoke signInWithPopup immediately inside the user gesture before any await
    const popupTask = this.adapter
      .signInWithPopup(auth, this.adapter.createGoogleProvider())
      .then((credential) => {
        const token = this.extractTokenFromCredential(credential);
        if (token) {
          this.setAccessToken(token);
        }
        this.updateUserState(credential.user);
        this.authReady.set(true);
        return credential.user;
      })
      .catch((err: unknown) => {
        const formatted = formatAuthError(err, 'Google Sign-In failed.');
        this.error.set(formatted);
        throw new Error(formatted);
      })
      .finally(() => {
        this.isSigningIn = false;
        this.loading.set(false);
        this.signInPromise = null;
      });

    this.signInPromise = popupTask;
    return popupTask;
  }

  async signOut(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    const auth = this.adapter.getAuth();
    this.error.set(null);
    this.loading.set(true);

    try {
      if (auth) {
        await this.adapter.signOut(auth);
      }
      this.setAccessToken(null);
      this.updateUserState(null);
    } catch (err: unknown) {
      const formatted = formatAuthError(err, 'Sign-out failed.');
      this.error.set(formatted);
      throw new Error(formatted);
    } finally {
      this.loading.set(false);
    }
  }

  getAccessToken(): string | null {
    return this.cachedAccessToken;
  }

  clearAccessToken(): void {
    this.setAccessToken(null);
  }

  async getIdToken(forceRefresh = false): Promise<string | null> {
    if (!isPlatformBrowser(this.platformId)) {
      return null;
    }
    const auth = this.adapter.getAuth();
    const activeUser = this.user() ?? auth?.currentUser ?? null;
    if (!activeUser) {
      return null;
    }
    return activeUser.getIdToken(forceRefresh);
  }

  waitForAuthReady(timeoutMs = 3000): Promise<User | null> {
    if (this.authReady()) {
      return Promise.resolve(this.user());
    }
    return new Promise<User | null>((resolve) => {
      let settled = false;
      const done = (u: User | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(u);
      };
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.indexOf(done);
        if (idx !== -1) {
          this.readyWaiters.splice(idx, 1);
        }
        done(this.user());
      }, timeoutMs);
      this.readyWaiters.push(done);
    });
  }

  clearError(): void {
    this.error.set(null);
  }

  private extractTokenFromCredential(cred: UserCredential | null): string | null {
    try {
      if (this.adapter.extractAccessToken) {
        return this.adapter.extractAccessToken(cred);
      }
      return cred ? (GoogleAuthProvider.credentialFromResult(cred)?.accessToken ?? null) : null;
    } catch {
      return null;
    }
  }

  private setAccessToken(token: string | null): void {
    this.cachedAccessToken = token;
    this.accessToken.set(token);
  }

  private updateUserState(nextUser: User | null): void {
    this.user.set(nextUser);
    this.userSubject.next(nextUser);
  }

  private maybeResolveAuthReady(): void {
    if (!this.redirectSettled || !this.authStateSettled) {
      return;
    }
    if (!this.authReady()) {
      this.authReady.set(true);
    }
    const current = this.user();
    while (this.readyWaiters.length > 0) {
      const resolve = this.readyWaiters.shift();
      resolve?.(current);
    }
  }

  ngOnDestroy(): void {
    if (this.unsubAuth) {
      this.unsubAuth();
      this.unsubAuth = null;
    }
    this.userSubject.complete();
  }
}
