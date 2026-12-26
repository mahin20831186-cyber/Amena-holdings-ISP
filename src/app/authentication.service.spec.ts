import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Auth, GoogleAuthProvider, User, UserCredential } from 'firebase/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthenticationService,
  FIREBASE_AUTH_ADAPTER,
  FirebaseAuthAdapter,
} from './authentication.service';

function makeMockUser(overrides: Partial<User> = {}): User {
  return {
    uid: 'user_123',
    email: 'Operator@Example.com',
    displayName: 'Test Operator',
    photoURL: 'https://example.com/avatar.png',
    emailVerified: true,
    isAnonymous: false,
    tenantId: null,
    providerData: [],
    getIdToken: vi.fn().mockResolvedValue('mock-id-token'),
    ...overrides,
  } as unknown as User;
}

describe('AuthenticationService', () => {
  let authStateCallback: ((user: User | null) => void) | null = null;
  let unsubSpy: ReturnType<typeof vi.fn<() => void>>;
  let signInWithPopupMock: ReturnType<typeof vi.fn<FirebaseAuthAdapter['signInWithPopup']>>;
  let signOutMock: ReturnType<typeof vi.fn<FirebaseAuthAdapter['signOut']>>;
  let getRedirectResultMock: ReturnType<typeof vi.fn<FirebaseAuthAdapter['getRedirectResult']>>;
  let fakeAuth: { currentUser: User | null };
  let mockAdapter: FirebaseAuthAdapter;

  beforeEach(() => {
    authStateCallback = null;
    unsubSpy = vi.fn<() => void>();
    signInWithPopupMock = vi.fn<FirebaseAuthAdapter['signInWithPopup']>();
    signOutMock = vi.fn<FirebaseAuthAdapter['signOut']>().mockResolvedValue(undefined);
    getRedirectResultMock = vi.fn<FirebaseAuthAdapter['getRedirectResult']>().mockResolvedValue(null);
    fakeAuth = { currentUser: null };

    mockAdapter = {
      getAuth: () => fakeAuth as unknown as Auth,
      createGoogleProvider: () =>
        ({ providerId: 'google.com' }) as unknown as GoogleAuthProvider,
      onAuthStateChanged: (_auth, next) => {
        authStateCallback = next;
        return unsubSpy;
      },
      signInWithPopup: (auth, provider) => signInWithPopupMock(auth, provider),
      signOut: (auth) => signOutMock(auth),
      getRedirectResult: (auth) => getRedirectResultMock(auth),
    };
  });

  it('tracks user state changes from onAuthStateChanged', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: FIREBASE_AUTH_ADAPTER, useValue: mockAdapter },
      ],
    });

    const service = TestBed.inject(AuthenticationService);
    const emitted: (string | null)[] = [];
    const sub = service.user$.subscribe((u) => emitted.push(u?.uid ?? null));

    expect(service.isAuthenticated()).toBe(false);
    expect(service.authReady()).toBe(false);

    const mockUser = makeMockUser();
    authStateCallback?.(mockUser);
    await Promise.resolve();

    expect(service.isAuthenticated()).toBe(true);
    expect(service.uid()).toBe('user_123');
    expect(service.email()).toBe('operator@example.com');
    expect(service.displayName()).toBe('Test Operator');
    expect(service.photoURL()).toBe('https://example.com/avatar.png');
    expect(service.isDeveloperAdmin()).toBe(false);
    expect(emitted).toContain('user_123');
    expect(await service.getIdToken()).toBe('mock-id-token');

    const readyUser = await service.waitForAuthReady();
    expect(readyUser?.uid).toBe('user_123');
    expect(service.authReady()).toBe(true);

    const adminUser = makeMockUser({
      uid: 'admin_1',
      email: 'mamnun253888@gmail.com',
      emailVerified: true,
    });
    authStateCallback?.(adminUser);
    expect(service.isDeveloperAdmin()).toBe(true);

    sub.unsubscribe();
    service.ngOnDestroy();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
  });

  it('signs in with Google via popup and signs out cleanly', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: FIREBASE_AUTH_ADAPTER, useValue: mockAdapter },
      ],
    });

    const service = TestBed.inject(AuthenticationService);
    const mockUser = makeMockUser({
      uid: 'google_u1',
      email: 'faravimamnun@gmail.com',
    });
    signInWithPopupMock.mockResolvedValue({
      user: mockUser,
      providerId: 'google.com',
      operationType: 'signIn',
    } as unknown as UserCredential);

    const signedInUser = await service.signInWithGoogle();

    expect(signInWithPopupMock).toHaveBeenCalledTimes(1);
    expect(signedInUser?.uid).toBe('google_u1');
    expect(service.isAuthenticated()).toBe(true);
    expect(service.isDeveloperAdmin()).toBe(true);
    expect(service.loading()).toBe(false);
    expect(service.error()).toBeNull();

    await service.signOut();

    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(service.user()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
  });

  it('captures formatted error message when Google sign-in popup is blocked', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: FIREBASE_AUTH_ADAPTER, useValue: mockAdapter },
      ],
    });

    const service = TestBed.inject(AuthenticationService);
    signInWithPopupMock.mockRejectedValue({
      code: 'auth/popup-blocked',
      message: 'Firebase: Error (auth/popup-blocked).',
    });

    await expect(service.signInWithGoogle()).rejects.toThrow(
      'Browser blocked the Google Sign-In popup.',
    );
    expect(service.error()).toContain('Browser blocked the Google Sign-In popup');
    expect(service.loading()).toBe(false);

    service.clearError();
    expect(service.error()).toBeNull();
  });

  it('marks authReady immediately on the server platform', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'server' },
        { provide: FIREBASE_AUTH_ADAPTER, useValue: mockAdapter },
      ],
    });

    const service = TestBed.inject(AuthenticationService);

    expect(service.authReady()).toBe(true);
    expect(service.isAuthenticated()).toBe(false);
    expect(await service.signInWithGoogle()).toBeNull();
    expect(await service.getIdToken()).toBeNull();
  });
});
