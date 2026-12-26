/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import {
  extractHtmlTables,
  httpRequest,
  normalizeMac,
  stripTags,
  validateSafeTargetHost,
} from '../olt-client';
import {
  type BillingCustomerRecord,
  type BillingPortalRecord,
  type PortalLoginMethod,
  appendConnectionLog,
  decryptSecret,
  redactSensitiveText,
} from './store';

export interface BillingProviderProfile {
  id: string;
  name: string;
  category: 'Bangladeshi ISP' | 'Global WISP' | 'RADIUS / AAA' | 'Custom';
  apiAvailable: boolean;
  supportedMethods: PortalLoginMethod[];
  defaultLoginPath: string;
  defaultApiCustomerPaths: string[];
  defaultWebCustomerPaths: string[];
  notes: string;
}

export const BILLING_PROVIDERS: BillingProviderProfile[] = [
  {
    id: 'maxim',
    name: 'Maxim Billing',
    category: 'Bangladeshi ISP',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie', 'csv_export'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: ['/api/customers', '/api/v1/customers', '/api/client/list', '/api/pppoe/users'],
    defaultWebCustomerPaths: ['/customers', '/clients', '/client/list', '/user/list'],
    notes: 'Supports REST token/Basic API when enabled or authenticated session/CSV export.',
  },
  {
    id: 'splynx',
    name: 'Splynx',
    category: 'Global WISP',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie'],
    defaultLoginPath: '/admin/login',
    defaultApiCustomerPaths: ['/api/2.0/admin/customers/customer', '/api/2.0/admin/customers/customer-internet-services'],
    defaultWebCustomerPaths: ['/admin/customers/list'],
    notes: 'Official Splynx REST API v2.0 (Basic/API key) or web session.',
  },
  {
    id: 'sonar',
    name: 'Sonar',
    category: 'Global WISP',
    apiAvailable: true,
    supportedMethods: ['api'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: ['/api/v1/accounts', '/api/graphql'],
    defaultWebCustomerPaths: ['/accounts'],
    notes: 'Sonar REST/GraphQL API endpoint.',
  },
  {
    id: 'radius_manager',
    name: 'Radius Manager (DMA Softlab)',
    category: 'RADIUS / AAA',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie', 'csv_export'],
    defaultLoginPath: '/radiusmanager/admin.php',
    defaultApiCustomerPaths: ['/radiusmanager/api/users.php', '/api/users'],
    defaultWebCustomerPaths: ['/radiusmanager/admin.php?cont=list_users'],
    notes: 'Radius Manager HTTP API or authenticated admin session table parsing.',
  },
  {
    id: 'powercode',
    name: 'Powercode',
    category: 'Global WISP',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal'],
    defaultLoginPath: '/login.php',
    defaultApiCustomerPaths: ['/api/v1/customers', '/api/1/customers'],
    defaultWebCustomerPaths: ['/customers.php'],
    notes: 'Powercode JSON API or web session.',
  },
  {
    id: 'dma_softlab',
    name: 'DMA Softlab',
    category: 'RADIUS / AAA',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie', 'csv_export'],
    defaultLoginPath: '/admin.php',
    defaultApiCustomerPaths: ['/api/users.php', '/api/v1/users'],
    defaultWebCustomerPaths: ['/admin.php?cont=list_users', '/users.php'],
    notes: 'DMA Softlab billing & AAA connector.',
  },
  {
    id: 'mikroweb',
    name: 'Mikroweb',
    category: 'Bangladeshi ISP',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie', 'csv_export'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: ['/api/customers', '/api/v1/users', '/api/mikrotik/pppoe'],
    defaultWebCustomerPaths: ['/customers', '/users', '/pppoe-users'],
    notes: 'Mikroweb BD ISP portal API, web table parser, or CSV export.',
  },
  {
    id: 'isp_billing',
    name: 'ISP Billing',
    category: 'Bangladeshi ISP',
    apiAvailable: false,
    supportedMethods: ['web_portal', 'session_cookie', 'api', 'csv_export'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: ['/api/customers', '/api/clients'],
    defaultWebCustomerPaths: ['/customers', '/clients', '/client_list.php', '/customer/list'],
    notes: 'Uses authorized web session or Custom Connector Builder when API is unavailable.',
  },
  {
    id: 'bd_isp_generic',
    name: 'BD ISP Billing Platform',
    category: 'Bangladeshi ISP',
    apiAvailable: false,
    supportedMethods: ['web_portal', 'session_cookie', 'csv_export', 'api'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: ['/api/customers', '/api/v1/customers'],
    defaultWebCustomerPaths: ['/customers', '/clients', '/users', '/billing/customers'],
    notes: 'Bangladeshi ISP billing web portal connector with custom endpoint mapping.',
  },
  {
    id: 'custom',
    name: 'Custom ISP Billing Software',
    category: 'Custom',
    apiAvailable: true,
    supportedMethods: ['api', 'web_portal', 'session_cookie', 'csv_export'],
    defaultLoginPath: '/login',
    defaultApiCustomerPaths: [],
    defaultWebCustomerPaths: [],
    notes: 'Fully configurable URL, login fields, and customer column mapping.',
  },
];

function parsePortalTarget(portal: BillingPortalRecord): {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  basePath: string;
} {
  const raw = String(portal.portalUrl || '').trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `${portal.protocol || 'https'}://${raw}`;
  const u = new URL(withScheme);
  const scheme: 'http' | 'https' =
    u.protocol === 'http:' || portal.protocol === 'http' ? 'http' : 'https';
  const port = Number(portal.port) || Number(u.port) || (scheme === 'https' ? 443 : 80);
  const basePath = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
  return { scheme, host: u.hostname, port, basePath };
}

function resolveEndpointPath(basePath: string, targetUrlOrPath: string): string {
  const raw = String(targetUrlOrPath || '').trim();
  if (!raw) return basePath || '/';
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    return `${u.pathname}${u.search}`;
  }
  const clean = raw.startsWith('/') ? raw : `/${raw}`;
  if (basePath && !clean.startsWith(basePath)) {
    return `${basePath}${clean}`;
  }
  return clean;
}

function hasCaptchaOr2fa(body: string): string | null {
  const low = body.toLowerCase();
  if (
    /g-recaptcha|h-captcha|cf-turnstile|captcha[_-]?image|verify[_-]?code|<img[^>]+captcha/i.test(low)
  ) {
    return 'CAPTCHA challenge detected on portal login page; automated bypass is prohibited.';
  }
  if (
    /(enter\s+otp|two-factor|2fa\s+code|authenticator\s+code|verification\s+code\s+sent)/i.test(low)
  ) {
    return 'Two-Factor Authentication (2FA/OTP) detected; automated bypass is prohibited.';
  }
  return null;
}

function looksLikeLoginScreen(body: string): boolean {
  const low = body.toLowerCase();
  return (
    (low.includes('type="password"') || low.includes("type='password'")) &&
    low.includes('<form')
  );
}

function parseCsrfAndForm(html: string, currentPath: string) {
  const formMatch = html.match(/<form([^>]*)>([\s\S]*?)<\/form>/i);
  const attrs = formMatch?.[1] || '';
  const inner = formMatch?.[2] || html;
  const actionM = attrs.match(/action\s*=\s*["']?([^"'\s>]+)/i);
  const action = actionM ? actionM[1] : currentPath;
  const hiddenFields: Record<string, string> = {};
  let userField = '';
  let passField = '';

  const inputs = inner.match(/<input[^>]*>/gi) || [];
  for (const inp of inputs) {
    const n = inp.match(/name\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (!n) continue;
    const t = (inp.match(/type\s*=\s*["']?([^"'\s>]+)/i)?.[1] || 'text').toLowerCase();
    const v = inp.match(/value\s*=\s*["']([^"']*)/i)?.[1] || '';
    if (t === 'password') passField = n;
    else if ((t === 'text' || t === 'email') && !userField) userField = n;
    else if (t === 'hidden') hiddenFields[n] = v;
  }

  const metaCsrf = html.match(/<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)["']/i)?.[1];
  if (metaCsrf && !hiddenFields['_token']) hiddenFields['_token'] = metaCsrf;

  return { action, userField, passField, hiddenFields, metaCsrf };
}

function normalizeStatus(raw: unknown): BillingCustomerRecord['accountStatus'] {
  const s = String(raw || '').toLowerCase();
  if (/expir|due|overdue|deactive|inactive/.test(s)) return 'Expired';
  if (/suspend|block|disable|hold|lock/.test(s)) return 'Suspended';
  if (/active|enable|online|open|paid|ok/.test(s)) return 'Active';
  return 'Unknown';
}

function getByPath(obj: any, pathSpec: string | undefined): any {
  if (!obj || !pathSpec) return undefined;
  if (pathSpec in obj) return obj[pathSpec];
  const parts = pathSpec.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) cur = cur[p];
    else return undefined;
  }
  return cur;
}

function mapRawCustomerObject(
  row: Record<string, any>,
  portal: BillingPortalRecord,
  syncedAt: string,
): BillingCustomerRecord | null {
  const cfg = portal.customConfig || {};
  const pick = (explicit: string | undefined, keys: string[]): string => {
    if (explicit) {
      const v = getByPath(row, explicit);
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    for (const k of keys) {
      const v = row[k] ?? row[k.toLowerCase()];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  };

  const pppoe = pick(cfg.pppoeUsernameField, [
    'pppoe_username',
    'pppoeUsername',
    'pppoe_user',
    'pppoe',
    'username',
    'login',
    'user_name',
  ]);
  const customerId = pick(cfg.customerIdField, [
    'customer_id',
    'customerId',
    'client_id',
    'cid',
    'id',
    'code',
  ]);
  const billId = pick(undefined, ['bill_id', 'billId', 'invoice_id', 'billing_id', 'account_no']) || customerId;
  const name = pick(cfg.customerNameField, ['name', 'full_name', 'customer_name', 'client_name', 'title']) || pppoe;
  const macRaw = pick(cfg.macAddressField, ['mac', 'mac_address', 'macAddress', 'onu_mac', 'caller_id']);
  const macNorm = macRaw ? normalizeMac(macRaw).toUpperCase() : '';

  if (!pppoe && !customerId && !name && !macNorm) return null;

  const uniquePart = customerId || pppoe || macNorm || name;
  return {
    id: `${portal.id}_${createHash('sha1').update(`${portal.id}|${uniquePart}`).digest('hex').slice(0, 12)}`,
    portalId: portal.id,
    portalName: portal.companyName,
    customerId: customerId || 'N/A',
    billId: billId || 'N/A',
    pppoeUsername: pppoe || '',
    name: name || 'Unknown',
    mobile: pick(cfg.mobileField, ['mobile', 'phone', 'phone_number', 'contact', 'cell']) || 'N/A',
    address: pick(undefined, ['address', 'street_1', 'location', 'area', 'zone']) || 'N/A',
    macAddress: macNorm || '',
    package: pick(cfg.packageField, ['package', 'plan', 'tariff', 'profile', 'bandwidth']) || 'N/A',
    expiryDate: pick(cfg.expiryDateField, ['expiry_date', 'expiryDate', 'expire', 'valid_until', 'next_due']) || 'N/A',
    accountStatus: normalizeStatus(
      pick(cfg.accountStatusField, ['status', 'account_status', 'state', 'active']),
    ),
    lastPayment: pick(cfg.lastPaymentField, ['last_payment', 'lastPayment', 'paid_at', 'payment_date']) || 'N/A',
    billAmount: pick(cfg.billAmountField, ['bill_amount', 'billAmount', 'monthly_bill', 'amount', 'fee', 'due']) || 'N/A',
    ipAddress: pick(cfg.ipAddressField, ['ip', 'ip_address', 'ipAddress', 'framed_ip', 'ipv4']) || '',
    syncedAt,
  };
}

function parseCsvLines(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { headers: [], rows: [] };
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = parseLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

function parseCustomersFromResponseBody(
  body: string,
  portal: BillingPortalRecord,
  syncedAt: string,
): BillingCustomerRecord[] {
  const trimmed = body.trim();
  const out: BillingCustomerRecord[] = [];
  const cfg = portal.customConfig || {};

  // 1. JSON array or nested data
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      let list: any = null;
      if (cfg.dataPath) {
        list = getByPath(parsed, cfg.dataPath);
      }
      if (!Array.isArray(list)) {
        list = Array.isArray(parsed)
          ? parsed
          : parsed.customers ||
            parsed.clients ||
            parsed.users ||
            parsed.data?.customers ||
            parsed.data?.data ||
            parsed.data?.rows ||
            parsed.data?.list ||
            parsed.data ||
            parsed.rows ||
            parsed.results ||
            [];
      }
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object') {
            const rec = mapRawCustomerObject(item, portal, syncedAt);
            if (rec) out.push(rec);
          }
        }
        return out;
      }
    } catch {
      // fall through
    }
  }

  // 2. CSV export
  if (!trimmed.startsWith('<') && trimmed.includes(',') && trimmed.includes('\n')) {
    const csv = parseCsvLines(trimmed);
    for (const cells of csv.rows) {
      const obj: Record<string, string> = {};
      csv.headers.forEach((h, i) => {
        if (h) obj[h] = cells[i] || '';
      });
      const rec = mapRawCustomerObject(obj, portal, syncedAt);
      if (rec) out.push(rec);
    }
    if (out.length > 0) return out;
  }

  // 3. HTML tables
  const tables = extractHtmlTables(body);
  for (const tbl of tables) {
    if (tbl.headers.length < 2 && tbl.rows.length === 0) continue;
    const hdrKeys = tbl.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
    for (const cells of tbl.rows) {
      const obj: Record<string, string> = {};
      cells.forEach((c, idx) => {
        const key = hdrKeys[idx] || `col_${idx}`;
        obj[key] = stripTags(c);
      });
      const rec = mapRawCustomerObject(obj, portal, syncedAt);
      if (rec) out.push(rec);
    }
    if (out.length > 0) return out;
  }

  return out;
}

async function authenticatePortalSession(portal: BillingPortalRecord): Promise<{
  scheme: 'http' | 'https';
  host: string;
  port: number;
  basePath: string;
  cookieJar: { value: string };
  headers: Record<string, string>;
  provider: BillingProviderProfile;
  authSummary: string;
}> {
  const { scheme, host, port, basePath } = parsePortalTarget(portal);
  await validateSafeTargetHost(host);

  const provider =
    BILLING_PROVIDERS.find((p) => p.id === portal.providerId) ||
    BILLING_PROVIDERS[BILLING_PROVIDERS.length - 1];

  if (portal.loginMethod === 'api' && !provider.apiAvailable && !portal.customConfig?.customerListUrl) {
    throw new Error(
      `${provider.name} does not expose a native API; switch to Web Portal, Session Cookie, or Custom Connector URL.`,
    );
  }

  const password = decryptSecret(portal.passwordEnc);
  const apiKey = decryptSecret(portal.apiKeyEnc);
  const manualCookie = decryptSecret(portal.cookieEnc);

  const cookieJar = { value: portal.loginMethod === 'session_cookie' ? manualCookie : '' };
  const headers: Record<string, string> = {};

  if (portal.customConfig?.extraHeadersJson) {
    try {
      const parsedHdrs = JSON.parse(portal.customConfig.extraHeadersJson);
      if (parsedHdrs && typeof parsedHdrs === 'object') {
        for (const [k, v] of Object.entries(parsedHdrs)) {
          if (typeof v === 'string' && !/host|content-length/i.test(k)) {
            headers[k] = v;
          }
        }
      }
    } catch {
      // ignore invalid optional custom headers json
    }
  }

  if (apiKey) {
    headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
    headers['X-API-Key'] = apiKey;
  } else if (portal.username && password) {
    headers['Authorization'] = `Basic ${Buffer.from(`${portal.username}:${password}`).toString('base64')}`;
  }

  if (portal.loginMethod === 'session_cookie') {
    if (!cookieJar.value.trim()) {
      throw new Error('Session/Cookie method requires a valid authenticated cookie string.');
    }
    return { scheme, host, port, basePath, cookieJar, headers, provider, authSummary: 'Session Cookie attached' };
  }

  if (portal.loginMethod === 'api' || portal.loginMethod === 'csv_export') {
    const probePath = resolveEndpointPath(
      basePath,
      portal.customConfig?.customerListUrl ||
        provider.defaultApiCustomerPaths[0] ||
        '/',
    );
    const res = await httpRequest(scheme, host, port, probePath, {
      headers,
      cookieJar,
      timeoutMs: 6500,
    });
    const captchaErr = hasCaptchaOr2fa(res.body);
    if (captchaErr) throw new Error(captchaErr);
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Portal rejected credentials (HTTP ${res.status})`);
    }
    if (res.status === 404 && !portal.customConfig?.customerListUrl && provider.defaultApiCustomerPaths.length <= 1) {
      throw new Error(`API endpoint not found (HTTP 404 on ${probePath})`);
    }
    if (res.status === 0 || res.status >= 500) {
      throw new Error(`Portal returned server error (HTTP ${res.status})`);
    }
    if (looksLikeLoginScreen(res.body)) {
      throw new Error('Endpoint returned HTML login page instead of API data; configure API Key or switch to Web Portal login.');
    }
    return { scheme, host, port, basePath, cookieJar, headers, provider, authSummary: `HTTP ${res.status} OK` };
  }

  // web_portal session login
  const loginPath = resolveEndpointPath(
    basePath,
    portal.customConfig?.loginUrl || portal.loginUrl || provider.defaultLoginPath,
  );
  const pageRes = await httpRequest(scheme, host, port, loginPath, {
    timeoutMs: 6500,
    cookieJar,
  });
  const captchaErr = hasCaptchaOr2fa(pageRes.body);
  if (captchaErr) throw new Error(captchaErr);

  if (pageRes.status === 401 || pageRes.status === 403) {
    throw new Error(`Web portal returned HTTP ${pageRes.status} at login page`);
  }
  if (pageRes.status === 404) {
    throw new Error(`Portal login page not found (HTTP 404 at ${loginPath})`);
  }

  const form = parseCsrfAndForm(pageRes.body, loginPath);
  const uField = portal.customConfig?.usernameField || form.userField || 'username';
  const pField = portal.customConfig?.passwordField || form.passField || 'password';
  const postPath = resolveEndpointPath(basePath, form.action || loginPath);

  if (!portal.username || !password) {
    throw new Error('Portal username and password are required for Web Portal login.');
  }

  const bodyParams = new URLSearchParams({
    ...form.hiddenFields,
    [uField]: portal.username,
    [pField]: password,
  }).toString();

  const postRes = await httpRequest(scheme, host, port, postPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: `${scheme}://${host}:${port}${loginPath}`,
      Origin: `${scheme}://${host}:${port}`,
      ...(form.metaCsrf ? { 'X-CSRF-TOKEN': form.metaCsrf } : {}),
    },
    body: bodyParams,
    timeoutMs: 7000,
    cookieJar,
  });

  const postCaptcha = hasCaptchaOr2fa(postRes.body);
  if (postCaptcha) throw new Error(postCaptcha);

  if (postRes.status === 401 || postRes.status === 403) {
    throw new Error(`Portal login rejected credentials (HTTP ${postRes.status})`);
  }
  if (
    looksLikeLoginScreen(postRes.body) &&
    /invalid|incorrect|wrong|failed|mismatch|unauthorized/i.test(postRes.body)
  ) {
    throw new Error('Portal rejected username or password.');
  }

  if (!cookieJar.value) {
    throw new Error('Portal login did not issue an authenticated session cookie; verify URL or login fields.');
  }

  return {
    scheme,
    host,
    port,
    basePath,
    cookieJar,
    headers: {},
    provider,
    authSummary: `Authenticated Web Session (HTTP ${postRes.status})`,
  };
}

export async function testBillingPortalConnection(portal: BillingPortalRecord): Promise<{
  ok: boolean;
  status: BillingPortalRecord['connectionStatus'];
  message: string;
}> {
  try {
    const auth = await authenticatePortalSession(portal);
    appendConnectionLog('billing', 'info', portal.companyName, `Connection verified (${auth.authSummary})`);
    return {
      ok: true,
      status: 'Connected',
      message: `${portal.companyName} verified (${auth.authSummary})`,
    };
  } catch (err: any) {
    const msg = redactSensitiveText(String(err?.message || 'Portal connection failed'));
    const status: BillingPortalRecord['connectionStatus'] = /does not expose|CAPTCHA|Two-Factor/i.test(msg)
      ? 'Unsupported'
      : 'Error';
    appendConnectionLog('billing', 'error', portal.companyName, msg);
    return { ok: false, status, message: msg };
  }
}

export async function syncBillingPortalCustomers(portal: BillingPortalRecord): Promise<{
  ok: boolean;
  customers: BillingCustomerRecord[];
  status: BillingPortalRecord['connectionStatus'];
  message: string;
}> {
  const syncedAt = new Date().toISOString();
  try {
    const auth = await authenticatePortalSession(portal);
    const candidatePaths = [
      ...(portal.customConfig?.customerListUrl
        ? [resolveEndpointPath(auth.basePath, portal.customConfig.customerListUrl)]
        : []),
      ...auth.provider.defaultApiCustomerPaths.map((p) => resolveEndpointPath(auth.basePath, p)),
      ...auth.provider.defaultWebCustomerPaths.map((p) => resolveEndpointPath(auth.basePath, p)),
    ];
    const uniquePaths = [...new Set(candidatePaths)].filter(Boolean);
    if (uniquePaths.length === 0) {
      throw new Error('No Customer List URL configured for custom connector.');
    }

    let fetchedCustomers: BillingCustomerRecord[] = [];
    let lastHttpMsg = '';
    for (const ep of uniquePaths) {
      const res = await httpRequest(auth.scheme, auth.host, auth.port, ep, {
        headers: auth.headers,
        cookieJar: auth.cookieJar,
        timeoutMs: 8000,
      });
      const captcha = hasCaptchaOr2fa(res.body);
      if (captcha) throw new Error(captcha);
      lastHttpMsg = `HTTP ${res.status} on ${ep}`;
      if (res.status >= 200 && res.status < 300 && !looksLikeLoginScreen(res.body)) {
        const parsed = parseCustomersFromResponseBody(res.body, portal, syncedAt);
        if (parsed.length > 0) {
          fetchedCustomers = parsed;
          break;
        }
      }
    }

    if (fetchedCustomers.length === 0) {
      const msg = `Connected to ${portal.companyName}, but no parseable customer records were returned (${lastHttpMsg || 'check Customer List URL / field mapping'}).`;
      appendConnectionLog('billing', 'warn', portal.companyName, msg);
      return {
        ok: true,
        customers: [],
        status: 'Connected',
        message: msg,
      };
    }

    appendConnectionLog(
      'billing',
      'info',
      portal.companyName,
      `Synced ${fetchedCustomers.length} customer(s) from ${portal.providerName}`,
    );
    return {
      ok: true,
      customers: fetchedCustomers,
      status: 'Connected',
      message: `Synced ${fetchedCustomers.length} billing customer(s)`,
    };
  } catch (err: any) {
    const msg = redactSensitiveText(String(err?.message || 'Portal sync failed'));
    const status: BillingPortalRecord['connectionStatus'] = /does not expose|CAPTCHA|Two-Factor/i.test(msg)
      ? 'Unsupported'
      : 'Error';
    appendConnectionLog('billing', 'error', portal.companyName, msg);
    return { ok: false, customers: [], status, message: msg };
  }
}
