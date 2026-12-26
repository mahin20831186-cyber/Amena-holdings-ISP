import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import {
  Auth,
  GoogleAuthProvider,
  getAuth,
} from 'firebase/auth';
import { getFirestore, Firestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { GOOGLE_DRIVE_SCOPES } from './google-drive.types';
import { GOOGLE_DOCS_SCOPES } from './google-docs.types';
import { GMAIL_SCOPES } from './gmail.types';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let connectionTested = false;

export const WORKSPACE_SCOPES = Array.from(
  new Set<string>([
    ...GOOGLE_DRIVE_SCOPES,
    ...GOOGLE_DOCS_SCOPES,
    ...GMAIL_SCOPES,
  ]),
);

export function createGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

export function getFirebaseClient(): {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  googleProvider: GoogleAuthProvider;
} | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    if (!cachedApp) {
      cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
    }
    if (!cachedAuth) {
      cachedAuth = getAuth(cachedApp);
    }
    if (!cachedDb) {
      const configuredDbId =
        'firestoreDatabaseId' in firebaseConfig &&
        typeof (firebaseConfig as { firestoreDatabaseId?: unknown }).firestoreDatabaseId === 'string' &&
        (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId?.trim()
          ? (firebaseConfig as { firestoreDatabaseId: string }).firestoreDatabaseId.trim()
          : 'ai-studio-remixoltonumanag-d30ef0b3-3567-4e12-a405-9fe35c146d82';
      cachedDb = getFirestore(cachedApp, configuredDbId);
    }

    if (!connectionTested) {
      connectionTested = true;
      void testConnection(cachedDb);
    }

    return {
      app: cachedApp,
      auth: cachedAuth,
      db: cachedDb,
      googleProvider: createGoogleProvider(),
    };
  } catch (err) {
    console.warn('Firebase client initialization unavailable:', err);
    return null;
  }
}

export async function testConnection(db: Firestore): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const client = getFirebaseClient();
  const user = client?.auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function sanitizeId(raw: string, fallbackPrefix = 'id'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 100);
  return cleaned.length > 0 ? cleaned : `${fallbackPrefix}_${Date.now()}`;
}

export function truncStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}
