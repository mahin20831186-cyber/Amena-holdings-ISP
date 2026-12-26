/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  createGoogleProvider,
  getFirebaseClient,
  handleFirestoreError,
  OperationType,
  sanitizeId,
  truncStr,
} from './firebase';

import {
  DEVELOPER_ADMIN_EMAILS,
  evaluateLicenseStatus,
  isDeveloperAdminEmail,
  LicenseStatus,
  UserLicenseRecord,
} from './authentication.service';

function isDeveloperEmail(email: unknown): boolean {
  return isDeveloperAdminEmail(typeof email === 'string' ? email : '');
}

function buildLicenseId(uid: string): string {
  const cleaned = sanitizeId(uid, 'USR').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return sanitizeId(`LIC_${cleaned.slice(0, 12)}`, 'LIC_USER');
}

function normalizeLicensePayload(
  raw: Record<string, any> | null | undefined,
  uid: string,
  email?: string,
  displayName?: string,
  accessStatus?: string,
): UserLicenseRecord {
  const rec: UserLicenseRecord = {
    ...(raw || {}),
    uid,
    licenseId: String(raw?.['licenseId'] || buildLicenseId(uid)),
    email: String(raw?.['email'] || email || '').trim().toLowerCase(),
    displayName: String(raw?.['displayName'] || displayName || ''),
    active: Boolean(raw?.['active']),
    permanent: Boolean(raw?.['permanent']),
    type: String(raw?.['type'] || (raw?.['active'] ? 'permanent' : 'pending_approval')),
    activationDate: String(raw?.['activationDate'] || ''),
    expiryDate: String(raw?.['expiryDate'] || raw?.['expires'] || ''),
    expires: String(raw?.['expires'] || raw?.['expiryDate'] || ''),
    maxOlt: typeof raw?.['maxOlt'] === 'number' ? raw['maxOlt'] : 0,
    approvedBy: String(raw?.['approvedBy'] || ''),
    updatedAt: typeof raw?.['updatedAt'] === 'number' ? raw['updatedAt'] : undefined,
    isAdmin: isDeveloperEmail(raw?.['email'] || email),
  };
  const evaluated = evaluateLicenseStatus(rec, rec.email, true, Date.now(), accessStatus);
  rec.status = evaluated;
  if (evaluated === 'EXPIRED' || evaluated === 'DEACTIVATED' || evaluated === 'INACTIVE' || evaluated === 'PENDING') {
    if (!rec.isAdmin) rec.active = false;
  }
  return rec;
}

type ValidProtocol = 'HTTP' | 'HTTPS' | 'SNMP' | 'Telnet' | 'SSH';

export interface OltStatusEntry {
  key: string;
  name: string;
  ip: string;
  status: string;
  error?: string;
  ponPortCount?: number;
  macAddress?: string;
  lastCheckedAt: number;
}

function normProto(p: unknown): ValidProtocol {
  const up = String(p || 'HTTP').trim().toUpperCase();
  if (up === 'HTTPS') return 'HTTPS';
  if (up === 'SNMP') return 'SNMP';
  if (up === 'TELNET') return 'Telnet';
  if (up === 'SSH') return 'SSH';
  return 'HTTP';
}

function isDemoHost(ip: unknown, brand?: unknown): boolean {
  const sIp = String(ip || '').trim().toLowerCase();
  const sBrand = String(brand || '').trim().toLowerCase();
  return sIp === 'demo.local' || sBrand === 'demo';
}

function devKeyOf(d: any): string {
  return [d?.IP, d?.Port, d?.Brand, d?.Type, d?.Protocol || 'SNMP', d?.Username]
    .map((v) => String(v || '').trim())
    .join('|');
}

