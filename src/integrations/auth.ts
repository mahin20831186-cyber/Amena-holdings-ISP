/* eslint-disable @typescript-eslint/no-explicit-any */
import { createVerify } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import https from 'node:https';
import firebaseConfig from '../../firebase-applet-config.json';

export const DEVELOPER_ADMIN_EMAILS = [
  'mahin20831186@gmail.com',
  'mamnun253888@gmail.com',
  'faravimamnun@gmail.com',
] as const;

export function isDeveloperAdminEmail(email: string | undefined | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  return (DEVELOPER_ADMIN_EMAILS as readonly string[]).includes(normalized);
}
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

let certCache: CertCache | null = null;

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isMainAdmin: boolean;
  name?: string;
}

function fetchGoogleCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return Promise.resolve(certCache.certs);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(GOOGLE_CERTS_URL, { timeout: 5000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const cc = String(res.headers['cache-control'] || '');
          const maxAgeMatch = cc.match(/max-age=(\d+)/i);
          const ttlSec = maxAgeMatch ? Math.min(21600, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
          certCache = { certs: json, expiresAt: Date.now() + ttlSec * 1000 };
          resolve(json);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Google public certificate fetch timed out'));
    });
  });
}

function decodeJwtPart<T = any>(b64Url: string): T {
  const b64 = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedUser> {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed authentication token');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeJwtPart<Record<string, any>>(payloadB64);

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token signature algorithm');
  }

  const certs = await fetchGoogleCerts();
  let certPem = certs[header.kid];
  if (!certPem) {
    certCache = null;
    const refreshed = await fetchGoogleCerts();
    certPem = refreshed[header.kid];
  }
  if (!certPem) {
    throw new Error('Token signing certificate not recognized');
  }

  const sigBuf = Buffer.from(
    sigB64.replace(/-/g, '+').replace(/_/g, '/') +
      (sigB64.length % 4 === 0 ? '' : '='.repeat(4 - (sigB64.length % 4))),
    'base64',
  );
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  if (!verifier.verify(certPem, sigBuf)) {
    throw new Error('Invalid authentication token signature');
  }

  const projectId = String(firebaseConfig.projectId || '').trim();
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload['exp'] !== 'number' || payload['exp'] <= nowSec) {
    throw new Error('Authentication session expired');
  }
  if (typeof payload['iat'] !== 'number' || payload['iat'] > nowSec + 300) {
    throw new Error('Invalid token issue timestamp');
  }
  if (payload['aud'] !== projectId) {
    throw new Error('Token audience mismatch');
  }
  if (payload['iss'] !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch');
  }
  const uid = String(payload['sub'] || payload['user_id'] || '').trim();
  if (!uid || uid.length > 128) {
    throw new Error('Missing token subject');
  }
  const email = String(payload['email'] || '').trim().toLowerCase();
  const emailVerified = payload['email_verified'] === true;

  return {
    uid,
    email,
    emailVerified,
    isMainAdmin: emailVerified && isDeveloperAdminEmail(email),
    name: typeof payload['name'] === 'string' ? payload['name'] : undefined,
  };
}

export function extractBearerToken(req: Request): string {
  const raw = String(req.headers.authorization || '').trim();
  const m = raw.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

export async function tryVerifyRequest(req: Request): Promise<VerifiedUser | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  try {
    return await verifyFirebaseIdToken(token);
  } catch {
    return null;
  }
}

export async function requireSignedIn(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Google Sign-In required' });
      return;
    }
    const user = await verifyFirebaseIdToken(token);
    (req as any).verifiedUser = user;
    next();
  } catch (err: any) {
    res.status(401).json({ ok: false, error: String(err?.message || 'Unauthorized') });
  }
}

export async function requireMainAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Admin authentication required' });
      return;
    }
    const user = await verifyFirebaseIdToken(token);
    if (!user.isMainAdmin) {
      res.status(403).json({
        ok: false,
        error: `Developer Admin privileges required (${DEVELOPER_ADMIN_EMAILS.join(', ')})`,
      });
      return;
    }
    (req as any).verifiedUser = user;
    next();
  } catch (err: any) {
    res.status(401).json({ ok: false, error: String(err?.message || 'Unauthorized') });
  }
}
