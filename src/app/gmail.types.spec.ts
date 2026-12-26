import { describe, expect, it } from 'vitest';
import {
  GMAIL_SCOPES,
  buildRawRfc2822Message,
  decodeBase64UrlUtf8,
  encodeBase64UrlUtf8,
  extractMessagePlainText,
  formatGmailApiError,
  isValidEmailRecipientList,
  sanitizeEmailHeader,
  stripHtmlToText,
  summarizeGmailMessage,
} from './gmail.types';

describe('gmail.types helpers', () => {
  it('includes all requested Gmail scopes without duplicates', () => {
    expect(new Set(GMAIL_SCOPES).size).toBe(GMAIL_SCOPES.length);
    expect(GMAIL_SCOPES).toContain('https://www.googleapis.com/auth/gmail.readonly');
    expect(GMAIL_SCOPES).toContain('https://www.googleapis.com/auth/gmail.send');
    expect(GMAIL_SCOPES).toContain('https://mail.google.com/');
  });

  it('roundtrips base64url UTF-8 unicode cleanly', () => {
    const original = 'OLT Alert — Fiber cut near ঢাকা POP ⚡';
    const encoded = encodeBase64UrlUtf8(original);
    expect(encoded).not.toContain('+');
    expect(encoded).not.toContain('/');
    expect(encoded).not.toContain('=');
    expect(decodeBase64UrlUtf8(encoded)).toBe(original);
  });

  it('prefers text/plain and strips HTML fallback', () => {
    const plainMsg = {
      id: 'm1',
      payload: {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/html', body: { data: encodeBase64UrlUtf8('<p>HTML</p>') } },
          { mimeType: 'text/plain', body: { data: encodeBase64UrlUtf8('Plain body') } },
        ],
      },
    };
    expect(extractMessagePlainText(plainMsg)).toBe('Plain body');

    const htmlOnlyMsg = {
      id: 'm2',
      payload: {
        mimeType: 'text/html',
        body: {
          data: encodeBase64UrlUtf8('<style>body{color:red}</style><p>Hello<br/>World &amp; Team</p>'),
        },
      },
    };
    expect(extractMessagePlainText(htmlOnlyMsg)).toBe('Hello\nWorld & Team');
    expect(stripHtmlToText('<div>A</div><div>B</div>')).toBe('A\nB');
  });

  it('strips header CRLFs and encodes raw RFC 2822 messages', () => {
    const raw = buildRawRfc2822Message({
      to: 'noc@example.com\r\nBcc: evil@example.com',
      cc: 'lead@example.com',
      subject: 'OLT\r\nAlert',
      body: 'Line 1\nLine 2',
    });
    const decoded = decodeBase64UrlUtf8(raw);
    expect(decoded).toMatch(/^To: noc@example\.com Bcc: evil@example\.com\r\n/);
    expect(decoded).toMatch(/Cc: lead@example\.com\r\n/);
    expect(decoded).toMatch(/Subject: OLT Alert\r\n/);
    expect(decoded.endsWith('\r\n\r\nLine 1\r\nLine 2')).toBe(true);
    expect(sanitizeEmailHeader('a\r\nb\nc')).toBe('a b c');
  });

  it('summarizes messages and validates recipient lists', () => {
    const summary = summarizeGmailMessage({
      id: 'msg-1',
      labelIds: ['INBOX', 'UNREAD', 'STARRED'],
      snippet: 'Signal degraded',
      internalDate: '1700000000000',
      payload: {
        headers: [
          { name: 'From', value: 'NOC <noc@example.com>' },
          { name: 'Subject', value: 'LOS on PON 1' },
        ],
      },
    });
    expect(summary.from).toBe('NOC <noc@example.com>');
    expect(summary.subject).toBe('LOS on PON 1');
    expect(summary.isUnread).toBe(true);
    expect(summary.isStarred).toBe(true);
    expect(summary.internalDateMs).toBe(1700000000000);

    expect(isValidEmailRecipientList('ops@example.com')).toBe(true);
    expect(isValidEmailRecipientList('NOC <ops@example.com>, lead@example.com')).toBe(true);
    expect(isValidEmailRecipientList('invalid-email')).toBe(false);
    expect(isValidEmailRecipientList('')).toBe(false);
    expect(formatGmailApiError(401)).toMatch(/expired/i);
    expect(formatGmailApiError(429)).toMatch(/rate limit/i);
  });
});
