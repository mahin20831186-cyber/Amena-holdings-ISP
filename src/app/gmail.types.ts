export const GMAIL_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
] as const;

export type GmailFolder = 'INBOX' | 'STARRED' | 'SENT' | 'DRAFT' | 'TRASH' | 'ALL';

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: {
    size?: number;
    data?: string;
    attachmentId?: string;
  };
  parts?: GmailMessagePart[];
}

export interface GmailMessageResource {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GmailMessagePart;
}

export interface GmailLabelResource {
  id: string;
  name: string;
  type?: string;
  messagesTotal?: number;
  messagesUnread?: number;
}

export interface GmailProfileResource {
  emailAddress: string;
  messagesTotal?: number;
  threadsTotal?: number;
  historyId?: string;
}

export interface GmailMessageSummary {
  id: string;
  threadId?: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  labelIds: string[];
  isUnread: boolean;
  isStarred: boolean;
  internalDateMs: number;
}

export function decodeBase64UrlUtf8(input?: string): string {
  if (!input) return '';
  try {
    const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64.length % 4)) % 4;
    const padded = base64 + '='.repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

export function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sanitizeEmailHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function getHeaderValue(
  headers: readonly GmailHeader[] | undefined,
  name: string,
): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  const match = headers.find((h) => h.name.toLowerCase() === target);
  return match?.value?.trim() ?? '';
}

export function summarizeGmailMessage(msg: GmailMessageResource): GmailMessageSummary {
  const headers = msg.payload?.headers;
  const labelIds = Array.isArray(msg.labelIds) ? msg.labelIds : [];
  const rawInternal = Number(msg.internalDate ?? 0);
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: getHeaderValue(headers, 'From') || '(Unknown sender)',
    to: getHeaderValue(headers, 'To') || '',
    subject: getHeaderValue(headers, 'Subject') || '(No subject)',
    date: getHeaderValue(headers, 'Date') || '',
    snippet: msg.snippet ?? '',
    labelIds,
    isUnread: labelIds.includes('UNREAD'),
    isStarred: labelIds.includes('STARRED'),
    internalDateMs: Number.isFinite(rawInternal) ? rawInternal : 0,
  };
}

export function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractMessagePlainText(msg: GmailMessageResource | null | undefined): string {
  const payload = msg?.payload;
  if (!payload) return msg?.snippet ?? '';

  let htmlFallback = '';

  const walk = (part: GmailMessagePart): string | null => {
    const mime = (part.mimeType ?? '').toLowerCase();
    if (mime === 'text/plain' && part.body?.data) {
      return decodeBase64UrlUtf8(part.body.data);
    }
    if (mime === 'text/html' && part.body?.data && !htmlFallback) {
      htmlFallback = decodeBase64UrlUtf8(part.body.data);
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        const found = walk(child);
        if (found !== null) return found;
      }
    }
    return null;
  };

  const plain = walk(payload);
  if (plain !== null && plain.trim().length > 0) {
    return plain;
  }
  if (htmlFallback) {
    return stripHtmlToText(htmlFallback);
  }
  return msg?.snippet ?? '';
}

export function buildRawRfc2822Message(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
}): string {
  const to = sanitizeEmailHeader(params.to);
  const cc = params.cc ? sanitizeEmailHeader(params.cc) : '';
  const subject = sanitizeEmailHeader(params.subject);
  const lines = [
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.body.replace(/\r?\n/g, '\r\n'),
  ];
  return encodeBase64UrlUtf8(lines.join('\r\n'));
}

export function isValidEmailRecipientList(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return parts.every((part) => {
    const angleMatch = part.match(/<([^<>]+)>$/);
    const addr = angleMatch ? angleMatch[1].trim() : part;
    return emailRe.test(addr);
  });
}

export function formatGmailApiError(status: number, bodyMessage?: string): string {
  if (status === 401) {
    return 'Your Gmail session has expired. Please sign in with Google again.';
  }
  if (status === 403) {
    return (
      bodyMessage?.trim() ||
      'Access to Gmail was denied. Verify your account permissions and try again.'
    );
  }
  if (status === 404) {
    return 'The requested email message could not be found.';
  }
  if (status === 429) {
    return 'Gmail rate limit reached. Please wait a moment and retry.';
  }
  return bodyMessage?.trim() || `Gmail request failed (HTTP ${status}).`;
}