function cleanFirestoreDoc(data: any): Record<string, any> {
  if (!data || typeof data !== 'object') return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && typeof (v as any).toMillis === 'function') {
      out[k] = (v as any).toMillis();
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function installOltFirebaseBridge(
  postToFrame: (payload: any) => void,
  onSignInFallback?: (reason: string, isWebView: boolean) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => {
      // SSR no-op cleanup
    };
  }

  const client = getFirebaseClient();
  let currentUser: User | null = client?.auth.currentUser ?? null;
  let authInitialized = false;
  const authResolveQueue: (() => void)[] = [];
  let cachedAdminSession: any = null;
  const oltStatuses: Record<string, OltStatusEntry> = {};
  let lastTransition: { key: string; status: string; forceUpdate: boolean } | null = null;
  const inFlightUserDocs = new Map<string, Promise<void>>();
  const inFlightAccessDocs = new Map<string, Promise<void>>();
  const inFlightSyncs = new Map<string, Promise<void>>();
  let signInPopupPending = false;

  const isMainAdminFn = (): boolean => {
    return Boolean(currentUser && currentUser.emailVerified && isDeveloperEmail(currentUser.email));
  };

  const buildAdminSession = () => {
    if (!isMainAdminFn()) {
      cachedAdminSession = null;
      return null;
    }
    cachedAdminSession = {
      status: 'active',
      isMainAdmin: true,
      email: currentUser?.email || DEVELOPER_ADMIN_EMAILS[0],
      uid: currentUser?.uid || '',
      expiresAtMs: Date.now() + 24 * 60 * 60 * 1000,
    };
    return cachedAdminSession;
  };

  const serializeUser = (u: User | null) =>
    u
      ? {
          uid: u.uid,
          email: u.email || '',
          displayName: u.displayName || u.email || '',
          photoURL: u.photoURL || '',
          emailVerified: u.emailVerified,
        }
      : null;

  const ensureUserDoc = async (user: User) => {
    if (!client) return;
    const uid = sanitizeId(user.uid, 'user');
    const existingPromise = inFlightUserDocs.get(uid);
    if (existingPromise) {
      return existingPromise;
    }
    const task = (async () => {
      const ref = doc(client.db, 'users', uid);
      const nextEmail = truncStr((user.email || `${uid}@users.local`).toLowerCase(), 254);
      const nextName = truncStr(user.displayName || 'Operator', 128);
      const nextPhoto = truncStr(user.photoURL || '', 512);
      let currentOp = OperationType.GET;
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          currentOp = OperationType.CREATE;
          await setDoc(ref, {
            uid,
            email: nextEmail,
            displayName: nextName,
            photoURL: nextPhoto,
            role: 'operator',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const cur = snap.data() || {};
          if (
            cur['email'] !== nextEmail ||
            cur['displayName'] !== nextName ||
            (cur['photoURL'] || '') !== nextPhoto
          ) {
            currentOp = OperationType.UPDATE;
            await updateDoc(ref, {
              email: nextEmail || truncStr(cur['email'] || '', 254),
              displayName: nextName || truncStr(cur['displayName'] || 'Operator', 128),
              photoURL: nextPhoto,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (error) {
        handleFirestoreError(error, currentOp, `users/${uid}`);
      }
    })().finally(() => {
      inFlightUserDocs.delete(uid);
    });
    inFlightUserDocs.set(uid, task);
    return task;
  };

  const ensurePendingAccessUser = async (user: User) => {
    if (!client || !user.emailVerified || isDeveloperEmail(user.email)) return;
    const uid = sanitizeId(user.uid, 'user');
    const existingPromise = inFlightAccessDocs.get(uid);
    if (existingPromise) {
      return existingPromise;
    }
    const task = (async () => {
      const ref = doc(client.db, 'accessUsers', uid);
      const emailLower = truncStr((user.email || `${uid}@users.local`).toLowerCase(), 254);
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) return;
        if (emailLower) {
          const byEmail = await getDocs(
            query(collection(client.db, 'accessUsers'), where('email', '==', emailLower)),
          ).catch(() => null);
          if (byEmail && !byEmail.empty) {
            return;
          }
        }
        await setDoc(ref, {
          uid,
          email: emailLower,
          status: 'pending',
          ts: Date.now(),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Best-effort registration; UI gateCheck also handles retries
      }
    })().finally(() => {
      inFlightAccessDocs.delete(uid);
    });
    inFlightAccessDocs.set(uid, task);
    return task;
  };

  const ensureUserLicenseDoc = async (user: User) => {
    if (!client || !user.emailVerified || isDeveloperEmail(user.email)) return;
    const uid = sanitizeId(user.uid, 'user');
    const ref = doc(client.db, 'licenses', uid);
    const nextEmail = truncStr((user.email || `${uid}@users.local`).toLowerCase(), 254);
    const nextName = truncStr(user.displayName || 'Operator', 128);
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          uid,
          licenseId: buildLicenseId(uid),
          email: nextEmail,
          displayName: nextName,
          status: 'INACTIVE',
          active: false,
          permanent: false,
          type: 'pending_approval',
          maxOlt: 0,
          updatedAt: serverTimestamp(),
        });
      } else {
        const cur = snap.data() || {};
        if (cur['email'] !== nextEmail || (cur['displayName'] || '') !== nextName) {
          await updateDoc(ref, {
            email: nextEmail,
            displayName: nextName,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch {
      // Best-effort license registration; rules enforce immutability of status/expiry
    }
  };

  const detectEnvironment = () => {
    const ua = String(navigator.userAgent || '');
    const isStandalone =
      Boolean((window.navigator as any).standalone) ||
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      document.referrer.startsWith('android-app://');
    const isAndroid = /Android/i.test(ua);
    const isWebView =
      /; wv\b/i.test(ua) ||
      (/Version\/[0-9.]+/i.test(ua) && /Chrome\/[0-9.]+/i.test(ua) && isAndroid);
    const isEmbeddedIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();
    return {
      isStandalone,
      isAndroid,
      isWebView,
      isEmbeddedIframe,
      canRedirect: !isEmbeddedIframe && !isWebView,
    };
  };

  let lastAuthError = '';
  const REDIRECT_FLAG_KEY = 'olt_fb_redirect_pending';
  const REDIRECT_EMPTY_KEY = 'olt_fb_redirect_empty';

  const syncUserAndBroadcast = async (user: User | null) => {
    const syncKey = user ? sanitizeId(user.uid, 'user') : '__none__';
    const running = inFlightSyncs.get(syncKey);
    if (running) {
      return running;
    }
    const task = (async () => {
      currentUser = user;
      if (user) {
        lastAuthError = '';
        try {
          sessionStorage.removeItem(REDIRECT_FLAG_KEY);
          sessionStorage.removeItem(REDIRECT_EMPTY_KEY);
        } catch {
          /* ignore */
        }
        buildAdminSession();
        try {
          await ensureUserDoc(user);
        } catch {
          // Handled inside handleFirestoreError when needed
        }
        await ensurePendingAccessUser(user);
        await ensureUserLicenseDoc(user);
      } else {
        cachedAdminSession = null;
      }

      postToFrame({
        type: 'olt-firebase-auth',
        user: serializeUser(user),
        isAdmin: isMainAdminFn(),
        adminSession: cachedAdminSession,
        authError: lastAuthError || undefined,
      });
    })().finally(() => {
      inFlightSyncs.delete(syncKey);
    });
    inFlightSyncs.set(syncKey, task);
    return task;
  };

  let authUnsub: (() => void) | null = null;
  let redirectChecked = !client;
  let initialAuthEventReceived = !client;
  const maybeMarkAuthReady = () => {
    if (redirectChecked && initialAuthEventReceived && !authInitialized) {
      authInitialized = true;
      const waiters = authResolveQueue.splice(0, authResolveQueue.length);
      waiters.forEach((fn) => fn());
    }
  };

  if (client) {
    getRedirectResult(client.auth)
      .then(async (res) => {
        try {
          const hadPending = sessionStorage.getItem(REDIRECT_FLAG_KEY) === '1';
          if (res?.user) {
            await syncUserAndBroadcast(res.user);
          } else if (hadPending && !client.auth.currentUser) {
            sessionStorage.setItem(REDIRECT_EMPTY_KEY, '1');
            lastAuthError =
              'Google Sign-In redirect did not return a session in this app container. Tap "Use Popup Window" or open in Chrome.';
          }
          sessionStorage.removeItem(REDIRECT_FLAG_KEY);
        } catch {
          /* ignore */
        }
      })
      .catch((err: any) => {
        try {
          sessionStorage.removeItem(REDIRECT_FLAG_KEY);
        } catch {
          /* ignore */
        }
        const msg = String(err?.message || err?.code || '').trim();
        if (msg && !/no-auth-event|null-user/i.test(msg)) {
          lastAuthError = msg;
        }
      })
      .finally(() => {
        redirectChecked = true;
        maybeMarkAuthReady();
      });

    authUnsub = onAuthStateChanged(client.auth, async (user) => {
      initialAuthEventReceived = true;
      await syncUserAndBroadcast(user);
      maybeMarkAuthReady();
    });
  } else {
    authInitialized = true;
  }

  const fbCall = async (rawPath: string, method = 'GET', body?: any): Promise<any> => {
    if (!client) throw new Error('Firebase client unavailable');
    const user = currentUser || client.auth.currentUser;
    if (!user) throw new Error('Google Sign-In required for Firebase sync');

    const uid = sanitizeId(user.uid, 'user');
    const upperMethod = String(method || 'GET').toUpperCase();
    const cleanPath = String(rawPath || '').split('?')[0].replace(/\/+$/, '') || '/';
    const segments = cleanPath.replace(/^\/+/, '').split('/').filter(Boolean);
    const root = segments[0] || '';

    // 1. /devices (real OLT hardware only — never demo.local)
    if (root === 'devices') {
      if (segments.length === 1) {
        if (upperMethod === 'GET') {
          try {
            const snap = await getDocs(
              query(collection(client.db, 'devices'), where('ownerId', '==', uid)),
            );
            const result: Record<string, any> = {};
            snap.docs.forEach((d) => {
              const item = cleanFirestoreDoc(d.data());
              if (!isDemoHost(item['IP'], item['Brand'])) {
                result[d.id] = item;
              }
            });
            return result;
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, 'devices');
          }
        }

        if (upperMethod === 'POST') {
          if (isDemoHost(body?.IP, body?.Brand)) {
            throw new Error('Demo OLT stays local and cannot be saved into real OLT cloud storage.');
          }
          const id = sanitizeId(`dev_${Date.now()}_${String(body?.Name || body?.IP || '').slice(0, 12)}`, 'dev');
          const payload = {
            id,
            ownerId: uid,
            Name: truncStr(body?.Name || body?.IP || 'OLT', 128),
            IP: truncStr(body?.IP || '', 255),
            Port: truncStr(body?.Port ?? '80', 16),
            Community: truncStr(body?.Community || 'public', 128),
            Brand: truncStr(body?.Brand || 'Generic', 64),
            Group: truncStr(body?.Group || '', 64),
            Type: truncStr(body?.Type || 'EPON', 64),
            Protocol: normProto(body?.Protocol),
            Username: truncStr(body?.Username || '', 128),
            Password: truncStr(body?.Password || '', 256),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (!payload.IP) throw new Error('OLT IP address is required');
          try {
            await setDoc(doc(client.db, 'devices', id), payload);
            return { name: id };
          } catch (error) {
            handleFirestoreError(error, OperationType.CREATE, `devices/${id}`);
          }
        }

        if (upperMethod === 'DELETE') {
          try {
            const snap = await getDocs(
              query(collection(client.db, 'devices'), where('ownerId', '==', uid)),
            );
            const batch = writeBatch(client.db);
            snap.docs.forEach((d) => batch.delete(d.ref));
            if (snap.docs.length > 0) await batch.commit();
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, 'devices');
          }
        }
      } else if (segments.length === 2) {
        const key = sanitizeId(segments[1], 'dev');
        if (upperMethod === 'PUT') {
          if (isDemoHost(body?.IP, body?.Brand)) {
            throw new Error('Demo OLT cannot overwrite a real OLT record.');
          }
          try {
            await updateDoc(doc(client.db, 'devices', key), {
              Name: truncStr(body?.Name || body?.IP || 'OLT', 128),
              IP: truncStr(body?.IP || '', 255),
              Port: truncStr(body?.Port ?? '80', 16),
              Community: truncStr(body?.Community || 'public', 128),
              Brand: truncStr(body?.Brand || 'Generic', 64),
              Group: truncStr(body?.Group || '', 64),
              Type: truncStr(body?.Type || 'EPON', 64),
              Protocol: normProto(body?.Protocol),
              Username: truncStr(body?.Username || '', 128),
              Password: truncStr(body?.Password || '', 256),
              updatedAt: serverTimestamp(),
            });
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.UPDATE, `devices/${key}`);
          }
        }

        if (upperMethod === 'DELETE') {
          try {
            await deleteDoc(doc(client.db, 'devices', key));
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `devices/${key}`);
          }
        }
      }
    }

    // 2. /users
    if (root === 'users') {
      if (segments.length === 1 && upperMethod === 'GET') {
        if (isMainAdminFn()) {
          try {
            const snap = await getDocs(collection(client.db, 'users'));
            const out: Record<string, any> = {};
            snap.docs.forEach((d) => {
              out[d.id] = cleanFirestoreDoc(d.data());
            });
            return out;
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, 'users');
          }
        }
        try {
          const selfSnap = await getDoc(doc(client.db, 'users', uid));
          return selfSnap.exists() ? { [uid]: cleanFirestoreDoc(selfSnap.data()) } : {};
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `users/${uid}`);
        }
      }

      if (segments.length === 2) {
        const targetUid = sanitizeId(segments[1], 'user');
        if (upperMethod === 'GET') {
          try {
            const snap = await getDoc(doc(client.db, 'users', targetUid));
            return snap.exists() ? cleanFirestoreDoc(snap.data()) : null;
          } catch (error) {
            handleFirestoreError(error, OperationType.GET, `users/${targetUid}`);
          }
        }
        if (upperMethod === 'PUT') {
          await ensureUserDoc(user);
          return { ok: true };
        }
      }
    }

    // 3. /access (/access, /access/admin, /access/users/{key})
    if (root === 'access') {
      if (segments.length === 1 && upperMethod === 'GET') {
        let adminObj: any = {
          email: isMainAdminFn() ? (user.email || DEVELOPER_ADMIN_EMAILS[0]) : DEVELOPER_ADMIN_EMAILS[0],
          developers: [...DEVELOPER_ADMIN_EMAILS],
          enabled: true,
        };
        if (isMainAdminFn()) {
          try {
            const adminSnap = await getDoc(doc(client.db, 'accessConfig', 'admin'));
            if (adminSnap.exists()) {
              adminObj = {
                ...adminObj,
                ...cleanFirestoreDoc(adminSnap.data()),
                developers: [...DEVELOPER_ADMIN_EMAILS],
                enabled: true,
              };
            }
          } catch {
            // keep developer admin anchor
          }
        } else {
          try {
            const gateSnap = await getDoc(doc(client.db, 'accessConfig', 'gate'));
            if (gateSnap.exists()) {
              const g = cleanFirestoreDoc(gateSnap.data());
              adminObj = {
                email: g['email'] || DEVELOPER_ADMIN_EMAILS[0],
                developers: [...DEVELOPER_ADMIN_EMAILS],
                enabled: true,
              };
            }
          } catch {
            // keep developer admin anchor
          }
        }

        const usersMap: Record<string, any> = {};
        if (isMainAdminFn()) {
          try {
            const snap = await getDocs(collection(client.db, 'accessUsers'));
            snap.docs.forEach((d) => {
              const entry = cleanFirestoreDoc(d.data());
              if (!isDeveloperEmail(entry['email'])) {
                usersMap[d.id] = entry;
              }
            });
          } catch {
            // ignore partial read error
          }
          try {
            const uSnap = await getDocs(collection(client.db, 'users'));
            uSnap.docs.forEach((d) => {
              const uData = cleanFirestoreDoc(d.data());
              const uEmail = String(uData['email'] || '').trim().toLowerCase();
              if (!uEmail || isDeveloperEmail(uEmail)) return;
              const matchEntry = Object.entries(usersMap).find(
                ([, entry]: [string, any]) =>
                  entry?.uid === d.id || String(entry?.email || '').trim().toLowerCase() === uEmail,
              );
              if (matchEntry) {
                const [matchKey, existingEntry] = matchEntry;
                usersMap[matchKey] = {
                  ...existingEntry,
                  displayName: existingEntry['displayName'] || String(uData['displayName'] || ''),
                  photoURL: existingEntry['photoURL'] || String(uData['photoURL'] || ''),
                };
              } else {
                usersMap[d.id] = {
                  uid: d.id,
                  email: uEmail,
                  displayName: String(uData['displayName'] || ''),
                  photoURL: String(uData['photoURL'] || ''),
                  status: 'pending',
                  ts: Number(uData['createdAt'] || Date.now()),
                };
              }
            });
          } catch {
            // ignore if users collection unavailable
          }
        } else {
          try {
            const selfSnap = await getDoc(doc(client.db, 'accessUsers', uid));
            if (selfSnap.exists()) {
              usersMap[selfSnap.id] = cleanFirestoreDoc(selfSnap.data());
            }
          } catch {
            // ignore if doc doesn't exist yet
          }
          try {
            const q = query(collection(client.db, 'accessUsers'), where('uid', '==', uid));
            const snap = await getDocs(q);
            snap.docs.forEach((d) => {
              usersMap[d.id] = cleanFirestoreDoc(d.data());
            });
          } catch {
            // ignore query error
          }
          const emailLower = String(user.email || '').trim().toLowerCase();
          if (emailLower) {
            try {
              const eq = query(collection(client.db, 'accessUsers'), where('email', '==', emailLower));
              const eSnap = await getDocs(eq);
              eSnap.docs.forEach((d) => {
                usersMap[d.id] = cleanFirestoreDoc(d.data());
              });
            } catch {
              // ignore email lookup error
            }
          }
        }
        return { admin: adminObj, users: usersMap };
      }

      if (segments[1] === 'admin') {
        if (upperMethod === 'PUT') {
          try {
            await setDoc(doc(client.db, 'accessConfig', 'admin'), {
              email: truncStr(body?.email || user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
              salt: truncStr(body?.salt || '', 128),
              hash: truncStr(body?.hash || '', 256),
              enabled: true,
              updatedAt: serverTimestamp(),
            });
            await setDoc(doc(client.db, 'accessConfig', 'gate'), {
              email: truncStr(body?.email || user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
              enabled: true,
              updatedAt: serverTimestamp(),
            });
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, 'accessConfig/admin');
          }
        }
        if (upperMethod === 'DELETE') {
          if (!isMainAdminFn()) {
            return { ok: false, error: 'Developer Admin access required.' };
          }
          try {
            await deleteDoc(doc(client.db, 'accessConfig', 'admin'));
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, 'accessConfig/admin');
          }
        }
      }

      if (segments[1] === 'users' && segments[2] && upperMethod === 'PUT') {
        const adminActing = isMainAdminFn();
        const userKey = adminActing ? sanitizeId(segments[2], 'u') : uid;
        const ref = doc(client.db, 'accessUsers', userKey);
        try {
          const existingSnap = await getDoc(ref);
          if (!adminActing) {
            if (existingSnap.exists()) {
              return { ok: true, entry: cleanFirestoreDoc(existingSnap.data()) };
            }
            const selfPayload = {
              uid,
              email: truncStr(user.email || '', 254),
              status: 'pending',
              ts: Number(body?.ts || Date.now()),
              updatedAt: serverTimestamp(),
            };
            await setDoc(ref, selfPayload);
            return {
              ok: true,
              entry: {
                uid: selfPayload.uid,
                email: selfPayload.email,
                status: 'pending',
                ts: selfPayload.ts,
              },
            };
          }

          const existingData = existingSnap.exists() ? cleanFirestoreDoc(existingSnap.data()) : null;
          const targetUid = sanitizeId(
            existingData?.['uid'] || body?.uid || userKey,
            userKey,
          );
          const targetEmail = truncStr(
            String(existingData?.['email'] || body?.email || '').toLowerCase(),
            254,
          );
          if (!targetEmail) {
            throw new Error('Target user email is required');
          }
          const nextStatus =
            body?.status === 'approved' || body?.status === 'rejected'
              ? body.status
              : 'pending';
          const limitNum =
            typeof body?.limit === 'number' && Number.isFinite(body.limit)
              ? Math.max(0, Math.min(10000, Math.round(body.limit)))
              : undefined;
          const payload: Record<string, any> = {
            uid: targetUid,
            email: targetEmail,
            status: nextStatus,
            ts: Number(body?.ts || existingData?.['ts'] || Date.now()),
            updatedAt: serverTimestamp(),
          };
          if (limitNum !== undefined) payload['limit'] = limitNum;
          if (typeof body?.add === 'boolean') payload['add'] = body.add;
          if (typeof body?.edit === 'boolean') payload['edit'] = body.edit;
          if (typeof body?.del === 'boolean') payload['del'] = body.del;

          if (existingSnap.exists()) {
            await updateDoc(ref, {
              status: payload['status'],
              ts: payload['ts'],
              ...(payload['limit'] !== undefined ? { limit: payload['limit'] } : {}),
              ...(payload['add'] !== undefined ? { add: payload['add'] } : {}),
              ...(payload['edit'] !== undefined ? { edit: payload['edit'] } : {}),
              ...(payload['del'] !== undefined ? { del: payload['del'] } : {}),
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(ref, payload);
          }

          // Keep /perms and /licenses synchronized when Main Admin approves or revokes a user
          const targetName = truncStr(
            String(body?.displayName || existingData?.['displayName'] || ''),
            128,
          );
          const nowIso = new Date().toISOString();
          const expIso = truncStr(String(body?.expiryDate || body?.expires || ''), 64);
          if (nextStatus === 'approved') {
            const rawPons = Array.isArray(body?.pons)
              ? body.pons.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n)).slice(0, 32)
              : [1, 2, 3, 4];
            const pons = rawPons.length > 0 ? rawPons : [1];
            const effectiveLimit = limitNum ?? 5;
            await setDoc(doc(client.db, 'perms', targetUid), {
              uid: targetUid,
              email: targetEmail.toLowerCase(),
              limit: effectiveLimit,
              add: typeof body?.add === 'boolean' ? body.add : true,
              edit: typeof body?.edit === 'boolean' ? body.edit : true,
              del: Boolean(body?.del),
              pons,
              updatedAt: serverTimestamp(),
            });
            await setDoc(doc(client.db, 'licenses', targetUid), {
              uid: targetUid,
              licenseId: buildLicenseId(targetUid),
              email: targetEmail.toLowerCase(),
              displayName: targetName,
              status: 'ACTIVE' as LicenseStatus,
              active: true,
              permanent: !expIso,
              type: expIso ? 'timed' : 'permanent',
              activationDate: nowIso,
              expiryDate: expIso,
              expires: expIso,
              maxOlt: effectiveLimit,
              approvedBy: truncStr(user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
              updatedAt: serverTimestamp(),
            });
          } else if (nextStatus === 'rejected') {
            await setDoc(doc(client.db, 'licenses', targetUid), {
              uid: targetUid,
              licenseId: buildLicenseId(targetUid),
              email: targetEmail.toLowerCase(),
              displayName: targetName,
              status: 'DEACTIVATED' as LicenseStatus,
              active: false,
              permanent: false,
              type: 'deactivated',
              activationDate: '',
              expiryDate: '',
              expires: '',
              maxOlt: 0,
              approvedBy: truncStr(user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
              updatedAt: serverTimestamp(),
            });
          }

          return { ok: true };
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `accessUsers/${userKey}`);
        }
      }
    }

    // 4. /perms
    if (root === 'perms') {
      if (segments.length === 1 && upperMethod === 'GET') {
        if (!isMainAdminFn()) return {};
        try {
          const snap = await getDocs(collection(client.db, 'perms'));
          const out: Record<string, any> = {};
          snap.docs.forEach((d) => {
            out[d.id] = cleanFirestoreDoc(d.data());
          });
          return out;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, 'perms');
        }
      }
      if (segments.length === 2) {
        const targetUid = sanitizeId(segments[1], 'user');
        const ref = doc(client.db, 'perms', targetUid);
        if (upperMethod === 'GET') {
          try {
            const snap = await getDoc(ref);
            if (snap.exists()) return cleanFirestoreDoc(snap.data());
            const emailLower = String(user.email || '').trim().toLowerCase();
            if (!isMainAdminFn() && emailLower) {
              const eq = query(collection(client.db, 'perms'), where('email', '==', emailLower));
              const eSnap = await getDocs(eq);
              if (!eSnap.empty) return cleanFirestoreDoc(eSnap.docs[0].data());
            }
            return null;
          } catch (error) {
            handleFirestoreError(error, OperationType.GET, `perms/${targetUid}`);
          }
        }
        if (upperMethod === 'PUT') {
          const emailLower = truncStr(String(body?.email || '').toLowerCase(), 254);
          const rawPons = Array.isArray(body?.pons)
            ? body.pons.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n)).slice(0, 32)
            : [1, 2, 3, 4];
          const pons = rawPons.length > 0 ? rawPons : [1];
          const effectiveLimit = Math.max(0, Math.min(10000, Number(body?.limit ?? 5) || 0));
          try {
            await setDoc(ref, {
              uid: targetUid,
              email: emailLower,
              limit: effectiveLimit,
              add: Boolean(body?.add),
              edit: Boolean(body?.edit),
              del: Boolean(body?.del),
              pons,
              updatedAt: serverTimestamp(),
            });
            if (isMainAdminFn() && emailLower) {
              const auRef = doc(client.db, 'accessUsers', targetUid);
              const auSnap = await getDoc(auRef);
              if (auSnap.exists()) {
                await updateDoc(auRef, {
                  status: 'approved',
                  limit: effectiveLimit,
                  add: Boolean(body?.add),
                  edit: Boolean(body?.edit),
                  del: Boolean(body?.del),
                  ts: Number(auSnap.data()?.['ts'] || Date.now()),
                  updatedAt: serverTimestamp(),
                });
              } else {
                await setDoc(auRef, {
                  uid: targetUid,
                  email: emailLower,
                  status: 'approved',
                  limit: effectiveLimit,
                  add: Boolean(body?.add),
                  edit: Boolean(body?.edit),
                  del: Boolean(body?.del),
                  ts: Date.now(),
                  updatedAt: serverTimestamp(),
                });
              }
              await setDoc(doc(client.db, 'licenses', targetUid), {
                uid: targetUid,
                licenseId: buildLicenseId(targetUid),
                email: emailLower,
                status: 'ACTIVE' as LicenseStatus,
                active: true,
                permanent: true,
                type: 'permanent',
                activationDate: new Date().toISOString(),
                expiryDate: '',
                expires: '',
                maxOlt: effectiveLimit,
                approvedBy: truncStr(user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
                updatedAt: serverTimestamp(),
              });
            }
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `perms/${targetUid}`);
          }
        }
        if (upperMethod === 'DELETE') {
          try {
            await deleteDoc(ref);
            return { ok: true };
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `perms/${targetUid}`);
          }
        }
      }
    }

    // 5. /licenses (Self read/sync + Admin License Management CRUD)
    if (root === 'licenses') {
      if (segments.length === 1 && upperMethod === 'GET') {
        if (!isMainAdminFn()) {
          const selfSnap = await getDoc(doc(client.db, 'licenses', uid)).catch(() => null);
          const selfRaw = selfSnap?.exists() ? cleanFirestoreDoc(selfSnap.data()) : null;
          return {
            [uid]: normalizeLicensePayload(
              selfRaw,
              uid,
              user.email || '',
              user.displayName || '',
            ),
          };
        }
        try {
          const [licSnap, userSnap, accSnap] = await Promise.all([
            getDocs(collection(client.db, 'licenses')).catch(() => null),
            getDocs(collection(client.db, 'users')).catch(() => null),
            getDocs(collection(client.db, 'accessUsers')).catch(() => null),
          ]);
          const merged: Record<string, UserLicenseRecord> = {};
          const accByUid = new Map<string, Record<string, any>>();
          accSnap?.docs.forEach((d) => {
            const data = cleanFirestoreDoc(d.data());
            const u = sanitizeId(data['uid'] || d.id, d.id);
            accByUid.set(u, data);
          });
          userSnap?.docs.forEach((d) => {
            const data = cleanFirestoreDoc(d.data());
            const targetUid = sanitizeId(data['uid'] || d.id, d.id);
            const accData = accByUid.get(targetUid);
            merged[targetUid] = normalizeLicensePayload(
              undefined,
              targetUid,
              String(data['email'] || accData?.['email'] || ''),
              String(data['displayName'] || ''),
              String(accData?.['status'] || ''),
            );
          });
          accSnap?.docs.forEach((d) => {
            const data = cleanFirestoreDoc(d.data());
            const targetUid = sanitizeId(data['uid'] || d.id, d.id);
            const prev = merged[targetUid];
            merged[targetUid] = normalizeLicensePayload(
              prev,
              targetUid,
              String(data['email'] || prev?.email || ''),
              String(prev?.displayName || ''),
              String(data['status'] || ''),
            );
          });
          licSnap?.docs.forEach((d) => {
            const data = cleanFirestoreDoc(d.data());
            const targetUid = sanitizeId(data['uid'] || d.id, d.id);
            const prev = merged[targetUid];
            const accData = accByUid.get(targetUid);
            merged[targetUid] = normalizeLicensePayload(
              data,
              targetUid,
              String(data['email'] || prev?.email || accData?.['email'] || ''),
              String(data['displayName'] || prev?.displayName || ''),
              String(accData?.['status'] || ''),
            );
          });
          // Ensure current Developer Admin entry always shows permanent ACTIVE
          merged[uid] = {
            uid,
            licenseId: 'DEV_ADMIN_PERMANENT',
            email: String(user.email || '').toLowerCase(),
            displayName: String(user.displayName || 'Developer Admin'),
            status: 'ACTIVE',
            active: true,
            permanent: true,
            type: 'developer_permanent',
            activationDate: new Date(user.metadata?.creationTime || Date.now()).toISOString(),
            expiryDate: '',
            expires: '',
            maxOlt: 500,
            approvedBy: 'SYSTEM_DEVELOPER_ADMIN',
            isAdmin: true,
          };
          return merged;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, 'licenses');
        }
      }

      if (segments.length === 2) {
        const targetUid = sanitizeId(segments[1], 'user');
        if (upperMethod === 'GET') {
          if (targetUid === uid && isMainAdminFn()) {
            return {
              uid,
              licenseId: 'DEV_ADMIN_PERMANENT',
              email: String(user.email || '').toLowerCase(),
              displayName: String(user.displayName || 'Developer Admin'),
              status: 'ACTIVE' as LicenseStatus,
              active: true,
              permanent: true,
              type: 'developer_permanent',
              activationDate: new Date(user.metadata?.creationTime || Date.now()).toISOString(),
              expiryDate: '',
              expires: '',
              maxOlt: 500,
              approvedBy: 'SYSTEM_DEVELOPER_ADMIN',
              isAdmin: true,
            };
          }
          try {
            const snap = await getDoc(doc(client.db, 'licenses', targetUid));
            if (!snap.exists()) return null;
            const raw = cleanFirestoreDoc(snap.data());
            return normalizeLicensePayload(
              raw,
              targetUid,
              targetUid === uid ? user.email || '' : String(raw['email'] || ''),
              targetUid === uid ? user.displayName || '' : String(raw['displayName'] || ''),
            );
          } catch (error) {
            handleFirestoreError(error, OperationType.GET, `licenses/${targetUid}`);
          }
        }

        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          if (!isMainAdminFn()) {
            throw new Error('Only authorized Developer Admins can manage licenses.');
          }
          const ref = doc(client.db, 'licenses', targetUid);
          try {
            const [snap, userSnap, accSnap] = await Promise.all([
              getDoc(ref),
              getDoc(doc(client.db, 'users', targetUid)).catch(() => null),
              getDoc(doc(client.db, 'accessUsers', targetUid)).catch(() => null),
            ]);
            const cur = snap.exists() ? cleanFirestoreDoc(snap.data()) : {};
            const uData = userSnap?.exists() ? cleanFirestoreDoc(userSnap.data()) : {};
            const aData = accSnap?.exists() ? cleanFirestoreDoc(accSnap.data()) : {};
            const targetEmail = truncStr(
              String(body?.email || cur['email'] || uData['email'] || aData['email'] || '').toLowerCase(),
              254,
            );
            if (isDeveloperEmail(targetEmail)) {
              throw new Error('Developer Admin license is permanently ACTIVE and cannot be deactivated or restricted.');
            }
            const targetName = truncStr(
              String(body?.displayName || cur['displayName'] || uData['displayName'] || ''),
              128,
            );
            const action = String(body?.action || '').toLowerCase();
            const nowIso = new Date().toISOString();
            const rawExp = body?.expiryDate !== undefined ? String(body.expiryDate || '') : body?.expires !== undefined ? String(body.expires || '') : String(cur['expiryDate'] || cur['expires'] || '');
            const cleanExp = truncStr(rawExp.trim(), 64);

            let nextActive = Boolean(cur['active']);
            let nextPermanent = Boolean(cur['permanent']);
            let nextStatus: LicenseStatus = evaluateLicenseStatus(cur, targetEmail, true);
            let nextType = String(cur['type'] || 'timed');
            let nextMaxOlt =
              typeof body?.maxOlt === 'number' && Number.isFinite(body.maxOlt)
                ? Math.max(0, Math.min(10000, Math.round(body.maxOlt)))
                : typeof cur['maxOlt'] === 'number'
                  ? cur['maxOlt']
                  : 5;
            let nextActivation = String(cur['activationDate'] || '');

            if (action === 'activate' || action === 'approve' || body?.status === 'ACTIVE') {
              nextActive = true;
              nextPermanent = body?.permanent !== undefined ? Boolean(body.permanent) : !cleanExp;
              nextStatus = !nextPermanent && cleanExp && Date.parse(cleanExp) <= Date.now() ? 'EXPIRED' : 'ACTIVE';
              nextType = nextPermanent ? 'permanent' : 'timed';
              if (!nextActivation) nextActivation = nowIso;
              if (nextMaxOlt <= 0) nextMaxOlt = 5;
            } else if (action === 'deactivate' || body?.status === 'DEACTIVATED') {
              nextActive = false;
              nextPermanent = false;
              nextStatus = 'DEACTIVATED';
              nextType = 'deactivated';
              nextMaxOlt = 0;
            } else if (action === 'revoke' || body?.status === 'INACTIVE') {
              nextActive = false;
              nextPermanent = false;
              nextStatus = 'INACTIVE';
              nextType = 'revoked';
              nextMaxOlt = 0;
            } else if (action === 'set_expiry' || body?.expiryDate !== undefined || body?.expires !== undefined) {
              nextPermanent = !cleanExp;
              if (nextActive) {
                nextStatus = !nextPermanent && cleanExp && Date.parse(cleanExp) <= Date.now() ? 'EXPIRED' : 'ACTIVE';
                nextType = nextPermanent ? 'permanent' : 'timed';
              }
            }

            const licenseDoc = {
              uid: targetUid,
              licenseId: String(cur['licenseId'] || buildLicenseId(targetUid)),
              email: targetEmail,
              displayName: targetName,
              status: nextStatus,
              active: nextActive && nextStatus === 'ACTIVE',
              permanent: nextPermanent,
              type: truncStr(nextType, 32),
              activationDate: truncStr(nextActivation, 64),
              expiryDate: nextPermanent ? '' : cleanExp,
              expires: nextPermanent ? '' : cleanExp,
              maxOlt: nextMaxOlt,
              approvedBy: truncStr(user.email || DEVELOPER_ADMIN_EMAILS[0], 254),
              updatedAt: serverTimestamp(),
            };

            if (snap.exists()) {
              await updateDoc(ref, licenseDoc);
            } else {
              await setDoc(ref, licenseDoc);
            }

            // Keep accessUsers and perms in sync
            if (targetEmail) {
              const mappedAccess =
                nextStatus === 'ACTIVE'
                  ? 'approved'
                  : nextStatus === 'DEACTIVATED'
                    ? 'rejected'
                    : 'pending';
              const auRef = doc(client.db, 'accessUsers', targetUid);
              const auSnap = await getDoc(auRef).catch(() => null);
              if (auSnap?.exists()) {
                await updateDoc(auRef, {
                  status: mappedAccess,
                  limit: nextMaxOlt,
                  ts: Number(auSnap.data()?.['ts'] || Date.now()),
                  updatedAt: serverTimestamp(),
                });
              } else {
                await setDoc(auRef, {
                  uid: targetUid,
                  email: targetEmail,
                  status: mappedAccess,
                  limit: nextMaxOlt,
                  add: nextStatus === 'ACTIVE',
                  edit: nextStatus === 'ACTIVE',
                  del: false,
                  ts: Date.now(),
                  updatedAt: serverTimestamp(),
                });
              }
              if (nextStatus === 'ACTIVE') {
                await setDoc(doc(client.db, 'perms', targetUid), {
                  uid: targetUid,
                  email: targetEmail,
                  limit: nextMaxOlt,
                  add: true,
                  edit: true,
                  del: false,
                  pons: [1, 2, 3, 4],
                  updatedAt: serverTimestamp(),
                });
              }
            }

            return {
              ok: true,
              license: normalizeLicensePayload(
                { ...licenseDoc, updatedAt: Date.now() },
                targetUid,
                targetEmail,
                targetName,
              ),
            };
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `licenses/${targetUid}`);
          }
        }
      }
    }

    // 6. /subscribers
    if (root === 'subscribers' && upperMethod === 'GET') {
      try {
        const snap = await getDocs(
          query(collection(client.db, 'subscribers'), where('ownerId', '==', uid)),
        );
        const out: Record<string, any> = {};
        snap.docs.forEach((d) => {
          out[d.id] = cleanFirestoreDoc(d.data());
        });
        return out;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'subscribers');
      }
    }

    // 7. /plants (FTTH optical plant diagram per owner + OLT MAC, excludes demo.local)
    if (root === 'plants' && segments.length === 2) {
      const docId = sanitizeId(`${uid}_${segments[1]}`, 'plant');
      const ref = doc(client.db, 'plants', docId);
      if (upperMethod === 'GET') {
        try {
          const snap = await getDoc(ref);
          if (!snap.exists()) return null;
          const data = cleanFirestoreDoc(snap.data());
          if (isDemoHost(data['ip'], data['brand'])) return null;
          try {
            const parsed = JSON.parse(String(data['plantJson'] || '{}'));
            return {
              ...parsed,
              updatedAt: Number(data['updatedAtMs'] || parsed['updatedAt'] || 0),
            };
          } catch {
            return null;
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `plants/${docId}`);
        }
      }
      if (upperMethod === 'PUT') {
        if (body?.isDemo || isDemoHost(body?.ip, body?.brand)) {
          return { ok: true, localOnly: true };
        }
        const plantJson = truncStr(
          JSON.stringify({
            format: body?.format || 'nexolt-plant',
            version: Number(body?.version || 4),
            mac: String(body?.mac || ''),
            name: String(body?.name || ''),
            brand: String(body?.brand || ''),
            ip: String(body?.ip || ''),
            ponPorts: Number(body?.ponPorts || 8),
            defaultTxDbm: Number.isFinite(Number(body?.defaultTxDbm)) ? Number(body.defaultTxDbm) : 3.0,
            nodes: Array.isArray(body?.nodes) ? body.nodes : [],
            cables: Array.isArray(body?.cables) ? body.cables : [],
            deleted: body?.deleted && typeof body.deleted === 'object' ? body.deleted : {},
          }),
          900000,
        );
        const updatedAtMs = Number(body?.updatedAt || Date.now());
        const baseFields = {
          mac: truncStr(body?.mac || 'OLT', 64),
          name: truncStr(body?.name || body?.ip || 'OLT', 128),
          ip: truncStr(body?.ip || '0.0.0.0', 255),
          brand: truncStr(body?.brand || 'OLT', 64),
          ponPorts: Math.max(1, Math.min(128, Math.round(Number(body?.ponPorts || 8)))),
          plantJson,
          updatedAtMs,
          updatedAt: serverTimestamp(),
        };
        try {
          const existingSnap = await getDoc(ref);
          if (existingSnap.exists()) {
            await updateDoc(ref, baseFields);
          } else {
            await setDoc(ref, {
              id: docId,
              ownerId: uid,
              ...baseFields,
              createdAt: serverTimestamp(),
            });
          }
          return { ok: true };
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `plants/${docId}`);
        }
      }
    }

    // 8. /onus (Real-time ONU Devices & Telemetry CRUD)
    if (root === 'onus') {
      if (segments.length === 1 && upperMethod === 'GET') {
        try {
          const snap = await getDocs(
            query(collection(client.db, 'onus'), where('ownerId', '==', uid)),
          );
          const out: Record<string, any> = {};
          snap.docs.forEach((d) => {
            out[d.id] = cleanFirestoreDoc(d.data());
          });
          return out;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, 'onus');
        }
      }

      if (segments.length === 1 && upperMethod === 'DELETE') {
        try {
          const snap = await getDocs(
            query(collection(client.db, 'onus'), where('ownerId', '==', uid)),
          );
          const batch = writeBatch(client.db);
          snap.docs.forEach((d) => batch.delete(d.ref));
          if (snap.docs.length > 0) await batch.commit();
          return { ok: true, deletedCount: snap.docs.length };
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, 'onus');
        }
      }

      if (segments.length >= 2) {
        const rawKey = segments.slice(1).join('_');
        const cleanKey = sanitizeId(rawKey.replace(/[^a-zA-Z0-9_-]/g, '_'), 'onu');
        const ref = doc(client.db, 'onus', cleanKey);

        if (upperMethod === 'GET') {
          try {
            const snap = await getDoc(ref);
            return snap.exists() ? cleanFirestoreDoc(snap.data()) : null;
          } catch (error) {
            handleFirestoreError(error, OperationType.GET, `onus/${cleanKey}`);
          }
        }

        if (upperMethod === 'DELETE') {
          try {
            await deleteDoc(ref);
            return { ok: true, deleted: cleanKey };
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `onus/${cleanKey}`);
          }
        }

        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const parseNum = (v: any): number | undefined => {
            if (typeof v === 'number' && Number.isFinite(v)) return v;
            if (typeof v === 'string') {
              const m = /-?\d+(?:\.\d+)?/.exec(v);
              if (m) {
                const n = parseFloat(m[0]);
                if (Number.isFinite(n)) return n;
              }
            }
            return undefined;
          };

          const parseDist = (v: any): number | undefined => {
            if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, v);
            if (typeof v === 'string') {
              const m = /-?\d+(?:\.\d+)?/.exec(v);
              if (m) {
                const n = parseFloat(m[0]);
                if (Number.isFinite(n)) {
                  return /km/i.test(v) ? Math.max(0, n * 1000) : Math.max(0, n);
                }
              }
            }
            return undefined;
          };

          const rawStatus = String(body?.status || '').toLowerCase();
          const normStatus = rawStatus.includes('on') ? 'online' : rawStatus.includes('off') ? 'offline' : 'unknown';
          const rxNum = parseNum(body?.rx ?? body?.rxPower ?? body?.rx_power);
          const txNum = parseNum(body?.tx ?? body?.txPower ?? body?.tx_power);
          const distNum = parseDist(body?.distance ?? body?.dist ?? body?.range);

          const onuPayload: Record<string, any> = {
            key: cleanKey,
            ownerId: uid,
            name: truncStr(String(body?.name || body?.Name || cleanKey), 128),
            onu_id: truncStr(String(body?.onu_id || body?.onuId || body?.id || cleanKey), 64),
            pon: truncStr(String(body?.pon || body?.ponPort || 'PON 1'), 32),
            status: normStatus,
            since: Number(body?.since || Date.now()),
            seen: Number(body?.seen || body?.lastSeen || Date.now()),
            updatedAt: serverTimestamp(),
          };

          if (body?.olt || body?.oltName) onuPayload['olt'] = truncStr(String(body.olt || body.oltName), 128);
          if (body?.mac || body?.macAddress) onuPayload['mac'] = truncStr(String(body.mac || body.macAddress), 32);
          if (rxNum !== undefined) onuPayload['rx'] = rxNum;
          if (txNum !== undefined) onuPayload['tx'] = txNum;
          if (distNum !== undefined) onuPayload['distance'] = distNum;

          try {
            const snap = await getDoc(ref);
            if (snap.exists()) {
              await updateDoc(ref, onuPayload);
            } else {
              await setDoc(ref, {
                ...onuPayload,
                createdAt: serverTimestamp(),
              });
            }
            return { ok: true, onu: cleanKey };
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `onus/${cleanKey}`);
          }
        }
      }
    }

    return null;
  };

  const bridge = {
    ready: true,
    waitForAuthReady: () => {
      if (authInitialized) return Promise.resolve();
      return new Promise<void>((resolve) => {
        authResolveQueue.push(resolve);
        setTimeout(resolve, 2500);
      });
    },
    getUser: () => serializeUser(currentUser || client?.auth.currentUser || null),
    getIdToken: async () => {
      const u = currentUser || client?.auth.currentUser;
      if (!u) return '';
      return u.getIdToken();
    },
    getEnvInfo: () => detectEnvironment(),
    getLastAuthError: () => lastAuthError,
    clearLastAuthError: () => {
      lastAuthError = '';
    },
    openExternalBrowserUrl: () => {
      const env = detectEnvironment();
      const url = window.location.href;
      const stripped = url.replace(/^https?:\/\//i, '');
      const intentUrl = `intent://${stripped}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
      return { url, intentUrl, isAndroid: env.isAndroid, isWebView: env.isWebView };
    },
    requestTopFrameSignIn: (reason?: string) => {
      const env = detectEnvironment();
      onSignInFallback?.(
        reason || 'Google Sign-In popup খুলতে নিচের Continue with Google বাটন চাপুন।',
        env.isWebView,
      );
    },
    signInWithGoogleIdToken: async (idToken: string) => {
      if (!client) throw new Error('Firebase Auth unavailable');
      const cred = GoogleAuthProvider.credential(idToken);
      const userCred = await signInWithCredential(client.auth, cred);
      await syncUserAndBroadcast(userCred.user);
      const token = await userCred.user.getIdToken();
      return {
        uid: userCred.user.uid,
        email: userCred.user.email || '',
        displayName: userCred.user.displayName || userCred.user.email || '',
        photoURL: userCred.user.photoURL || '',
        idToken: token,
        isAdmin: isMainAdminFn(),
      };
    },
    signInWithGoogle: async (opts?: { method?: 'auto' | 'popup' | 'redirect'; fromTopFrame?: boolean }) => {
      if (!client) throw new Error('Firebase Auth unavailable');
      lastAuthError = '';
      const env = detectEnvironment();
      const provider = createGoogleProvider();
      const method = opts?.method || 'auto';

      const finishUser = async (user: User) => {
        await syncUserAndBroadcast(user);
        const idToken = await user.getIdToken();
        return {
          uid: user.uid,
          email: user.email || '',
          displayName: user.displayName || user.email || '',
          photoURL: user.photoURL || '',
          idToken,
          isAdmin: isMainAdminFn(),
        };
      };

      const startRedirect = async () => {
        if (!env.canRedirect) {
          throw new Error(
            env.isWebView
              ? 'WEBVIEW_BLOCKED:Android WebView blocks Google Sign-In. Open in Chrome browser to sign in cleanly.'
              : 'Redirect login requires top-level window.',
          );
        }
        try {
          sessionStorage.setItem(REDIRECT_FLAG_KEY, '1');
        } catch {
          /* ignore */
        }
        await signInWithRedirect(client.auth, provider);
        return { redirecting: true };
      };

      if (method === 'redirect') {
        return startRedirect();
      }

      if (env.isWebView && method === 'auto') {
        const webViewMsg =
          'WEBVIEW_BLOCKED:This APK uses Android WebView where Google blocks OAuth popups (403 disallowed_useragent). Open in Chrome browser to sign in cleanly.';
        onSignInFallback?.(webViewMsg, true);
        throw new Error(webViewMsg);
      }

      if (signInPopupPending) {
        throw new Error('Google Sign-In popup is already open. Complete sign-in in the popup window or close it and try again.');
      }

      signInPopupPending = true;
      try {
        // Always prefer signInWithPopup synchronously before any await so browser user activation is preserved
        const cred = await signInWithPopup(client.auth, provider);
        return await finishUser(cred.user);
      } catch (popupErr: any) {
        const code = String(popupErr?.code || '');
        const msg = String(popupErr?.message || '');
        if (code === 'auth/popup-blocked') {
          const errMsg = 'POPUP_BLOCKED:Browser blocked the Google Sign-In popup. Tap Continue with Google below or allow popups.';
          if (!opts?.fromTopFrame) {
            onSignInFallback?.(errMsg, false);
          }
          throw new Error(errMsg);
        }
        if (code === 'auth/cancelled-popup-request') {
          const errMsg = 'POPUP_BLOCKED:Google Sign-In popup was interrupted. Tap Continue with Google below to sign in.';
          if (!opts?.fromTopFrame) {
            onSignInFallback?.(errMsg, false);
          }
          throw new Error(errMsg);
        }
        if (code === 'auth/popup-closed-by-user') {
          throw new Error(
            'Google Sign-In popup closed before completion. Tap Sign in with Google to try again.',
          );
        }
        if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
          const errMsg = 'POPUP_BLOCKED:Browser restricted sign-in inside this view. Open in Chrome / New Tab to complete Google Sign-In.';
          onSignInFallback?.(errMsg, false);
          throw new Error(errMsg);
        }
        if (code === 'auth/unauthorized-domain') {
          throw new Error(
            `This domain (${window.location.hostname}) is not authorized in Firebase Auth. Open from the official app URL.`,
          );
        }
        throw new Error(msg || code || 'Google Sign-In failed');
      } finally {
        signInPopupPending = false;
      }
    },
    signOut: async () => {
      cachedAdminSession = null;
      if (client) await signOut(client.auth);
      currentUser = null;
      postToFrame({
        type: 'olt-firebase-auth',
        user: null,
        isAdmin: false,
        adminSession: null,
      });
    },
    signOutAdmin: async () => {
      cachedAdminSession = null;
      if (client) await signOut(client.auth);
      currentUser = null;
      postToFrame({
        type: 'olt-firebase-auth',
        user: null,
        isAdmin: false,
        adminSession: null,
      });
    },
    isMainAdmin: () => isMainAdminFn(),
    isAdmin: () => isMainAdminFn(),
    getAdminSession: () => buildAdminSession(),
    validateAdminSession: async () => buildAdminSession(),
    checkIsAdmin: async () => isMainAdminFn(),
    fb: fbCall,
    registerOltDevices: (list: any[]) => {
      if (!Array.isArray(list)) return;
      for (const d of list) {
        if (!d || !d.IP) continue;
        const k = devKeyOf(d);
        if (!oltStatuses[k]) {
          oltStatuses[k] = {
            key: k,
            name: String(d.Name || d.IP),
            ip: String(d.IP),
            status: isDemoHost(d.IP, d.Brand) ? 'online' : 'checking',
            lastCheckedAt: Date.now(),
          };
        }
      }
    },
    reportOltStatus: (d: any, state: string, extra?: any) => {
      if (!d) return;
      const k = devKeyOf(d);
      const prev = oltStatuses[k]?.status;
      if (state === 'checking' && prev && prev !== 'checking') {
        return;
      }
      oltStatuses[k] = {
        key: k,
        name: String(d.Name || d.IP || ''),
        ip: String(d.IP || ''),
        status: state,
        error: extra?.error ? String(extra.error) : '',
        ponPortCount: extra?.ponPortCount,
        macAddress: extra?.macAddress,
        lastCheckedAt: Date.now(),
      };
      if (prev !== state) {
        lastTransition = { key: k, status: state, forceUpdate: state === 'online' };
      }
      postToFrame({
        type: 'olt-status-snapshot',
        statuses: oltStatuses,
        transition: lastTransition,
        forceUpdate: state === 'online',
      });
    },
    getOltStatuses: () => ({
      statuses: oltStatuses,
      lastTransition,
    }),
    getLicenseState: async () => {
      const u = currentUser || client?.auth.currentUser || null;
      if (!u) return null;
      const uid = sanitizeId(u.uid, 'user');
      return fbCall(`/licenses/${uid}`, 'GET');
    },
    listAllLicenses: async () => {
      return fbCall('/licenses', 'GET');
    },
    manageLicense: async (targetUid: string, payload: Record<string, any>) => {
      const id = sanitizeId(targetUid, 'user');
      return fbCall(`/licenses/${id}`, 'PUT', payload);
    },
  };

  (window as any).OLTFirebaseBridge = bridge;

  return () => {
    if (authUnsub) {
      authUnsub();
      authUnsub = null;
    }
  };
}
