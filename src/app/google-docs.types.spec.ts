import { describe, expect, it } from 'vitest';
import {
  GOOGLE_DOCS_SCOPES,
  buildAppendTextRequests,
  buildReplaceAllTextRequests,
  countDocumentStats,
  extractDocumentPlainText,
  formatDocsApiError,
  sanitizeDocTitle,
} from './google-docs.types';

describe('google-docs.types helpers', () => {
  it('contains Docs and Drive scopes without duplicates', () => {
    expect(GOOGLE_DOCS_SCOPES).toContain('https://www.googleapis.com/auth/documents');
    expect(GOOGLE_DOCS_SCOPES).toContain('https://www.googleapis.com/auth/documents.readonly');
    expect(new Set(GOOGLE_DOCS_SCOPES).size).toBe(GOOGLE_DOCS_SCOPES.length);
  });

  it('reads paragraphs and tables without trailing structural newline', () => {
    const text = extractDocumentPlainText({
      documentId: 'doc-1',
      title: 'Runbook',
      body: {
        content: [
          {
            startIndex: 1,
            endIndex: 12,
            paragraph: { elements: [{ textRun: { content: 'OLT Summary\n' } }] },
          },
          {
            startIndex: 12,
            endIndex: 30,
            table: {
              tableRows: [
                {
                  tableCells: [
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'PON1' } }] } }] },
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'UP\n' } }] } }] },
                  ],
                },
              ],
            },
          },
        ],
      },
    });
    expect(text).toBe('OLT Summary\nPON1 | UP');
  });

  it('preserves mandatory trailing newline in replace-all requests', () => {
    const requests = buildReplaceAllTextRequests(
      {
        documentId: 'doc-1',
        title: 'Test',
        body: { content: [{ startIndex: 1, endIndex: 15 }] },
      },
      'Updated line\r\nSecond line',
    );
    expect(requests).toEqual([
      { deleteContentRange: { range: { startIndex: 1, endIndex: 14 } } },
      { insertText: { location: { index: 1 }, text: 'Updated line\nSecond line' } },
    ]);
  });

  it('inserts appended text at endIndex - 1 and ignores empty input', () => {
    const doc = {
      documentId: 'doc-2',
      title: 'Empty',
      body: { content: [{ startIndex: 1, endIndex: 5 }] },
    };
    expect(buildAppendTextRequests(doc, '')).toEqual([]);
    expect(buildAppendTextRequests(doc, '\nNote')).toEqual([
      { insertText: { location: { index: 4 }, text: '\nNote' } },
    ]);
  });

  it('handles stats, title sanitization, and API error formatting', () => {
    expect(countDocumentStats('')).toEqual({ words: 0, characters: 0, lines: 0 });
    expect(countDocumentStats('one two\nthree')).toEqual({ words: 3, characters: 13, lines: 2 });
    expect(sanitizeDocTitle('  My\nReport\tQ1  ')).toBe('My Report Q1');
    expect(sanitizeDocTitle('   ')).toBe('Untitled Document');
    expect(formatDocsApiError(401)).toMatch(/expired/i);
    expect(formatDocsApiError(404)).toMatch(/not be found/i);
    expect(formatDocsApiError(500, 'Boom')).toMatch(/Boom/);
  });
});
